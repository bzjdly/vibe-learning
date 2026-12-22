// 用 Google Chrome 跑真实的本机页面。只模拟模型响应，不发送学习数据。
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import { compileBook, publishBook } from '../book.mjs';
import { HERE } from '../render.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'vl-reader-'));
const source = readFileSync(path.join(HERE, 'examples/linear-algebra.md'), 'utf8');
publishBook(compileBook(source), root);
mkdirSync(path.join(root, 'old'));
writeFileSync(path.join(root, 'old', 'topic.json'), JSON.stringify({
  title: 'OLD-TITLE', slug: 'old', brief: 'OLD-BRIEF', scope: 'OLD-SCOPE',
  importedConversation: {text: 'OLD-IMPORTED'},
}));
const portFinder = net.createServer().listen(0, '127.0.0.1');
await once(portFinder, 'listening');
const port = portFinder.address().port;
await new Promise(resolve => portFinder.close(resolve));
const base = 'http://127.0.0.1:' + port;
const start = mode => spawn(process.execPath, ['serve.mjs', 'run'], {
  cwd: HERE, windowsHide: true,
  env: { ...process.env, VIBE_LEARNING_HOME: root, VIBE_LEARNING_AGENT: mode,
    VIBE_LEARNING_DSH_BRIDGE: path.join(root, 'missing.json'), VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_CODEX_BIN: path.join(root, 'missing.exe') },
});
let svc = start('both');
let browser;
try {
  await once(svc.stdout, 'data', { signal: AbortSignal.timeout(6000) });
  browser = await chromium.launch({
    executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const logs = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.route('**/api/ask', async route => {
    const { agent, turns } = route.request().postDataJSON();
    logs.push({ prompt: turns[0].content, agent });
    const text = JSON.stringify({ t: 'text', md: '可选片段 · ' + agent + '-answer-' + logs.length + '。\\(x^2\\)' });
    await route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ done: true, text }) + '\n' });
  });
  const $ = css => page.locator(css);
  const select = agent => $('#answer-agent').selectOption(agent);
  async function send(input, question) {
    await input.fill(question);
    await Promise.all([page.waitForResponse(r => r.url().includes('/api/doc?') && r.request().method() === 'PUT'), input.press('Enter')]);
  }
  async function note(css, phrase, question) {
    await $(css).first().evaluate((el, phrase) => {
      const iter = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n; (n = iter.nextNode()); ) {
        const i = n.data.indexOf(phrase);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + phrase.length);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return;
      }
      throw new Error('找不到选段 ' + phrase);
    }, phrase);
    await $('[data-sb="note"]').click();
    await send($('.card.on .card-input'), question);
  }
  await page.goto(base);
  await $('.book-card').click();
  await $('.qa.lesson').waitFor();
  assert.equal(logs.length, 0);
  await $('#book-open').click();
  assert.equal(await $('#modal-body .book-index a').count(), 6);
  await $('#modal-body a').filter({ hasText: '逆矩阵的定义' }).click();
  await $('.qa.lesson').waitFor();
  await $('[data-extra=example]').click();
  await $('.qa:not(.lesson) .katex').first().waitFor();
  assert.match(logs[0].prompt, /同阶方阵/);
  assert.match(logs[0].prompt, /A\^\{-1\}/);
  await note('.qa.lesson .a', '单位矩阵', 'FIRST-QUESTION');
  await $('.card .ca').click();
  await $('.thread-head').waitFor();
  await select('codex');
  await note('#main .qa .a', '可选片段', 'SECOND-QUESTION');
  assert.equal(logs.at(-1).agent, 'codex');
  assert.match(logs.at(-1).prompt, /可选片段/);
  assert.doesNotMatch(logs.at(-1).prompt, /FIRST-QUESTION|dsh-answer/);
  await $('.card .ca').click();
  await send($('#ask-input'), 'FOLLOW-UP');
  assert.match(logs.at(-1).prompt, /SECOND-QUESTION/);
  assert.doesNotMatch(logs.at(-1).prompt, /FIRST-QUESTION|dsh-answer/);
  await select('dsh');
  await send($('#ask-input'), 'THIRD-QUESTION');
  assert.doesNotMatch(logs.at(-1).prompt, /FIRST-QUESTION|SECOND-QUESTION|FOLLOW-UP|codex-answer|dsh-answer/);
  await page.goto(base);
  await $('.book-card').click();
  await $('.card .ca').waitFor();
  assert.match(await $('.qa.lesson').innerText(), /同阶方阵/);
  await $('.book-tools a').last().click();
  assert.match(await $('.qa.lesson').innerText(), /丢失信息/);
  assert.equal(await $('.card').count(), 0);
  await $('.book-tools a').last().click();
  assert.match(await $('.qa.lesson').innerText(), /还原 x/);
  await page.goto(base + '/old/');
  await send($('#ask-input'), 'OLD-QUESTION');
  assert.match(logs.at(-1).prompt, /OLD-IMPORTED/);
  await select('codex');
  await send($('#ask-input'), 'NEW-QUESTION');
  assert.doesNotMatch(logs.at(-1).prompt, /OLD-|dsh-answer/);
  await page.reload();
  await send($('#ask-input'), 'NEW-FOLLOW-UP');
  assert.match(logs.at(-1).prompt, /NEW-QUESTION/);
  assert.doesNotMatch(logs.at(-1).prompt, /OLD-|dsh-answer/);
  await page.unroute('**/api/ask');
  await $('#ask-input').fill('RETRY-ME');
  await $('#ask-input').press('Enter');
  await $('#toast').filter({ hasText: '暂时不可用' }).waitFor();
  assert.equal(await $('#ask-input').inputValue(), 'RETRY-ME');
  assert.deepEqual(errors, []);
  for (const mode of ['codex', 'dsh', 'claude']) {
    await page.goto('about:blank');
    const exited = once(svc, 'exit');
    svc.kill();
    await exited;
    svc = start(mode);
    await once(svc.stdout, 'data', {signal: AbortSignal.timeout(6000)});
    for (const [url, selector] of [['/', '#new-agent'], ['/old/', '#answer-agent']]) {
      await page.goto(base + url);
      await page.waitForFunction(([id, value]) => {
        const picker = document.querySelector(id);
        return picker?.hidden && picker.options.length === 1 && picker.value === value;
      }, [selector, mode]);
      assert.ok(await page.locator(selector).isHidden());
    }
    for (const url of ['/api/new', '/old/api/ask']) {
      const response = await fetch(base + url, {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'test', turns: [{content:'test'}], agent: mode === 'codex' ? 'dsh' : 'codex' }),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'agent');
    }
  }
  assert.deepEqual(errors, []);
  console.log('通过：单工具菜单隐藏及服务端限制');
  console.log('通过：大纲、按需讲解、行内公式、划词追问、跨节续读、切换隔离、失败重试。');
} finally {
  await browser?.close();
  if (svc.exitCode == null) {
    const done = once(svc, 'exit');
    svc.kill();
    await done;
  }
  rmSync(root, { recursive: true, force: true });
}
