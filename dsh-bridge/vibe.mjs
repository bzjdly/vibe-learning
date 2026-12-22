import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractConversation } from './conversation.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_APP_DIR = path.resolve(HERE, '..');
export const TOOL_NAME = 'vibe_learning_start';
export const SKILL_NAME = 'vibe-learning';
const MAX_QUERY_LENGTH = 4000;
const DEFAULT_START_TIMEOUT_MS = 8000;
const DEFAULT_POST_TIMEOUT_MS = 15000;
const PROBE_TIMEOUT_MS = 700;

export class VibeLearningError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'VibeLearningError';
    this.code = code;
    this.details = details;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function abortError() {
  return new VibeLearningError('ABORTED', '已取消打开 Vibe Learning。');
}

function requestSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function normalizeQuery(value) {
  if (typeof value !== 'string') {
    throw new VibeLearningError('INVALID_QUERY', '请告诉我你想学什么新知识。');
  }
  const query = value.trim();
  if (!query || query.length > MAX_QUERY_LENGTH) {
    throw new VibeLearningError(
      'INVALID_QUERY',
      `请用 1–${MAX_QUERY_LENGTH} 个字符写出你想学的新知识。`,
    );
  }
  return query;
}

export function resolveBaseUrl(baseUrl, env = process.env) {
  const port = Number(env.VIBE_LEARNING_PORT || env.VISUAL_LEARNING_PORT) || 4178;
  const raw = String(baseUrl || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new VibeLearningError('INVALID_URL', `Vibe Learning 的本机地址无效：${raw}`);
  }
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new VibeLearningError('INVALID_URL', 'Vibe Learning 只能连接本机的 HTTP 地址。');
  }
  return raw;
}

function messageOf(error) {
  return String(error?.message || error || '未知错误');
}

async function probe(baseUrl, { fetchImpl = fetch, signal } = {}) {
  try {
    const response = await fetchImpl(baseUrl + '/__vl', {
      headers: { Accept: 'application/json' },
      signal: requestSignal(signal, PROBE_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { state: 'foreign', status: response.status };
    }
    let body;
    try {
      body = await response.json();
    } catch {
      return { state: 'foreign', status: response.status };
    }
    if (body?.app === 'vibe-learning') return { state: 'running', status: body };
    if (body?.app === 'visual-learning') return { state: 'running', status: body, legacy: true };
    return { state: 'foreign', status: response.status };
  } catch (error) {
    if (signal?.aborted) throw abortError();
    return { state: 'down', reason: messageOf(error) };
  }
}

function spawnServer({ appDir, env = process.env, spawnImpl = spawn }) {
  const servePath = path.join(appDir, 'serve.mjs');
  if (!fs.existsSync(servePath)) {
    throw new VibeLearningError('APP_MISSING', `找不到 Vibe Learning 的启动文件：${servePath}`);
  }
  const child = spawnImpl(process.execPath, [servePath, 'run'], {
    cwd: appDir,
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  let spawnFailure;
  child.once('error', (error) => { spawnFailure = error; });
  child.unref?.();
  return { getSpawnFailure: () => spawnFailure };
}

function openInBrowser(url, { platform = process.platform, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let command;
    let args;
    if (platform === 'win32') {
      command = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
      args = [url];
    } else if (platform === 'darwin') {
      command = 'open';
      args = [url];
    } else {
      command = 'xdg-open';
      args = [url];
    }
    let child;
    try {
      child = spawnImpl(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref?.();
      resolve();
    });
  });
}

/**
 * Creates a launcher that is independent of Cordis so it can be exercised
 * against an isolated Vibe Learning instance in tests.
 */
export function createVibeLearning(options = {}) {
  const appDir = options.appDir || DEFAULT_APP_DIR;
  const env = options.env || process.env;
  const baseUrl = resolveBaseUrl(options.baseUrl, env);
  const fetchImpl = options.fetchImpl || fetch;
  const spawnImpl = options.spawnImpl || spawn;
  const openBrowser = options.openBrowser || ((url) => openInBrowser(url));
  const startTimeoutMs = options.startTimeoutMs || DEFAULT_START_TIMEOUT_MS;
  const postTimeoutMs = options.postTimeoutMs || DEFAULT_POST_TIMEOUT_MS;
  let starting = null;

  async function ensureServer(signal) {
    const current = await probe(baseUrl, { fetchImpl, signal });
    if (current.state === 'running') return { serverStarted: false };
    if (current.state === 'foreign') {
      throw new VibeLearningError(
        'PORT_IN_USE',
        `本机地址 ${baseUrl} 被其他程序占用了，无法启动 Vibe Learning。请关闭占用它的程序后重试。`,
      );
    }

    if (!starting) {
      starting = (async () => {
        const child = spawnServer({ appDir, env, spawnImpl });
        const deadline = Date.now() + startTimeoutMs;
        let last = current;
        while (Date.now() < deadline) {
          if (signal?.aborted) throw abortError();
          const failure = child.getSpawnFailure();
          if (failure) {
            throw new VibeLearningError('START_FAILED', `Vibe Learning 服务启动失败：${messageOf(failure)}`);
          }
          await delay(150);
          last = await probe(baseUrl, { fetchImpl });
          if (last.state === 'running') return last.status;
          if (last.state === 'foreign') {
            throw new VibeLearningError(
              'PORT_IN_USE',
              `本机地址 ${baseUrl} 被其他程序占用了，无法启动 Vibe Learning。`,
            );
          }
        }
        const dataRoot = env.VIBE_LEARNING_HOME || env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
        throw new VibeLearningError(
          'START_TIMEOUT',
          `Vibe Learning 服务没有及时启动。请查看日志：${path.join(dataRoot, 'server.log')}`,
          { last: last.reason },
        );
      })().finally(() => { starting = null; });
    }
    await starting;
    return { serverStarted: true };
  }

  async function start(rawQuery, { signal, conversation } = {}) {
    const query = normalizeQuery(rawQuery);
    if (signal?.aborted) throw abortError();
    const context = conversation && typeof conversation.text === 'string' && conversation.text.trim()
      ? conversation
      : null;

    const { serverStarted } = await ensureServer(signal);
    let response;
    try {
      response = await fetchImpl(baseUrl + '/api/new', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Accept: 'application/json',
        },
        body: JSON.stringify({ q: query, ...(context ? { context } : {}) }),
        signal: requestSignal(signal, postTimeoutMs),
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw new VibeLearningError(
        'CREATE_FAILED',
        `没能在 Vibe Learning 创建学习主题：${messageOf(error)}`,
      );
    }
    let result;
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (!response.ok) {
      const detail = result?.error ? `（${String(result.error).slice(0, 160)}）` : '';
      throw new VibeLearningError(
        'CREATE_FAILED',
        `Vibe Learning 没能创建学习主题：HTTP ${response.status}${detail}`,
      );
    }
    const slug = typeof result?.slug === 'string' ? result.slug : '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(slug)) {
      throw new VibeLearningError('CREATE_FAILED', 'Vibe Learning 没有返回有效的学习主题编号。');
    }

    const url = `${baseUrl}/${slug}/?ask=${encodeURIComponent(query)}`;
    const title = query.length > 24 ? query.slice(0, 24) + '…' : query;
    let browserOpened = true;
    let browserError = '';
    try {
      await openBrowser(url);
    } catch (error) {
      browserOpened = false;
      browserError = messageOf(error).slice(0, 300);
    }
    const openedMessage = browserOpened
      ? '已创建学习主题，并在默认浏览器打开了 Vibe Learning 学习页。'
      : '学习主题已创建，但没能自动打开浏览器；请手动打开返回的链接。';
    const importedMessage = context
      ? `已带入当前 DSH 对话中 ${Number(context.includedMessageCount) || 0} 条可见消息作为学习背景${context.truncated ? '（对话较长，较早的内容有省略）' : ''}。`
      : '';
    return {
      ok: true,
      title,
      slug,
      url,
      query,
      serverStarted,
      browserOpened,
      ...(browserError ? { browserError } : {}),
      ...(context ? {
        conversationImported: true,
        conversationMessages: Number(context.includedMessageCount) || 0,
        conversationChars: Number(context.chars) || 0,
        conversationTruncated: !!context.truncated,
      } : {}),
      message: openedMessage + importedMessage,
    };
  }

  return { start, baseUrl, appDir };
}

const TOOL_OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      title: { type: 'string' },
      slug: { type: 'string' },
      url: { type: 'string' },
      query: { type: 'string' },
      serverStarted: { type: 'boolean' },
      browserOpened: { type: 'boolean' },
      browserError: { type: 'string' },
      conversationImported: { type: 'boolean' },
      conversationMessages: { type: 'number' },
      conversationChars: { type: 'number' },
      conversationTruncated: { type: 'boolean' },
      message: { type: 'string' },
    },
    required: ['ok', 'title', 'slug', 'url', 'query', 'browserOpened', 'message'],
    additionalProperties: false,
  },
  render(_args, value) {
    const lines = [String(value?.message || '')];
    if (value?.url) lines.push(`学习页：${value.url}`);
    return [{ type: 'text', text: lines.filter(Boolean).join('\n') }];
  },
};

export function createVibeLearningTool(_ctx, config = {}) {
  const launcher = createVibeLearning({
    appDir: config.appDir || DEFAULT_APP_DIR,
    baseUrl: config.baseUrl,
    env: process.env,
  });
  return {
    name: TOOL_NAME,
    description: [
      '为学习者在 Vibe Learning 创建一个可视化、可互动的学习主题，启动本机学习服务，并在默认浏览器打开学习页自动开始讲解。',
      '当用户明确表示想系统学习、入门或弄懂一个新知识，尤其是说「我想学…」「教我…」「帮我学…」「用 Vibe Learning 学…」时调用。',
      'query 填用户想学的主题，保留原意；如果用户用「这个」「刚才说的」指代，就结合当前对话补全主题。',
      '工具会自动附带当前会话中用户与助手的可见文字，作为开题和页面回答的背景；不需要在 query 里贴对话全文，也不要承诺会带入图片原件或别的会话。',
      '普通知识问答、只要求解释一个具体问题或继续当前任务时，不要调用；已有学习页里继续追问也不要重复创建。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '学习者想学的新知识或主题，保留其本意，不要扩写成课程大纲。',
          minLength: 1,
          maxLength: MAX_QUERY_LENGTH,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: TOOL_OUTPUT,
    timeoutMs: 30000,
    isConcurrencySafe: false,
    execute(args, exec) {
      const conversation = extractConversation(exec?.agent?.session);
      return launcher.start(args?.query, { signal: exec?.signal, conversation });
    },
  };
}

export const VIBE_SKILL_CONTENT = `# Vibe Learning：从对话开始学习

当用户明确想系统学习一个新知识或新主题时，用 Vibe Learning 为他开一个互动学习主题。

## 怎么做

1. 调用 \`${TOOL_NAME}\`，\`query\` 写用户想学的主题，保留他的原意。用户说「学这个」「添加到这个里面」时，从当前对话里补全具体主题；不要自己扩写成大纲，也不要替用户答完。工具会自动把当前 DSH 会话的可见文字带给 Vibe Learning，不需要把对话全文贴进 \`query\`。
2. 成功后用一两句中文告诉他已创建并在浏览器打开学习页，附上工具返回的链接；如果返回了 \`conversationImported: true\`，说明已带入对话上下文，可以学习其中讲过的内容。接下来在网页里边看边问、画图、复述；不要假装已经在对话里完成了学习，也不要承诺会带入截图原件或别的会话。
3. 如果 \`browserOpened\` 是 \`false\`，仍把工具返回的链接给用户，让他手动打开。工具报错时直说原因，不要编造链接。

## 什么时候不要用

- 用户只是问一个普通问题、要一个解释或一段代码时，直接回答。
- 用户已经在学习页里学习并继续追问时，不要重复创建主题。只有开始学一个新主题才调用。
- 工具会启动本机 Vibe Learning 服务；提问时使用 DSH 里已登录的 DeepSeek。
`;

export const VIBE_PROMPT_SECTION = `## Vibe Learning

当用户在对话里明确想系统学习、入门或弄懂一个新知识（例如「我想学 X」「教我 X」「用 Vibe Learning 学 X」），调用 \`${TOOL_NAME}\` 为他创建 Vibe Learning 学习主题并打开学习页；如果他说「学这个」「添加到这个里面」就结合对话补全主题。工具会自动把当前会话中可见的对话文字导入学习项目，不需要贴全文，也不要声称能带入别的会话或图片原件。成功后用一两句中文说明并附上链接。普通知识问答或只要求解释一个具体问题不要调用，已有学习页里的追问也不要重复创建。若插件未提供该工具，按普通对话回答。`;
