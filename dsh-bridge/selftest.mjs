import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {
  createVibeLearning,
  normalizeQuery,
  resolveBaseUrl,
  TOOL_NAME,
  SKILL_NAME,
} from './vibe.mjs';
import {
  buildConversation,
  conversationMessages,
  extractConversation,
  MAX_CONVERSATION_CHARS,
} from './conversation.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function stopIsolatedServer(baseUrl) {
  try {
    const response = await fetch(baseUrl + '/__vl', { signal: AbortSignal.timeout(1000) });
    const status = await response.json();
    if (status?.app === 'vibe-learning') {
      try { process.kill(status.pid); } catch { /* already gone */ }
      for (let i = 0; i < 30; i++) {
        await delay(100);
        try {
          await fetch(baseUrl + '/__vl', { signal: AbortSignal.timeout(250) });
        } catch {
          return;
        }
      }
    }
  } catch { /* already gone */ }
}

test('query and URL validation', () => {
  assert.equal(normalizeQuery('  傅里叶变换  '), '傅里叶变换');
  assert.throws(() => normalizeQuery('   '), (error) => error.code === 'INVALID_QUERY');
  assert.throws(() => normalizeQuery(42), (error) => error.code === 'INVALID_QUERY');
  assert.throws(() => normalizeQuery('x'.repeat(4001)), (error) => error.code === 'INVALID_QUERY');
  assert.equal(resolveBaseUrl('http://127.0.0.1:4178/', {}), 'http://127.0.0.1:4178');
  assert.equal(resolveBaseUrl('', { VIBE_LEARNING_PORT: '4999' }), 'http://127.0.0.1:4999');
  assert.throws(() => resolveBaseUrl('https://example.com', {}), (error) => error.code === 'INVALID_URL');
});

test('conversation import keeps only visible dialogue from real user and assistant messages', () => {
  const events = [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '分组交换是什么？' }] } },
    { type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'HIDDEN REMINDER' }] } },
    { type: 'user/message', data: { source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'HIDDEN SKILLS' }] } },
    { type: 'assistant/message', data: { message: { source: { kind: 'model' }, content: [
      { type: 'reasoning', text: 'HIDDEN REASONING' },
      { type: 'tool-call', name: 'screen', id: 'x' },
      { type: 'text', text: '⏵ 查一下资料\n⏵ 整理回答\n\n把报文切成小分组，逐跳转发。' },
    ] } } },
    { type: 'tool/result', data: { text: 'HIDDEN TOOL OUTPUT' } },
    { type: 'assistant/message', data: { message: { source: { kind: 'other' }, content: [{ type: 'text', text: 'HIDDEN SECOND SOURCE' }] } } },
    { type: 'assistant/message', surfaceOp: 'replace', data: { message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'HIDDEN REPLACED' }] } } },
    { type: 'assistant/message', data: { message: { source: { kind: 'model' }, content: [{ type: 'text', text: '每条消息独立选路。' }] } } },
  ];
  assert.deepEqual(conversationMessages(events), [
    { role: 'user', text: '分组交换是什么？' },
    { role: 'assistant', text: '把报文切成小分组，逐跳转发。' },
    { role: 'assistant', text: '每条消息独立选路。' },
  ]);
  const joined = buildConversation(conversationMessages(events), { sessionId: 'synthetic-session' });
  assert.match(joined.text, /### 用户\n分组交换是什么？/);
  assert.doesNotMatch(joined.text, /HIDDEN|⏵/);
  assert.equal(joined.includedMessageCount, 3);
  assert.equal(joined.messageCount, 3);
  assert.equal(joined.truncated, false);
});

test('conversation import stays within its budget, favors recent turns and reports omissions', () => {
  const messages = [
    { role: 'user', text: 'OLD-QUESTION ' + '甲'.repeat(200) },
    { role: 'assistant', text: 'OLD-ANSWER ' + '乙'.repeat(200) },
    { role: 'user', text: 'LATEST-QUESTION ' + '丙'.repeat(300) },
  ];
  for (const maxChars of [400, 500]) {
    const result = buildConversation(messages, { maxChars, sessionId: 's' });
    assert.ok(result.text.length <= maxChars, `${result.text.length} should be <= ${maxChars}`);
    assert.equal(result.truncated, true);
    assert.match(result.text, /LATEST-QUESTION/);
    assert.doesNotMatch(result.text, /OLD-ANSWER/);
    assert.match(result.text, /^\[更早的对话/);
  }
  const huge = buildConversation([{ role: 'user', text: 'z'.repeat(1200) }], { maxChars: 450 });
  assert.equal(huge.truncated, true);
  assert.equal(huge.includedMessageCount, 1);
  assert.ok(huge.text.length <= 450);
  assert.equal(MAX_CONVERSATION_CHARS, 32000);
  assert.equal(extractConversation(null), null);
  assert.equal(extractConversation({ readEvents() { throw new Error('gone'); } }), null);
  const extracted = extractConversation({ id: 'session-test', readEvents: () => [{ type: 'user/message', data: { source: { kind: 'user' }, content: '你好' } }] });
  assert.equal(extracted.sessionId, 'session-test');
  assert.match(extracted.text, /你好/);
});

test('cold start, topic creation, reuse and graceful browser fallback', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-learning-selftest-'));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    VIBE_LEARNING_HOME: temp,
    VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_AGENT: 'dsh',
    VIBE_LEARNING_DSH_BRIDGE: path.join(temp, 'missing-bridge.json'),
  };
  let opened = null;
  t.after(async () => {
    await stopIsolatedServer(baseUrl);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const launcher = createVibeLearning({
    env,
    openBrowser: async (url) => { opened = url; },
    startTimeoutMs: 10000,
    postTimeoutMs: 5000,
  });

  const first = await launcher.start('  傅里叶变换  ');
  assert.equal(first.ok, true);
  assert.equal(first.serverStarted, true);
  assert.equal(first.browserOpened, true);
  assert.equal(first.query, '傅里叶变换');
  assert.match(first.slug, /^[A-Za-z0-9_-]{1,80}$/);
  assert.equal(first.url, `${baseUrl}/${first.slug}/?ask=${encodeURIComponent('傅里叶变换')}`);
  assert.equal(opened, first.url);
  assert.equal(fs.existsSync(path.join(temp, first.slug, 'topic.json')), true);
  const topic = JSON.parse(fs.readFileSync(path.join(temp, first.slug, 'topic.json'), 'utf8'));
  assert.equal(topic.slug, first.slug);
  assert.equal(topic.title, first.title);

  const second = await launcher.start('Rust 所有权');
  assert.equal(second.ok, true);
  assert.equal(second.serverStarted, false, 'second topic should reuse the running server');
  assert.notEqual(second.slug, first.slug);
  assert.equal(opened, second.url);
  assert.equal(fs.existsSync(path.join(temp, second.slug, 'topic.json')), true);

  const noBrowser = createVibeLearning({
    env,
    openBrowser: async () => { throw new Error('no browser registered'); },
    startTimeoutMs: 5000,
  });
  const third = await noBrowser.start('量子计算入门');
  assert.equal(third.ok, true);
  assert.equal(third.serverStarted, false);
  assert.equal(third.browserOpened, false);
  assert.match(third.browserError, /no browser registered/);
  assert.equal(fs.existsSync(path.join(temp, third.slug, 'topic.json')), true);

  const conversation = buildConversation([
    { role: 'user', text: '我想学分组交换，刚才那些题也一起整理。' },
    { role: 'assistant', text: '分组交换把报文拆成小分组，逐跳存储转发。' },
  ], { sessionId: 'session-selftest' });
  const fourth = await launcher.start('把刚才讲的整理到这个学习页', { conversation });
  assert.equal(fourth.ok, true);
  assert.equal(fourth.conversationImported, true);
  assert.equal(fourth.conversationMessages, 2);
  assert.equal(fourth.conversationChars, conversation.chars);
  assert.equal(fourth.conversationTruncated, false);
  assert.match(fourth.message, /已带入当前 DSH 对话中 2 条可见消息/);
  const fourthTopicFile = path.join(temp, fourth.slug, 'topic.json');
  const fourthTopic = JSON.parse(fs.readFileSync(fourthTopicFile, 'utf8'));
  assert.equal(fourthTopic.importedConversation.text, conversation.text);
  assert.equal(fourthTopic.importedConversation.sessionId, 'session-selftest');
  assert.equal(fourthTopic.importedConversation.source, 'dsh');
  const contextResponse = await fetch(`${baseUrl}/${first.slug}/api/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ context: conversation }),
  });
  assert.equal(contextResponse.status, 200);
  const attached = JSON.parse(fs.readFileSync(path.join(temp, first.slug, 'topic.json'), 'utf8'));
  assert.equal(attached.importedConversation.text, conversation.text);
  const badContext = await fetch(`${baseUrl}/${first.slug}/api/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ context: { text: '' } }),
  });
  assert.equal(badContext.status, 400);
  const revision = await (await fetch(`${baseUrl}/${first.slug}/api/rev`)).json();
  assert.equal(revision.fileTools, false, 'DSH 直连没有文件工具，页面不能把模型生成的 saved 指路牌当成真实文件');
  const template = fs.readFileSync(path.join(import.meta.dirname, '..', 'template.html'), 'utf8');
  assert.equal(revision.agent, 'dsh');
  assert.match(template, /S\.agent === 'dsh' \? '【本次回答通道】DSH 直连/);
  assert.match(template, /S\.fileTools \? '' : '【本次回答通道】在当前页面内完整讲解/);
  assert.match(template, /不能输出 saved 块，不能说已经保存/);
  const answerSpec = fs.readFileSync(path.join(import.meta.dirname, '..', 'answer-spec.md'), 'utf8');
  assert.match(answerSpec, /没有文件写入工具时.*不要输出 saved 块/);

  await assert.rejects(
    () => noBrowser.start(' '.repeat(10)),
    (error) => error.code === 'INVALID_QUERY',
  );
});

test('occupied non-Vibe port produces a clear error without starting anything', async (t) => {
  const blocker = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('not Vibe Learning');
  });
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const launcher = createVibeLearning({
    env: { ...process.env, VIBE_LEARNING_PORT: String(port) },
    spawnImpl: () => { throw new Error('must not spawn on an occupied non-Vibe port'); },
    openBrowser: async () => {},
  });
  await assert.rejects(
    () => launcher.start('会被端口占用的主题'),
    (error) => error.code === 'PORT_IN_USE' && /其他程序/.test(error.message),
  );
});

test('Cordis apply registers a callable native tool, runtime skill, prompt and bridge', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-learning-plugin-selftest-'));
  const previous = process.env.VIBE_LEARNING_DSH_BRIDGE;
  process.env.VIBE_LEARNING_DSH_BRIDGE = path.join(temp, 'bridge.json');
  t.after(() => {
    if (previous === undefined) delete process.env.VIBE_LEARNING_DSH_BRIDGE;
    else process.env.VIBE_LEARNING_DSH_BRIDGE = previous;
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const mod = await import('./index.js?selftest=' + Date.now());
  const tools = [];
  const skills = [];
  const sections = [];
  const routes = [];
  const disposers = [];
  const effects = [];
  const ctx = {
    effect(fn, label) { effects.push(label); disposers.push(fn()); },
    tools: { register(definition) { tools.push(definition); return () => {}; } },
    skills: { register(definition) { skills.push(definition); return () => {}; } },
    systemPrompt: {
      getSectionOrder(name) { return name === 'TOOL_SUBAGENT' ? 100 : undefined; },
      section(definition) { sections.push(definition); return () => {}; },
    },
    get() {
      return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-v4-pro', reasoningEffort: 'high' }) };
    },
    webServer: {
      getOrigin() { return 'http://127.0.0.1:12345'; },
      register(route) { routes.push(route); return () => {}; },
    },
  };
  mod.apply(ctx, {});
  assert.equal(tools.length, 1);
  const tool = tools[0];
  assert.equal(tool.name, TOOL_NAME);
  assert.equal(tool.name, 'vibe_learning_start');
  assert.equal(tool.parameters.required[0], 'query');
  assert.equal(tool.output.schema.properties.ok.type, 'boolean');
  assert.equal(tool.timeoutMs, 30000);
  assert.equal(typeof tool.execute, 'function');
  await assert.rejects(() => tool.execute({ query: '' }, {}), (error) => error.code === 'INVALID_QUERY');
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, SKILL_NAME);
  assert.equal(skills[0].invocation.modelInvocable, true);
  assert.equal(skills[0].invocation.userInvocable, true);
  assert.equal(skills[0].content, fs.readFileSync(path.join(import.meta.dirname, 'skills', 'vibe-learning.md'), 'utf8'));
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, 'vibe-learning');
  assert.equal(sections[0].order, 102);
  assert.match(sections[0].text, /vibe_learning_start/);
  assert.equal(sections[0].interpolate, false);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, '/vibe-learning/dsh/stream');
  const bridge = JSON.parse(fs.readFileSync(path.join(temp, 'bridge.json'), 'utf8'));
  assert.equal(bridge.url, 'http://127.0.0.1:12345/vibe-learning/dsh/stream');
  assert.equal(bridge.provider, 'deepseek-account');
  assert.equal(bridge.model, 'deepseek-flash');
  assert.equal(bridge.reasoningEffort, 'low');
  assert.match(bridge.token, /^[a-f0-9]{64}$/);
  assert.equal(typeof routes[0].handler, 'function');
  assert.equal(disposers.every((dispose) => typeof dispose === 'function'), true);
});
