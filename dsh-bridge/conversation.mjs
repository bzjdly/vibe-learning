// Turn the user-visible part of a DSH session into material for Vibe Learning.
// This module is deliberately pure: the caller supplies the live Session.

export const MAX_CONVERSATION_CHARS = 32000;

const TRUNCATED_NOTE = '[更早的对话已因篇幅省略或截断]';
const ROLE_LABEL = { user: '用户', assistant: '助手' };

function blocksToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

// DSH also renders a short "⏵ doing something" line at the start of many
// assistant messages. It is UI progress, not part of the final answer.
function withoutProgress(text) {
  let result = text;
  while (/^\s*⏵[^\r\n]*(?:\r?\n|$)/u.test(result)) {
    result = result.replace(/^\s*⏵[^\r\n]*(?:\r?\n|$)/u, '');
  }
  return result.trim();
}

export function conversationMessages(events) {
  if (!Array.isArray(events)) return [];
  const messages = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (event.surfaceOp != null && event.surfaceOp !== 'append') continue;
    if (event.type === 'user/message') {
      // Only real user turns. Skill catalogs, time reminders, instructions and
      // referenced-session snapshots also use user/message but are not dialogue.
      if (event.data?.source?.kind !== 'user') continue;
      const text = blocksToText(event.data?.content).trim();
      if (text) messages.push({ role: 'user', text });
      continue;
    }
    if (event.type === 'assistant/message') {
      const message = event.data?.message;
      if (!message || (message.source?.kind && message.source.kind !== 'model')) continue;
      // Reasoning and tool-call blocks are intentionally never imported.
      const text = withoutProgress(blocksToText(message.content));
      if (text) messages.push({ role: 'assistant', text });
    }
  }
  return messages;
}

export function buildConversation(messages, options = {}) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const maxChars = Math.max(400, Number(options.maxChars) || MAX_CONVERSATION_CHARS);
  // Reserve room for the omission note and the trailing "…" marker.
  const budget = maxChars - TRUNCATED_NOTE.length - 4;
  let remaining = budget;
  const selected = [];
  let omitted = 0;
  let truncated = false;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const label = ROLE_LABEL[message?.role];
    const body = typeof message?.text === 'string' ? message.text.trim() : '';
    if (!label || !body) continue;
    const block = `### ${label}\n${body}`;
    const separator = selected.length ? 2 : 0;
    if (block.length + separator <= remaining) {
      selected.unshift(block);
      remaining -= block.length + separator;
      continue;
    }
    if (!selected.length) {
      // Keep the beginning of the most recent message if it alone is too long.
      const partial = block.slice(0, Math.max(1, remaining)).trimEnd() + '\n…';
      selected.unshift(partial);
      truncated = true;
      omitted = index;
    } else {
      truncated = true;
      omitted = index + 1;
    }
    break;
  }

  if (!selected.length) return null;
  const text = (truncated ? TRUNCATED_NOTE + '\n\n' : '') + selected.join('\n\n');
  return {
    version: 1,
    source: 'dsh',
    sessionId: typeof options.sessionId === 'string' ? options.sessionId.slice(0, 160) : '',
    importedAt: new Date().toISOString(),
    messageCount: messages.length,
    includedMessageCount: selected.length,
    truncated,
    chars: text.length,
    text,
  };
}

export function extractConversation(session, options = {}) {
  if (!session || typeof session.readEvents !== 'function') return null;
  let events;
  try {
    events = session.readEvents();
  } catch {
    return null;
  }
  return buildConversation(conversationMessages(events), {
    ...options,
    sessionId: typeof options.sessionId === 'string'
      ? options.sessionId
      : (typeof session.id === 'string' ? session.id : ''),
  });
}
