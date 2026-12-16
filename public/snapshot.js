// The page behind a share link: each shared screen as an image, where it sits on the canvas, with pan and zoom, dressed
// like the editor (docs/v2/layout.pen tokens). Self-contained (images and font inline); the .pen itself never leaves.
// With comments on (docs/v2/layout.pen 64-66): pins on the screens, threads, a list, and a live socket to the Worker.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Runs in the shared page (serialized with toString), so it can't use anything from this module.
// screens: [{ id, x, y }] where each screen sits in the world, or null when the link takes no comments.
function viewer(W, H, screens) {
  const BAR = 48, world = document.getElementById('w'), level = document.getElementById('level');
  let x = 0, y = 0, z = 1;
  const draw = () => { world.style.transform = `translate(${x}px,${y}px) scale(${z})`; world.style.setProperty('--z', z); level.textContent = `${Math.round(z * 100)}%`; place(); };
  const fit = () => { const vw = innerWidth - (innerWidth > 640 && document.querySelector('aside:not([hidden])') ? 340 : 0); z = Math.min(1, (vw - 96) / W, (innerHeight - BAR - 128) / H); x = (vw - W * z) / 2; y = BAR + (innerHeight - BAR - H * z) / 2; draw(); };
  const zoom = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    const next = Math.min(8, Math.max(0.02, z * f)), k = next / z;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = next; draw();
  };
  const pan = (dx, dy) => { x += dx; y += dy; draw(); };
  const UI = 'nav, header, aside, #pop, .pin';
  addEventListener('wheel', (e) => { if (e.target.closest('aside, #pop')) return; e.preventDefault(); if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); else pan(-e.deltaX, -e.deltaY); }, { passive: false });
  const pts = new Map(); // one pointer drags, two pinch
  let moved = 0;
  const mid = () => { const [a, b = a] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  addEventListener('pointerdown', (e) => { if (!e.target.closest(UI)) { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; } });
  addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const before = mid();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = mid();
    moved += Math.abs(now.x - before.x) + Math.abs(now.y - before.y);
    pan(now.x - before.x, now.y - before.y);
    if (before.d && now.d) zoom(now.d / before.d, now.x, now.y);
  });
  addEventListener('pointercancel', (e) => pts.delete(e.pointerId));
  addEventListener('pointerup', (e) => {
    if (pts.delete(e.pointerId) && moved < 5 && adding && !pts.size) startAt(e.clientX, e.clientY); // a click, not a drag
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    const move = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    if (move) pan(...move); else if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(0.8); else if (e.key === '0') fit();
    else if (screens && (e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey) setAdding(!adding);
    else if (e.key === 'Escape') { setAdding(false); close(); }
  });
  for (const [id, run] of [['in', () => zoom(1.25)], ['out', () => zoom(0.8)], ['fit', fit]]) document.getElementById(id).onclick = run;
  addEventListener('resize', fit);

  // ---- comments
  let adding = false, open = null, draft = null, all = [], filter = 'open';
  function place() {
    if (!open && !draft) return;
    const p = pop.firstChild && (draft ?? pinOf(open)), r = p && { x: x + p.wx * z, y: y + p.wy * z };
    if (!r || innerWidth < 640) return; // phones: a sheet at the bottom
    const w = pop.offsetWidth, hgt = pop.offsetHeight, right = innerWidth - (side.hidden ? 0 : 340) - 8;
    pop.style.left = `${Math.max(8, r.x + 44 + w <= right ? r.x + 44 : r.x - w - 12)}px`;
    pop.style.top = `${Math.max(BAR + 8, Math.min(innerHeight - hgt - 8, r.y - hgt / 2))}px`;
  }
  if (!screens) { fit(); return; }
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids.flat().filter((k) => k != null && k !== false)); return el; };
  const pop = $('pop'), side = $('side'), list = $('list'), who = $('who');
  const where = Object.fromEntries(screens.map((s) => [s.id, s]));
  const hue = (name) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const avatar = (c, cls = 'av') => h('span', { className: cls, style: c.owner ? '' : `background:hsl(${hue(c.author)} 55% 52%)`, textContent: initials(c.author), title: c.author });
  const ago = (t) => { const s = (Date.now() - t) / 1000, f = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' }); return s < 60 ? 'agora' : s < 3600 ? f.format(-Math.round(s / 60), 'minute') : s < 86400 ? f.format(-Math.round(s / 3600), 'hour') : f.format(-Math.round(s / 86400), 'day'); };
  const pinOf = (id) => { const c = all.find((k) => k.id === id), s = c && where[c.screen]; return s && { wx: s.x + c.x, wy: s.y + c.y }; };
  let me = localStorage.getItem('pena-name') ?? '';

  // the live connection: reconnects until the link is removed
  let ws, pending = [];
  const send = (m) => (ws?.readyState === 1 ? ws.send(JSON.stringify(m)) : pending.push(m));
  (function connect() {
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${location.pathname}/live`);
    ws.onopen = () => { send({ type: 'hello', name: me }); pending.splice(0).forEach(send); };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'all') { all = m.comments; render(); }
      if (m.type === 'viewers') {
        who.replaceChildren(...m.names.filter(Boolean).slice(0, 3).map((author) => avatar({ author })), m.names.length > 1 ? h('small', { textContent: `${m.names.length} vendo agora` }) : '');
      }
      if (m.type === 'error') alert(m.message);
    };
    ws.onclose = (e) => { if (e.code !== 1000) setTimeout(connect, 3000); };
  })();

  function render() {
    const threads = all.filter((c) => !c.parent), openCount = threads.filter((c) => !c.resolved).length;
    $('count').textContent = openCount ? ` · ${openCount}` : '';
    $('f-open').textContent = `Abertos ${openCount}`;
    $('f-done').textContent = `Resolvidos ${threads.length - openCount}`;
    $('f-open').classList.toggle('on', filter === 'open'); $('f-done').classList.toggle('on', filter === 'done');
    // pins live in the world, so they pan and zoom with the screens; resolved ones only while listed
    for (const p of world.querySelectorAll('.pin:not(.new)')) p.remove();
    for (const c of threads) {
      const at = pinOf(c.id);
      if (!at || (c.resolved && filter !== 'done')) continue;
      const n = all.filter((r) => r.parent === c.id).length;
      world.append(h('button', { className: `pin${c.id === open ? ' on' : ''}${c.resolved ? ' done' : ''}`, style: `left:${at.wx}px;top:${at.wy}px;${c.owner ? '' : `--c:hsl(${hue(c.author)} 55% 52%)`}`, title: c.author, onclick: () => show(c.id) },
        initials(c.author), n ? h('i', { textContent: n + 1 }) : ''));
    }
    const shown = threads.filter((c) => !c.resolved === (filter === 'open')).reverse();
    list.replaceChildren(...shown.map((c) => h('button', { className: `item${c.id === open ? ' on' : ''}`, onclick: () => show(c.id, true) },
      h('div', { className: 'line' }, avatar(c), h('b', { textContent: c.author }), h('small', { textContent: `${where[c.screen]?.name ?? 'Tela removida'} · ${ago(c.at)}` })),
      h('p', { textContent: c.text }),
      ((n) => n > 0 && h('small', { className: 'replies', textContent: n === 1 ? '1 resposta' : `${n} respostas` }))(all.filter((r) => r.parent === c.id).length))));
    if (!shown.length) list.append(h('p', { className: 'empty', textContent: filter === 'open' ? 'Nenhum comentário aberto. Clique em Comentar e depois numa tela.' : 'Nada resolvido ainda.' }));
    if (open && !all.some((c) => c.id === open)) close();
    else if (open) thread(open);
  }

  const nameField = () => !me && h('label', {}, h('span', { textContent: 'Seu nome' }), h('input', { name: 'author', required: true, maxLength: 60, autocomplete: 'name' }));
  const note = () => !me && h('small', { className: 'hint', textContent: 'Seu nome aparece para o autor e para quem tem o link. Fica salvo neste navegador.' });
  // one form for new threads and replies: ⌘/Ctrl+Enter sends
  function form(placeholder, label, submit) {
    const text = h('textarea', { name: 'text', required: true, maxLength: 4000, placeholder, rows: 2 });
    const f = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const author = f.author?.value.trim() || me;
      if (!author || !text.value.trim()) return;
      if (author !== me) { me = author; localStorage.setItem('pena-name', me); send({ type: 'hello', name: me }); }
      submit({ author, text: text.value.trim() });
      text.value = '';
    } }, nameField(), text, note(), h('div', { className: 'actions' }, h('small', { textContent: '⌘ Enter' }), h('button', { className: 'primary', textContent: label })));
    text.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) f.requestSubmit(); };
    return f;
  }
  const head = (title) => h('div', { className: 'head' }, h('b', { textContent: title }), h('button', { className: 'icon', title: 'Fechar (Esc)', textContent: '✕', onclick: close }));

  function thread(id) {
    const c = all.find((k) => k.id === id), replies = all.filter((r) => r.parent === id);
    const msg = (m) => h('div', { className: 'msg' }, avatar(m), h('div', {}, h('div', { className: 'line' }, h('b', { textContent: m.author }), h('small', { className: m.owner ? 'author' : '', textContent: `${m.owner ? 'autor · ' : ''}${ago(m.at)}` })), h('p', { textContent: m.text })));
    const keep = pop.querySelector('textarea')?.value; // a live update must not eat what is being typed
    pop.replaceChildren(head(`${where[c.screen]?.name ?? 'Comentário'}${c.resolved ? ' · resolvido' : ''}`), h('div', { className: 'msgs' }, msg(c), replies.map(msg)),
      form('Responder…', 'Responder', (m) => send({ type: 'add', parent: id, ...m })));
    if (keep) pop.querySelector('textarea').value = keep;
    pop.hidden = false;
    place();
  }
  function show(id, center) {
    draft = null; open = id; setAdding(false);
    if (innerWidth < 640 && !side.hidden) $('toggle').onclick(); // phones: the screen with the sheet, not the list
    const at = pinOf(id);
    if (center && at) { x = innerWidth / 2 - at.wx * z - (innerWidth > 640 ? 160 : 0); y = (innerWidth > 640 ? innerHeight / 2 : innerHeight * 0.3) - at.wy * z; draw(); }
    render();
  }
  function close() { open = null; draft = null; pop.hidden = true; pop.replaceChildren(); world.querySelector('.pin.new')?.remove(); render(); }
  function setAdding(on) { adding = on; document.body.classList.toggle('adding', on); $('add').classList.toggle('on', on); }
  // a click in comment mode: the point on the screen under it becomes a new thread
  function startAt(cx, cy) {
    const wx = (cx - x) / z, wy = (cy - y) / z;
    const s = screens.find((k) => wx >= k.x && wy >= k.y && wx <= k.x + k.w && wy <= k.y + k.h);
    if (!s) return;
    open = null; draft = { wx, wy };
    for (const p of world.querySelectorAll('.pin.new')) p.remove();
    world.append(h('span', { className: 'pin new', style: `left:${wx}px;top:${wy}px`, textContent: '+' }));
    pop.replaceChildren(head(`Novo comentário em ${s.name}`), form('Escreva um comentário…', 'Comentar', (m) => {
      send({ type: 'add', screen: s.id, x: Math.round(wx - s.x), y: Math.round(wy - s.y), ...m });
      setAdding(false); close();
    }));
    pop.hidden = false;
    place();
    pop.querySelector(me ? 'textarea' : 'input').focus();
  }
  $('add').onclick = () => setAdding(!adding);
  $('toggle').onclick = () => { side.hidden = !side.hidden; $('toggle').classList.toggle('on', !side.hidden); };
  $('side-close').onclick = $('toggle').onclick;
  $('f-open').onclick = () => { filter = 'open'; render(); };
  $('f-done').onclick = () => { filter = 'done'; render(); };
  if (innerWidth < 640) $('toggle').onclick(); // phones start on the screens
  render();
  fit();
}

// items: [{ id, x, y, w, h, src, name }] in canvas units; font: a data: url of Instrument Sans; comments: the page
// talks to the Worker's comment socket (off: a plain read-only page)
export function snapshotHtml(title, items, { font, comments = false } = {}) {
  const left = Math.min(...items.map((i) => i.x)), top = Math.min(...items.map((i) => i.y));
  const W = Math.max(...items.map((i) => i.x + i.w)) - left, H = Math.max(...items.map((i) => i.y + i.h)) - top;
  const screens = items.map((i) => `<figure style="left:${i.x - left}px;top:${i.y - top}px;width:${i.w}px;height:${i.h}px"><figcaption>${esc(i.name)}</figcaption><img src="${esc(i.src)}" alt="${esc(i.name)}" draggable="false"></figure>`).join('\n');
  // JSON inside <script>: no "</script>" can close it early
  const where = comments ? JSON.stringify(items.map((i) => ({ id: String(i.id), name: i.name, x: i.x - left, y: i.y - top, w: i.w, h: i.h }))).replace(/</g, '\\u003c') : 'null';
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
${font ? `@font-face{font-family:'Instrument Sans';src:url(${font}) format('woff2');font-weight:400 700}` : ''}
:root{--background:#0C0D10;--card:#18191E;--foreground:#F5F6F8;--muted:#A5ABBB;--border:#30323A;--hover:#30323A;--primary:#8EAFFF;--on-primary:#0C0D10;--accent:#1E2A47;--ok:#3FB950;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--background:#ECEEF2;--card:#FFFFFF;--foreground:#16181F;--muted:#555F72;--border:#DCE0E8;--hover:#E3E7EF;--primary:#2754CC;--on-primary:#FFFFFF;--accent:#E4EBFB;color-scheme:light}}
html,body{margin:0;height:100%;overflow:hidden;background:var(--background);color:var(--foreground);touch-action:none;cursor:grab;font:13px 'Instrument Sans',system-ui,sans-serif}
body.adding{cursor:crosshair}
#v{position:fixed;inset:0;overflow:hidden}
#w{position:absolute;top:0;left:0;transform-origin:0 0}
figure{position:absolute;margin:0}
img{display:block;width:100%;height:100%;user-select:none}
figcaption{position:absolute;bottom:100%;left:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(12px / var(--z,1));line-height:2;color:var(--muted)}
button{font:inherit;color:inherit;cursor:pointer}
header{position:fixed;inset:0 0 auto;height:48px;display:flex;align-items:center;gap:12px;padding:0 16px;box-sizing:border-box;background:var(--card);border-bottom:1px solid var(--border);cursor:default;z-index:3}
header b{font-size:15px;color:var(--primary)}
header span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
header small{white-space:nowrap;font-size:12px;color:var(--muted)}
header small:last-child{margin-left:auto}
header i{width:1px;height:20px;background:var(--border)}
header .grow{flex:1}
header button{display:flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:none;font-weight:500;white-space:nowrap}
header button:hover{background:var(--hover)}
header button.on{background:var(--accent);border-color:var(--primary);color:var(--primary)}
#add.on{background:var(--primary);color:var(--on-primary)}
#who{display:flex;align-items:center}#who .av{outline:2px solid var(--card)}#who .av+.av{margin-left:-6px}#who small{margin-left:8px}
nav{position:fixed;right:16px;bottom:16px;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:12px;cursor:default}
nav button{min-width:32px;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;font-weight:500}
nav button:hover{background:var(--hover)}
nav output{min-width:46px;text-align:center;font-size:12px;color:var(--muted)}
body:has(aside:not([hidden])) nav{right:356px}
.av{display:inline-grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:var(--primary);color:#fff;font-size:10px;font-weight:700}
.pin{position:absolute;display:grid;place-items:center;width:30px;height:30px;padding:0;border:2px solid #fff;border-radius:15px 15px 15px 3px;background:var(--c,var(--primary));color:#fff;font-size:11px;font-weight:700;box-shadow:0 2px 8px #0006;transform:translateY(-100%) scale(calc(1 / var(--z,1)));transform-origin:0 100%;cursor:pointer}
.pin.on{width:38px;height:38px;border-radius:19px 19px 19px 5px;outline:3px solid var(--primary);outline-offset:1px}
.pin.done{--c:var(--ok)}
.pin.new{background:var(--card);border-color:var(--primary);color:var(--primary);font-size:16px}
.pin i{position:absolute;top:-6px;right:-8px;min-width:16px;height:16px;border-radius:8px;background:var(--foreground);color:var(--background);font:700 10px/16px system-ui;font-style:normal}
#pop{position:fixed;z-index:4;width:320px;max-height:calc(100vh - 64px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:0 12px 32px #0008;cursor:default;overflow:hidden}
#pop[hidden],aside[hidden]{display:none}
.head{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 8px 0 14px;border-bottom:1px solid var(--border)}
.head b{flex:1;font-size:14px}
button.icon{width:32px;height:32px;border:0;border-radius:8px;background:none;color:var(--muted)}
button.icon:hover{background:var(--hover)}
.msgs{display:flex;flex-direction:column;gap:14px;padding:14px;overflow-y:auto}
.msg{display:flex;gap:10px}.msg>div{min-width:0}
.line{display:flex;align-items:center;gap:6px;min-width:0}
.line b{white-space:nowrap}.line small{color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
small.author{color:var(--primary)}
p{margin:3px 0 0;line-height:1.45;overflow-wrap:anywhere;white-space:pre-wrap}
form{display:flex;flex-direction:column;gap:10px;padding:0 14px 14px}
.head+form{padding-top:14px}
label{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
input,textarea{box-sizing:border-box;width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:10px;background:var(--background);color:var(--foreground);font:inherit;font-size:14px;resize:none}
input:focus,textarea:focus{outline:2px solid var(--primary);outline-offset:-1px}
.hint{color:var(--muted);font-size:12px;line-height:1.4}
.actions{display:flex;align-items:center;gap:8px}.actions small{flex:1;color:var(--muted);font:11px ui-monospace,monospace}
.primary{height:32px;padding:0 14px;border:0;border-radius:8px;background:var(--primary);color:var(--on-primary);font-weight:600}
aside{position:fixed;z-index:3;top:48px;right:0;bottom:0;width:340px;display:flex;flex-direction:column;box-sizing:border-box;background:var(--card);border-left:1px solid var(--border);cursor:default}
aside .head{min-height:52px;border:0}
.filters{display:flex;gap:6px;padding:0 16px 12px;border-bottom:1px solid var(--border)}
.filters button{height:28px;padding:0 10px;border:1px solid var(--border);border-radius:8px;background:none;font-size:12px}
.filters button.on{background:var(--accent);border-color:var(--primary);color:var(--primary)}
#list{flex:1;overflow-y:auto}
.item{display:flex;flex-direction:column;gap:4px;width:100%;padding:12px 16px;border:0;border-bottom:1px solid var(--border);background:none;text-align:left}
.item:hover{background:var(--hover)}.item.on{background:var(--accent)}
.item .av{width:20px;height:20px;font-size:9px}
.replies{color:var(--primary);font-size:12px;font-weight:500}
.empty{padding:24px 16px;color:var(--muted)}
@media (max-width:640px){
  header{gap:8px;padding:0 8px 0 12px}header>b,header>i,header>small,#who,.label{display:none}
  #pop{left:0!important;right:0;top:auto!important;bottom:0;width:auto;max-height:55vh;border-radius:20px 20px 0 0}
  aside{width:auto;left:0}
  body:has(aside:not([hidden])) nav{right:16px}
}
</style>
</head>
<body>
<div id="v"><div id="w">
${screens}
</div></div>
<header><b>Pena</b><i></i><span>${esc(title)}</span><small>Somente leitura</small>${comments ? `<span class="grow"></span><span id="who"></span><button id="add" title="Comentar (C)">✚ <span class="label">Comentar</span></button><button id="toggle" class="on" title="Comentários">💬<span class="label">&nbsp;Comentários</span><span id="count"></span></button>` : ''}</header>
<nav><button id="out" aria-label="Diminuir zoom">−</button><output id="level"></output><button id="in" aria-label="Aumentar zoom">+</button><button id="fit">Ajustar</button></nav>
${comments ? `<aside id="side"><div class="head"><b>Comentários</b><button class="icon" id="side-close" title="Fechar">✕</button></div><div class="filters"><button id="f-open"></button><button id="f-done"></button></div><div id="list"></div></aside><div id="pop" hidden></div>` : ''}
<script>(${viewer})(${W},${H},${where})</script>
</body>
</html>
`;
}
