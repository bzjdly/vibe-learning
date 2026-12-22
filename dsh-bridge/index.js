import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  createVibeLearningTool,
  SKILL_NAME,
  TOOL_NAME,
  VIBE_PROMPT_SECTION,
  VIBE_SKILL_CONTENT,
} from './vibe.mjs';

const ROUTE = '/vibe-learning/dsh/stream';
const MAX_BODY = 2 * 1024 * 1024;
const BRIDGE_FILE = process.env.VIBE_LEARNING_DSH_BRIDGE
  || path.join(os.homedir(), '.vibe-learning', 'dsh-bridge.json');
const HERE = path.dirname(fileURLToPath(import.meta.url));

export const name = 'vibe-learning-dsh-bridge';
export const inject = ['llm', 'webServer', 'tools', 'skills', 'systemPrompt'];

function sendJson(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(value));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('Request body is too large');
        error.status = 413;
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const error = new Error('Request body must be JSON');
        error.status = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function hasBearerToken(req, expected) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7).trim(), 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

function writeBridgeFile(value) {
  fs.mkdirSync(path.dirname(BRIDGE_FILE), { recursive: true });
  const temporary = BRIDGE_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, BRIDGE_FILE);
}

function bridgeError(code, message, status) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function upstreamDetails(failure) {
  if (!failure) return { code: 'UPSTREAM_ERROR', message: 'DeepSeek stream ended without a result' };
  return {
    code: String(failure.code || 'UPSTREAM_ERROR'),
    message: String(failure.message || failure.code || 'DeepSeek request failed').slice(0, 1200),
  };
}

export function apply(ctx, config = {}) {
  // 让任意 DSH 会话都能说一句话开始新的 Vibe Learning 主题。
  ctx.effect(
    () => ctx.tools.register(createVibeLearningTool(ctx, config)),
    `vibe-learning-dsh: tool ${TOOL_NAME}`,
  );
  ctx.effect(
    () => ctx.skills.register({
      name: SKILL_NAME,
      description: '想系统学习一个新知识时，用 Vibe Learning 开一个可视化互动学习主题，并自动在浏览器打开学习页。',
      whenToUse: '用户说「我想学 X」「教我 X」「帮我入门 X」「用 Vibe Learning 学 X」，或在对话里明确想学一个新主题时。普通知识问答不触发。',
      content: VIBE_SKILL_CONTENT,
      source: 'custom',
      path: path.join(HERE, 'skills', 'vibe-learning.md'),
      resourceBase: { kind: 'directory', path: path.join(HERE, 'skills') },
      invocation: { modelInvocable: true, userInvocable: true },
    }),
    `vibe-learning-dsh: skill ${SKILL_NAME}`,
  );
  let sectionOrder = 2810;
  try {
    const base = ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT');
    if (Number.isFinite(base)) sectionOrder = base + 2;
  } catch { /* 使用默认顺序 */ }
  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'vibe-learning',
      order: sectionOrder,
      text: VIBE_PROMPT_SECTION,
      interpolate: false,
    }),
    'vibe-learning-dsh: prompt section',
  );

  const token = randomBytes(32).toString('hex');
  // 学习应用有独立默认值，不跟随 DSH 其他会话的选择。Flash 版本由账号目录解析。
  const provider = config.provider || 'deepseek-account';
  const model = config.model || 'deepseek-flash';
  const reasoningEffort = config.reasoningEffort || 'low';

  ctx.effect(() => {
    const origin = ctx.webServer.getOrigin().replace(/\/+$/, '');
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        if (!hasBearerToken(req, token)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (!contentType.startsWith('application/json')) {
          sendJson(res, 415, { error: 'content_type_must_be_json' });
          return;
        }

        let body;
        try {
          body = await readJson(req);
        } catch (error) {
          sendJson(res, error.status || 400, { error: 'invalid_request', message: error.message });
          return;
        }
        if (!body || typeof body.prompt !== 'string' || !body.prompt.trim()) {
          sendJson(res, 400, { error: 'prompt_required' });
          return;
        }
        if (body.system !== undefined && typeof body.system !== 'string') {
          sendJson(res, 400, { error: 'system_must_be_text' });
          return;
        }

        const abort = new AbortController();
        let closed = false;
        res.on('close', () => {
          if (!res.writableEnded && !closed) {
            closed = true;
            abort.abort();
          }
        });
        const send = (event) => {
          if (closed || res.destroyed || res.writableEnded) return;
          res.write(JSON.stringify(event) + '\n');
        };

        res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
          'X-Content-Type-Options': 'nosniff',
        });
        res.flushHeaders?.();

        let text = '';
        let finishing = false;
        let thinking = false;
        try {
          const options = {
            provider,
            model,
            messages: [{ role: 'user', content: [{ type: 'text', text: body.prompt }] }],
            signal: abort.signal,
            reasoningEffort,
          };
          if (body.system) options.system = body.system;

          for await (const chunk of ctx.llm.stream(options)) {
            if (abort.signal.aborted) break;
            if (chunk?.type === 'reasoning-delta' && chunk.text) {
              if (!thinking) {
                thinking = true;
                send({ type: 'status', status: '正在想' });
              }
            } else if (chunk?.type === 'text-delta' && chunk.text) {
              text += chunk.text;
              send({ type: 'delta', text: chunk.text });
            } else if (chunk?.type === 'finish') {
              finishing = true;
              const reason = chunk.reason;
              const kind = reason?.kind;
              if (kind === 'stop' || kind === 'max-tokens') {
                send({ type: 'done', text, model, reasoningEffort });
              } else if (kind === 'aborted') {
                send(abort.signal.aborted
                  ? { type: 'error', code: 'ABORTED', message: 'Request cancelled', text }
                  : { type: 'error', code: 'UPSTREAM_ABORTED', message: 'DeepSeek aborted the request', text });
              } else if (kind === 'error') {
                const details = upstreamDetails(reason?.failure);
                send({ type: 'error', ...details, text });
              } else {
                send({ type: 'error', code: 'UNEXPECTED_FINISH', message: 'DeepSeek finished with: ' + String(kind), text });
              }
              break;
            }
          }
          if (!finishing && !abort.signal.aborted) {
            send({ type: 'error', code: 'STREAM_INCOMPLETE', message: 'DeepSeek stream closed before completion', text });
          }
        } catch (error) {
          if (!abort.signal.aborted) {
            send({ type: 'error', code: String(error?.code || 'BRIDGE_ERROR'), message: String(error?.message || error).slice(0, 1200), text });
          }
        } finally {
          closed = true;
          if (!res.writableEnded && !res.destroyed) res.end();
        }
      },
    });

    writeBridgeFile({
      url: origin + ROUTE,
      token,
      provider,
      model,
      reasoningEffort,
      updatedAt: new Date().toISOString(),
    });
    return unregister;
  });
}
