// 仅把本次 CLI 的 HTTPS 流量绑定到指定的本机网卡。TLS 仍在 CLI 与远端之间建立。
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { once } from 'node:events';

export function vpnAddress(env = process.env, interfaces = os.networkInterfaces()) {
  if (env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy) return '';
  const name = env.VIBE_LEARNING_VPN_INTERFACE ?? '';
  return interfaces[name]?.find?.(a => a.family === 'IPv4' && !a.internal)?.address || '';
}

export async function openRelay(localAddress) {
  const sockets = new Set();
  const server = http.createServer((req, res) => res.writeHead(405).end());
  server.on('connection', client => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    client.on('close', () => sockets.delete(client));
    client.setTimeout(180000, () => client.destroy());
  });
  server.on('connect', (req, client, head) => {
    if (!/^(chatgpt\.com|api\.openai\.com|auth\.openai\.com|auth0\.openai\.com):443$/i.test(req.url))
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const upstream = net.connect({host: req.url.split(':')[0], port: 443, family: 4, localAddress});
    const timer = setTimeout(() => upstream.destroy(), 12000);
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => { clearTimeout(timer); client.destroy(); });
    upstream.on('connect', () => {
      clearTimeout(timer);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close() { server.close(); for (const s of sockets) s.destroy(); },
  };
}
