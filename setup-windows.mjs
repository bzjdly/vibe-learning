import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.VIBE_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
const DESKTOP = process.env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
const SHORTCUT = path.join(DESKTOP, 'Vibe Learning.lnk');
const SERVE = path.join(HERE, 'serve.mjs');

if (process.platform !== 'win32') {
  console.error('这个安装脚本只用于 Windows。');
  process.exit(1);
}
fs.mkdirSync(ROOT, { recursive: true });
fs.mkdirSync(DESKTOP, { recursive: true });

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const shortcutScript = [
  '$shell = New-Object -ComObject WScript.Shell',
  `$link = $shell.CreateShortcut(${quote(SHORTCUT)})`,
  `$link.TargetPath = ${quote(process.execPath)}`,
  `$link.Arguments = ${quote(`"${SERVE}"`)}`,
  `$link.WorkingDirectory = ${quote(HERE)}`,
  `$link.IconLocation = ${quote(`${path.join(HERE, 'assets', 'vl.ico')},0`)}`,
  '$link.WindowStyle = 7',
  `$link.Description = 'Vibe Learning'`,
  '$link.Save()',
].join('; ');

execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', shortcutScript], {
  windowsHide: true,
  stdio: 'ignore',
});

execFileSync(process.execPath, [SERVE], { cwd: HERE, stdio: 'inherit' });

console.log(`
Vibe Learning 已安装

打开方式
  桌面快捷方式：Vibe Learning
  命令行：node serve.mjs

数据目录
  ${ROOT}
`);
