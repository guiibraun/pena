// The page behind a share link: each shared screen as an image, viewable either as an infinite Canvas (pan & zoom) or
// in Presentation mode (one screen at a time with clickable prototype hotspots and fullscreen), dressed like the editor
// (docs/v2/layout.pen tokens). Self-contained (images and font inline); the .pen itself never leaves.
// With comments on (docs/v2/layout.pen 64-66): pins in both modes, threads, edit/delete/resolve, and a live socket.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (paths, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

// Runs in the shared page (serialized with toString), so it can't use anything from this module.
// screens: [{ id, name, x, y, w, h, links?: [{ x, y, w, h, target, name }] }] in snapshot world space.
// opts: { comments, ox, oy, mode }
function viewer(W, H, screens, opts = {}) {
  const { comments: hasComments = false, ox = 0, oy = 0, mode: initMode = 'canvas' } = opts;
  const BAR = 48, world = document.getElementById('w'), level = document.getElementById('level'), loader = document.getElementById('loader');
  const stage = document.getElementById('stage'), pnav = document.getElementById('pnav');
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
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids.flat().filter((k) => k != null && k !== false)); return el; };

  // keep the presentation order chosen in Share (flow-ordered or manually reordered)
  // Full-size data URLs stay inert until the screen needs detail.
  const images = [...world.querySelectorAll('figure')].map((fig, i) => {
    const img = fig.querySelector('img');
    return { fig, img, screen: screens[i], full: img.dataset.full || img.src, thumb: img.src, detailed: false };
  });
  function updateImages() {
    const vw = innerWidth, vh = innerHeight;
    const density = Math.min(devicePixelRatio, 2);
    for (const item of images) {
      const { fig, img, screen: s, full, thumb } = item;
      const left = x + s.x * z, top = y + s.y * z;
      const visible = mode === 'canvas' && left < vw && top < vh + 24 &&
        left + s.w * z > 0 && top + s.h * z > 0;
      if (fig.hidden !== !visible) fig.hidden = !visible;
      if (full === thumb) continue;
      const detailed = visible && Math.max(s.w, s.h) * z * density > (item.detailed ? 260 : 320);
      if (detailed !== item.detailed) {
        item.detailed = detailed;
        img.src = detailed ? full : thumb;
      }
    }
  }
  const order = screens;
  let mode = initMode === 'present' ? 'present' : 'canvas', slide = 0, pFrame = null, pScale = 1, pTimer = 0;

  let x = 0, y = 0, z = 1, lastZ = -1, raf = 0, anim = 0, popW = 320, popH = 200;
  const paint = () => {
    raf = 0;
    updateImages();
    world.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    if (z !== lastZ) { lastZ = z; world.style.setProperty('--z', z); level.textContent = `${z < 0.01 ? (z * 100).toFixed(2) : Math.round(z * 100)}%`; }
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
  const sideW = () => (innerWidth > 640 && document.querySelector('aside:not(.off)') ? 340 : 0);
  const fitScale = () => Math.min(1, Math.max(1, innerWidth - sideW() - 96) / W, Math.max(1, innerHeight - BAR - 128) / H);
  // Wide boards may start below 2%. The first pinch must stay continuous from fit.
  const clampZoom = (value) => value >= 0.02 ? Math.min(8, value) : Math.max(Math.min(0.02, fitScale()), value);
  const fit = (animate = false) => {
    const vw = innerWidth - sideW();
    const tz = fitScale();
    go((vw - W * tz) / 2, BAR + (innerHeight - BAR - H * tz) / 2, tz, animate);
  };
  const zoom = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    stopAnim();
    const next = clampZoom(z * f), k = next / z;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = next; schedule();
  };
  const zoomTo = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    const next = clampZoom(z * f), k = next / z;
    go(cx - (cx - x) * k, cy - (cy - y) * k, next, true);
  };
  const pan = (dx, dy) => { stopAnim(); x += dx; y += dy; schedule(); };

  // ---- presentation mode
  function fitSlide() {
    const s = order[slide];
    if (!s || !pFrame) return;
    const vw = innerWidth - sideW(), vh = innerHeight - BAR - 84;
    pScale = Math.min(1, Math.max(0.05, (vw - 48) / s.w), Math.max(0.05, (vh - 32) / s.h));
    pFrame.style.width = `${Math.round(s.w * pScale)}px`;
    pFrame.style.height = `${Math.round(s.h * pScale)}px`;
    place(false);
  }
  function showSlide(i) {
    if (!order.length) return;
    slide = Math.max(0, Math.min(order.length - 1, i));
    const s = order[slide];
    $('p-count').textContent = `${slide + 1} / ${order.length}`;
    $('p-name').textContent = s.name;
    $('p-prev').disabled = slide === 0;
    $('p-next').disabled = slide === order.length - 1;
    const spots = (s.links ?? []).map((l) => h('button', {
      type: 'button', className: 'spot', title: l.name, ariaLabel: l.name,
      style: `left:${(l.x / s.w) * 100}%;top:${(l.y / s.h) * 100}%;width:${(l.w / s.w) * 100}%;height:${(l.h / s.h) * 100}%`,
      onclick: (e) => {
        if (adding) return; // in comment mode, clicking places a pin instead of navigating
        e.stopPropagation();
        const ti = order.findIndex((k) => k.id === l.target);
        if (ti >= 0) showSlide(ti);
      },
    }));
    const frame = h('div', { className: 'pframe' },
      h('img', { src: images[slide].full, alt: s.name, draggable: false }),
      ...spots);
    frame.onclick = (e) => {
      if (e.target.closest('.pin')) return;
      if (adding) return startPresentAt(e.clientX, e.clientY);
      if (spots.length) { // subtle Figma-style hint showing clickable areas
        frame.classList.remove('hint-spots');
        void frame.offsetWidth;
        frame.classList.add('hint-spots');
        clearTimeout(pTimer);
        pTimer = setTimeout(() => frame.classList.remove('hint-spots'), 650);
      }
    };
    pFrame = frame;
    stage.replaceChildren(frame);
    fitSlide();
    if (hasComments) renderPins();
    requestAnimationFrame(() => frame.classList.add('in'));
  }
  function setMode(next) {
    if (next === mode && stage.firstChild) return;
    mode = next;
    const pres = mode === 'present';
    document.body.classList.toggle('presenting', pres);
    $('m-canvas').classList.toggle('on', !pres); $('m-canvas').setAttribute('aria-selected', String(!pres));
    $('m-present').classList.toggle('on', pres); $('m-present').setAttribute('aria-selected', String(pres));
    stage.hidden = !pres; pnav.hidden = !pres;
    if (pres) {
      stopAnim();
      pts.clear();
      updateImages();
      if (hasComments && open) {
        const c = all.find((k) => k.id === open);
        const ti = c?.screen ? order.findIndex((k) => k.id === c.screen) : -1;
        showSlide(ti >= 0 ? ti : slide);
        if (ti < 0) close();
      } else showSlide(slide);
    } else {
      stage.replaceChildren();
      pFrame = null;
      fit(false);
      if (hasComments) renderPins();
    }
    place(true);
  }
  $('m-canvas').onclick = () => setMode('canvas');
  $('m-present').onclick = () => setMode('present');
  $('p-prev').onclick = () => showSlide(slide - 1);
  $('p-next').onclick = () => showSlide(slide + 1);
  const fsBtn = $('p-fs');
  if (document.fullscreenEnabled) fsBtn.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}));
  else fsBtn.hidden = true;

  const UI = 'nav, header, aside, #pop, .pin, #pnav';
  addEventListener('wheel', (e) => {
    if (mode === 'present' || e.target.closest('aside, #pop')) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); else pan(-e.deltaX, -e.deltaY);
  }, { passive: false });
  const pts = new Map(); // one pointer drags, two pinch
  let moved = 0;
  const mid = () => { const [a, b = a] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  addEventListener('pointerdown', (e) => {
    if (mode === 'present') return;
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
    if (release(e) && moved < 5 && adding && !pts.size && mode === 'canvas') startAt(e.clientX, e.clientY);
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    if (hasComments && (e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey) return setAdding(!adding);
    if (e.key === 'Escape') { if (hasComments) { setAdding(false); close(); } return; }
    if (mode === 'present') {
      const d = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
      if (d) { e.preventDefault(); showSlide(slide + d); }
      else if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && document.fullscreenEnabled) fsBtn.click();
      return;
    }
    const move = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    if (move) pan(...move); else if (e.key === '+' || e.key === '=') zoomTo(1.25); else if (e.key === '-') zoomTo(0.8); else if (e.key === '0') fit(true);
  });
  for (const [id, run] of [['in', () => zoomTo(1.25)], ['out', () => zoomTo(0.8)], ['fit', () => fit(true)]]) $(id).onclick = run;
  addEventListener('resize', () => (mode === 'present' ? fitSlide() : fit(false)));

  // reveal smoothly once framed & images decoded (no unzoomed first-paint flash)
  const reveal = () => {
    const imgs = [...document.querySelectorAll('#stage img, #w figure:not([hidden]) img')].map((i) => i.decode?.().catch(() => {}));
    Promise.race([Promise.all(imgs), new Promise((r) => setTimeout(r, 180))]).then(() => requestAnimationFrame(() => {
      world.classList.add('ready');
      if (loader) { loader.classList.add('out'); setTimeout(() => loader.remove(), reduced() ? 0 : 220); }
    }));
  };

  // ---- comments
  let adding = false, open = null, draft = null, all = [], filter = 'open', editing = null, confirmDel = null;
  function pinScreenPos() {
    if (mode === 'present') {
      const s = order[slide];
      if (!s || !pFrame) return null;
      const rect = pFrame.getBoundingClientRect();
      if (draft && draft.screen === s.id) return { x: rect.left + (draft.sx / s.w) * rect.width, y: rect.top + (draft.sy / s.h) * rect.height };
      const c = open && all.find((k) => k.id === open);
      if (c && c.screen === s.id) return { x: rect.left + (c.x / s.w) * rect.width, y: rect.top + (c.y / s.h) * rect.height };
      return null;
    }
    const p = draft ?? pinOf(open);
    return p && { x: x + p.wx * z, y: y + p.wy * z };
  }
  function place(measure = true) {
    if (!hasComments || (!open && !draft)) return;
    const r = pop.firstChild && pinScreenPos();
    if (!r || innerWidth < 640) { pop.style.transform = ''; return; } // phones: bottom sheet
    if (measure) { popW = pop.offsetWidth || 320; popH = pop.offsetHeight || 200; }
    const right = innerWidth - sideW() - 8;
    const px = Math.round(Math.max(8, r.x + 50 + popW <= right ? r.x + 50 : r.x - popW - 14));
    const py = Math.round(Math.max(BAR + 8, Math.min(innerHeight - popH - 8, r.y - popH / 2)));
    pop.style.setProperty('--px', `${px}px`);
    pop.style.setProperty('--py', `${py}px`);
  }
  function renderPins() {}
  if (!hasComments) { setMode(mode); if (mode === 'canvas') fit(false); reveal(); return; }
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

  renderPins = () => {
    const threads = all.filter((c) => !c.parent);
    for (const p of world.querySelectorAll('.pin:not(.new)')) p.remove();
    if (pFrame) for (const p of pFrame.querySelectorAll('.pin:not(.new)')) p.remove();
    for (const c of threads) {
      if (c.resolved && filter !== 'done') continue;
      const n = all.filter((r) => r.parent === c.id).length;
      const make = (cls, style) => h('button', {
        className: `pin ${cls}${c.id === open ? ' on' : ''}${c.resolved ? ' done' : ''}`,
        style: `${style}${c.owner ? '' : `--c:hsl(${hue(c.author)} 55% 52%)`}`,
        title: c.author,
        onclick: (e) => { e.stopPropagation(); show(c.id); },
      }, h('span', { className: 'pin-b' }, initials(c.author), n ? h('i', { textContent: n + 1 }) : ''));
      if (mode === 'present') {
        const s = order[slide];
        if (s && pFrame && c.screen === s.id) pFrame.append(make('ppin', `left:${(c.x / s.w) * 100}%;top:${(c.y / s.h) * 100}%;`));
      } else {
        const at = pinOf(c.id);
        if (at) world.append(make('', `left:${at.wx}px;top:${at.wy}px;`));
      }
    }
  };

  function render() {
    const threads = all.filter((c) => !c.parent), openCount = threads.filter((c) => !c.resolved).length;
    $('count').textContent = openCount ? String(openCount) : '';
    $('count').hidden = !openCount;
    $('f-open').textContent = `Abertos ${openCount}`;
    $('f-done').textContent = `Resolvidos ${threads.length - openCount}`;
    $('f-open').classList.toggle('on', filter === 'open'); $('f-done').classList.toggle('on', filter === 'done');
    renderPins();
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
    const c = all.find((k) => k.id === id);
    if (mode === 'present') {
      const ti = c?.screen ? order.findIndex((k) => k.id === c.screen) : -1;
      if (ti >= 0) { if (ti !== slide) showSlide(ti); }
      else { setMode('canvas'); center = true; }
    }
    if (mode === 'canvas' && center) {
      const at = pinOf(id);
      if (at) go((innerWidth - sideW()) / 2 - at.wx * z, (innerWidth > 640 ? innerHeight / 2 : innerHeight * 0.3) - at.wy * z, z, true);
    }
    render();
  }
  function close() { open = null; draft = null; editing = null; confirmDel = null; pop.dataset.tid = ''; pop.classList.remove('in'); pop.hidden = true; pop.replaceChildren(); document.querySelectorAll('.pin.new').forEach((p) => p.remove()); render(); }
  function setAdding(on) { adding = on; document.body.classList.toggle('adding', on); $('add').classList.toggle('on', on); }
  function startAt(cx, cy) {
    const wx = (cx - x) / z, wy = (cy - y) / z;
    const s = screens.find((k) => wx >= k.x && wy >= k.y && wx <= k.x + k.w && wy <= k.y + k.h);
    open = null; editing = null; confirmDel = null; draft = { wx, wy };
    document.querySelectorAll('.pin.new').forEach((p) => p.remove());
    world.append(h('span', { className: 'pin new', style: `left:${wx}px;top:${wy}px` }, h('span', { className: 'pin-b' }, ico('plus', 15))));
    pop.dataset.tid = '';
    pop.replaceChildren(head(s ? `Novo comentário em ${s.name}` : 'Novo comentário'), form('Escreva um comentário…', 'Comentar', (m) => {
      send({ type: 'add', screen: s ? s.id : null, x: Math.round(s ? wx - s.x : ox + wx), y: Math.round(s ? wy - s.y : oy + wy), ...m });
      setAdding(false); close();
    }));
    openPop(true);
    pop.querySelector(me ? 'textarea' : 'input').focus();
  }
  function startPresentAt(cx, cy) {
    const s = order[slide];
    if (!s || !pFrame) return;
    const rect = pFrame.getBoundingClientRect();
    const sx = Math.max(0, Math.min(s.w, Math.round(((cx - rect.left) / rect.width) * s.w)));
    const sy = Math.max(0, Math.min(s.h, Math.round(((cy - rect.top) / rect.height) * s.h)));
    open = null; editing = null; confirmDel = null; draft = { screen: s.id, sx, sy };
    document.querySelectorAll('.pin.new').forEach((p) => p.remove());
    pFrame.append(h('span', { className: 'pin ppin new', style: `left:${(sx / s.w) * 100}%;top:${(sy / s.h) * 100}%` }, h('span', { className: 'pin-b' }, ico('plus', 15))));
    pop.dataset.tid = '';
    pop.replaceChildren(head(`Novo comentário em ${s.name}`), form('Escreva um comentário…', 'Comentar', (m) => {
      send({ type: 'add', screen: s.id, x: sx, y: sy, ...m });
      setAdding(false); close();
    }));
    openPop(true);
    pop.querySelector(me ? 'textarea' : 'input').focus();
  }
  const toggleSide = () => {
    const off = side.classList.toggle('off');
    side.setAttribute('aria-hidden', off ? 'true' : 'false');
    $('toggle').classList.toggle('on', !off);
    if (mode === 'present') fitSlide();
    else place(false);
  };
  $('add').onclick = () => setAdding(!adding);
  $('toggle').onclick = toggleSide;
  $('side-close').onclick = toggleSide;
  $('f-open').onclick = () => { filter = 'open'; render(); };
  $('f-done').onclick = () => { filter = 'done'; render(); };
  if (innerWidth < 640) toggleSide(); // phones start on the screens
  render();
  setMode(mode);
  if (mode === 'canvas') fit(false);
  reveal();
}

// items: [{ id, x, y, w, h, src, name, links? }] in canvas units; font: a data: url of Instrument Sans;
// comments: live comments socket; mode: 'canvas' | 'present'
export function snapshotHtml(title, items, { font, comments = false, mode = 'canvas' } = {}) {
  const left = Math.min(...items.map((i) => i.x)), top = Math.min(...items.map((i) => i.y));
  const W = Math.max(...items.map((i) => i.x + i.w)) - left, H = Math.max(...items.map((i) => i.y + i.h)) - top;
  const screens = items.map((i) => `<figure style="left:${i.x - left}px;top:${i.y - top}px;width:${i.w}px;height:${i.h}px"><figcaption>${esc(i.name)}</figcaption><img decoding="async" src="${esc(i.thumb || i.src)}"${i.thumb ? ` data-full="${esc(i.src)}"` : ''} alt="${esc(i.name)}" draggable="false"></figure>`).join('\n');
  // JSON inside <script>: no "</script>" can close it early
  const meta = JSON.stringify(items.map((i) => ({ id: String(i.id), name: i.name, x: i.x - left, y: i.y - top, w: i.w, h: i.h, ...(i.links?.length ? { links: i.links } : {}) }))).replace(/</g, '\\u003c');
  const opts = JSON.stringify({ comments: Boolean(comments), ox: left, oy: top, mode: mode === 'present' ? 'present' : 'canvas' });
  const icCanvas = svg('<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>', 14);
  const icPlay = svg('<polygon points="6 3 20 12 6 21 6 3"/>', 14);
  const icAdd = svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h7"/><path d="M16 5h6"/><path d="M19 2v6"/>', 15);
  const icComments = svg('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>', 15);
  const icClose = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 15);
  const icMinus = svg('<path d="M5 12h14"/>', 14);
  const icPlus = svg('<path d="M5 12h14"/><path d="M12 5v14"/>', 14);
  const icPrev = svg('<path d="m15 18-6-6 6-6"/>', 15);
  const icNext = svg('<path d="m9 18 6-6-6-6"/>', 15);
  const icExpand = svg('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>', 14);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
${font ? `@font-face{font-family:'Instrument Sans';src:url(${font}) format('woff2');font-weight:400 700}` : ''}
:root{--background:#0C0D10;--card:#18191E;--foreground:#F5F6F8;--muted:#A5ABBB;--border:#30323A;--hover:#272930;--seg-on:#24262E;--primary:#8EAFFF;--on-primary:#0C0D10;--accent:#1E2A47;--ok:#3FB950;--danger:#F87171;--shadow-frame:0 20px 56px #0009,0 0 0 1px #ffffff14;--shadow-float:0 6px 20px #0006,0 1px 2px #0004;--shadow-pop:0 16px 40px #000a,0 0 0 1px var(--border);--ease:cubic-bezier(.23,1,.32,1);color-scheme:dark}
@media (prefers-color-scheme:light){:root{--background:#ECEEF2;--card:#FFFFFF;--foreground:#16181F;--muted:#555F72;--border:#DCE0E8;--hover:#E6E9F0;--seg-on:#FFFFFF;--primary:#2754CC;--on-primary:#FFFFFF;--accent:#E4EBFB;--danger:#DC2626;--shadow-frame:0 12px 32px rgba(15,23,42,.08),0 2px 6px rgba(15,23,42,.04),0 0 0 1px rgba(15,23,42,.06);--shadow-float:0 4px 14px rgba(15,23,42,.08),0 1px 3px rgba(15,23,42,.05);--shadow-pop:0 14px 36px rgba(15,23,42,.12),0 2px 8px rgba(15,23,42,.05),0 0 0 1px var(--border);color-scheme:light}}
html,body{margin:0;height:100%;overflow:hidden;background:var(--background);color:var(--foreground);touch-action:none;cursor:grab;font:13px 'Instrument Sans',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
body.dragging{cursor:grabbing;user-select:none}
body.presenting{cursor:default}
body.adding{cursor:crosshair}
#loader{position:fixed;inset:0;z-index:9;display:grid;place-items:center;background:var(--background);transition:opacity 200ms var(--ease)}
#loader.out{opacity:0;pointer-events:none}
.spin{width:22px;height:22px;border:2px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:sp .7s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
#v{position:fixed;inset:0;overflow:hidden}
body.presenting #v,body.presenting nav{display:none}
#w{position:absolute;top:0;left:0;transform-origin:0 0;opacity:0}
#w.ready{opacity:1;transition:opacity 200ms var(--ease)}
figure{position:absolute;margin:0}
img{display:block;width:100%;height:100%;user-select:none}
figcaption{position:absolute;bottom:100%;left:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(12px / var(--z,1));line-height:2;color:var(--muted)}
#stage{position:fixed;inset:48px 0 68px;display:grid;place-items:center;padding:16px 24px;box-sizing:border-box;transition:right 220ms var(--ease)}
#stage[hidden],#pnav[hidden]{display:none}
body:has(aside:not(.off)) #stage{right:340px}
.pframe{position:relative;border-radius:12px;box-shadow:var(--shadow-frame);background:var(--card);opacity:0;transform:scale(.985);transition:opacity 180ms var(--ease),transform 200ms var(--ease)}
.pframe.in{opacity:1;transform:scale(1)}
.pframe img{border-radius:inherit}
.spot{position:absolute;padding:0;border:0;border-radius:6px;background:transparent;cursor:pointer;transition:background-color 160ms var(--ease),box-shadow 160ms var(--ease)}
.spot:active{transform:none}
.pframe.hint-spots .spot{background:color-mix(in srgb,var(--primary) 22%,transparent);box-shadow:inset 0 0 0 2px var(--primary)}
#pnav{position:fixed;left:50%;bottom:16px;z-index:2;transform:translateX(-50%);display:flex;align-items:center;gap:4px;padding:4px;background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-float);cursor:default;transition:left 220ms var(--ease)}
#pnav .sep{width:1px;height:16px;background:var(--border);margin:0 2px}
body:has(aside:not(.off)) #pnav{left:calc(50% - 170px)}
#pnav button{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:transparent}
#pnav button:disabled{opacity:.35;pointer-events:none}
#pnav .pmeta{display:flex;align-items:center;gap:8px;padding:0 8px;max-width:260px}
#p-count{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
#p-name{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button{font:inherit;color:inherit;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:background-color 140ms var(--ease),border-color 140ms var(--ease),color 140ms var(--ease),transform 120ms var(--ease),opacity 140ms var(--ease)}
button:active{transform:scale(.97)}
button svg{display:block;flex:none}
header{position:fixed;inset:0 0 auto;height:48px;display:flex;align-items:center;gap:12px;padding:0 16px;box-sizing:border-box;background:var(--card);border-bottom:1px solid var(--border);cursor:default;z-index:3}
header b{font-size:15px;color:var(--primary)}
header>span:not(.grow):not(#who){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
header small{white-space:nowrap;font-size:12px;color:var(--muted)}
header i{width:1px;height:20px;background:var(--border)}
header .grow{flex:1}
header>button{display:flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:none;font-weight:500;white-space:nowrap}
header>button.on{background:var(--accent);border-color:var(--primary);color:var(--primary)}
.seg{display:flex;align-items:center;padding:2px;border:1px solid var(--border);border-radius:9px;background:var(--background);gap:2px}
.seg button{display:flex;align-items:center;gap:6px;height:26px;padding:0 10px;border:0;border-radius:7px;background:none;color:var(--muted);font-size:12px;font-weight:500;white-space:nowrap}
.seg button.on{background:var(--seg-on);color:var(--foreground);box-shadow:0 1px 2px #0003}
#add.on{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
#count{font-variant-numeric:tabular-nums;padding:0 5px;min-width:16px;height:16px;line-height:16px;border-radius:8px;background:color-mix(in srgb,currentColor 14%,transparent);font-size:11px;font-weight:600;text-align:center}
#count[hidden]{display:none}
#who{display:flex;align-items:center}#who .av{outline:2px solid var(--card)}#who .av+.av{margin-left:-6px}#who small{margin-left:8px}
nav{position:fixed;right:16px;bottom:16px;z-index:2;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-float);cursor:default;transition:transform 220ms var(--ease)}
nav button{display:grid;place-items:center;min-width:32px;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;font-weight:500}
nav output{min-width:46px;text-align:center;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
body:has(aside:not(.off)) nav{transform:translateX(-340px)}
.av{display:inline-grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:var(--primary);color:#fff;font-size:10px;font-weight:700}
.pin{position:absolute;padding:0;border:0;background:none;transform:translateY(-100%) scale(calc(1 / var(--z,1)));transform-origin:0 100%;cursor:pointer;transition:none}
.pin:active{transform:translateY(-100%) scale(calc(1 / var(--z,1)))}
.pin.ppin,.pin.ppin:active{transform:translateY(-100%)}
.pin-b{position:relative;display:grid;place-items:center;width:30px;height:30px;border:2px solid #fff;border-radius:15px 15px 15px 3px;background:var(--c,var(--primary));color:#fff;font-size:11px;font-weight:700;box-shadow:0 2px 8px #0006;transform-origin:0 100%;transition:transform 160ms var(--ease),box-shadow 160ms var(--ease),background-color 160ms var(--ease)}
.pin:active .pin-b{transform:scale(.94)}
.pin.on .pin-b{transform:scale(1.2);outline:3px solid var(--primary);outline-offset:1px;box-shadow:0 6px 18px #0008}
.pin.done{--c:var(--ok)}
.pin.new .pin-b{background:var(--card);border-color:var(--primary);color:var(--primary)}
.pin i{position:absolute;top:-6px;right:-8px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;background:var(--foreground);color:var(--background);font:700 10px/16px system-ui;font-style:normal;font-variant-numeric:tabular-nums}
#pop{position:fixed;top:0;left:0;z-index:4;width:320px;max-height:calc(100vh - 64px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--card);border-radius:14px;box-shadow:var(--shadow-pop);cursor:default;overflow:hidden;opacity:0;transform:translate3d(var(--px,0px),var(--py,0px),0) scale(.97);transform-origin:0 50%;transition:opacity 160ms var(--ease),transform 160ms var(--ease)}
#pop.in{opacity:1;transform:translate3d(var(--px,0px),var(--py,0px),0) scale(1)}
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
  header>button:hover,nav button:hover,#pnav button:hover,button.icon:hover,button.mini:hover,button.ghost:hover,.item:hover{background:var(--hover)}
  .seg button:not(.on):hover{color:var(--foreground)}
  #add.on:hover{filter:brightness(1.06);background:var(--primary)}
  .pin:not(.on):hover .pin-b{transform:scale(1.12);box-shadow:0 4px 14px #0007}
  .spot:hover{background:color-mix(in srgb,var(--primary) 12%,transparent);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--primary) 70%,transparent)}
}
@media (hover:none){.msg-act{opacity:1}}
@media (max-width:640px){
  header{gap:8px;padding:0 8px 0 12px}header>b,header>i,header>small,#who,.label{display:none}
  #pop{left:0;right:0;top:auto;bottom:0;width:auto;max-height:55vh;border-radius:20px 20px 0 0;transform:translateY(16px);transition:opacity 180ms var(--ease),transform 220ms var(--ease)}
  #pop.in{transform:translateY(0)}
  aside{width:auto;left:0}
  body:has(aside:not(.off)) nav{transform:none}
  body:has(aside:not(.off)) #stage{right:0}
  body:has(aside:not(.off)) #pnav{left:50%}
  #pnav .pmeta{max-width:160px}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
</style>
</head>
<body>
<div id="loader" aria-label="Carregando"><i class="spin"></i></div>
<div id="v"><div id="w">
${screens}
</div></div>
<div id="stage" hidden></div>
<header><b>Pena</b><i></i><span>${esc(title)}</span><small>Somente leitura</small><span class="grow"></span><div class="seg" role="tablist" aria-label="Modo de visualização"><button id="m-canvas" role="tab" aria-selected="true" title="Canvas">${icCanvas}<span class="label">Canvas</span></button><button id="m-present" role="tab" aria-selected="false" title="Apresentação">${icPlay}<span class="label">Apresentação</span></button></div>${comments ? `<span id="who"></span><button id="add" title="Comentar (C)">${icAdd}<span class="label">Comentar</span></button><button id="toggle" class="on" title="Comentários">${icComments}<span class="label">Comentários</span><span id="count"></span></button>` : ''}</header>
<nav><button id="out" aria-label="Diminuir zoom">${icMinus}</button><output id="level"></output><button id="in" aria-label="Aumentar zoom">${icPlus}</button><button id="fit">Ajustar</button></nav>
<div id="pnav" hidden><button id="p-prev" aria-label="Tela anterior" title="Tela anterior">${icPrev}</button><span class="pmeta"><span id="p-count"></span><span id="p-name"></span></span><button id="p-next" aria-label="Próxima tela" title="Próxima tela">${icNext}</button><span class="sep"></span><button id="p-fs" aria-label="Tela cheia" title="Tela cheia (F)">${icExpand}</button></div>
${comments ? `<aside id="side"><div class="head"><b>Comentários</b><button class="icon" id="side-close" title="Fechar" aria-label="Fechar">${icClose}</button></div><div class="filters"><button id="f-open"></button><button id="f-done"></button></div><div id="list"></div></aside><div id="pop" hidden></div>` : ''}
<script>(${viewer})(${W},${H},${meta},${opts})</script>
</body>
</html>
`;
}
