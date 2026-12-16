// Share links end to end: share.mjs against the real Worker code (KV faked in memory), plus the snapshot page.
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import worker, { Comments } from './share/worker.js';
import { snapshotHtml } from './public/snapshot.js';

// Bun fixes os.homedir() at startup: run again inside a throwaway HOME, so the real ~/.pena is never touched
if (!process.env.PENA_SHARE_TEST) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pena-share-'));
  process.exit(spawnSync(process.execPath, [import.meta.filename], { env: { ...process.env, HOME: home, USERPROFILE: home, PENA_SHARE_TEST: home }, stdio: 'inherit' }).status ?? 1);
}
assert.equal(os.homedir(), process.env.PENA_SHARE_TEST, 'the test must never touch the real ~/.pena');
const share = await import('./share.mjs');

// A Durable Object's ctx, faked: SQLite from Bun, sockets as plain objects that record what they were sent.
const fakeCtx = () => {
  const db = new Database(':memory:'), sockets = [];
  const cursor = (rows) => ({ toArray: () => rows, one: () => rows[0] });
  return {
    sockets,
    storage: {
      sql: { exec: (q, ...b) => cursor(/^\s*SELECT/i.test(q) ? db.query(q).all(...b) : (db.run(q, b), [])) },
      deleteAll: async () => { db.run('DELETE FROM c'); },
    },
    acceptWebSocket: (ws, tags) => sockets.push(Object.assign(ws, { tags })),
    getWebSockets: () => sockets,
    getTags: (ws) => ws.tags,
  };
};
const socket = (tags = []) => ({ tags, got: [], send(s) { this.got.push(JSON.parse(s)); }, close() {}, serializeAttachment(v) { this.att = v; }, deserializeAttachment() { return this.att; } });

const kv = new Map(), rooms = new Map();
const env = {
  SHARE_TOKEN: 'secret',
  SNAPSHOTS: {
    get: async (k, type) => (kv.has(k) ? (type === 'stream' ? new Response(kv.get(k).value).body : kv.get(k).value) : null),
    getWithMetadata: async (k) => ({ value: kv.has(k) ? new Response(kv.get(k).value).body : null, metadata: kv.get(k)?.metadata ?? null }),
    put: async (k, v, o) => kv.set(k, { value: await new Response(v).text(), ttl: o?.expirationTtl, metadata: o?.metadata }),
    delete: async (k) => kv.delete(k),
  },
  COMMENTS: {
    idFromName: (n) => n,
    get: (id) => ({ fetch: (req, init) => {
      const r = new Request(req, init);
      if (r.method === 'DELETE') rooms.delete(id); // the real one wipes its storage
      return new Response(r.method === 'DELETE' ? 'ok' : 'socket', { status: 200, headers: { 'x-owner': r.headers.get('x-pena-owner') ?? '' } });
    } }),
  },
};

// The comments object itself: who may do what, and what everyone connected hears
{
  const ctx = fakeCtx(), room = new Comments(ctx);
  const viewer = socket(), other = socket(), app = socket(['owner']);
  ctx.acceptWebSocket(viewer, []); ctx.acceptWebSocket(other, []); ctx.acceptWebSocket(app, ['owner']);
  const say = (ws, m) => room.webSocketMessage(ws, JSON.stringify(m));
  say(viewer, { type: 'hello', name: 'Marina', uid: 'u-marina' });
  say(other, { type: 'hello', name: 'João', uid: 'u-joao' });
  say(viewer, { type: 'add', author: '', text: 'oi', screen: 's1', x: 1, y: 2 });
  assert.equal(viewer.got.at(-1).type, 'error', 'a name is required');
  say(viewer, { type: 'add', author: 'Marina', text: 'Sobe o botão', screen: 's1', x: 10, y: 20 });
  const [c] = app.got.at(-1).comments;
  assert.deepEqual([c.author, c.owner, c.screen, c.x, c.y, c.parent], ['Marina', 0, 's1', 10, 20, null]);
  assert.equal(c.uid, undefined, 'uid is never broadcast');
  assert.equal(viewer.got.at(-1).comments[0].mine, 1, 'viewer sees own comment as mine');
  assert.equal(other.got.at(-1).comments[0].mine, undefined, 'other viewer does not see it as mine');

  say(viewer, { type: 'add', author: 'Marina', text: 'sem ponto' });
  assert.equal(room.all().length, 1, 'a new thread needs finite coordinates');

  // canvas comment (outside any artboard: screen is null)
  say(viewer, { type: 'add', author: 'Marina', text: 'Nota fora da tela', screen: null, x: 420, y: -30 });
  const canvasC = room.all()[1];
  assert.deepEqual([canvasC.screen, canvasC.x, canvasC.y], [null, 420, -30], 'canvas comments store null screen and world coords');

  // viewer can edit and delete their own comment, not someone else's
  say(other, { type: 'edit', id: canvasC.id, text: 'hacked' });
  say(other, { type: 'delete', id: canvasC.id });
  assert.equal(room.one(canvasC.id).text, 'Nota fora da tela', 'another viewer cannot edit or delete');
  say(viewer, { type: 'edit', id: canvasC.id, text: 'Nota editada' });
  assert.equal(room.one(canvasC.id).text, 'Nota editada');
  assert.ok(room.one(canvasC.id).edited > 0, 'edited timestamp is recorded');
  say(viewer, { type: 'delete', id: canvasC.id });
  assert.equal(room.all().length, 1, 'viewer can delete their own thread');

  say(app, { type: 'add', parent: c.id, text: 'Feito' });
  const reply = room.all()[1];
  assert.deepEqual([reply.author, reply.owner, reply.parent], ['Autor', 1, c.id]);
  say(viewer, { type: 'edit', id: reply.id, text: 'nope' });
  say(viewer, { type: 'delete', id: reply.id });
  assert.equal(room.one(reply.id).text, 'Feito', 'viewer cannot edit or delete owner reply');
  say(app, { type: 'edit', id: reply.id, text: 'Feito e ajustado' });
  assert.equal(room.one(reply.id).text, 'Feito e ajustado', 'owner can edit own reply');
  say(app, { type: 'edit', id: c.id, text: 'alterando visitante' });
  assert.equal(room.one(c.id).text, 'Sobe o botão', 'owner cannot rewrite a viewer message');

  say(viewer, { type: 'add', parent: reply.id, author: 'M', text: 'x' });
  assert.equal(room.all().length, 2, 'replies are one level deep');
  say(viewer, { type: 'resolve', id: c.id, resolved: true });
  assert.equal(room.one(c.id).resolved, 1, 'viewers can resolve a thread');
  say(viewer, { type: 'resolve', id: c.id, resolved: false });
  assert.equal(room.one(c.id).resolved, 0, 'viewers can reopen a thread');
  say(app, { type: 'resolve', id: c.id, resolved: true });
  assert.equal(room.one(c.id).resolved, 1);
  say(viewer, { type: 'add', parent: c.id, author: 'Marina', text: 'Ainda não' });
  assert.equal(room.one(c.id).resolved, 0, 'a new reply reopens the thread');
  say(viewer, { type: 'hello', name: 'Marina', uid: 'u-marina' });
  assert.deepEqual(app.got.at(-1), { type: 'viewers', names: ['Marina', 'João'] }, 'presence lists viewers, not the app');
  say(app, { type: 'delete', id: c.id });
  assert.equal(room.all().length, 0, 'deleting a thread takes its replies');
}
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => worker.fetch(req, env) });
const url = `http://127.0.0.1:${server.port}`;
try {
  assert.throws(() => share.configure({ url: 'http://example.com', token: 'x' }), /https/, 'no token over plain http');
  share.configure({ url, token: 'wrong' });
  await assert.rejects(share.publish('<p>x</p>', 'a'), /token/);
  assert.equal(kv.size, 0);

  share.configure({ url: `${url}/`, token: 'secret' });
  assert.ok(!JSON.stringify(share.status()).includes('secret'), 'the token never goes back to the page');
  const html = snapshotHtml('A <b> "t"', [{ id: 's1', x: -10, y: 5, w: 100, h: 50, src: 'data:image/webp;base64,AA==', name: '"><script>x</script>' }]);
  assert.ok(!html.includes('<script>x') && html.includes('left:0px;top:0px') && html.includes('"comments":false') && html.includes('"ox":-10,"oy":5') && html.includes('id="loader"') && html.includes('id="stage"') && !html.includes('id="pop"'), html);
  new Function(html.match(/<script>([\s\S]*)<\/script>/)[1]); // the serialized viewer must parse
  const preview = snapshotHtml('Board', [{ id: 'a', name: 'A', x: 0, y: 0, w: 1440, h: 1440, thumb: 'data:,small', src: 'data:,original' }]);
  assert.match(preview, /<img [^>]*src="data:,small" data-full="data:,original"/);
  assert.equal(preview.split('data:,original').length, 2, 'store full resolution only once, outside the initial img src');
  const withComments = snapshotHtml('t', [{ id: 's1', x: -10, y: 5, w: 100, h: 50, src: 'data:,', name: '</script><b>', links: [{ x: 10, y: 10, w: 20, h: 20, target: 's2', name: 'Próxima' }] }], { comments: true, mode: 'present' });
  const script = withComments.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.ok(withComments.includes('id="pop"') && !withComments.includes('💬') && !withComments.includes('✚') && !script.includes('</script><b>') && script.includes('"x":0,"y":0') && script.includes('"mode":"present"') && script.includes('"target":"s2"'), 'comment data cannot close the script and includes presentation mode/links');
  new Function(script);

  const link = await share.publish(html, 'Tela');
  assert.equal(kv.get(link.id).ttl, undefined, 'links do not expire');
  assert.equal(link.expires, undefined);
  const page = await fetch(link.url);
  assert.equal(await page.text(), html);
  assert.ok(page.headers.get('content-security-policy').includes("default-src 'none'"));
  assert.equal(share.status().links[0].id, link.id);
  assert.equal((await fetch(link.url, { method: 'DELETE' })).status, 401, 'viewers cannot remove');

  assert.equal((await fetch(`${link.url}/live`)).status, 426, 'live wants a WebSocket');
  const ws = { headers: { upgrade: 'websocket' } };
  assert.equal((await fetch(`${url}/s/${'1'.repeat(32)}/live`, ws)).status, 404);
  assert.equal((await fetch(`${link.url}/live`, ws)).headers.get('x-owner'), '0');
  assert.equal((await fetch(`${link.url}/live`, { headers: { upgrade: 'websocket', 'x-pena-owner': '1' } })).headers.get('x-owner'), '0', 'the owner flag never comes from the client');
  assert.equal((await fetch(`${link.url}/live`, { headers: { upgrade: 'websocket', authorization: 'Bearer secret' } })).headers.get('x-owner'), '1');

  // updating keeps the address; comments off closes the socket to viewers
  const same = await share.publish('<p>v2</p>', 'Tela', { replace: link.id, comments: false, file: '/a.pen' });
  assert.equal(same.id, link.id);
  assert.equal(await (await fetch(link.url)).text(), '<p>v2</p>');
  assert.equal(share.status().links.length, 1);
  assert.equal((await fetch(`${link.url}/live`, ws)).status, 403);
  await assert.rejects(share.publish('x', 'y', { replace: 'f'.repeat(32) }), /404/, 'only links that exist are updated');

  rooms.set(link.id, true);
  await share.unpublish(link.id);
  assert.ok(!rooms.has(link.id), 'removing a link wipes its comments');
  assert.equal((await fetch(link.url)).status, 404);
  assert.equal(share.status().links.length, 0);

  delete env.SHARE_TOKEN;
  assert.equal((await fetch(url, { method: 'PUT', body: 'x', headers: { authorization: 'Bearer undefined' } })).status, 401, 'a Worker without a token accepts nothing');

  // Auto-provision against a local fake Cloudflare API
  const cfState = { accounts: [{ id: 'acc1', name: 'Personal' }, { id: 'acc2', name: 'Work' }], subdomain: 'demo', namespaces: [], uploaded: null, enabled: false };
  const cfServer = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (req.headers.get('authorization') !== 'Bearer cf-api-tok') return Response.json({ success: false, errors: [{ message: 'Invalid token' }] }, { status: 401 });
      const p = new URL(req.url).pathname;
      if (p === '/accounts') return Response.json({ success: true, result: cfState.accounts });
      if (p === '/accounts/acc2/workers/subdomain') return cfState.subdomain ? Response.json({ success: true, result: { subdomain: cfState.subdomain } }) : Response.json({ success: false }, { status: 404 });
      if (p === '/accounts/acc2/workers/scripts' && req.method === 'GET') return Response.json({ success: true, result: cfState.uploaded ? [{ id: 'pena-share', migration_tag: 'v1' }] : [] });
      if (p === '/accounts/acc2/storage/kv/namespaces' && req.method === 'GET') return Response.json({ success: true, result: cfState.namespaces });
      if (p === '/accounts/acc2/storage/kv/namespaces' && req.method === 'POST') {
        const { title } = await req.json();
        const ns = { id: 'kv123', title };
        cfState.namespaces.push(ns);
        return Response.json({ success: true, result: ns });
      }
      if (p === '/accounts/acc2/workers/scripts/pena-share' && req.method === 'PUT') {
        const fd = await req.formData();
        cfState.uploaded = { metadata: JSON.parse(fd.get('metadata')), script: await fd.get('worker.js').text() };
        return Response.json({ success: true, result: { id: 'pena-share' } });
      }
      if (p === '/accounts/acc2/workers/scripts/pena-share/subdomain' && req.method === 'POST') {
        cfState.enabled = (await req.json()).enabled;
        return Response.json({ success: true, result: { enabled: cfState.enabled } });
      }
      return Response.json({ success: false }, { status: 404 });
    },
  });
  const cfApi = `http://127.0.0.1:${cfServer.port}`;
  try {
    await assert.rejects(share.provision({ apiToken: 'bad' }, cfApi), /inválido/);
    const pick = await share.provision({ apiToken: 'cf-api-tok' }, cfApi);
    assert.equal(pick.needsAccount, true);
    assert.equal(pick.accounts.length, 2);

    cfState.subdomain = '';
    await assert.rejects(share.provision({ apiToken: 'cf-api-tok', accountId: 'acc2' }, cfApi), /workers\.dev/);

    cfState.subdomain = 'demo';
    const done = await share.provision({ apiToken: 'cf-api-tok', accountId: 'acc2' }, cfApi);
    assert.equal(done.configured, true);
    assert.equal(done.url, 'https://pena-share.demo.workers.dev');
    assert.equal(cfState.enabled, true);
    assert.equal(cfState.namespaces.length, 1);
    assert.equal(cfState.uploaded.metadata.bindings.find((b) => b.name === 'SNAPSHOTS').namespace_id, 'kv123');
    const secretBinding = cfState.uploaded.metadata.bindings.find((b) => b.name === 'SHARE_TOKEN');
    assert.match(secretBinding.text, /^[a-f0-9]{64}$/);
    assert.ok(cfState.uploaded.script.includes('env.SNAPSHOTS'));
    assert.equal(cfState.uploaded.metadata.bindings.find((b) => b.name === 'COMMENTS').class_name, 'Comments');
    assert.deepEqual(cfState.uploaded.metadata.migrations.new_sqlite_classes, ['Comments'], 'the first deploy creates the comments class');
    assert.equal(done.commentsReady, true);
    const saved = fs.readFileSync(path.join(os.homedir(), '.pena', 'share.json'), 'utf8');
    assert.ok(!saved.includes('cf-api-tok'), 'the Cloudflare API token must never be persisted');
    assert.ok(saved.includes(secretBinding.text), 'the generated SHARE_TOKEN is saved');

    // Re-running reuses the existing KV namespace instead of creating a duplicate
    await share.provision({ apiToken: 'cf-api-tok', accountId: 'acc2' }, cfApi);
    assert.equal(cfState.namespaces.length, 1);
    assert.equal(cfState.uploaded.metadata.migrations, undefined, 'a Worker that has the class is not migrated again');
    assert.equal(share.status().servers.find((s) => s.url === 'https://pena-share.demo.workers.dev').name, 'Work');

    // Multiple servers: add a second local Worker, switch, publish on each, unpublish across servers, remove
    const kv2 = new Map();
    const env2 = {
      SHARE_TOKEN: 'secret2',
      SNAPSHOTS: {
        get: async (k) => kv2.get(k) ?? null,
        put: async (k, v) => kv2.set(k, await new Response(v).text()),
        delete: async (k) => kv2.delete(k),
      },
      COMMENTS: { idFromName: (n) => n, get: () => ({ fetch: () => new Response('ok') }) },
    };
    const server2 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => worker.fetch(req, env2) });
    const url2 = `http://127.0.0.1:${server2.port}`;
    try {
      env.SHARE_TOKEN = 'secret';
      share.configure({ url, token: 'secret', name: 'Pessoal' });
      const st2 = share.configure({ url: url2, token: 'secret2', name: 'Cliente' });
      assert.ok(st2.servers.some((s) => s.url === url && s.name === 'Pessoal'));
      assert.ok(st2.servers.some((s) => s.url === url2 && s.name === 'Cliente'));
      assert.equal(st2.active, url2);

      const l2 = await share.publish('<p>srv2</p>', 'Tela B');
      assert.equal(l2.server, url2);
      share.selectServer(url);
      const l1 = await share.publish('<p>srv1</p>', 'Tela A');
      assert.equal(l1.server, url);

      // unpublish a link from server2 while server1 is active
      await share.unpublish(l2.id);
      assert.equal(kv2.size, 0, 'unpublish hits the link server, not just the active one');
      await share.unpublish(l1.id);

      const afterRm = share.removeServer(url2);
      assert.ok(!afterRm.servers.some((s) => s.url === url2));
    } finally { server2.stop(true); }
  } finally { cfServer.stop(true); }
} finally { server.stop(true); }
console.log('share ok');
