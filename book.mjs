// 教材只在备课时编译。复用课程笔记和原有的划词定位，不覆盖已读版本。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { SLUG } from './render.mjs';

const check = (value, message) => { if (!value) throw new Error(message); };
const digest = s => createHash('sha256').update(s).digest('hex').slice(0, 16);

function blocksFor(md) {
  const blocks = [];
  let math = false, lines = [];
  function flush() {
    const text = lines.join('\n').trim();
    if (math) check(text, '公式不能为空');
    if (text) blocks.push(math ? { t: 'view', kind: 'formula', title: '公式', tex: text } : { t: 'text', md: text });
    lines = [];
  }
  for (const line of md.split('\n')) {
    if (line.trim() === '$$') { flush(); math = !math; }
    else lines.push(line);
  }
  check(!math, '公式未闭合');
  flush();
  return blocks;
}

export function compileBook(source) {
  const ids = new Set(), points = [], notes = [];
  let book, chapter, section, point, fence;
  const finish = () => {
    if (!point) return;
    const md = point.lines.join('\n').trim();
    check(md, '缺少讲义：' + point.title);
    const id = 'lesson-' + point.key + '-' + digest(point.title + '\n' + md);
    const blocks = blocksFor(md);
    points.push({ id, key: point.key, title: point.title, chapter: chapter.title, chapterId: chapter.key,
      section: section.title, sectionId: section.key, goal: section.lines.join(' ').trim() });
    notes.push({ id, q: point.title, lesson: { part: 'learn', key: point.key }, blocks });
    point = null;
  };
  let current;
  for (const [i, line] of source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').entries()) {
    const mark = line.match(/^(\x60{3,}|~{3,})/);
    if (mark) {
      if (!fence) fence = mark[1];
      else if (line.trim() === fence) fence = '';
    }
    const h = !fence && line.match(/^(#{1,4})\s+(.+)$/);
    if (!h) {
      if (!line.trim() && !current) continue;
      check(current, '第 ' + (i + 1) + ' 行应先写书名');
      current.lines.push(line);
      continue;
    }
    finish();
    const m = h[2].trim().match(/^(.+?)\s+\{#([a-z0-9][a-z0-9-]{0,39})\}$/);
    check(m, '第 ' + (i + 1) + ' 行标题需要稳定编号，例如 {#inverse}');
    const [, title, key] = m;
    check(!ids.has(key), '重复编号：' + key);
    ids.add(key);
    current = { title, key, lines: [], children: 0 };
    const depth = h[1].length;
    if (depth <= 3 && section) check(section.children, '空节：' + section.title);
    if (depth <= 2 && chapter) check(chapter.children, '空章：' + chapter.title);
    if (depth === 1) {
      check(!book && SLUG.test(key) && !['api','con','nul','aux','prn'].includes(key) && !/^(com|lpt)\d$/.test(key), '书名重复或编号不可用');
      book = current;
    } else if (depth === 2) {
      check(book, '缺少书名');
      chapter = current;
      section = null;
    } else if (depth === 3) {
      check(chapter, '节之前缺少章');
      chapter.children++;
      section = current;
    } else {
      check(section, '知识点之前缺少节');
      section.children++;
      point = current;
    }
  }
  check(!fence, '代码块未闭合');
  finish();
  check(chapter?.children && section?.children && points.length, '缺少章、节或知识点');
  return { slug: book.key, title: book.title, scope: book.lines.join(' ').trim(), points, notes };
}

export function publishBook(course, root) {
  const { slug, title, scope, points, notes } = course;
  const dir = path.join(root, slug);
  const meta = path.join(dir, 'topic.json');
  const prev = fs.existsSync(meta) ? JSON.parse(fs.readFileSync(meta, 'utf8')) : null;
  check(!fs.existsSync(dir) || (prev?.book?.version === 1 && prev.slug === slug), '目标已存在且不是同一本教材，换一个书名编号');
  const active = new Set(points.map(p => p.id));
  const archive = [...(prev?.book?.archive || []), ...(prev?.book?.points || [])].filter(p => !active.has(p.id));
  const at = new Date().toISOString();
  const qa = path.join(dir, 'data', 'qa');
  fs.mkdirSync(qa, { recursive: true });
  for (const note of notes) {
    const file = path.join(qa, note.id + '.json');
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      check(saved.id === note.id && saved.lesson?.key === note.lesson.key && saved.q === note.q &&
        JSON.stringify(saved.blocks) === JSON.stringify(note.blocks), '已有讲义内容冲突：' + note.id);
      continue; // 已有标记也随原文保留
    }
    fs.writeFileSync(file, JSON.stringify({ ...note, at }, null, 2) + '\n', { flag: 'wx' });
  }
  const topic = { schema: 2, learner: '按教材逐步学习的大学生', createdAt: at, ...prev, title, slug,
    scope, brief: '根据当前知识点讲解，解释所需的前置概念。', book: { version: 1, points, archive } };
  const temp = meta + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(topic, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(temp, meta);
  return dir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , action, file] = process.argv;
    check(['check','publish'].includes(action) && file, '用法：node book.mjs check|publish 课程.md');
    const course = compileBook(fs.readFileSync(file, 'utf8'));
    const count = k => new Set(course.points.map(p => p[k])).size;
    console.log(course.title, count('chapterId'), '章', count('sectionId'), '节', course.points.length, '个知识点');
    if (action === 'publish') console.log(publishBook(course, process.env.VIBE_LEARNING_HOME ||
      process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning')));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
