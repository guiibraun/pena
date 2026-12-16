// The page behind a share link: each shared screen as an image, where it sits on the canvas, with pan and zoom, dressed
// like the editor (docs/v2/layout.pen tokens). Self-contained (images and font inline); the .pen itself never leaves.
// With comments on (docs/v2/layout.pen 64-66): pins anywhere on the canvas, threads, edit/delete, and a live socket.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (paths, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

// Runs in the shared page (serialized with toString), so it can't use anything from this module.
// screens: [{ id, x, y, w, h }] in snapshot world space, or null when the link takes no comments.
// ox, oy: editor canvas origin of (0, 0) in snapshot world space, so canvas comments map 1:1 back to the editor.
function viewer(W, H, screens, ox = 0, oy = 0) {
  const BAR = 48, world = document.getElementById('w'), level = document.getElementById('level'), loader = document.getElementById('loader');
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    reopen: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  };
  const ico = (name, size = 14) => {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.85');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONS[name] ?? '';
    return s;
  };

  let x = 0, y = 0, z = 1, lastZ = -1, raf = 0, anim = 0, popW = 320, popH = 200;
  const paint = () => {
    raf = 0;
    world.style.transform = `translate3d(${x}px,${y}px,0) scale(${z})`;
    if (z !== lastZ) { lastZ = z; world.style.setProperty('--z', z); level.textContent = `${Math.round(z * 100)}%`; }
    place(false);
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };
  const stopAnim = () => { if (anim) { cancelAnimationFrame(anim); anim = 0; } };
  const go = (tx, ty, tz, animate = true) => {
    stopAnim();
    if (!animate || reduced()) { x = tx; y = ty; z = tz; paint(); return; }
    const sx = x, sy = y, sz = z, t0 = performance.now(), dur = 260;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur), e = 1 - (1 - p) ** 3;
      x = sx + (tx - sx) * e; y = sy + (ty - sy) * e; z = sz + (tz - sz) * e;
      paint();
      anim = p < 1 ? requestAnimationFrame(step) : 0;
    };
    anim = requestAnimationFrame(step);
  };
  const fit = (animate = false) => {
    const vw = innerWidth - (innerWidth > 640 && document.querySelector('aside:not(.off)') ? 340 : 0);
    const tz = Math.min(1, (vw - 96) / W, (innerHeight - BAR - 128) / H);
    go((vw - W * tz) / 2, BAR + (innerHeight - BAR - H * tz) / 2, tz, animate);
  };
  const zoom = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    stopAnim();
    const next = Math.min(8, Math.max(0.02, z * f)), k = next / z;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = next; schedule();
  };
  const zoomTo = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    const next = Math.min(8, Math.max(0.02, z * f)), k = next / z;
    go(cx - (cx - x) * k, cy - (cy - y) * k, next, true);
  };
  const pan = (dx, dy) => { stopAnim(); x += dx; y += dy; schedule(); };

  const UI = 'nav, header, aside, #pop, .pin';
  addEventListener('wheel', (e) => { if (e.target.closest('aside, #pop')) return; e.preventDefault(); if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); else pan(-e.deltaX, -e.deltaY); }, { passive: false });
  const pts = new Map(); // one pointer drags, two pinch
  let moved = 0;
  const mid = () => { const [a, b = a] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  addEventListener('pointerdown', (e) => {
    if (!e.target.closest(UI)) { stopAnim(); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; }
  });
  addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const before = mid();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = mid();
    moved += Math.abs(now.x - before.x) + Math.abs(now.y - before.y);
    if (moved >= 4 && !adding) document.body.classList.add('dragging');
    pan(now.x - before.x, now.y - before.y);
    if (before.d && now.d) zoom(now.d / before.d, now.x, now.y);
  });
  const release = (e) => {
    const had = pts.delete(e.pointerId);
    if (!pts.size) document.body.classList.remove('dragging');
    return had;
  };
  addEventListener('pointercancel', release);
  addEventListener('pointerup', (e) => {
    if (release(e) && moved < 5 && adding && !pts.size) startAt(e.clientX, e.clientY); // a click, not a drag
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    const move = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    if (move) pan(...move); else if (e.key === '+' || e.key === '=') zoomTo(1.25); else if (e.key === '-') zoomTo(0.8); else if (e.key === '0') fit(true);
    else if (screens && (e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey) setAdding(!adding);
    else if (e.key === 'Escape') { setAdding(false); close(); }
  });
  for (const [id, run] of [['in', () => zoomTo(1.25)], ['out', () => zoomTo(0.8)], ['fit', () => fit(true)]]) document.getElementById(id).onclick = run;
  addEventListener('resize', () => fit(false));

  // reveal smoothly once framed & images decoded (no unzoomed first-paint flash)
  const reveal = () => {
    const imgs = [...world.querySelectorAll('img')].map((i) => i.decode?.().catch(() => {}));
    Promise.race([Promise.all(imgs), new Promise((r) => setTimeout(r, 180))]).then(() => requestAnimationFrame(() => {
      world.classList.add('ready');
      if (loader) { loader.classList.add('out'); setTimeout(() => loader.remove(), reduced() ? 0 : 220); }
    }));
  };

  // ---- comments
  let adding = false, open = null, draft = null, all = [], filter = 'open', editing = null, confirmDel = null;
  function place(measure = true) {
    if (!open && !draft) return;
    const p = pop.firstChild && (draft ?? pinOf(open)), r = p && { x: x + p.wx * z, y: y + p.wy * z };
    if (!r || innerWidth < 640) { pop.style.transform = ''; return; } // phones: bottom sheet
    if (measure) { popW = pop.offsetWidth || 320; popH = pop.offsetHeight || 200; }
    const right = innerWidth - (side.classList.contains('off') ? 0 : 340) - 8;
    const px = Math.round(Math.max(8, r.x + 44 + popW <= right ? r.x + 44 : r.x - popW - 12));
    const py = Math.round(Math.max(BAR + 8, Math.min(innerHeight - popH - 8, r.y - popH / 2)));
    pop.style.transform = `translate3d(${px}px,${py}px,0)`;
  }
  if (!screens) { fit(false); reveal(); return; }
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids.flat().filter((k) => k != null && k !== false)); return el; };
  const pop = $('pop'), side = $('side'), list = $('list'), who = $('who');
  const where = Object.fromEntries(screens.map((s) => [s.id, s]));
  const hue = (name) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const avatar = (c, cls = 'av') => h('span', { className: cls, style: c.owner ? '' : `background:hsl(${hue(c.author)} 55% 52%)`, textContent: initials(c.author), title: c.author });
  const ago = (t) => { const s = (Date.now() - t) / 1000, f = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' }); return s < 60 ? 'agora' : s < 3600 ? f.format(-Math.round(s / 60), 'minute') : s < 86400 ? f.format(-Math.round(s / 3600), 'hour') : f.format(-Math.round(s / 86400), 'day'); };
  const pinOf = (id) => {
    const c = all.find((k) => k.id === id);
    if (!c) return null;
    if (!c.screen) return { wx: c.x - ox, wy: c.y - oy };
    const s = where[c.screen];
    return s && { wx: s.x + c.x, wy: s.y + c.y };
  };
  const placeName = (c) => (c.screen ? (where[c.screen]?.name ?? 'Tela removida') : 'Canvas');
  let me = localStorage.getItem('pena-name') ?? '';
  let uid = localStorage.getItem('pena-uid');
  if (!uid) { uid = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('pena-uid', uid); }

  // the live connection: reconnects until the link is removed
  let ws, pending = [];
  const send = (m) => (ws?.readyState === 1 ? ws.send(JSON.stringify(m)) : pending.push(m));
  (function connect() {
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${location.pathname}/live`);
    ws.onopen = () => { send({ type: 'hello', name: me, uid }); pending.splice(0).forEach(send); };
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
        h('span', { className: 'pin-b' }, initials(c.author), n ? h('i', { textContent: n + 1 }) : '')));
    }
    const shown = threads.filter((c) => !c.resolved === (filter === 'open')).reverse();
    list.replaceChildren(...shown.map((c) => h('button', { className: `item${c.id === open ? ' on' : ''}`, onclick: () => show(c.id, true) },
      h('div', { className: 'line' }, avatar(c), h('b', { textContent: c.author }), h('small', { textContent: `${placeName(c)} · ${ago(c.at)}` })),
      h('p', { textContent: c.text }),
      ((n) => n > 0 && h('small', { className: 'replies', textContent: n === 1 ? '1 resposta' : `${n} respostas` }))(all.filter((r) => r.parent === c.id).length))));
    if (!shown.length) list.append(h('p', { className: 'empty', textContent: filter === 'open' ? 'Nenhum comentário aberto. Clique em Comentar e depois em qualquer ponto.' : 'Nada resolvido ainda.' }));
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
      if (author !== me) { me = author; localStorage.setItem('pena-name', me); send({ type: 'hello', name: me, uid }); }
      submit({ author, text: text.value.trim() });
      text.value = '';
    } }, nameField(), text, note(), h('div', { className: 'actions' }, h('small', { textContent: '⌘ Enter' }), h('button', { className: 'primary', textContent: label })));
    text.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) f.requestSubmit(); };
    return f;
  }
  const head = (title, ...extra) => h('div', { className: 'head' }, h('b', { textContent: title }), ...extra, h('button', { className: 'icon', title: 'Fechar (Esc)', ariaLabel: 'Fechar', onclick: close }, ico('x', 15)));

  function openPop(fresh) {
    if (fresh) { pop.classList.remove('in'); pop.hidden = false; place(true); requestAnimationFrame(() => pop.classList.add('in')); }
    else { pop.hidden = false; pop.classList.add('in'); place(true); }
  }

  function msgNode(m) {
    const isEdit = editing === m.id;
    const delBtn = confirmDel === m.id
      ? h('button', { className: 'danger', textContent: 'Excluir?', onclick: (e) => { e.stopPropagation(); confirmDel = null; send({ type: 'delete', id: m.id }); } })
      : h('button', { className: 'mini', title: 'Excluir', ariaLabel: 'Excluir', onclick: (e) => { e.stopPropagation(); confirmDel = m.id; thread(open); } }, ico('trash', 13));
    const acts = m.mine && !isEdit && h('span', { className: 'msg-act' },
      h('button', { className: 'mini', title: 'Editar', ariaLabel: 'Editar', onclick: (e) => { e.stopPropagation(); editing = m.id; confirmDel = null; thread(open); pop.querySelector('.edit-box textarea')?.focus(); } }, ico('pencil', 13)),
      delBtn);
    let body;
    if (isEdit) {
      const ta = h('textarea', { value: m.text, maxLength: 4000, rows: 2 });
      const save = () => { const v = ta.value.trim(); if (v && v !== m.text) send({ type: 'edit', id: m.id, text: v }); editing = null; thread(open); };
      const cancel = () => { editing = null; thread(open); };
      ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
      body = h('div', { className: 'edit-box' }, ta, h('div', { className: 'actions' },
        h('small', { textContent: '⌘ Enter' }),
        h('button', { className: 'ghost', type: 'button', textContent: 'Cancelar', onclick: cancel }),
        h('button', { className: 'primary', type: 'button', textContent: 'Salvar', onclick: save })));
    } else {
      body = h('p', { textContent: m.text });
    }
    const meta = `${m.owner ? 'autor · ' : ''}${ago(m.at)}${m.edited ? ' · editado' : ''}`;
    return h('div', { className: 'msg' }, avatar(m), h('div', {},
      h('div', { className: 'line' }, h('b', { textContent: m.author }), h('small', { className: m.owner ? 'author' : '', textContent: meta }), acts),
      body));
  }

  function thread(id) {
    const c = all.find((k) => k.id === id), replies = all.filter((r) => r.parent === id);
    const same = pop.dataset.tid === id && !pop.hidden;
    const msgs = h('div', { className: 'msgs' }, msgNode(c), replies.map(msgNode));
    const resBtn = h('button', {
      className: `icon${c.resolved ? ' done' : ''}`,
      title: c.resolved ? 'Reabrir' : 'Resolver',
      ariaLabel: c.resolved ? 'Reabrir' : 'Resolver',
      onclick: () => send({ type: 'resolve', id: c.id, resolved: !c.resolved }),
    }, ico(c.resolved ? 'reopen' : 'check', 15));
    const header = head(`${placeName(c)}${c.resolved ? ' · resolvido' : ''}`, resBtn);
    if (same && pop.querySelector('.msgs') && pop.querySelector('.head')) {
      pop.querySelector('.head').replaceWith(header);
      pop.querySelector('.msgs').replaceWith(msgs);
      place(true);
      return;
    }
    pop.dataset.tid = id;
    pop.replaceChildren(header, msgs,
      form('Responder…', 'Responder', (m) => send({ type: 'add', parent: id, ...m })));
    openPop(!same);
  }
  function show(id, center) {
    draft = null; open = id; editing = null; confirmDel = null; setAdding(false);
    if (innerWidth < 640 && !side.classList.contains('off')) toggleSide(); // phones: screen with bottom sheet
    const at = pinOf(id);
    if (center && at) {
      const sideW = innerWidth > 640 && !side.classList.contains('off') ? 340 : 0;
      go((innerWidth - sideW) / 2 - at.wx * z, (innerWidth > 640 ? innerHeight / 2 : innerHeight * 0.3) - at.wy * z, z, true);
    }
    render();
  }
  function close() { open = null; draft = null; editing = null; confirmDel = null; pop.dataset.tid = ''; pop.classList.remove('in'); pop.hidden = true; pop.replaceChildren(); world.querySelector('.pin.new')?.remove(); render(); }
  function setAdding(on) { adding = on; document.body.classList.toggle('adding', on); $('add').classList.toggle('on', on); }
  // a click in comment mode: inside a screen anchors to it; outside anchors to the canvas
  function startAt(cx, cy) {
    const wx = (cx - x) / z, wy = (cy - y) / z;
    const s = screens.find((k) => wx >= k.x && wy >= k.y && wx <= k.x + k.w && wy <= k.y + k.h);
    open = null; editing = null; confirmDel = null; draft = { wx, wy };
    for (const p of world.querySelectorAll('.pin.new')) p.remove();
    world.append(h('span', { className: 'pin new', style: `left:${wx}px;top:${wy}px` }, h('span', { className: 'pin-b' }, ico('plus', 15))));
    pop.dataset.tid = '';
    pop.replaceChildren(head(s ? `Novo comentário em ${s.name}` : 'Novo comentário'), form('Escreva um comentário…', 'Comentar', (m) => {
      send({ type: 'add', screen: s ? s.id : null, x: Math.round(s ? wx - s.x : ox + wx), y: Math.round(s ? wy - s.y : oy + wy), ...m });
      setAdding(false); close();
    }));
    openPop(true);
    pop.querySelector(me ? 'textarea' : 'input').focus();
  }
  const toggleSide = () => {
    const off = side.classList.toggle('off');
    side.setAttribute('aria-hidden', off ? 'true' : 'false');
    $('toggle').classList.toggle('on', !off);
    place(false);
  };
  $('add').onclick = () => setAdding(!adding);
  $('toggle').onclick = toggleSide;
  $('side-close').onclick = toggleSide;
  $('f-open').onclick = () => { filter = 'open'; render(); };
  $('f-done').onclick = () => { filter = 'done'; render(); };
  if (innerWidth < 640) toggleSide(); // phones start on the screens
  render();
  fit(false);
  reveal();
}

// items: [{ id, x, y, w, h, src, name }] in canvas units; font: a data: url of Instrument Sans; comments: the page
// talks to the Worker's comment socket (off: a plain read-only page)
export function snapshotHtml(title, items, { font, comments = false } = {}) {
  const left = Math.min(...items.map((i) => i.x)), top = Math.min(...items.map((i) => i.y));
  const W = Math.max(...items.map((i) => i.x + i.w)) - left, H = Math.max(...items.map((i) => i.y + i.h)) - top;
  const screens = items.map((i) => `<figure style="left:${i.x - left}px;top:${i.y - top}px;width:${i.w}px;height:${i.h}px"><figcaption>${esc(i.name)}</figcaption><img src="${esc(i.src)}" alt="${esc(i.name)}" draggable="false"></figure>`).join('\n');
  // JSON inside <script>: no "</script>" can close it early
  const where = comments ? JSON.stringify(items.map((i) => ({ id: String(i.id), name: i.name, x: i.x - left, y: i.y - top, w: i.w, h: i.h }))).replace(/</g, '\\u003c') : 'null';
  const icAdd = svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h7"/><path d="M16 5h6"/><path d="M19 2v6"/>', 15);
  const icComments = svg('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>', 15);
  const icClose = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 15);
  const icMinus = svg('<path d="M5 12h14"/>', 14);
  const icPlus = svg('<path d="M5 12h14"/><path d="M12 5v14"/>', 14);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
${font ? `@font-face{font-family:'Instrument Sans';src:url(${font}) format('woff2');font-weight:400 700}` : ''}
:root{--background:#0C0D10;--card:#18191E;--foreground:#F5F6F8;--muted:#A5ABBB;--border:#30323A;--hover:#30323A;--primary:#8EAFFF;--on-primary:#0C0D10;--accent:#1E2A47;--ok:#3FB950;--danger:#F87171;--ease:cubic-bezier(.23,1,.32,1);color-scheme:dark}
@media (prefers-color-scheme:light){:root{--background:#ECEEF2;--card:#FFFFFF;--foreground:#16181F;--muted:#555F72;--border:#DCE0E8;--hover:#E3E7EF;--primary:#2754CC;--on-primary:#FFFFFF;--accent:#E4EBFB;--danger:#DC2626;color-scheme:light}}
html,body{margin:0;height:100%;overflow:hidden;background:var(--background);color:var(--foreground);touch-action:none;cursor:grab;font:13px 'Instrument Sans',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
body.dragging{cursor:grabbing;user-select:none}
body.adding{cursor:crosshair}
#loader{position:fixed;inset:0;z-index:9;display:grid;place-items:center;background:var(--background);transition:opacity 200ms var(--ease)}
#loader.out{opacity:0;pointer-events:none}
.spin{width:22px;height:22px;border:2px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:sp .7s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
#v{position:fixed;inset:0;overflow:hidden}
#w{position:absolute;top:0;left:0;transform-origin:0 0;will-change:transform;opacity:0}
#w.ready{opacity:1;transition:opacity 200ms var(--ease)}
figure{position:absolute;margin:0}
img{display:block;width:100%;height:100%;user-select:none}
figcaption{position:absolute;bottom:100%;left:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(12px / var(--z,1));line-height:2;color:var(--muted)}
button{font:inherit;color:inherit;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:background-color 140ms var(--ease),border-color 140ms var(--ease),color 140ms var(--ease),transform 120ms var(--ease),opacity 140ms var(--ease)}
button:active{transform:scale(.97)}
button svg{display:block;flex:none}
header{position:fixed;inset:0 0 auto;height:48px;display:flex;align-items:center;gap:12px;padding:0 16px;box-sizing:border-box;background:var(--card);border-bottom:1px solid var(--border);cursor:default;z-index:3}
header b{font-size:15px;color:var(--primary)}
header span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
header small{white-space:nowrap;font-size:12px;color:var(--muted)}
header small:last-child{margin-left:auto}
header i{width:1px;height:20px;background:var(--border)}
header .grow{flex:1}
header button{display:flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:none;font-weight:500;white-space:nowrap}
header button.on{background:var(--accent);border-color:var(--primary);color:var(--primary)}
#add.on{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
#count{font-variant-numeric:tabular-nums}
#who{display:flex;align-items:center}#who .av{outline:2px solid var(--card)}#who .av+.av{margin-left:-6px}#who small{margin-left:8px}
nav{position:fixed;right:16px;bottom:16px;z-index:2;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:0 4px 16px #0003;cursor:default;transition:transform 220ms var(--ease)}
nav button{display:grid;place-items:center;min-width:32px;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;font-weight:500}
nav output{min-width:46px;text-align:center;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
body:has(aside:not(.off)) nav{transform:translateX(-340px)}
.av{display:inline-grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:var(--primary);color:#fff;font-size:10px;font-weight:700}
.pin{position:absolute;padding:0;border:0;background:none;transform:translateY(-100%) scale(calc(1 / var(--z,1)));transform-origin:0 100%;cursor:pointer;transition:none}
.pin:active{transform:translateY(-100%) scale(calc(1 / var(--z,1)))}
.pin-b{position:relative;display:grid;place-items:center;width:30px;height:30px;border:2px solid #fff;border-radius:15px 15px 15px 3px;background:var(--c,var(--primary));color:#fff;font-size:11px;font-weight:700;box-shadow:0 2px 8px #0006;transform-origin:0 100%;transition:transform 160ms var(--ease),box-shadow 160ms var(--ease),background-color 160ms var(--ease)}
.pin:active .pin-b{transform:scale(.94)}
.pin.on .pin-b{transform:scale(1.2);outline:3px solid var(--primary);outline-offset:1px;box-shadow:0 6px 18px #0008}
.pin.done{--c:var(--ok)}
.pin.new .pin-b{background:var(--card);border-color:var(--primary);color:var(--primary)}
.pin i{position:absolute;top:-6px;right:-8px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;background:var(--foreground);color:var(--background);font:700 10px/16px system-ui;font-style:normal;font-variant-numeric:tabular-nums}
#pop{position:fixed;top:0;left:0;z-index:4;width:320px;max-height:calc(100vh - 64px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:0 12px 32px #0008;cursor:default;overflow:hidden;opacity:0;transition:opacity 160ms var(--ease)}
#pop.in{opacity:1}
#pop[hidden]{display:none}
.head{display:flex;align-items:center;gap:4px;min-height:44px;padding:0 8px 0 14px;border-bottom:1px solid var(--border)}
.head b{flex:1;font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button.icon{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:none;color:var(--muted)}
button.icon.done{color:var(--ok)}
.msgs{display:flex;flex-direction:column;gap:14px;padding:14px;overflow-y:auto}
.msg{display:flex;gap:10px}.msg>div{min-width:0;flex:1}
.line{display:flex;align-items:center;gap:6px;min-width:0}
.line b{white-space:nowrap}.line small{color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
small.author{color:var(--primary)}
.msg-act{display:flex;align-items:center;gap:2px;flex:none;opacity:.55;transition:opacity 140ms var(--ease)}
.msg:hover .msg-act,.msg:focus-within .msg-act{opacity:1}
button.mini{display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted)}
button.danger{height:24px;padding:0 8px;border:0;border-radius:6px;background:var(--danger);color:#fff;font-size:11px;font-weight:600}
button.ghost{height:30px;padding:0 10px;border:1px solid var(--border);border-radius:8px;background:none;font-size:12px;font-weight:500}
.edit-box{display:flex;flex-direction:column;gap:8px;margin-top:6px}
p{margin:3px 0 0;line-height:1.45;overflow-wrap:anywhere;white-space:pre-wrap}
form{display:flex;flex-direction:column;gap:10px;padding:0 14px 14px}
.head+form{padding-top:14px}
label{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
input,textarea{box-sizing:border-box;width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:10px;background:var(--background);color:var(--foreground);font:inherit;font-size:14px;resize:none;transition:border-color 140ms var(--ease)}
input:focus,textarea:focus{outline:2px solid var(--primary);outline-offset:-1px}
.hint{color:var(--muted);font-size:12px;line-height:1.4}
.actions{display:flex;align-items:center;gap:8px}.actions small{flex:1;color:var(--muted);font:11px ui-monospace,monospace}
.primary{height:30px;padding:0 14px;border:0;border-radius:8px;background:var(--primary);color:var(--on-primary);font-weight:600}
aside{position:fixed;z-index:3;top:48px;right:0;bottom:0;width:340px;display:flex;flex-direction:column;box-sizing:border-box;background:var(--card);border-left:1px solid var(--border);cursor:default;transform:translateX(0);transition:transform 220ms var(--ease)}
aside.off{transform:translateX(100%);pointer-events:none}
aside .head{min-height:52px;border:0}
.filters{display:flex;gap:6px;padding:0 16px 12px;border-bottom:1px solid var(--border)}
.filters button{height:28px;padding:0 10px;border:1px solid var(--border);border-radius:8px;background:none;font-size:12px;font-variant-numeric:tabular-nums}
.filters button.on{background:var(--accent);border-color:var(--primary);color:var(--primary)}
#list{flex:1;overflow-y:auto}
.item{display:flex;flex-direction:column;gap:4px;width:100%;padding:12px 16px;border:0;border-bottom:1px solid var(--border);background:none;text-align:left}
.item.on{background:var(--accent)}
.item .av{width:20px;height:20px;font-size:9px}
.replies{color:var(--primary);font-size:12px;font-weight:500}
.empty{padding:24px 16px;color:var(--muted)}
@media (hover:hover) and (pointer:fine){
  header button:hover,nav button:hover,button.icon:hover,button.mini:hover,button.ghost:hover,.item:hover{background:var(--hover)}
  #add.on:hover{filter:brightness(1.06);background:var(--primary)}
  .pin:not(.on):hover .pin-b{transform:scale(1.12);box-shadow:0 4px 14px #0007}
}
@media (hover:none){.msg-act{opacity:1}}
@media (max-width:640px){
  header{gap:8px;padding:0 8px 0 12px}header>b,header>i,header>small,#who,.label{display:none}
  #pop{left:0;right:0;top:auto;bottom:0;width:auto;max-height:55vh;border-radius:20px 20px 0 0;transform:translateY(16px);transition:opacity 180ms var(--ease),transform 220ms var(--ease)}
  #pop.in{transform:translateY(0)}
  aside{width:auto;left:0}
  body:has(aside:not(.off)) nav{transform:none}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
</style>
</head>
<body>
<div id="loader" aria-label="Carregando"><i class="spin"></i></div>
<div id="v"><div id="w">
${screens}
</div></div>
<header><b>Pena</b><i></i><span>${esc(title)}</span><small>Somente leitura</small>${comments ? `<span class="grow"></span><span id="who"></span><button id="add" title="Comentar (C)">${icAdd}<span class="label">Comentar</span></button><button id="toggle" class="on" title="Comentários">${icComments}<span class="label">Comentários</span><span id="count"></span></button>` : ''}</header>
<nav><button id="out" aria-label="Diminuir zoom">${icMinus}</button><output id="level"></output><button id="in" aria-label="Aumentar zoom">${icPlus}</button><button id="fit">Ajustar</button></nav>
${comments ? `<aside id="side"><div class="head"><b>Comentários</b><button class="icon" id="side-close" title="Fechar" aria-label="Fechar">${icClose}</button></div><div class="filters"><button id="f-open"></button><button id="f-done"></button></div><div id="list"></div></aside><div id="pop" hidden></div>` : ''}
<script>(${viewer})(${W},${H},${where},${left},${top})</script>
</body>
</html>
`;
}
