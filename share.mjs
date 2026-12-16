// Share links, server side: keeps the Worker's address and token (~/.pena/share.json, never sent to the page) and the
// links still alive, so they can be unpublished.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE = path.join(os.homedir(), '.pena', 'share.json');
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
const write = (v) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(`${FILE}.tmp`, FILE); };
const alive = (links) => (links ?? []).filter((l) => l.expires > Date.now());

export function status() {
  const { url = '', token, links } = read();
  return { url, configured: Boolean(url && token), links: alive(links) };
}

export function configure({ url, token }) {
  const u = URL.parse(String(url ?? '').trim());
  // the token goes in a header: plain http only to this machine (wrangler dev)
  if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))) throw new Error('Use o endereço https:// do Worker');
  if (!String(token ?? '').trim()) throw new Error('Informe o token');
  write({ ...read(), url: u.origin, token: String(token).trim() });
  return status();
}

async function call(method, route, body) {
  const { url, token } = read();
  if (!url || !token) throw new Error('Compartilhamento não configurado');
  const res = await fetch(url + route, { method, body, headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120000) });
  if (res.status === 401) throw new Error('O Worker recusou o token');
  if (!res.ok) throw new Error(`O Worker respondeu ${res.status}`);
  return res.json();
}

export async function publish(html, name) {
  const { id, url, expires } = await call('PUT', '/', html);
  const all = read(), link = { id, url, expires, name: String(name ?? '') };
  write({ ...all, links: [link, ...alive(all.links)] });
  return link;
}

export async function unpublish(id) {
  if (!/^[a-f0-9]{32}$/.test(id ?? '')) throw new Error('Link desconhecido');
  await call('DELETE', `/s/${id}`);
  const all = read();
  write({ ...all, links: alive(all.links).filter((l) => l.id !== id) });
  return status();
}
