import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mode = process.argv[2];
if (!['dsh', 'codex', 'claude', 'both'].includes(mode)) {
  console.error('node configure.mjs codex | dsh | claude | both');
  process.exit(1);
}
const root = process.env.VIBE_LEARNING_HOME || process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
fs.mkdirSync(root, {recursive: true});
fs.writeFileSync(path.join(root, 'agents.json'), JSON.stringify({mode}) + '\n');
console.log('已设置为 ' + mode + '。执行 node serve.mjs 后重新加载页面。');
