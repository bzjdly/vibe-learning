import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { compileBook, publishBook } from '../book.mjs';
import { checkTopic, listTopics } from '../render.mjs';
import { vpnAddress, openRelay } from '../codex-network.mjs';

const source = fs.readFileSync(new URL('../examples/linear-algebra.md', import.meta.url), 'utf8');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('大纲、公式和讲义一一对应', t => {
  const c = compileBook(source);
  const root = temp(t);
  const dir = publishBook(c, root);
  assert.deepEqual(listTopics(root)[0].book, { chapters: 2, sections: 4, count: 6 });
  assert.equal(listTopics(root)[0].count, 0);
  assert.equal(c.notes[0].blocks[1].kind, 'formula');
  assert.deepEqual(checkTopic(dir).errors, []);
  fs.unlinkSync(path.join(dir, 'data', 'qa', c.points[2].id + '.json'));
  assert.match(checkTopic(dir).errors[0], /缺少讲义/);
});
test('拒绝结构不完整、危险路径、重复编号和空讲义', () => {
  for (const s of ['', '# 书 {#../outside}', '# 书 {#book}\n## 章 {#chapter}', source.replace('{#order}', '{#stretch}'),
    source + '\n#### 新知识点 {#blank}', source + '\n$$\nA', source + '\n### 缺少编号']) {
    assert.throws(() => compileBook(s));
  }
});
test('重复发布保留标记，改写后旧讲义和追问仍可定位', t => {
  const root = temp(t);
  const orig = compileBook(source);
  const dir = publishBook(orig, root);
  const pathOf = id => path.join(dir, 'data', 'qa', id + '.json');
  const id = orig.points[0].id;
  const mark = JSON.parse(fs.readFileSync(pathOf(id)));
  mark.marks = [{ text: '方格纸' }];
  const note = { id: 'remark', point: id, anchor: { qa: id, text: '方格纸' } };
  fs.writeFileSync(pathOf(id), JSON.stringify(mark));
  fs.writeFileSync(pathOf('remark'), JSON.stringify(note));
  publishBook(orig, root);
  const next = compileBook(source.replace('方格纸', '网格纸'));
  publishBook(next, root);
  publishBook(next, root);
  const topic = JSON.parse(fs.readFileSync(path.join(dir, 'topic.json')));
  assert.deepEqual(topic.book.archive.map(p => p.id), [id]);
  assert.notEqual(next.points[0].id, id);
  assert.equal(next.points[1].id, orig.points[1].id);
  assert.deepEqual(JSON.parse(fs.readFileSync(pathOf(id))), mark);
  assert.deepEqual(JSON.parse(fs.readFileSync(pathOf('remark'))), note);
});
test('同名普通问答项目不会被替换', t => {
  const root = temp(t);
  const c = compileBook(source);
  const dir = path.join(root, c.slug);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'topic.json'), '{}');
  assert.throws(() => publishBook(c, root), /目标已存在/);
});
test('VPN 接口只在可用且未配置显式代理时选择', () => {
  const interfaces = { 'test-vpn': [{ address: '192.0.2.1', family: 'IPv4', internal: false }] };
  assert.equal(vpnAddress({}, interfaces), '');
  assert.equal(vpnAddress({ VIBE_LEARNING_VPN_INTERFACE: 'test-vpn' }, interfaces), '192.0.2.1');
  assert.equal(vpnAddress({}, {}), '');
  assert.equal(vpnAddress({ HTTPS_PROXY: 'http://localhost:8888' }, interfaces), '');
  assert.equal(vpnAddress({ VIBE_LEARNING_VPN_INTERFACE: '' }, interfaces), '');
});
test('本机临时连接仅允许模型服务，关闭后释放端口', async t => {
  const r = await openRelay('127.0.0.1');
  t.after(() => r.close());
  const request = http.request(r.url, { method: 'CONNECT', path: 'example.org:443' });
  request.end();
  const [res, socket] = await once(request, 'connect');
  socket.destroy();
  assert.equal(res.statusCode, 403);
});
