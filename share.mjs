// Share links, server side: keeps one or more Worker servers (~/.pena/share.json, tokens never sent to the page) and
// the links still alive, so they can be updated or unpublished. Also provisions Workers automatically via the
// Cloudflare API, and holds one WebSocket per link of the open file to bring its comments into the editor live.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import workerSource from './share/worker.js' with { type: 'text' };

const FILE = path.join(os.homedir(), '.pena', 'share.json');
const CF_API = 'https://api.cloudflare.com/client/v4';
const WORKER_NAME = 'pena-share';
const KV_TITLE = 'pena-share-snapshots';
const hostLabel = (url) => { try { return new URL(url).hostname.replace(/\.workers\.dev$/, '').replace(/^pena-share\./, '') || new URL(url).hostname; } catch { return url; } };
const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };

// Normalizes legacy single-server share.json ({ url, token }) into { servers: [...], active, links } on read.
function read() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { servers: [], active: '', links: [] }; throw e; }
  let servers = Array.isArray(raw.servers) ? raw.servers.filter((s) => s?.url && s?.token) : [];
  if (!servers.length && raw.url && raw.token) {
    servers = [{ url: raw.url, name: hostLabel(raw.url), token: raw.token, commentsReady: Boolean(raw.commentsReady) }];
  }
  const active = servers.some((s) => s.url === raw.active) ? raw.active : (servers[0]?.url ?? '');
  return { servers, active, links: raw.links ?? [] };
}
const write = (v) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(`${FILE}.tmp`, FILE); };
const alive = (links) => (links ?? []).filter((l) => !l.expires || l.expires > Date.now()); // only links from older Workers expire
const serverOf = (state, url) => state.servers.find((s) => s.url === url) ?? state.servers.find((s) => s.url === state.active) ?? null;
const serverOfLink = (state, link) => state.servers.find((s) => s.url === (link.server || originOf(link.url))) ?? null;

export function status() {
  const { servers, active, links } = read();
  const cur = servers.find((s) => s.url === active) ?? servers[0] ?? null;
  return {
    url: cur?.url ?? '',
    configured: Boolean(cur),
    commentsReady: Boolean(cur?.commentsReady),
    active: cur?.url ?? '',
    servers: servers.map(({ url, name, commentsReady }) => ({ url, name: name || hostLabel(url), commentsReady: Boolean(commentsReady) })),
    links: alive(links),
  };
}

// A Worker that knows comments answers a plain GET on /live with 426 (it wants a WebSocket); an older one says 404.
const probe = (url) => fetch(`${url}/s/${'0'.repeat(32)}/live`, { signal: AbortSignal.timeout(10000) }).then((r) => r.status === 426, () => false);

export function configure({ url, token, name, commentsReady }) {
  const u = URL.parse(String(url ?? '').trim());
  // the token goes in a header: plain http only to this machine (wrangler dev)
  if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))) throw new Error('Use o endereço https:// do Worker');
  const tok = String(token ?? '').trim();
  if (!tok) throw new Error('Informe o token');
  const state = read();
  const prev = state.servers.find((s) => s.url === u.origin);
  const entry = {
    url: u.origin,
    name: String(name ?? '').trim() || prev?.name || hostLabel(u.origin),
    token: tok,
    commentsReady: commentsReady ?? prev?.commentsReady ?? false,
  };
  const servers = [entry, ...state.servers.filter((s) => s.url !== u.origin)];
  write({ servers, active: u.origin, links: state.links });
  return status();
}
export async function configureChecked(cfg) {
  const st = configure(cfg);
  const ready = await probe(st.active);
  const state = read();
  const servers = state.servers.map((s) => (s.url === st.active ? { ...s, commentsReady: ready } : s));
  write({ ...state, servers });
  return status();
}

export function selectServer(url) {
  const state = read();
  if (!state.servers.some((s) => s.url === url)) throw new Error('Servidor não encontrado');
  write({ ...state, active: url });
  return status();
}

export function removeServer(url) {
  const state = read();
  const servers = state.servers.filter((s) => s.url !== url);
  for (const l of state.links) {
    if ((l.server || originOf(l.url)) === url) { sockets.get(l.id)?.ws.close(); sockets.delete(l.id); }
  }
  const active = state.active === url ? (servers[0]?.url ?? '') : state.active;
  write({ ...state, servers, active });
  return status();
}

async function call(srv, method, route, body) {
  if (!srv?.url || !srv?.token) throw new Error('Compartilhamento não configurado');
  const res = await fetch(srv.url + route, { method, body, headers: { authorization: `Bearer ${srv.token}` }, signal: AbortSignal.timeout(120000) });
  if (res.status === 401) throw new Error('O Worker recusou o token');
  if (!res.ok) throw new Error(`O Worker respondeu ${res.status}`);
  return res.json();
}

// replace: the id of a live link to update in place (same address, its comments stay)
export async function publish(html, name, { replace, comments = true, file, server } = {}) {
  if (replace && !/^[a-f0-9]{32}$/.test(replace)) throw new Error('Link desconhecido');
  const state = read();
  const existing = replace ? alive(state.links).find((l) => l.id === replace) : null;
  const srv = existing ? serverOfLink(state, existing) : serverOf(state, server);
  if (!srv) throw new Error('Compartilhamento não configurado');
  const { id, url, expires } = await call(srv, 'PUT', `${replace ? `/s/${replace}` : '/'}${comments ? '' : '?comments=0'}`, html);
  const all = read(), link = { id, url, expires, server: srv.url, name: String(name ?? ''), file, comments, at: Date.now() };
  write({ ...all, links: [link, ...alive(all.links).filter((l) => l.id !== id)] });
  if (replace) sockets.get(id)?.ws.close(); // reconnects with the new settings
  return link;
}

export async function unpublish(id) {
  if (!/^[a-f0-9]{32}$/.test(id ?? '')) throw new Error('Link desconhecido');
  const state = read();
  const existing = alive(state.links).find((l) => l.id === id);
  const srv = (existing && serverOfLink(state, existing)) ?? serverOf(state);
  await call(srv, 'DELETE', `/s/${id}`);
  sockets.get(id)?.ws.close();
  sockets.delete(id);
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

  // the comments Durable Object class is created once: only a Worker without that migration gets it
  const scripts = await cf('GET', `/accounts/${acc.id}/workers/scripts`);
  const migrated = (scripts ?? []).some((sc) => sc.id === WORKER_NAME && sc.migration_tag === 'v1');

  const shareToken = crypto.randomBytes(32).toString('hex');
  const form = new FormData();
  form.set('metadata', JSON.stringify({
    main_module: 'worker.js',
    compatibility_date: '2026-01-01',
    bindings: [
      { type: 'kv_namespace', name: 'SNAPSHOTS', namespace_id: kv.id },
      { type: 'secret_text', name: 'SHARE_TOKEN', text: shareToken },
      { type: 'durable_object_namespace', name: 'COMMENTS', class_name: 'Comments' },
    ],
    ...(!migrated && { migrations: { new_tag: 'v1', new_sqlite_classes: ['Comments'] } }),
  }));
  form.set('worker.js', new File([workerSource], 'worker.js', { type: 'application/javascript+module' }));

  await cf('PUT', `/accounts/${acc.id}/workers/scripts/${WORKER_NAME}`, form);
  await cf('POST', `/accounts/${acc.id}/workers/scripts/${WORKER_NAME}/subdomain`, JSON.stringify({ enabled: true }), { 'content-type': 'application/json' });

  const workerUrl = `https://${WORKER_NAME}.${subdomain}.workers.dev`;
  configure({ url: workerUrl, token: shareToken, name: acc.name, commentsReady: true });
  // reconnect sockets belonging to this server (its token changed)
  for (const l of read().links) if ((l.server || originOf(l.url)) === workerUrl) sockets.get(l.id)?.ws.close();
  return status();
}

// --- comments --------------------------------------------------------------------------------------------------------
// One socket per link of the open file, opened when the editor first asks and kept (with a retry) while the link lives.
const sockets = new Map(); // link id -> { ws, comments, viewers, online }
let onChange = () => {};

function connect(link) {
  const srv = serverOfLink(read(), link);
  if (!srv) return;
  const s = sockets.get(link.id) ?? { comments: [], viewers: [], online: false };
  sockets.set(link.id, s);
  const ws = s.ws = new WebSocket(`${srv.url.replace(/^http/, 'ws')}/s/${link.id}/live`, { headers: { authorization: `Bearer ${srv.token}` } });
  ws.onopen = () => { s.online = true; onChange(link.id); };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'all') s.comments = m.comments;
    else if (m.type === 'viewers') s.viewers = m.names;
    else return;
    onChange(link.id);
  };
  ws.onclose = () => {
    s.online = false;
    onChange(link.id);
    if (sockets.get(link.id) === s && s.ws === ws) setTimeout(() => sockets.get(link.id) === s && s.ws === ws && alive(read().links).some((l) => l.id === link.id) && connect(link), 5000);
  };
}

// The links of `file` with their comments. Connects the ones not connected yet; push(linkId) runs on every change.
export function comments(file, push) {
  if (push) onChange = push;
  const state = read();
  const links = alive(state.links).filter((l) => l.file === file && l.comments !== false && serverOfLink(state, l)?.commentsReady);
  for (const l of links) if (!sockets.has(l.id)) connect(l);
  return links.map(({ id, url, name, at }) => ({ id, url, name, at, ...sockets.get(id), ws: undefined }));
}

// From the editor: add (reply or new thread), edit, resolve or delete; the Worker checks what the owner may do.
export function comment(linkId, msg) {
  const ws = sockets.get(linkId)?.ws;
  if (ws?.readyState !== WebSocket.OPEN) throw new Error('Sem conexão com o link agora. Tente de novo em instantes.');
  ws.send(JSON.stringify(msg));
}
