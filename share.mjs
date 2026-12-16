// Share links, server side: keeps the Worker's address and token (~/.pena/share.json, never sent to the page) and the
// links still alive, so they can be unpublished. Also provisions the Worker automatically via the Cloudflare API.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerSource from './share/worker.js' with { type: 'text' };

const FILE = path.join(os.homedir(), '.pena', 'share.json');
const CF_API = 'https://api.cloudflare.com/client/v4';
const WORKER_NAME = 'pena-share';
const KV_TITLE = 'pena-share-snapshots';
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
const write = (v) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(`${FILE}.tmp`, FILE); };
const alive = (links) => (links ?? []).filter((l) => !l.expires || l.expires > Date.now()); // only links from older Workers expire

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

export async function provision({ apiToken, accountId }, api = CF_API) {
  const token = String(apiToken ?? '').trim();
  if (!token) throw new Error('Cole o token da Cloudflare');

  const cf = async (method, route, body, headers) => {
    const res = await fetch(`${api}${route}`, { method, body, headers: { authorization: `Bearer ${token}`, ...headers }, signal: AbortSignal.timeout(30000) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Token inválido ou sem permissão para Workers e KV'), { status: res.status });
    if (!res.ok || !data.success) throw Object.assign(new Error(data.errors?.[0]?.message || `Cloudflare respondeu ${res.status}`), { status: res.status });
    return data.result;
  };

  const accounts = await cf('GET', '/accounts?per_page=50');
  if (!accounts?.length) throw new Error('Nenhuma conta Cloudflare encontrada para este token');
  if (!accountId && accounts.length > 1) return { needsAccount: true, accounts: accounts.map(({ id, name }) => ({ id, name })) };
  const acc = accountId ? accounts.find((a) => a.id === accountId) : accounts[0];
  if (!acc) throw new Error('Conta Cloudflare não encontrada');

  let subdomain;
  try {
    ({ subdomain } = await cf('GET', `/accounts/${acc.id}/workers/subdomain`));
  } catch (e) {
    if (e.status === 404) throw new Error('Ative seu subdomínio workers.dev uma vez em Workers & Pages na Cloudflare e tente de novo');
    throw e;
  }
  if (!subdomain) throw new Error('Ative seu subdomínio workers.dev uma vez em Workers & Pages na Cloudflare e tente de novo');

  const namespaces = await cf('GET', `/accounts/${acc.id}/storage/kv/namespaces?per_page=100`);
  const existing = (namespaces ?? []).find((ns) => ns.title === KV_TITLE);
  const kv = existing ?? await cf('POST', `/accounts/${acc.id}/storage/kv/namespaces`, JSON.stringify({ title: KV_TITLE }), { 'content-type': 'application/json' });

  const shareToken = crypto.randomBytes(32).toString('hex');
  const form = new FormData();
  form.set('metadata', JSON.stringify({
    main_module: 'worker.js',
    compatibility_date: '2026-01-01',
    bindings: [
      { type: 'kv_namespace', name: 'SNAPSHOTS', namespace_id: kv.id },
      { type: 'secret_text', name: 'SHARE_TOKEN', text: shareToken },
    ],
  }));
  form.set('worker.js', new File([workerSource], 'worker.js', { type: 'application/javascript+module' }));

  await cf('PUT', `/accounts/${acc.id}/workers/scripts/${WORKER_NAME}`, form);
  await cf('POST', `/accounts/${acc.id}/workers/scripts/${WORKER_NAME}/subdomain`, JSON.stringify({ enabled: true }), { 'content-type': 'application/json' });

  return configure({ url: `https://${WORKER_NAME}.${subdomain}.workers.dev`, token: shareToken });
}
