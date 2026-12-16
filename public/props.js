// Inspector (right panel), from docs/v2/layout.pen "Inspetor": layer header, then position and size, layout, appearance,
// fill, stroke, effects, export and the note for the agent; what the design does not draw follows in the same section
// style. Edits go through the document API, so on component instances they become overrides automatically.
import { h, ic, menu } from './ui.js';
import { getLocale, t } from './i18n.js';
import { resolveValue, themeDefaults, indexNodes } from './pen-core.js';
import { localIconUrl as iconUrl } from './render.js';
import { parseUniforms, controls, program } from './shader.js';
import { shaderText } from './scene.js';

let ctx, id, n, raw, el, update;
const exportRows = new Map(); // node id -> export presets added in this session
// short labels that already mean something else in the dictionary (L, A, Gap, Linha…)
const loc = (pt, en) => h('span', { 'data-i18n-ignore': true }, getLocale() === 'en' ? en : pt);
const collapsed = new Set(JSON.parse(localStorage.getItem('pena.collapsed') ?? '[]'));

export function renderProps(c) {
  ctx = c;
  const root = document.getElementById('props');
  const scroll = root.scrollTop;
  if (root.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return; // don't steal focus mid-edit
  root.replaceChildren(...(c.selected && c.info(c.selected) ? nodePanel() : docPanel()));
  root.scrollTop = scroll;
}

// ---------------------------------------------------------------- small controls
const isVar = (v) => typeof v === 'string' && v.startsWith('$');
const res = (v) => resolveValue(ctx.doc, v, { ...themeDefaults(ctx.doc), ...ctx.theme });
const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

function num(label, value, set, { min, max, step = 1, scale = 1, suffix = '', title, placeholder, readonly = false } = {}) {
  const lbl = h('span', { class: `lbl${readonly ? '' : ' scrub'}`, title }, label);
  if (isVar(value)) {
    return h('div', { class: 'field', title }, lbl, h('span', { class: 'var', title: `${value} = ${res(value)}`, 'data-i18n-ignore': true, 'data-i18n-ignore-attrs': true, onclick: (e) => varMenu(e.currentTarget, 'number', set, value) }, value.slice(1)));
  }
  const show = (v) => `${round(v)}${suffix}`;
  const shown = typeof value === 'number' ? show(value * scale) : '';
  const input = h('input', { value: shown, readOnly: readonly, placeholder: placeholder ?? (typeof value === 'string' ? value.replace('_container', '').replace('_content', '') : '—'), inputmode: 'decimal' });
  const bare = (s) => (suffix ? s.replaceAll(suffix, '') : s);
  const parse = (s) => {
    s = bare(s);
    if (s.trim() === '') return undefined;
    // simple math like pen.dev/Figma fields: "12*2", "100-8"
    const v = Number(/^[\d\s.+\-*/()]+$/.test(s) ? Function(`return (${s})`)() : NaN);
    if (!Number.isFinite(v)) return null;
    return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v / scale));
  };
  if (readonly) return h('div', { class: 'field readonly', title }, lbl, input);
  input.onchange = () => { const v = parse(input.value); if (v !== null) set(v); };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cur = Number(bare(input.value)) || 0, d = (e.shiftKey ? 10 : 1) * step * (e.key === 'ArrowUp' ? 1 : -1);
      input.value = show(cur + d); set(parse(input.value));
    }
  };
  // drag the label to scrub the value
  lbl.onpointerdown = (e) => {
    const x0 = e.clientX, v0 = Number(bare(input.value)) || 0;
    let v = v0;
    const move = (ev) => (input.value = show((v = round(Math.min((max ?? Infinity) * scale, Math.max((min ?? -Infinity) * scale, v0 + Math.round((ev.clientX - x0) / 2) * step))))));
    addEventListener('pointermove', move);
    addEventListener('pointerup', () => { removeEventListener('pointermove', move); if (v !== v0) set(parse(input.value)); }, { once: true });
  };
  return h('div', { class: 'field', title }, lbl, input);
}
const text = (label, value, set, attrs = {}) => {
  const input = h('input', { value: value ?? '', ...attrs });
  input.onchange = () => set(input.value);
  input.onkeydown = (e) => e.key === 'Enter' && input.blur();
  return h('div', { class: 'field' }, label && h('span', { class: 'lbl' }, label), input);
};
const select = (value, options, set, label, { rawOptions = false } = {}) =>
  h('div', { class: 'field sel' }, label && h('span', { class: 'lbl' }, label),
    h('select', { onchange: (e) => set(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: v === value, 'data-i18n-ignore': rawOptions && v !== '' }, l))), ic('chevron-down', 14));
const seg = (value, options, set) => h('div', { class: 'seg' }, options.map(([v, icon, title, label]) => h('button', { class: `btn${v === value ? ' on' : ''}`, title, 'aria-pressed': String(v === value), onclick: () => set(v) }, ic(icon, label ? 13 : 16), label)));
const check = (label, on, set) => h('button', { class: `check${on ? ' on' : ''}`, type: 'button', role: 'checkbox', 'aria-checked': String(!!on), onclick: (e) => set(!on, e.currentTarget) }, ic(on ? 'check' : 'square', 14), label);
const iconBtn = (icon, title, run, on) => h('button', { class: `btn icon${on ? ' on' : ''}`, title, 'aria-label': title, onclick: run }, ic(icon));
// icon buttons inside a field row; `hover` ones only show while the row is hovered or focused
const mini = (icon, title, run, hover = false) => h('button', { class: `mini${hover ? ' hover' : ''}`, type: 'button', title, 'aria-label': title, onclick: (e) => (e.stopPropagation(), run(e)) }, ic(icon, 14));
const rowActions = (toggle, remove, enabled = true) => [toggle && mini(enabled ? 'eye' : 'eye-off', 'Mostrar/ocultar', toggle, enabled), remove && mini('minus', 'Remover', remove)];
const addBtn = (title, run) => h('button', { class: 'sec-add', type: 'button', title, 'aria-label': title, onclick: run }, ic('plus', 14));

// `closed`: the section starts collapsed (the stored set holds the sections you flipped from their default).
function section(key, title, body, actions = [], { closed = false } = {}) {
  const isCollapsed = collapsed.has(key) !== closed;
  const toggle = () => { collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key); localStorage.setItem('pena.collapsed', JSON.stringify([...collapsed])); renderProps(ctx); };
  return h('div', { class: `sec${isCollapsed ? ' collapsed' : ''}` },
    h('div', { class: 't' },
      h('button', { class: 'sec-title', type: 'button', 'aria-expanded': String(!isCollapsed), onclick: toggle }, title, isCollapsed && ic('chevron-down', 14)),
      ...actions),
    !isCollapsed && body);
}

function varMenu(anchor, type, set, current) {
  const vars = Object.entries(ctx.doc.variables ?? {}).filter(([, d]) => d.type === type);
  menu(anchor, [
    { head: 'Variáveis' },
    ...vars.map(([name]) => ({ label: name, raw: true, on: current === `$${name}`, run: () => set(`$${name}`) })),
    ...(current ? ['sep', { label: 'Desvincular variável', icon: 'unlink', run: () => set(res(current)) }] : []),
    ...(!vars.length ? [{ head: 'Nenhuma variável deste tipo' }] : []),
  ]);
}

// ---------------------------------------------------------------- colors
const toHex = (c) => (typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : '#000000');
function splitHex(c) {
  let x = toHex(c).slice(1);
  if (x.length <= 4) x = [...x].map((ch) => ch + ch).join('');
  return { rgb: `#${x.slice(0, 6).toUpperCase()}`, alpha: x.length === 8 ? parseInt(x.slice(6), 16) / 255 : 1 };
}
const joinHex = (rgb, alpha) => (alpha >= 1 ? rgb.toUpperCase() : rgb.toUpperCase() + Math.round(alpha * 255).toString(16).padStart(2, '0').toUpperCase());

function colorRow(value, set, { remove, toggle, enabled = true, varType = 'color' } = {}) {
  if (isVar(value)) {
    const c = res(value);
    return h('div', { class: `field paint${enabled ? '' : ' off'}` }, h('span', { class: 'sw', style: { background: c } }),
      h('span', { class: 'var', title: `${value} = ${c}`, 'data-i18n-ignore': true, 'data-i18n-ignore-attrs': true, onclick: (e) => varMenu(e.currentTarget, varType, set, value) }, value.slice(1)),
      ...rowActions(toggle, remove, enabled));
  }
  const { rgb, alpha } = splitHex(value);
  const picker = h('input', { type: 'color', value: rgb.toLowerCase(), onchange: (e) => set(joinHex(e.target.value, alpha)) });
  return h('div', { class: `field paint${enabled ? '' : ' off'}` },
    h('span', { class: 'sw', style: { background: value } }, picker),
    h('input', { class: 'hex', value: rgb.slice(1), 'aria-label': 'Cor', onchange: (e) => { const v = e.target.value.replace('#', ''); if (/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v)) set(joinHex(`#${v.length === 3 ? [...v].map((x) => x + x).join('') : v}`, alpha)); }, onkeydown: (e) => e.key === 'Enter' && e.target.blur() }),
    mini('braces', 'Usar variável', (e) => varMenu(e.currentTarget, varType, set), true),
    h('input', { class: 'alpha', value: `${Math.round(alpha * 100)}%`, 'aria-label': 'Opacidade', onchange: (e) => set(joinHex(rgb, Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)) / 100)), onkeydown: (e) => e.key === 'Enter' && e.target.blur() }),
    ...rowActions(toggle, remove, enabled));
}

// A list of paints (fill or stroke): solid colors, variables, gradients, images.
function paints(key) {
  const list = [].concat(n[key] ?? []);
  const setList = (next) => update({ [key]: next.length === 0 ? undefined : next.length === 1 && typeof next[0] === 'string' ? next[0] : next });
  const rows = list.map((p, i) => {
    const replace = (v) => setList(list.map((x, j) => (j === i ? v : x)));
    const remove = () => setList(list.filter((_, j) => j !== i));
    const enabled = typeof p !== 'object' || p.enabled !== false;
    const toggle = () => replace(typeof p === 'string' ? { type: 'color', color: p, enabled: false } : { ...p, enabled: !enabled });
    if (typeof p === 'string') return colorRow(p, replace, { remove, toggle });
    if (p.type === 'color') return colorRow(p.color, (c) => replace({ ...p, color: c }), { remove, toggle, enabled });
    if (p.type === 'gradient') {
      const stops = p.colors ?? [];
      const head = select(p.gradientType ?? 'linear', [['linear', 'Gradiente linear'], ['radial', 'Gradiente radial'], ['angular', 'Gradiente angular']], (v) => replace({ ...p, gradientType: v }));
      head.append(...rowActions(toggle, remove, enabled).filter(Boolean));
      return h('div', { class: 'stack' }, head,
        num('Rot.', p.rotation ?? 0, (v) => replace({ ...p, rotation: v }), { suffix: '°', title: 'Rotação (anti-horária)' }),
        ...stops.map((s, j) => h('div', { class: 'stop' },
          colorRow(s.color, (c) => replace({ ...p, colors: stops.map((x, k) => (k === j ? { ...x, color: c } : x)) })),
          num('', Math.round((s.position ?? 0) * 100), (v) => replace({ ...p, colors: stops.map((x, k) => (k === j ? { ...x, position: v / 100 } : x)) }), { min: 0, max: 100, suffix: '%' }))));
    }
    if (p.type === 'image')
      return h('div', { class: 'stack' },
        h('div', { class: `field paint${enabled ? '' : ' off'}` }, ic('image', 16), h('span', { class: 'val', title: p.url, 'data-i18n-ignore': true, 'data-i18n-ignore-attrs': true }, p.url || 'Sem imagem'), ...rowActions(toggle, remove, enabled)),
        h('div', { class: 'g2' },
          select(p.mode ?? 'cover', [['cover', 'Preencher'], ['contain', 'Ajustar'], ['stretch', 'Esticar']], (v) => replace({ ...p, mode: v })),
          h('button', { class: 'btn solid', onclick: () => pickImage((url) => replace({ ...p, url })) }, ic('upload', 14), 'Trocar')));
    if (p.type === 'shader')
      return h('div', { class: 'stack' }, shaderHead(p, 'fill', replace, toggle, remove, enabled), ...shaderControls(p, replace));
    return h('div', { class: 'hint' }, `${p.type} (edite no JSON avançado)`);
  });
  const add = (e) => { const at = e.currentTarget; menu(at, [
    { label: 'Cor sólida', icon: 'square', run: () => setList([...list, key === 'stroke' ? '#000000' : '#D9D9D9']) },
    { label: 'Gradiente', icon: 'blend', run: () => setList([...list, { type: 'gradient', gradientType: 'linear', rotation: 180, colors: [{ color: '#FFFFFF', position: 0 }, { color: '#000000', position: 1 }] }]) },
    ...(key === 'fill' && n.type !== 'text' && n.type !== 'icon' ? [{ label: 'Imagem', icon: 'image', run: () => pickImage((url) => setList([...list, { type: 'image', url, mode: 'cover' }])) },
      { label: 'Shader', icon: 'sparkles', run: () => shaderMenu(at, 'fill', (url) => setList([...list, { type: 'shader', url }])) }] : []),
  ], { align: 'right' }); };
  return { rows, add: addBtn(key === 'fill' ? t('Add fill') : t('Add stroke'), add) };
}
// ---------------------------------------------------------------- shaders (fills and effects)
// Pena's library (public/shaders/library.json) and the .glsl sources the panel has read, to build the controls.
let library = null;
const sources = new Map(); // asset url -> source text (or null while it loads, '' if it failed)
const loadLibrary = () => (library ??= fetch('/shaders/library.json').then((r) => r.json()).catch(() => []));
function shaderSource(url) {
  const u = ctx.assetUrl(url), drawn = shaderText(u); // the canvas' copy is the fresh one (refetched after agent edits)
  if (drawn != null) return drawn;
  if (!sources.has(u)) {
    sources.set(u, null);
    fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '').then((s) => { sources.set(u, s); renderProps(ctx); });
  }
  return sources.get(u);
}
const shaderName = (url) => decodeURIComponent(String(url).split('/').pop()).replace(/\.(glsl|frag)$/, '');
// menu items: the library's shaders of a kind, then your own .glsl; `done(url)` gets the url next to the .pen
async function shaderMenu(anchor, kind, done) {
  const lib = (await loadLibrary()).filter((s) => s.kind === kind);
  menu(anchor, [
    { head: 'Biblioteca de shaders' },
    ...lib.map((s) => ({ label: s.label, raw: true, icon: kind === 'fill' ? 'paintbrush' : 'sparkles', run: async () => {
      const r = await fetch(`/shader-copy?name=${encodeURIComponent(s.name)}`, { method: 'POST' });
      if (r.ok) done((await r.json()).url); else ctx.toast(await r.text());
    } })),
    'sep',
    { label: 'Carregar .glsl…', icon: 'upload', run: () => pickFile('.glsl,.frag', done) },
  ], { align: 'right', search: 'Buscar shader' });
}
// The shader's own controls, from its annotations: sliders for ranges, colors, toggles, vectors, textures.
function shaderControls(spec, replace) {
  const src = shaderSource(spec.url);
  if (src == null) return [h('div', { class: 'hint' }, 'Carregando shader…')];
  if (!src) return [h('div', { class: 'hint error' }, 'Shader não encontrado')];
  const err = program(src).error;
  const set = (name, v) => { const u = { ...spec.uniforms }; if (v === undefined) delete u[name]; else u[name] = v; replace({ ...spec, uniforms: Object.keys(u).length ? u : undefined }); };
  const rows = controls(parseUniforms(src)).map((u) => {
    const label = h('span', { 'data-i18n-ignore': true }, u.label ?? u.name);
    const v = spec.uniforms?.[u.name] ?? u.default;
    if (u.color) return h('div', { class: 'stack' }, h('div', { class: 'sub', style: { margin: '2px 0 0' } }, label), colorRow(typeof v === 'string' ? v : '#FFFFFF', (c) => set(u.name, c)));
    if (u.type === 'bool') return check(label, v, (on) => set(u.name, on));
    if (u.type === 'sampler2D')
      return h('div', { class: 'g2' }, select(typeof v === 'string' && v.startsWith('pencil:') ? v : v ? 'image' : '', [['', 'Nenhuma'], ['pencil:object', 'Esta camada'], ['pencil:background', 'Fundo'], ['image', 'Imagem']], (k) => (k === 'image' ? pickImage((url) => set(u.name, url)) : set(u.name, k || undefined)), label),
        typeof v === 'string' && !v.startsWith('pencil:') ? h('span', { class: 'hint', title: v, 'data-i18n-ignore': true, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', alignSelf: 'center' } }, v) : h('span'));
    const dim = /vec([234])$/.exec(u.type)?.[1];
    if (dim) { const a = [].concat(v ?? []); return h('div', { class: 'stack' }, h('div', { class: 'sub', style: { margin: '2px 0 0' } }, label), h('div', { class: `g${Math.min(3, dim)}` }, [...Array(Number(dim))].map((_, i) => num('xyzw'[i], a[i] ?? 0, (x) => set(u.name, [...Array(Number(dim))].map((__, j) => (j === i ? x : a[j] ?? 0))))))); }
    return slider(label, v, (x) => set(u.name, x), { min: u.min, max: u.max, integer: u.type === 'int' });
  });
  return [...(err ? [h('div', { class: 'hint error', 'data-i18n-ignore': true, title: err }, err.split('\n')[0])] : []), ...rows];
}
// a labeled range slider with its number (variables show as a pill, like num())
function slider(label, value, set, { min, max, integer } = {}) {
  if (isVar(value) || min == null || max == null) return num(label, value ?? 0, set, { min, max, step: integer ? 1 : 0.01 });
  const step = integer ? 1 : 10 ** Math.floor(Math.log10((max - min) / 100 || 0.01)); // 0..1 -> 0.01, 0..60 -> 0.1
  const fix = (x) => (integer ? Math.round(x) : Math.round(x / step) * step);
  const out = h('input', { value: round(Number(value) || 0), inputmode: 'decimal', onchange: (e) => { const x = Number(e.target.value); if (Number.isFinite(x)) set(integer ? Math.round(x) : x); }, onkeydown: (e) => e.key === 'Enter' && e.target.blur() });
  const range = h('input', { type: 'range', min, max, step, value: Number(value) || 0, oninput: (e) => (out.value = round(fix(Number(e.target.value)))), onchange: (e) => set(fix(Number(e.target.value))) });
  return h('div', { class: 'field slider' }, h('span', { class: 'lbl' }, label), range, out);
}
function pickFile(accept, done) {
  const input = h('input', { type: 'file', accept });
  input.onchange = async () => {
    const f = input.files[0];
    const r = await fetch(`/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
    if (r.ok) done((await r.json()).url); else ctx.toast(await r.text());
  };
  input.click();
}
const shaderHead = (p, kind, replace, toggle, remove, enabled) => h('div', { class: `field paint pick${enabled ? '' : ' off'}`, title: `${p.url} — trocar shader`, onclick: (e) => shaderMenu(e.currentTarget, kind, (url) => replace({ type: 'shader', url, ...(p.enabled === false && { enabled: false }) })) },
  ic('sparkles', 16), h('span', { class: 'val', 'data-i18n-ignore': true }, shaderName(p.url || 'shader')), ic('chevron-down', 14),
  ...rowActions(toggle, remove, enabled));

function pickImage(done) {
  const input = h('input', { type: 'file', accept: 'image/*' });
  input.onchange = async () => {
    const f = input.files[0];
    const r = await fetch(`/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
    if (r.ok) done((await r.json()).url);
  };
  input.click();
}

// ---------------------------------------------------------------- node panel
const FONTS = ['Inter', 'Geist', 'Manrope', 'DM Sans', 'Plus Jakarta Sans', 'Space Grotesk', 'Poppins', 'Montserrat', 'Roboto', 'Open Sans', 'Lato', 'Work Sans', 'Outfit', 'Sora', 'Figtree', 'Instrument Sans', 'Playfair Display', 'Fraunces', 'Instrument Serif', 'DM Serif Display', 'Libre Baskerville', 'IBM Plex Mono', 'JetBrains Mono', 'Space Mono'];
const WEIGHTS = [['100', 'Thin'], ['200', 'Extra Light'], ['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semi Bold'], ['700', 'Bold'], ['800', 'Extra Bold'], ['900', 'Black']];
const TYPE_LABEL = { frame: 'Frame', group: 'Grupo', text: 'Texto', rectangle: 'Retângulo', ellipse: 'Elipse', path: 'Vetor', icon: 'Ícone', polygon: 'Polígono', line: 'Linha', note: 'Nota', prompt: 'Prompt', context: 'Contexto', browser: 'Página web', script: 'Script' };

const TYPE_ICON = { frame: 'frame', group: 'group', text: 'type', rectangle: 'square', ellipse: 'circle', path: 'pen-tool', icon: 'shapes', polygon: 'hexagon', line: 'minus', note: 'sticky-note', prompt: 'sparkles', context: 'info', browser: 'globe', script: 'code' };

function panelHead(icon, name, path, buttons) {
  return h('div', { class: 'p-head' }, ic(icon), h('div', { class: 'names' }, name, path), ...buttons);
}
// menus opened from the inspector: their headings are sentences, not the usual small caps
const propsMenu = (e, items) => menu(e.currentTarget, items, { align: 'right' }).classList.add('props-menu');
const hidePanel = { label: 'Ocultar painel', icon: 'panel-right-close', run: () => document.body.classList.add('no-props') };

function componentButton() {
  if (n.reusable && !ctx.isPath(id)) {
    let count = 0;
    indexNodes(ctx.doc).forEach(({ node }) => node.type === 'ref' && node.ref === id && count++);
    return iconBtn('component', 'Componente principal', (e) => propsMenu(e, [
      { head: `Componente principal · ${count} instância${count === 1 ? '' : 's'}` },
      { label: 'Instância', icon: 'plus', run: () => ctx.commit((api) => api.Insert('document', { type: 'ref', ref: id, name: n.name, x: (n.x ?? 0) + (el?.offsetWidth ?? 100) + 40, y: n.y ?? 0 }), { select: (nid) => nid }) },
      { label: 'Desfazer', icon: 'unlink', run: () => update({ reusable: false }) },
    ]), true);
  }
  if (n._ref && !ctx.isPath(id)) {
    const source = indexNodes(ctx.doc).get(n._ref)?.node;
    return iconBtn('component', 'Instância', (e) => propsMenu(e, [
      { head: `Instância de “${source?.name ?? n._ref}”` },
      n._ref.includes(':') ? { label: 'Abrir biblioteca', icon: 'folder-open', run: () => ctx.openLib(n._ref) }
        : { label: 'Componente', icon: 'component', run: () => ctx.select(n._ref) },
      { label: 'Desvincular', icon: 'unlink', run: detach },
    ]), true);
  }
  if (ctx.isPath(id)) {
    const [inst, ...rest] = id.split('/');
    const has = !!indexNodes(ctx.doc).get(inst)?.node.descendants?.[rest.join('/')];
    return iconBtn('component', 'Dentro de uma instância', (e) => propsMenu(e, [
      { head: 'Dentro de uma instância: alterações viram overrides só desta instância.' },
      ...(has ? [{ label: 'Resetar overrides', icon: 'rotate-ccw', run: () => ctx.commit((api) => { const node = indexNodes(ctx.doc).get(inst).node; const d = { ...node.descendants }; delete d[rest.join('/')]; api.Update(inst, { descendants: undefined }); node.descendants = d; }) }] : []),
    ]), has);
  }
  if (['note', 'prompt', 'context'].includes(n.type)) return null;
  return iconBtn('component', 'Criar componente', () => update({ reusable: true }));
}

const copyHtml = async () => { await navigator.clipboard.writeText(await ctx.exportNode(id, 'html-css', { includeHtmlScaffold: false })); ctx.toast('HTML copiado'); };

function nodePanel() {
  id = ctx.selected;
  ({ node: n } = ctx.info(id));
  const parent = ctx.info(id).parent;
  raw = ctx.isPath(id) ? null : indexNodes(ctx.doc).get(id)?.node;
  el = ctx.elOf(id);
  update = (props) => ctx.commit((api) => api.Update(id, props));
  const inPath = ctx.isPath(id);
  const parentLayout = parent?.type === 'frame' ? parent.layout ?? 'horizontal' : 'none';
  const inFlow = parentLayout !== 'none' && n.layoutPosition !== 'absolute';
  const out = [];
  const label = (node) => node.name || t(TYPE_LABEL[node.type] ?? node.type);

  // layer header
  const trail = [];
  for (let p = parent; p; p = ctx.info(p.id)?.parent) trail.unshift(label(p));
  out.push(panelHead(TYPE_ICON[n.type] ?? 'frame',
    h('input', { class: 'name', value: n.name ?? '', 'aria-label': 'Nome', placeholder: TYPE_LABEL[n.type] ?? n.type, onchange: (e) => update({ name: e.target.value }), onkeydown: (e) => e.key === 'Enter' && e.target.blur() }),
    h('div', { class: 'path', 'data-i18n-ignore': trail.length > 0, 'data-i18n-ignore-attrs': trail.length > 0, title: trail.join(' › ') }, trail.length ? trail.join(' › ') : TYPE_LABEL[n.type] ?? n.type),
    [componentButton(), iconBtn('ellipsis', 'Mais ações', (e) => propsMenu(e, [
      { label: 'Copiar link para o agente', icon: 'link', note: '⌘L', run: () => ctx.copyLink(id) },
      { label: 'Copiar HTML', icon: 'code', run: copyHtml },
      { label: 'Exportar HTML', icon: 'file-code', run: () => ctx.download(id, 'html-css') },
      { label: n.enabled === false ? 'Mostrar camada' : 'Ocultar camada', icon: n.enabled === false ? 'eye' : 'eye-off', run: () => update({ enabled: n.enabled === false ? undefined : false }) },
      'sep',
      hidePanel,
    ]))]));

  // position and size
  const rect = el?.getBoundingClientRect(), pr = parent && ctx.elOf(parent.id)?.getBoundingClientRect();
  const z = rect ? rect.width / el.offsetWidth || 1 : 1;
  const laid = (k) => (rect && pr ? Math.round((k === 'x' ? rect.left - pr.left : rect.top - pr.top) / z) : n[k] ?? 0);
  const xy = (k) => (inFlow
    ? num(k.toUpperCase(), laid(k), null, { readonly: true, title: 'Posicionado pelo layout do pai.' })
    : num(k.toUpperCase(), n[k] ?? 0, (v) => update({ [k]: v })));
  const size = [h('div', { class: 'g2' }, xy('x'), xy('y'))];
  if (n.type !== 'group') {
    const dim = (k) => {
      const v = n[k];
      const measured = el ? Math.round(k === 'width' ? el.offsetWidth : el.offsetHeight) : 0;
      return num(k === 'width' ? loc('L', 'W') : loc('A', 'H'), typeof v === 'number' || isVar(v) ? v : measured, (val) => update({ [k]: val }), { min: 0, title: k === 'width' ? 'Largura' : 'Altura' });
    };
    const mode = (k) => (String(n[k]).startsWith('fill_container') ? 'fill' : String(n[k] ?? (n.type === 'frame' ? 'fit_content' : '')).startsWith('fit_content') ? 'hug' : 'fixed');
    const canHug = ['frame', 'text', 'ref'].includes(n.type);
    const set = (k, m) => update({ [k]: m === 'fill' ? 'fill_container' : m === 'hug' ? 'fit_content' : el ? Math.round(k === 'width' ? el.offsetWidth : el.offsetHeight) : 100 });
    const sizing = (k) => {
      const m = mode(k), w = k === 'width';
      // what the box says: the current mode, or (fixed) the one each axis is most often switched to
      const shown = m === 'hug' || (m === 'fixed' && !w && canHug) ? 'hug' : 'fill';
      const name = shown === 'fill' ? (w ? loc('L preenche', 'Fill width') : loc('A preenche', 'Fill height')) : (w ? loc('L automática', 'Hug width') : loc('A automática', 'Hug height'));
      return check(name, m !== 'fixed', (_, anchor) => (canHug
        ? menu(anchor, [['fixed', w ? 'Largura fixa' : 'Altura fixa'], ['fill', w ? 'Preencher largura' : 'Preencher altura'], ['hug', w ? 'Largura automática' : 'Altura automática']].map(([v, l]) => ({ label: l, on: v === m, run: () => set(k, v) })))
        : set(k, m === 'fill' ? 'fixed' : 'fill')));
    };
    size.push(h('div', { class: 'g2' }, dim('width'), dim('height')), h('div', { class: 'g2' }, sizing('width'), sizing('height')));
  }
  out.push(section('position', 'Posição e tamanho', size));

  // what only some node types have
  if (n.type === 'text' || n.type === 'note' || n.type === 'prompt') out.push(typeSection());
  if (n.type === 'icon') out.push(iconSection());
  if (n.type === 'ellipse') out.push(section('arc', 'Arco', [h('div', { class: 'g2' },
    num('Início', n.startAngle ?? 0, (v) => update({ startAngle: v || undefined }), { suffix: '°' }),
    num('Arco', n.sweepAngle ?? 360, (v) => update({ sweepAngle: v === 360 ? undefined : v }), { suffix: '°' })),
  num('Furo', Math.round((n.innerRadius ?? 0) * 100), (v) => update({ innerRadius: v / 100 || undefined }), { min: 0, max: 100, suffix: '%' })]));
  if (n.type === 'polygon') out.push(section('poly', 'Polígono', num('Lados', n.polygonCount ?? 3, (v) => update({ polygonCount: Math.max(3, Math.round(v)) }), { min: 3 })));
  if (n.type === 'browser') out.push(section('browser', 'Página web', [text('URL', n.url, (v) => update({ url: v })), num('Zoom', (n.zoom ?? 1) * 100, (v) => update({ zoom: v / 100 }), { suffix: '%' })]));

  const layout = n.type === 'frame' && (n.layout ?? 'horizontal');
  const pad = n.padding;
  const pads = pad == null ? [0, 0, 0, 0] : !Array.isArray(pad) ? [pad, pad, pad, pad] : pad.length === 2 ? [pad[0], pad[1], pad[0], pad[1]] : pad;
  const setPad = (p) => update({ padding: p.every((x) => x === p[0]) ? p[0] || undefined : p[0] === p[2] && p[1] === p[3] ? [p[0], p[1]] : p });
  if (layout) out.push(layoutSection(layout, pads, setPad));

  // appearance
  const radiusAll = Array.isArray(n.cornerRadius);
  out.push(section('appearance', 'Aparência', h('div', { class: 'g2' },
    num('Opac.', typeof n.opacity === 'number' ? n.opacity : n.opacity ?? 1, (v) => update({ opacity: v >= 1 ? undefined : v }), { scale: 100, min: 0, max: 1, suffix: '%', title: 'Opacidade' }),
    ['frame', 'rectangle', 'polygon', 'browser', 'ref'].includes(n.type) && num('Raio', radiusAll ? '' : n.cornerRadius ?? 0, (v) => update({ cornerRadius: v || undefined }), { min: 0, title: 'Raio dos cantos', placeholder: radiusAll ? t('Misto') : undefined }))));

  // fill / stroke / effects
  if (!['group', 'note', 'prompt', 'context', 'script'].includes(n.type)) {
    const fill = paints('fill');
    out.push(section('fill', n.type === 'text' ? 'Cor do texto' : 'Preenchimento', fill.rows, [fill.add]));
    if (n.type !== 'text' && n.type !== 'icon') {
      const stroke = paints('stroke');
      out.push(section('stroke', 'Contorno', [...stroke.rows,
        n.stroke != null && h('div', { class: 'g2' }, typeof n.strokeWidth === 'object' ? h('div', { class: 'hint' }, 'Larguras por lado (JSON)') : num('Esp.', n.strokeWidth ?? 1, (v) => update({ strokeWidth: v }), { min: 0, title: 'Espessura' }),
          select(n.strokeAlignment ?? 'inner', [['inner', 'Dentro'], ['center', 'Centro'], ['outer', 'Fora']], (v) => update({ strokeAlignment: v })))], [stroke.add]));
    }
  }
  out.push(effectsSection());
  out.push(exportSection());
  out.push(section('context', 'Nota para o agente', h('textarea', { class: 'note', placeholder: 'Ex.: este botão abre a sacola', 'aria-label': 'Nota para o agente', value: n.context ?? '', onchange: (e) => update({ context: e.target.value || undefined }) })));

  // ---- below: what the design does not draw, in the same section style
  const align = [];
  if (parent && !inFlow && !inPath && el) {
    const pw = pr ? pr.width / z : 0, ph = pr ? pr.height / z : 0, w = el.offsetWidth, hh = el.offsetHeight;
    align.push(h('div', { class: 'g2' },
      h('div', { class: 'seg' }, iconBtn('align-start-vertical', 'Esquerda', () => update({ x: 0 })), iconBtn('align-center-vertical', 'Centro', () => update({ x: Math.round((pw - w) / 2) })), iconBtn('align-end-vertical', 'Direita', () => update({ x: Math.round(pw - w) }))),
      h('div', { class: 'seg' }, iconBtn('align-start-horizontal', 'Topo', () => update({ y: 0 })), iconBtn('align-center-horizontal', 'Meio', () => update({ y: Math.round((ph - hh) / 2) })), iconBtn('align-end-horizontal', 'Base', () => update({ y: Math.round(ph - hh) })))));
  }
  align.push(h('div', { class: 'g2' }, num('Rot.', n.rotation ?? 0, (v) => update({ rotation: v || undefined }), { suffix: '°', title: 'Rotação (anti-horária)' }),
    h('div', { class: 'seg' }, iconBtn('rotate-ccw-square', 'Girar 90°', () => update({ rotation: ((typeof n.rotation === 'number' ? n.rotation : 0) + 90) % 360 })), iconBtn('flip-horizontal-2', 'Espelhar horizontal', () => update({ flipX: !n.flipX || undefined }), n.flipX), iconBtn('flip-vertical-2', 'Espelhar vertical', () => update({ flipY: !n.flipY || undefined }), n.flipY))));
  if (parentLayout !== 'none' && !inPath) align.push(check('Posição absoluta (ignora o layout)', n.layoutPosition === 'absolute', (on) => update({ layoutPosition: on ? 'absolute' : undefined })));
  out.push(section('align', 'Alinhamento e rotação', align));

  if (layout && layout !== 'none') out.push(contentSection(layout, pads, setPad));
  if (['frame', 'rectangle', 'ref'].includes(n.type)) out.push(section('corners', n.type === 'frame' ? 'Cantos e recorte' : 'Cantos', [
    check('Raio por canto', radiusAll, () => update({ cornerRadius: radiusAll ? n.cornerRadius[0] : Array(4).fill(n.cornerRadius ?? 0) })),
    radiusAll && h('div', { class: 'g2' }, ...['↖', '↗', '↙', '↘'].map((l, k) => { const i = [0, 1, 3, 2][k]; return num(l, n.cornerRadius[i], (v) => update({ cornerRadius: n.cornerRadius.map((x, j) => (j === i ? v : x)) }), { min: 0 }); })),
    n.type === 'frame' && check('Cortar conteúdo', n.clip === true, (on) => update({ clip: on || undefined }))]));

  const axes = Object.entries(ctx.doc.themes ?? {});
  if (axes.length && !inPath)
    out.push(section('theme', 'Tema', axes.map(([axis, values]) =>
      select(n.theme?.[axis] ?? '', [['', `Herdado`], ...values.map((v) => [v, v])], (v) => { const t = { ...n.theme }; if (v) t[axis] = v; else delete t[axis]; update({ theme: Object.keys(t).length ? t : undefined }); }, h('span', { 'data-i18n-ignore': true }, axis), { rawOptions: true }))));

  out.push(section('code', 'Código', [
    h('div', { class: 'g2' },
      h('button', { class: 'btn solid', onclick: copyHtml }, 'Copiar HTML'),
      h('button', { class: 'btn solid', onclick: () => ctx.download(id, 'html-css') }, 'Exportar HTML')),
    h('button', { class: 'btn solid', title: '⌘L', onclick: () => ctx.copyLink(id) }, 'Copiar link para o agente'),
    h('div', { class: 'hint' }, 'Cole o link no Claude Code/Codex: “implemente este link em Next.js”.')]));

  // raw JSON (everything the format supports, including what has no control yet)
  const json = inPath ? JSON.stringify(indexNodes(ctx.doc).get(id.split('/')[0])?.node.descendants?.[id.split('/').slice(1).join('/')] ?? {}, null, 2) : JSON.stringify((({ children, ...rest }) => rest)(raw ?? n), null, 2);
  out.push(section('json', inPath ? 'JSON dos overrides' : 'JSON avançado',
    h('textarea', { class: 'json', spellcheck: false, value: json, onchange: (e) => {
      let v;
      try { v = JSON.parse(e.target.value); } catch (err) { return ctx.toast(`JSON inválido: ${err.message}`); }
      if (inPath) return update(v);
      ctx.commit((api) => { api.touch(id); const node = indexNodes(ctx.doc).get(id).node; for (const k of Object.keys(node)) if (k !== 'children' && k !== 'id') delete node[k]; Object.assign(node, v, { id }); });
    } }), [], { closed: true }));
  return out;
}

function exportSection() {
  const rows = exportRows.get(id) ?? [];
  const set = (next) => { exportRows.set(id, next); renderProps(ctx); };
  return section('export', 'Exportar', rows.map((r, i) => h('div', { class: 'export-row' },
    select(String(r.scale), [['0.5', '0.5x'], ['1', '1x'], ['2', '2x'], ['3', '3x'], ['4', '4x']], (v) => (r.scale = Number(v))),
    select(r.format, [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP'], ['svg', 'SVG'], ['pdf', 'PDF']], (v) => (r.format = v)),
    h('div', { class: 'field acts' }, mini('download', 'Exportar camada', () => ctx.download(id, r.format, r.scale)), mini('minus', 'Remover', () => set(rows.filter((_, j) => j !== i)))))),
  [addBtn('Adicionar exportação', () => { collapsed.delete('export'); set([...rows, { scale: 2, format: 'png' }]); })]);
}

function detach() {
  // Replace the instance with a plain copy of its resolved tree.
  ctx.commit((api) => {
    const parentId = ctx.info(id).parent?.id ?? 'document';
    const siblings = ctx.info(id).parent?.children ?? null;
    const index = siblings ? siblings.findIndex((c) => c.id === id) : ctx.doc.children.findIndex((c) => c.id === id);
    const copy = api.Copy(id, parentId);
    api.Delete(id);
    api.Move(copy, parentId, index);
    const node = indexNodes(ctx.doc).get(copy).node;
    const strip = (x) => { delete x._ref; delete x.reusable; (x.children ?? []).forEach(strip); };
    strip(node);
    return copy;
  }, { select: (cid) => cid });
}

function layoutSection(layout, pads, setPad) {
  const body = [seg(layout, [['none', 'layout-grid', 'Livre (sem layout)', loc('Livre', 'Free')], ['vertical', 'arrow-down', 'Vertical', loc('Coluna', 'Column')], ['horizontal', 'arrow-right', 'Horizontal', loc('Linha', 'Row')]], (v) => update({ layout: v }))];
  if (layout !== 'none') {
    const even = pads.every((x) => x === pads[0]);
    const short = pads[0] === pads[2] && pads[1] === pads[3] ? [pads[0], pads[1]] : pads;
    // one value for all sides, or CSS-like "12 8" / "12 8 4 8"
    const setText = (s) => {
      const a = s.trim().split(/[\s,]+/).map(Number);
      if (s.trim() && a.length <= 4 && a.every((x) => Number.isFinite(x) && x >= 0)) setPad([a[0], a[1] ?? a[0], a[2] ?? a[0], a[3] ?? a[1] ?? a[0]]);
      else renderProps(ctx);
    };
    body.push(h('div', { class: 'g2' },
      num(loc('Gap', 'Gap'), n.gap ?? 0, (v) => update({ gap: v || undefined }), { min: 0 }),
      even ? num('Pad', pads[0], (v) => setPad([v, v, v, v]), { min: 0, title: 'Padding' }) : text('Pad', short.map((v) => res(v)).join(' '), setText, { title: 'Padding' })));
  }
  return section('layout', 'Layout', body);
}

function contentSection(layout, pads, setPad) {
  const J = n.justifyContent ?? 'start', A = n.alignItems ?? 'start';
  const pos = ['start', 'center', 'end'];
  const spaced = J === 'space_between' || J === 'space_around';
  const cells = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) {
      const [main, cross] = layout === 'horizontal' ? [pos[col], pos[row]] : [pos[row], pos[col]];
      const on = cross === A && (spaced || main === J);
      cells.push(h('button', { class: on ? 'on' : '', title: `${main} / ${cross}`, 'aria-label': `${main} / ${cross}`, onclick: () => update(spaced ? { alignItems: cross === 'start' ? undefined : cross } : { justifyContent: main === 'start' ? undefined : main, alignItems: cross === 'start' ? undefined : cross }) }));
    }
  return section('content', 'Alinhar conteúdo', [
    h('div', { class: 'align9' }, cells),
    select(spaced ? J : '', [['', 'Espaçamento fixo'], ['space_between', 'Espaço entre'], ['space_around', 'Espaço ao redor']], (v) => update({ justifyContent: v || undefined })),
    h('div', { class: 'g2' }, ...[0, 1, 3, 2].map((i) => num(['↑', '→', '↓', '←'][i], pads[i], (v) => setPad(pads.map((x, j) => (j === i ? v : x))), { min: 0, title: ['Padding superior', 'Padding direito', 'Padding inferior', 'Padding esquerdo'][i] })))]);
}

function typeSection() {
  const family = n.fontFamily ?? 'Inter';
  const list = h('datalist', { id: 'fonts-list' }, FONTS.map((f) => h('option', { value: f })));
  return section('type', 'Tipografia', [
    list,
    text('Fonte', family, (v) => update({ fontFamily: v }), { list: 'fonts-list' }),
    select(String(n.fontWeight ?? '400'), WEIGHTS, (v) => update({ fontWeight: v }), 'Peso'),
    num('Tamanho', n.fontSize ?? 14, (v) => update({ fontSize: v }), { min: 1 }),
    h('div', { class: 'g2' }, num('Alt.', n.lineHeight ?? '', (v) => update({ lineHeight: v }), { step: 0.05, title: 'Altura da linha (× tamanho)' }), num('Esp.', n.letterSpacing ?? 0, (v) => update({ letterSpacing: v || undefined }), { step: 0.1, title: 'Espaçamento entre letras' })),
    n.type === 'text' && select(n.textGrowth ?? 'auto', [['auto', 'Auto (não quebra)'], ['fixed-width', 'Largura fixa (quebra)'], ['fixed-width-height', 'Tamanho fixo']], (v) => update({ textGrowth: v }), 'Texto'),
    n.type === 'text' && seg(n.textAlign ?? 'left', [['left', 'align-left', 'Esquerda'], ['center', 'align-center', 'Centro'], ['right', 'align-right', 'Direita'], ['justify', 'align-justify', 'Justificar']], (v) => update({ textAlign: v === 'left' ? undefined : v })),
    n.type === 'text' && h('div', { class: 'g2' },
      seg(n.textAlignVertical ?? 'top', [['top', 'arrow-up-to-line', 'Topo'], ['middle', 'fold-vertical', 'Meio'], ['bottom', 'arrow-down-to-line', 'Base']], (v) => update({ textAlignVertical: v === 'top' ? undefined : v })),
      h('div', { class: 'seg' },
        iconBtn('italic', 'Itálico', () => update({ fontStyle: n.fontStyle === 'italic' ? undefined : 'italic' }), n.fontStyle === 'italic'),
        iconBtn('underline', 'Sublinhado', () => update({ underline: !n.underline || undefined }), n.underline),
        iconBtn('strikethrough', 'Tachado', () => update({ strikethrough: !n.strikethrough || undefined }), n.strikethrough))),
    n.type === 'text' && text('Link', n.href, (v) => update({ href: v || undefined }), { placeholder: 'Link (opcional)' }),
    n.type === 'prompt' && text('Modelo', n.model, (v) => update({ model: v || undefined }))]);
}

function iconSection() {
  const libs = [['lucide', 'Lucide'], ['feather', 'Feather'], ['phosphor', 'Phosphor'], ['Material Symbols Outlined', 'Material Outlined'], ['Material Symbols Rounded', 'Material Rounded'], ['Material Symbols Sharp', 'Material Sharp']];
  const name = text('', n.icon, (v) => update({ icon: v.trim() }), { placeholder: 'nome do ícone', 'aria-label': 'Ícone' });
  name.prepend(h('span', { class: 'glyph', style: { WebkitMask: `url(${iconUrl(n.library, n.icon)}) center / contain no-repeat` } }));
  return section('icon', 'Ícone', [
    select(n.library ?? 'lucide', libs, (v) => update({ library: v })),
    name,
    h('a', { class: 'hint', href: n.library?.startsWith('Material') ? 'https://fonts.google.com/icons' : { phosphor: 'https://phosphoricons.com', feather: 'https://feathericons.com' }[n.library] ?? 'https://lucide.dev/icons', target: '_blank' }, 'Procurar ícones ↗')]);
}

function effectsSection() {
  const list = [].concat(n.effect ?? []);
  const setList = (next) => update({ effect: next.length ? (next.length === 1 ? next[0] : next) : undefined });
  const rows = list.map((e, i) => {
    const replace = (v) => setList(list.map((x, j) => (j === i ? v : x)));
    const remove = () => setList(list.filter((_, j) => j !== i));
    const enabled = e.enabled !== false;
    const toggle = () => replace({ ...e, enabled: enabled ? false : undefined });
    if (e.type === 'shader')
      return h('div', { class: 'stack' }, shaderHead(e, 'effect', replace, toggle, remove, enabled), ...shaderControls(e, replace));
    const head = select(e.type === 'shadow' ? (e.shadowType === 'inner' ? 'inner' : 'shadow') : e.type, [['shadow', 'Sombra'], ['inner', 'Sombra interna'], ['blur', 'Desfoque'], ['background_blur', 'Desfoque de fundo']], (v) =>
      replace(v === 'shadow' || v === 'inner' ? { type: 'shadow', shadowType: v === 'inner' ? 'inner' : 'outer', offset: e.offset ?? { x: 0, y: 4 }, blur: e.blur ?? 12, color: e.color ?? '#00000026' } : { type: v, radius: e.radius ?? 8 }));
    head.append(...rowActions(toggle, remove, enabled));
    if (e.type !== 'shadow') return h('div', { class: 'stack' }, head, num('Raio', e.radius ?? 0, (v) => replace({ ...e, radius: v }), { min: 0 }));
    return h('div', { class: 'stack' }, head,
      h('div', { class: 'g2' }, num('X', e.offset?.x ?? 0, (v) => replace({ ...e, offset: { x: v, y: e.offset?.y ?? 0 } })), num('Y', e.offset?.y ?? 0, (v) => replace({ ...e, offset: { x: e.offset?.x ?? 0, y: v } }))),
      num('Desfoque', e.blur ?? 0, (v) => replace({ ...e, blur: v }), { min: 0 }),
      colorRow(e.color ?? '#00000040', (c) => replace({ ...e, color: c })));
  });
  const add = (ev) => { const at = ev.currentTarget; menu(at, [
    { label: 'Sombra', icon: 'square', run: () => setList([...list, { type: 'shadow', shadowType: 'outer', offset: { x: 0, y: 4 }, blur: 12, color: '#00000026' }]) },
    { label: 'Desfoque', icon: 'droplet', run: () => setList([...list, { type: 'blur', radius: 8 }]) },
    { label: 'Desfoque de fundo', icon: 'droplets', run: () => setList([...list, { type: 'background_blur', radius: 16 }]) },
    { label: 'Shader', icon: 'sparkles', run: () => shaderMenu(at, 'effect', (url) => setList([...list, { type: 'shader', url }])) },
  ], { align: 'right' }); };
  return section('effects', 'Efeitos', rows, [addBtn('Adicionar efeito', add)]);
}

// ---------------------------------------------------------------- document panel (nothing selected)
const openVars = () => import('./variables.js').then((m) => m.openVariables({ getDoc: () => ctx.doc, commit: ctx.commit, toast: ctx.toast }));

function docPanel() {
  const d = ctx.doc;
  const vars = Object.entries(d.variables ?? {});
  const themeNow = { ...themeDefaults(d), ...ctx.theme };
  const out = [panelHead('file', h('div', { class: 'name' }, 'Documento'), h('div', { class: 'path' }, 'Variáveis e temas do arquivo'), [iconBtn('ellipsis', 'Mais ações', (e) => propsMenu(e, [hidePanel]))])];
  out.push(section('doc-vars', `Variáveis${vars.length ? ` (${vars.length})` : ''}`, [
    ...(vars.length
      ? [h('div', { class: 'vars' }, vars.map(([name, def]) => {
        const value = resolveValue(d, `$${name}`, themeNow);
        const themed = Array.isArray(def.value);
        return h('div', { class: 'v', title: themed ? 'Valor depende do tema' : '' },
          def.type === 'color' ? h('span', { class: 'sw', style: { background: value } }) : ic({ number: 'hash', string: 'type', boolean: 'toggle-left' }[def.type] ?? 'braces', 16),
          h('span', { class: 'nm', 'data-i18n-ignore': true }, name), h('span', { class: 'val', 'data-i18n-ignore': true }, `${value ?? ''}${themed ? ' ◐' : ''}`));
      }))]
      : [h('div', { class: 'hint' }, 'Sem variáveis. Peça ao agente: “crie variáveis de cor para claro e escuro”.')]),
    h('button', { class: 'btn solid', onclick: openVars }, ic('braces', 14), 'Gerenciar variáveis')], [addBtn('Adicionar variável', openVars)]));
  const axes = Object.entries(d.themes ?? {});
  out.push(section('doc-themes', 'Temas', axes.length
    ? h('div', { class: 'stack' }, axes.map(([axis, values]) => h('div', { class: 'hint' }, h('b', { 'data-i18n-ignore': true }, axis), ': ', h('span', { 'data-i18n-ignore': true }, values.join(' · ')))))
    : h('div', { class: 'hint' }, 'Temas surgem de variáveis com valores por tema (ex.: Mode: Light/Dark).')));
  if (d.fonts?.length) out.push(section('doc-fonts', 'Fontes do arquivo', h('div', { class: 'stack' }, d.fonts.map((f) => h('div', { class: 'hint' }, `${f.name} — ${f.url}`)))));
  let count = 0;
  indexNodes(d).forEach(() => count++);
  out.push(section('doc-info', 'Arquivo', h('div', { class: 'hint' }, `Formato .pen ${d.version} · ${d.children.filter((c) => c.type !== 'connection').length} itens no topo · ${count} nós`)));
  return out;
}
