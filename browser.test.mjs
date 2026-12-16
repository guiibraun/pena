// The built-in browser against a local page, with a real Chromium (skipped where there is none): addresses, the agents'
// tools, the user's input, and the wall between web pages and Pena's own API.
import assert from 'node:assert';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A throwaway HOME, so logins and servers/ stay out of ~/.pena. In a child process: Bun reads HOME once, at startup.
if (!process.env.PENA_TEST_HOME) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pena-browser-'));
  const { status } = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env: { ...process.env, HOME: dir, USERPROFILE: dir, PENA_TEST_HOME: dir } });
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(status ?? 1);
}
const home = process.env.PENA_TEST_HOME;
const { createBrowser, normalizeUrl } = await import('./browser.mjs');
const { createTools, callTool } = await import('./tools.mjs');

assert.equal(normalizeUrl('example.com'), 'https://example.com/');
assert.equal(normalizeUrl('localhost:3000/a?b'), 'http://localhost:3000/a?b');
assert.equal(normalizeUrl('127.0.0.1:80'), 'http://127.0.0.1/');
assert.equal(normalizeUrl('app.localhost'), 'http://app.localhost/');
assert.equal(normalizeUrl('HTTP://x.com'), 'http://x.com/');
assert.match(normalizeUrl('pen design tool', { search: true }), /google\.com\/search\?q=pen%20design%20tool/);
assert.match(normalizeUrl('re:invent', { search: true }), /search\?q=re%3Ainvent/);
for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'chrome://settings', 'view-source:http://x.com', '', 'two words']) assert.throws(() => normalizeUrl(bad), undefined, bad);
for (const bad of ['file:///etc/passwd', 'javascript:alert(1)']) assert.throws(() => normalizeUrl(bad, { search: true }), undefined, bad);

const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => ok([s, s.address().port])); });
let reached = 0;
const [pena, penaPort] = await listen((req, res) => { reached++; res.setHeader('access-control-allow-origin', '*'); res.end('secret'); });
const [site, port] = await listen((req, res) => {
  if (req.url === '/jump') return res.writeHead(302, { location: `http://127.0.0.1:${penaPort}/` }).end();
  if (req.url === '/data') return setTimeout(() => { res.setHeader('content-type', 'text/plain'); res.end('Carregado'); }, 250);
  res.setHeader('content-type', 'text/html');
  res.end(`<title>Loja</title><body style="margin:0"><main><button style="position:absolute;left:0;top:0;width:100px;height:40px" onclick="this.textContent='Pronto'">Comprar</button>
    <input aria-label="Nome" style="position:absolute;left:0;top:60px;width:200px"><input type=password value="hunter22" aria-label="Senha" style="position:absolute;left:0;top:100px">
    <select aria-label="Cor" style="position:absolute;left:0;top:140px"><option>Azul<option>Verde</select></main>
    <aside><button style="position:absolute;left:0;top:200px" onclick="document.title=confirm('Apagar?')">Apagar</button><a href="/outra" target="_blank" style="position:absolute;left:0;top:260px">Outra</a></aside>
    <div id="async"></div><script>fetch('/data').then(r=>r.text()).then(t=>document.getElementById('async').textContent=t)</script>`);
});
fs.mkdirSync(path.join(home, '.pena', 'servers'), { recursive: true });
fs.writeFileSync(path.join(home, '.pena', 'servers', '1.json'), JSON.stringify({ url: `http://127.0.0.1:${penaPort}` }));

let shown = 0;
const browser = createBrowser({ onShow: () => shown++ });
const penFile = path.join(home, 'a.pen');
fs.writeFileSync(penFile, JSON.stringify({ version: '2.21', children: [] }));
const tools = createTools({ file: penFile, browser: (name, args, { agent = 'x' }) => browser.tools[name](args, { key: agent, name: agent }), browserState: browser.state });
const call = async (name, args) => { const r = await callTool(tools, name, args); return { ...r, text: r.content.map((c) => c.text ?? '').join('\n') }; };
const ok = async (name, args) => { const r = await call(name, args); assert.ok(!r.isError, `${name}: ${r.text}`); return r; };
const ref = (tree, label) => `aria-ref=${new RegExp(`"${label}".*?\\[ref=(\\w+)\\]`).exec(tree)[1]}`;
const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never happened: ${what}`); };

const first = await call('browser_open', { url: `localhost:${port}`, snapshot: true, _agent: 'A' });
if (first.isError && /Executable|download|launch|Failed to/i.test(first.text)) { console.log(`browser skipped (no Chromium: ${first.text.split('\n')[0]})`); process.exit(0); }
try {
  assert.ok(!first.isError && first.text.includes('"Loja"') && first.text.includes('1280x800'), first.text);
  assert.ok(first.text.includes('Comprar') && first.text.includes('Carregado'), 'browser_open snapshot waits for SPA fetch and returns tree');
  assert.equal(shown, 1);

  // get_app_state reports open browser tabs
  const appState = JSON.parse((await ok('get_app_state', {})).content[0].text);
  assert.equal(appState.browser?.active, 't1');
  assert.equal(appState.browser?.tabs?.[0]?.title, 'Loja');

  // scoped snapshot filters the tree to the requested container
  const scoped = await ok('browser_snapshot', { selector: 'aside', _agent: 'A' });
  assert.ok(scoped.text.includes('Apagar') && !scoped.text.includes('Comprar'), 'selector scopes the accessibility tree');

  // stale aria-ref fails immediately instead of waiting for the 15 s timeout
  const staleAt = Date.now();
  const stale = await call('browser_act', { action: 'click', locator: 'aria-ref=stale999', _agent: 'A' });
  assert.ok(stale.isError && /Stale ref/.test(stale.text) && Date.now() - staleAt < 2000, stale.text);

  let snap = await ok('browser_snapshot', { includeImage: true, save: 'images/ref.png', _agent: 'A' });
  assert.ok(snap.text.includes('Comprar') && !snap.text.includes('hunter22'), 'the typed password is masked');
  assert.ok(snap.content.some((c) => c.type === 'image') && fs.statSync(path.join(home, 'images/ref.png')).size > 1000);
  assert.ok((await call('browser_snapshot', { save: '../x.png' })).isError && (await call('browser_snapshot', { save: 'images/ref.png' })).isError, 'saves only new files in the .pen folder');

  const clicked = await ok('browser_act', { action: 'click', locator: ref(snap.text, 'Comprar'), snapshot: true, _agent: 'A' });
  assert.ok(clicked.text.includes('Pronto'), 'browser_act snapshot returns updated tree');
  await ok('browser_act', { action: 'type', locator: ref(snap.text, 'Nome'), text: 'José', _agent: 'A' });
  assert.match((await ok('browser_act', { action: 'select', locator: ref(snap.text, 'Cor'), values: ['Verde'], _agent: 'A' })).text, /Selected: Verde/);
  assert.equal(JSON.parse((await ok('browser_evaluate', { expression: 'document.querySelector("button").textContent + document.querySelector("input").value', _agent: 'A' })).text), 'ProntoJosé');

  // a dialog releases the click that opened it, and blocks the page until it is answered
  assert.match((await ok('browser_act', { action: 'click', locator: 'text=Apagar', _agent: 'A' })).text, /confirm: "Apagar\?"/);
  assert.ok((await call('browser_evaluate', { expression: '1', _agent: 'A' })).isError);
  assert.match((await ok('browser_act', { action: 'dialog', accept: true, _agent: 'A' })).text, /"true"/);

  // another agent gets its own tab; width resizes
  const b = await ok('browser_open', { url: `localhost:${port}`, newTab: true, width: 390, height: 844, _agent: 'B' });
  assert.match(b.text, /Tab t2: .*390x844/);
  assert.match((await ok('browser_snapshot', { _agent: 'A' })).text, /^Tab t1/);

  // the user: picture, click, typing, native select, copy; the agent waits while they are at it
  const frames = [];
  const stop = browser.view({ write: (s) => s.startsWith('event: frame') && frames.push(JSON.parse(s.split('data: ')[1])) });
  await browser.command({ type: 'open', tab: 't1', url: `localhost:${port}` });
  await browser.command({ type: 'show', tab: 't1' });
  await until(() => frames.some((f) => f.tab === 't1'), 'a frame of the tab on screen');
  const click = (x, y) => browser.input(['down', 'up'].map((type) => ({ type, x, y, button: 'left', buttons: type === 'down' ? 1 : 0, clicks: 1 })));
  await click(50, 20);
  await click(50, 70);
  await browser.input([{ type: 'key', key: 'a', code: 'KeyA', keyCode: 65, text: 'a' }, { type: 'text', text: 'ção' }]);
  const t0 = Date.now();
  assert.equal(JSON.parse((await ok('browser_evaluate', { expression: 'document.querySelector("button").textContent + document.querySelector("input").value', _agent: 'A' })).text), 'Prontoação');
  assert.ok(Date.now() - t0 > 2000, 'the agent waited for the user');
  assert.deepEqual((await click(10, 150)).select.options.map((o) => o.label), ['Azul', 'Verde']);
  await browser.command({ type: 'choose', index: 1 });
  await ok('browser_evaluate', { expression: 'document.querySelector("input").select()', _agent: 'A' });
  assert.equal(await browser.copy(), 'ação');
  await ok('browser_act', { action: 'click', locator: 'text=Outra', _agent: 'A' });
  await until(() => browser.state().tabs.length === 3 && browser.state().active === 't3', 'the popup opens as a tab in front');
  stop();

  // Pena's own API is out of reach: opened, fetched by a page, or through a redirect
  reached = 0;
  assert.ok((await call('browser_open', { url: `http://localhost:${penaPort}/`, _agent: 'A' })).isError);
  await ok('browser_open', { url: `localhost:${port}`, _agent: 'A' });
  assert.ok((await call('browser_evaluate', { expression: `fetch("http://127.0.0.1:${penaPort}/chat", { method: "POST", body: "{}" }).then((r) => r.text())`, _agent: 'A' })).isError);
  assert.equal(reached, 0);
  await call('browser_open', { url: `localhost:${port}/jump`, _agent: 'A' });
  await until(() => browser.state().tabs.every((t) => !t.url.includes(`:${penaPort}`)), 'a redirect into Pena is left');

  await ok('browser_close', { _agent: 'B' });
  assert.ok(!browser.state().tabs.some((t) => t.id === 't2'));
} finally { await browser.close(); site.close(); pena.close(); }
console.log('browser ok');
process.exit(0);
