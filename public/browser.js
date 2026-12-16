// The browser panel: the page the server's Chromium shows (browser.mjs), drawn from its screencast, with the user's
// mouse and keyboard sent back. Agents use the same tabs; their pointer shows up here with their color.
import { $, h, ic, menu } from './ui.js';
import { t } from './i18n.js';

const SIZES = [['Ajustar ao painel', null, 'scaling'], ['Desktop 1440 × 900', [1440, 900], 'monitor'], ['Tablet 820 × 1180', [820, 1180], 'tablet'], ['Celular 390 × 844', [390, 844], 'smartphone']];
let panel, els, events = null, state = { tabs: [] }, frame = 0, width = Math.max(320, Number(localStorage.getItem('pena.browserW')) || 560);

const post = (path, data) => fetch(`/browser/${path}`, { method: 'POST', body: JSON.stringify(data) });
// Answers with the error's text, shown in the panel (a site that does not exist, for instance).
const command = async (type, data = {}) => { const r = await post('command', { type, ...data }).catch(() => null); note(r && !r.ok ? await r.text() : ''); };
const activeTab = () => state.tabs.find((x) => x.id === state.active);

// ---------------------------------------------------------------- input: one request at a time keeps the order
let queue = [], sending = false;
async function send(...list) {
  for (const e of list) {
    const last = queue.at(-1);
    if (e.type === 'move' && last?.type === 'move') queue[queue.length - 1] = e;
    else if (e.type === 'wheel' && last?.type === 'wheel') (last.dx += e.dx), (last.dy += e.dy);
    else queue.push(e);
  }
  if (sending) return;
  sending = true;
  while (queue.length) {
    const batch = queue;
    queue = [];
    const r = await post('input', batch).then((x) => x.json()).catch(() => null);
    if (r?.select) pickOption(r.select);
  }
  sending = false;
}
const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
// the picture keeps its proportions inside the panel: page px <-> panel px
const scale = () => { const r = els.canvas.getBoundingClientRect(), s = state.size ?? { width: 1, height: 1 }; return { r, k: r.width / s.width || 1 }; };
const at = (e) => { const { r, k } = scale(); return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k, mods: mods(e) }; };
const BUTTON = ['left', 'middle', 'right'];
let clicks = { n: 0, at: 0, x: 0, y: 0 };

function pickOption({ x, y, index, options }) {
  const { r, k } = scale(), anchor = { getBoundingClientRect: () => ({ left: r.left + x * k, right: r.left + x * k, top: r.top + y * k, bottom: r.top + y * k - 4 }) };
  menu(anchor, options.map((o, i) => ({ ...o, label: o.label || ' ', raw: true, on: i === index, run: () => command('choose', { index: i }) })).filter((o) => !o.disabled));
}

// A hidden text field takes the keyboard, so accents and other input methods compose as usual. It always holds one
// selected character: copy and cut fire only with something selected.
const reset = () => { els.keys.value = '​'; els.keys.select(); };
function keyboard(k) {
  let composing = false;
  k.onkeydown = (e) => {
    e.stopPropagation(); // the editor's shortcuts
    if (composing || e.isComposing || e.keyCode === 229 || e.key === 'Dead') return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && ['c', 'x', 'v'].includes(e.key.toLowerCase())) return; // oncopy, oncut, onpaste
    if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); return els.url.select(); }
    e.preventDefault();
    if (mod && e.key.toLowerCase() === 'r') return command('reload');
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    send({ type: 'key', key: e.key, code: e.code, keyCode: e.keyCode, mods: mods(e), text: mod ? undefined : e.key.length === 1 ? e.key : e.key === 'Enter' ? '\r' : undefined });
  };
  k.oncompositionstart = () => (composing = true);
  k.oncompositionend = (e) => { composing = false; if (e.data) send({ type: 'text', text: e.data }); reset(); };
  k.oninput = (e) => { if (composing || e.isComposing) return; const s = k.value.replace('​', ''); if (s && e.inputType !== 'insertFromComposition' && e.inputType !== 'insertCompositionText') send({ type: 'text', text: s }); reset(); };
  k.onpaste = (e) => { e.preventDefault(); const s = e.clipboardData.getData('text/plain'); if (s) send({ type: 'text', text: s }); };
  const copy = (cut) => (e) => {
    e.preventDefault();
    // the promise goes inside the ClipboardItem: WebKit drops a clipboard write made after an await
    const blob = fetch(`/browser/copy${cut ? '?cut' : ''}`, { method: 'POST' }).then((r) => r.text()).then((s) => new Blob([s], { type: 'text/plain' }));
    navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]).catch(() => {});
  };
  k.oncopy = copy(false);
  k.oncut = copy(true);
  k.onfocus = reset;
}

// ---------------------------------------------------------------- drawing
function note(msg) { els.note.textContent = msg; els.note.hidden = !msg; }
async function paint({ tab, data }) {
  if (tab !== state.active) return;
  const id = ++frame, img = new Image();
  img.src = `data:image/jpeg;base64,${data}`;
  await img.decode().catch(() => {});
  if (id < frame || !img.width) return; // a newer one is on its way
  if (els.canvas.width !== img.width || els.canvas.height !== img.height) (els.canvas.width = img.width), (els.canvas.height = img.height);
  els.canvas.getContext('2d').drawImage(img, 0, 0);
}
let pointerTimer;
function pointer({ tab, x, y, phase, name, color }) {
  if (tab !== state.active) return;
  const { r, k } = scale(), o = els.view.getBoundingClientRect();
  Object.assign(els.pointer.style, { left: `${r.left - o.left + x * k}px`, top: `${r.top - o.top + y * k}px`, color: color ?? '#a78bfa', opacity: 1 });
  els.pointer.lastChild.textContent = name;
  if (phase === 'click') els.pointer.firstChild.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.6)' }, { transform: 'scale(1)' }], { duration: 260, delay: 120 });
  clearTimeout(pointerTimer);
  pointerTimer = setTimeout(() => (els.pointer.style.opacity = 0), 2500);
}
const host = (u) => URL.parse(u)?.host ?? '';
function draw() {
  const tab = activeTab(), s = state.status ?? '';
  els.tabs.replaceChildren(...state.tabs.map((x) => h('div', { class: `b-tab${x.id === state.active ? ' on' : ''}`, title: x.url, 'data-i18n-ignore': true, onclick: () => command('show', { tab: x.id }) },
    x.loading ? h('span', { class: 'spinner' }) : ic(x.agent ? 'bot' : 'globe', 12), h('span', {}, x.title || host(x.url) || t('Nova aba')),
    h('button', { title: t('Fechar'), onclick: (e) => { e.stopPropagation(); command('close', { tab: x.id }); } }, ic('x', 11)))),
  h('button', { class: 'btn icon', title: 'Nova aba', onclick: () => { command('open', { newTab: true }); els.url.focus(); } }, ic('plus', 14)));
  if (document.activeElement !== els.url) els.url.value = tab && tab.url !== 'about:blank' ? tab.url : '';
  for (const b of [els.back, els.forward, els.reload, els.size]) b.disabled = !tab;
  els.reload.replaceChildren(ic(tab?.loading ? 'x' : 'rotate-cw', 14));
  els.canvas.hidden = !tab;
  const size = state.size;
  if (size) { const o = els.view; els.canvas.style.width = `${Math.min(o.clientWidth, o.clientHeight * (size.width / size.height))}px`; els.canvas.style.aspectRatio = `${size.width} / ${size.height}`; }
  const msg = s.startsWith('downloading') ? `${t('Baixando o navegador…')} ${s.split(' ')[1]}%` : s === 'starting' ? t('Abrindo o navegador…') : s.startsWith('error') ? `${t('O navegador não abriu')}: ${s.slice(6)}` : tab ? '' : t('Digite um endereço, ou peça ao agente para abrir uma página.');
  els.empty.textContent = msg;
  els.empty.hidden = !msg;
  const d = state.dialog, key = d ? `${state.active}${d.type}${d.message}` : '';
  if (els.dialog.dataset.key === key) return; // keep what is being typed in it
  els.dialog.dataset.key = key;
  els.dialog.hidden = !d;
  if (!d) return;
  const field = d.type === 'prompt' && h('input', { value: d.value ?? '', onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') command('dialog', { accept: true, text: field.value }); } });
  els.dialog.replaceChildren(h('div', { 'data-i18n-ignore': true }, d.message || host(tab?.url)), ...(field ? [h('label', { class: 'field' }, field)] : []), h('div', { class: 'b-row' },
    ...(d.type === 'alert' ? [] : [h('button', { class: 'btn', onclick: () => command('dialog', { accept: false }) }, 'Cancelar')]),
    h('button', { class: 'btn primary', onclick: () => command('dialog', { accept: true, text: field?.value }) }, 'OK')));
  (field || els.dialog.querySelector('.primary')).focus();
}

function build() {
  const button = (icon, title, onclick) => h('button', { class: 'btn icon', title, onclick }, ic(icon, 14));
  els = {
    tabs: h('div', { class: 'b-tabs' }),
    back: button('arrow-left', 'Voltar', () => command('back')),
    forward: button('arrow-right', 'Avançar', () => command('forward')),
    reload: button('rotate-cw', 'Recarregar', () => command(activeTab()?.loading ? 'stop' : 'reload')),
    url: h('input', { placeholder: 'Buscar ou digitar endereço', 'aria-label': 'Endereço', spellcheck: 'false', onfocus: (e) => e.target.select(), onkeydown: (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && e.target.value.trim()) { command('open', { url: e.target.value }); els.keys.focus(); }
      if (e.key === 'Escape') els.keys.focus(), draw();
    } }),
    size: button('monitor-smartphone', 'Tamanho da página', (e) => menu(e.currentTarget, SIZES.map(([label, s, icon]) => ({ label, icon, run: () => command('size', s ? { width: s[0], height: s[1] } : {}) })), { align: 'right' })),
    canvas: h('canvas', {}),
    keys: h('textarea', { class: 'b-keys', 'aria-label': 'Página do navegador', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' }),
    pointer: h('div', { class: 'b-pointer' }, ic('mouse-pointer-2', 18), h('span', { 'data-i18n-ignore': true }, ' ')),
    empty: h('div', { class: 'b-empty', 'data-i18n-ignore': true }),
    note: h('div', { class: 'b-note', role: 'alert', hidden: true, 'data-i18n-ignore': true }),
    dialog: h('div', { class: 'b-dialog', role: 'dialog', hidden: true }),
  };
  const grip = h('div', { class: 'b-grip' });
  els.view = h('div', { class: 'b-view' }, els.canvas, els.keys, els.pointer, els.empty, els.note, els.dialog);
  panel = h('section', { class: 'island', id: 'browser' }, grip,
    h('div', { class: 'b-row' }, els.tabs, button('maximize-2', 'Expandir', () => panel.classList.toggle('wide')), button('x', 'Fechar navegador', () => toggleBrowser(false))),
    h('div', { class: 'b-row' }, els.back, els.forward, els.reload, h('label', { class: 'field' }, els.url), els.size), els.view);
  document.body.append(panel);
  keyboard(els.keys);

  const c = els.canvas;
  c.onpointerdown = (e) => {
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    els.keys.focus({ preventScroll: true });
    const near = e.timeStamp - clicks.at < 500 && Math.hypot(e.clientX - clicks.x, e.clientY - clicks.y) < 5;
    clicks = { n: near ? (clicks.n % 3) + 1 : 1, at: e.timeStamp, x: e.clientX, y: e.clientY };
    send({ type: 'down', ...at(e), button: BUTTON[e.button], buttons: e.buttons, clicks: clicks.n });
  };
  c.onpointerup = (e) => send({ type: 'up', ...at(e), button: BUTTON[e.button], buttons: e.buttons, clicks: clicks.n });
  c.onpointermove = (e) => send({ type: 'move', ...at(e), button: e.buttons & 1 ? 'left' : 'none', buttons: e.buttons });
  c.onmouseup = (e) => { if (e.button === 3) command('back'); if (e.button === 4) command('forward'); };
  c.oncontextmenu = (e) => e.preventDefault();
  c.addEventListener('wheel', (e) => { e.preventDefault(); const u = e.deltaMode === 1 ? 16 : 1; send({ type: 'wheel', ...at(e), dx: e.deltaX * u, dy: e.deltaY * u }); }, { passive: false });

  grip.onpointerdown = (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const x = e.clientX, w = shownWidth;
    grip.onpointermove = (ev) => { width = w + x - ev.clientX; fitWidth(); width = shownWidth; };
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; localStorage.setItem('pena.browserW', width); };
  };
  let timer;
  new ResizeObserver(() => {
    if (!els.view.clientWidth) return;
    draw();
    clearTimeout(timer);
    timer = setTimeout(() => post('command', { type: 'panel', width: els.view.clientWidth, height: els.view.clientHeight }).catch(() => {}), 150);
  }).observe(els.view);
}
// `width` is what the user chose; what is shown leaves room for the panels on the left and the top bar.
let shownWidth = width;
function fitWidth() {
  if (!events) return;
  const bar = $('#topbar'), left = Math.max(0, ...['#tools', '#left'].map((s) => $(s).getBoundingClientRect().right));
  document.body.classList.remove('browser-tight');
  const room = innerWidth - left - bar.offsetWidth - 32;
  shownWidth = Math.round(Math.max(360, Math.min(width, room)));
  document.body.classList.toggle('browser-tight', room < 360);
  document.documentElement.style.setProperty('--browser-w', `${shownWidth}px`);
}
addEventListener('resize', fitWidth);
// folding the chat or the conversations gives the browser their room
let layout = '';
new MutationObserver(() => { const l = document.body.className.replace(/browser-\w+/g, ''); if (l !== layout) (layout = l), fitWidth(); }).observe(document.body, { attributeFilter: ['class'] });

export function toggleBrowser(on = !events) {
  if (on === !!events) return;
  if (on && !panel) build();
  panel.hidden = !on;
  document.body.classList.toggle('browser-open', on);
  $('#browser-btn').classList.toggle('on', on);
  if (!on) { events.close(); events = null; return; } // the server stops the picture with nobody looking
  events = new EventSource('/browser/events');
  fitWidth();
  events.addEventListener('state', (e) => { const was = state.active; state = JSON.parse(e.data); if (was !== state.active) note(''); draw(); });
  events.addEventListener('frame', (e) => paint(JSON.parse(e.data)));
  events.addEventListener('pointer', (e) => pointer(JSON.parse(e.data)));
  draw();
}
