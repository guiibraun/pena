// Share links end to end: share.mjs against the real Worker code (KV faked in memory), plus the snapshot page.
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import worker from './share/worker.js';
import { snapshotHtml } from './public/snapshot.js';

// Bun fixes os.homedir() at startup: run again inside a throwaway HOME, so the real ~/.pena is never touched
if (!process.env.PENA_SHARE_TEST) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pena-share-'));
  process.exit(spawnSync(process.execPath, [import.meta.filename], { env: { ...process.env, HOME: home, USERPROFILE: home, PENA_SHARE_TEST: home }, stdio: 'inherit' }).status ?? 1);
}
assert.equal(os.homedir(), process.env.PENA_SHARE_TEST, 'the test must never touch the real ~/.pena');
const share = await import('./share.mjs');

const kv = new Map();
const env = {
  SHARE_TOKEN: 'secret',
  SNAPSHOTS: {
    get: async (k) => kv.get(k)?.value ?? null,
    put: async (k, v, o) => kv.set(k, { value: await new Response(v).text(), ttl: o.expirationTtl }),
    delete: async (k) => kv.delete(k),
  },
};
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => worker.fetch(req, env) });
const url = `http://127.0.0.1:${server.port}`;
try {
  assert.throws(() => share.configure({ url: 'http://example.com', token: 'x' }), /https/, 'no token over plain http');
  share.configure({ url, token: 'wrong' });
  await assert.rejects(share.publish('<p>x</p>', 'a'), /token/);
  assert.equal(kv.size, 0);

  share.configure({ url: `${url}/`, token: 'secret' });
  assert.ok(!JSON.stringify(share.status()).includes('secret'), 'the token never goes back to the page');
  const html = snapshotHtml('A <b> "t"', [{ x: -10, y: 5, w: 100, h: 50, src: 'data:image/webp;base64,AA==', name: '"><script>x</script>' }]);
  assert.ok(!html.includes('<script>x') && html.includes('left:0px;top:0px') && html.includes('(100,50)'), html);
  new Function(html.match(/<script>([\s\S]*)<\/script>/)[1]); // the serialized viewer must parse

  const link = await share.publish(html, 'Tela');
  assert.equal(kv.get(link.id).ttl, 7 * 24 * 60 * 60);
  const page = await fetch(link.url);
  assert.equal(await page.text(), html);
  assert.ok(page.headers.get('content-security-policy').includes("default-src 'none'"));
  assert.equal(share.status().links[0].id, link.id);
  assert.equal((await fetch(link.url, { method: 'DELETE' })).status, 401, 'viewers cannot remove');

  await share.unpublish(link.id);
  assert.equal((await fetch(link.url)).status, 404);
  assert.equal(share.status().links.length, 0);

  delete env.SHARE_TOKEN;
  assert.equal((await fetch(url, { method: 'PUT', body: 'x', headers: { authorization: 'Bearer undefined' } })).status, 401, 'a Worker without a token accepts nothing');
} finally { server.stop(true); }
console.log('share ok');
