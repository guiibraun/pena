// Pena share links: PUT / stores one self-contained snapshot page (PUT /s/<id> replaces it, keeping its comments),
// GET /s/<id> serves it until DELETE /s/<id> removes it. Only the holder of SHARE_TOKEN writes.
// GET /s/<id>/live is the comments WebSocket: one Durable Object (with its own SQLite) per link. Viewers comment and
// reply; the token holder (the Pena app) also resolves and deletes.
// The page is Pena's own (inline images and pan/zoom); it may load nothing else and only talk back to this Worker.
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};
const MAX_COMMENTS = 2000; // ponytail: a flat cap per link instead of rate limiting; per-IP limits if links get abused
const digest = async (s) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))));
const str = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

// A plain class (no `cloudflare:workers` import), so the tests can run it under Bun with a fake ctx.
export class Comments {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS c (id TEXT PRIMARY KEY, parent TEXT, screen TEXT, x REAL, y REAL,
      author TEXT NOT NULL, owner INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0,
      uid TEXT, edited INTEGER)`);
    for (const col of ['uid TEXT', 'edited INTEGER']) {
      try { ctx.storage.sql.exec(`ALTER TABLE c ADD COLUMN ${col}`); } catch {}
    }
  }

  async fetch(req) {
    if (req.method === 'DELETE') { // the link was removed: comments go with it
      for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'removed');
      await this.ctx.storage.deleteAll();
      return new Response('ok');
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, req.headers.get('x-pena-owner') === '1' ? ['owner'] : []);
    this.sendAll(server);
    this.presence();
    return new Response(null, { status: 101, webSocket: client });
  }

  all() { return this.ctx.storage.sql.exec('SELECT id, parent, screen, x, y, author, owner, text, at, resolved, uid, edited FROM c ORDER BY at').toArray(); }
  one(id) { return this.ctx.storage.sql.exec('SELECT id, parent, screen, x, y, author, owner, text, at, resolved, uid, edited FROM c WHERE id = ?', id).toArray()[0]; }
  send(msg) { const s = JSON.stringify(msg); for (const ws of this.ctx.getWebSockets()) try { ws.send(s); } catch {} }
  // uid stays on the server; each viewer only hears which messages are theirs (`mine: 1`)
  sendAll(target) {
    const rows = this.all();
    const list = target ? [target] : this.ctx.getWebSockets();
    for (const ws of list) {
      const uid = this.ctx.getTags(ws).includes('owner') ? null : (ws.deserializeAttachment()?.uid ?? null);
      const comments = rows.map(({ uid: u, ...c }) => (uid && u === uid ? { ...c, mine: 1 } : c));
      try { ws.send(JSON.stringify({ type: 'all', comments })); } catch {}
    }
  }
  // who is looking at the link right now (the app itself does not count)
  presence(leaving) {
    const names = this.ctx.getWebSockets().filter((ws) => ws !== leaving && !this.ctx.getTags(ws).includes('owner')).map((ws) => ws.deserializeAttachment()?.name ?? '');
    this.send({ type: 'viewers', names });
  }

  webSocketMessage(ws, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    const owner = this.ctx.getTags(ws).includes('owner');
    const sql = this.ctx.storage.sql;
    if (m.type === 'hello') {
      const prev = ws.deserializeAttachment() ?? {};
      const uid = str(m.uid, 64) ?? prev.uid ?? '';
      ws.serializeAttachment({ name: str(m.name, 60) ?? '', uid });
      this.sendAll(ws);
      return this.presence();
    }
    if (m.type === 'add') {
      const text = str(m.text, 4000), author = owner ? str(m.author, 60) ?? 'Autor' : str(m.author, 60);
      if (!text || !author) return ws.send(JSON.stringify({ type: 'error', message: 'Informe seu nome e o comentário' }));
      if (sql.exec('SELECT count(*) AS n FROM c').one().n >= MAX_COMMENTS) return ws.send(JSON.stringify({ type: 'error', message: 'Este link já recebeu comentários demais' }));
      const parent = m.parent ? this.one(String(m.parent)) : null;
      if (m.parent && (!parent || parent.parent)) return; // replies go to a thread that exists, one level deep
      const screen = parent ? null : str(m.screen, 64), x = Number(m.x), y = Number(m.y);
      if (!parent && (!Number.isFinite(x) || !Number.isFinite(y))) return;
      const uid = owner ? null : (ws.deserializeAttachment()?.uid || str(m.uid, 64) || null);
      const c = { id: crypto.randomUUID(), parent: parent?.id ?? null, screen, x: parent ? null : x, y: parent ? null : y, author, owner: owner ? 1 : 0, text, at: Date.now(), resolved: 0, uid, edited: null };
      sql.exec('INSERT INTO c (id, parent, screen, x, y, author, owner, text, at, resolved, uid, edited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...Object.values(c));
      if (parent?.resolved) sql.exec('UPDATE c SET resolved = 0 WHERE id = ?', parent.id); // a reply reopens the thread
      return this.sendAll();
    }
    if (m.type === 'edit') {
      const row = this.one(String(m.id ?? '')), text = str(m.text, 4000);
      if (!row || !text) return;
      const myUid = ws.deserializeAttachment()?.uid;
      const can = owner ? Boolean(row.owner) : Boolean(!row.owner && row.uid && myUid && row.uid === myUid);
      if (!can) return;
      sql.exec('UPDATE c SET text = ?, edited = ? WHERE id = ?', text, Date.now(), row.id);
      return this.sendAll();
    }
    if (m.type === 'delete') {
      const row = this.one(String(m.id ?? ''));
      if (!row) return;
      const myUid = ws.deserializeAttachment()?.uid;
      const can = owner || Boolean(!row.owner && row.uid && myUid && row.uid === myUid);
      if (!can) return;
      sql.exec('DELETE FROM c WHERE id = ? OR parent = ?', row.id, row.id);
      return this.sendAll();
    }
    if (!owner) return;
    if (m.type === 'resolve') sql.exec('UPDATE c SET resolved = ? WHERE id = ? AND parent IS NULL', m.resolved ? 1 : 0, String(m.id));
    else return;
    this.sendAll();
  }

  webSocketClose(ws) { this.presence(ws); }

}

export default {
  async fetch(req, env) {
    const { pathname, origin } = new URL(req.url);
    const [, id, live] = pathname.match(/^\/s\/([a-f0-9]{32})(\/live)?$/) ?? [];
    const owner = env.SHARE_TOKEN && await digest(req.headers.get('authorization') ?? '') === await digest(`Bearer ${env.SHARE_TOKEN}`); // digests keep the timing independent of the token
    if (live) {
      if (req.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      const { value, metadata } = await env.SNAPSHOTS.getWithMetadata(id, 'stream');
      if (!value) return new Response('Not found', { status: 404 });
      await value.cancel();
      if (metadata?.comments === false && !owner) return new Response('Comments are off', { status: 403 });
      const headers = new Headers(req.headers);
      headers.set('x-pena-owner', owner ? '1' : '0'); // set here, never trusted from the client
      return env.COMMENTS.get(env.COMMENTS.idFromName(id)).fetch(new Request(req, { headers }));
    }
    if (req.method === 'GET') {
      const page = id && await env.SNAPSHOTS.get(id, 'stream');
      return page ? new Response(page, { headers: HEADERS }) : new Response('This link does not exist or was removed.', { status: 404 });
    }
    if (!owner) return new Response('Unauthorized', { status: 401 });
    const metadata = { comments: new URL(req.url).searchParams.get('comments') !== '0' };
    if (req.method === 'PUT' && (pathname === '/' || id)) {
      const key = id ?? crypto.randomUUID().replaceAll('-', '');
      if (id && !(await env.SNAPSHOTS.get(id, 'stream').then((s) => s?.cancel().then(() => true)))) return new Response('Not found', { status: 404 });
      await env.SNAPSHOTS.put(key, req.body, { metadata });
      return Response.json({ id: key, url: `${origin}/s/${key}` });
    }
    if (req.method === 'DELETE' && id) {
      await env.SNAPSHOTS.delete(id);
      await env.COMMENTS.get(env.COMMENTS.idFromName(id)).fetch('https://comments/', { method: 'DELETE' });
      return Response.json({ ok: true });
    }
    return new Response('Not found', { status: 404 });
  },
};
