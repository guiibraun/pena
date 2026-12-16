// "Exportar" (docs/v2/layout.pen 34, 42, 60, 61, 62, 63): one dialog with three steps: setup (one format or several
// outputs), running (progress per file, cancellable) and done (per-format result, retry of the files that failed).
// Up to two screens use the compact dialog (34, 42); more use the grid with search (60-63).
//
// openExport(ctx), ctx = {
//   screens:    [{ id, name, w, h }]           what can be exported, in the order to list (w/h: canvas size)
//   selected:   [id]                           ticked at the start (none of them listed → all ticked)
//   name:       'cafe-aurora'                  file name without extension, for the .zip and multi-screen PDF/.fig
//   exportNode: (id, format, { scale }) => …   the editor's exportNode (data URL, or a string for svg and html-css)
//   exportFig:  (ids) => Promise<dataUrl>      one .fig with exactly these layers
//   reveal?:    () => void                     shows the saved file in its folder; without it the last button is "Concluir"
// }
import { h, ic, menu } from './ui.js';
import { t } from './i18n.js';

const FORMATS = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', svg: 'SVG', pdf: 'PDF', 'html-css': 'HTML + CSS', fig: 'Figma' };
const GROUPS = [['Imagem', ['png', 'jpeg', 'webp']], ['Vetor', ['svg', 'pdf']], ['Editável', ['html-css', 'fig']]];
const NEXT = ['png', 'svg', 'pdf', 'jpeg', 'webp', 'html-css', 'fig']; // what "Adicionar formato" offers first
const EXT = { jpeg: 'jpg', 'html-css': 'html' };
const RASTER = new Set(['png', 'jpeg', 'webp']);
const BUNDLED = new Set(['pdf', 'fig']); // one file for all its screens
const SCALES = [1, 2, 3];
const MAX_SIDE = 8192; // what the GPU can draw

const tf = (text, vars) => t(text).replace(/\{(\w+)\}/g, (_, k) => vars[k]);
const count = (n, one, many, vars = {}) => tf(n === 1 ? one : many, { n, ...vars });
const fileCount = (n) => count(n, '1 arquivo', '{n} arquivos');
const scaleFor = (s, scale) => Math.min(scale, MAX_SIDE / Math.max(s.w, s.h));
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); // search ignores case and accents
const safeName = (s) => String(s).replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-').trim() || 'export';

// The files an export makes: one per screen, except PDF and .fig. Names never repeat.
export function planFiles(outputs, screens, checked, docName) {
  const used = new Set(), files = [];
  const unique = (base, ext) => {
    let name = `${base}.${ext}`;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}.${ext}`;
    used.add(name.toLowerCase());
    return name;
  };
  for (const o of outputs) {
    const list = screens.filter((s) => checked.has(s.id) && (!o.ids || o.ids.has(s.id)));
    const groups = BUNDLED.has(o.format) ? (list.length ? [list] : []) : list.map((s) => [s]);
    for (const g of groups) files.push({ format: o.format, scale: o.scale, screens: g, status: 'queued', name: unique(safeName(g.length > 1 ? docName : g[0].name), EXT[o.format] ?? o.format) });
  }
  return files;
}

// A .zip without compression (PNG, JPEG, WebP, PDF and .fig are compressed already).
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (bytes) => { let c = -1; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const le = (...fields) => {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, f) => n + f[1], 0)));
  let at = 0;
  for (const [value, size] of fields) { out[size === 2 ? 'setUint16' : 'setUint32'](at, value, true); at += size; }
  return new Uint8Array(out.buffer);
};
export async function zip(files) {
  const parts = [], dir = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), name = new TextEncoder().encode(f.name);
    // version, flags (UTF-8 names), method, time, date (1980-01-01), crc, sizes, name length, extra length
    const info = [[20, 2], [0x800, 2], [0, 2], [0, 2], [0x21, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
    const head = le([0x04034b50, 4], ...info);
    parts.push(head, name, data);
    dir.push(le([0x02014b50, 4], [20, 2], ...info, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), name);
    offset += head.length + name.length + data.length;
  }
  const size = dir.reduce((n, p) => n + p.length, 0);
  return new Blob([...parts, ...dir, le([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2])], { type: 'application/zip' });
}

const toBlob = async (data, type) => (data.startsWith('data:') ? (await fetch(data)).blob() : new Blob([data], { type }));
const dataUrl = (blob) => new Promise((ok, fail) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => fail(fr.error); fr.readAsDataURL(blob); });

async function generate(ctx, file) {
  const [s] = file.screens, { format } = file;
  if (format === 'fig') return toBlob(await ctx.exportFig(file.screens.map((x) => x.id)));
  if (format === 'pdf') { // one page per screen
    const { jsPDF } = await import('https://esm.sh/jspdf@2.5.2');
    let pdf;
    for (const p of file.screens) {
      const size = [p.w, p.h], side = p.w > p.h ? 'l' : 'p';
      const png = await ctx.exportNode(p.id, 'png', { scale: scaleFor(p, file.scale) });
      if (pdf) pdf.addPage(size, side);
      else pdf = new jsPDF({ unit: 'px', format: size, orientation: side, hotfixes: ['px_scaling'] });
      pdf.addImage(png, 'PNG', 0, 0, p.w, p.h, undefined, 'FAST'); // uncompressed, a few screens make a huge file
    }
    return pdf.output('blob');
  }
  return toBlob(await ctx.exportNode(s.id, format, { scale: scaleFor(s, file.scale) }), format === 'svg' ? 'image/svg+xml' : 'text/html');
}

// The desktop app asks where the file goes (and shows it there); a browser downloads it.
async function save(name, blob) {
  if (window.__TAURI__) {
    const dot = name.lastIndexOf('.');
    return window.__TAURI__.core.invoke('save_export', { data: await dataUrl(blob), name: name.slice(0, dot), ext: name.slice(dot + 1) });
  }
  const url = URL.createObjectURL(blob);
  h('a', { download: name, href: url }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

let dlg;
export function openExport(ctx) {
  if (dlg?.open) return;
  const screens = ctx.screens, compact = screens.length <= 2;
  const picked = (ctx.selected ?? []).filter((id) => screens.some((s) => s.id === id));
  const checked = new Set(picked.length ? picked : screens.map((s) => s.id));
  let format = 'png', scale = 2, outputs = null, bundle = true, query = '';
  let step = 'setup', drawn = 'setup', job = null;
  const thumbs = new Map(); // screen id -> data URL

  dlg = h('dialog', { class: `xp${compact ? ' compact' : ''}`, 'aria-labelledby': 'xp-title' });
  const left = h('div', { class: 'xp-screens' }), right = h('div', { class: 'xp-side' });
  dlg.append(left, right);
  const close = () => dlg.close();
  // the editor's shortcuts (Delete, V, ⌘Z…) stay out of the dialog
  const keys = (e) => {
    e.stopPropagation();
    const m = e.key === 'Escape' && dlg.querySelector('.menu');
    if (m) e.preventDefault(), m.remove(); // Esc closes the open menu first
  };
  addEventListener('keydown', keys, true);
  dlg.addEventListener('close', () => { if (job) job.cancelled = true; removeEventListener('keydown', keys, true); dlg.remove(); });
  dlg.addEventListener('pointerdown', (e) => e.target === dlg && step !== 'running' && close()); // the backdrop (not while files are being made)

  const open = (anchor, items) => dlg.append(menu(anchor, items)); // inside the dialog: the top layer is above the page
  const btn = (cls, icon, label, onclick, props = {}) => h('button', { type: 'button', class: `xp-btn xp-${cls}`, 'data-k': label, onclick, ...props }, icon && ic(icon), h('span', {}, label));
  const title = (text) => h('div', { class: 'xp-title' }, h('h2', { id: 'xp-title' }, text),
    h('button', { type: 'button', class: 'xp-x', 'data-k': 'close', 'aria-label': 'Fechar (Esc)', title: 'Fechar (Esc)', onclick: close }, ic('x')));
  const current = () => outputs ?? [{ format, scale, ids: null }];
  const plan = () => planFiles(current(), screens, checked, ctx.name);

  function seg(label, items, value, set, text = (x) => FORMATS[x]) {
    return h('div', { class: 'xp-row' }, h('span', { class: 'xp-label' }, label),
      h('div', { class: 'xp-seg', role: 'group', 'aria-label': label }, items.map((x) =>
        h('button', { type: 'button', class: x === value ? 'on' : '', 'aria-pressed': String(x === value), 'data-k': `${label}:${x}`, onclick: () => { set(x); render(); } }, text(x)))));
  }
  function select(k, label, items, props = {}) {
    return h('button', { type: 'button', class: 'xp-select', 'data-k': k, 'aria-haspopup': 'menu', ...props, onclick: (e) => open(e.currentTarget, items()) },
      h('span', {}, label), ic('chevron-down', 14));
  }

  function addOutput() {
    const list = current().map((o) => ({ ...o }));
    const next = NEXT.find((f) => !list.some((o) => o.format === f)) ?? 'png';
    outputs = [...list, { format: next, scale, ids: null }];
    render();
  }
  function removeOutput(o) {
    outputs = outputs.filter((x) => x !== o);
    if (outputs.length === 1) { [{ format, scale }] = outputs; outputs = null; }
    render();
  }
  function scopeItems(o, i) {
    return [
      { label: 'Telas selecionadas', on: !o.ids, run: () => { o.ids = null; render(); } },
      'sep',
      ...screens.filter((s) => checked.has(s.id)).map((s) => ({ label: s.name, raw: true, on: !!o.ids?.has(s.id), run: () => {
        const ids = new Set(o.ids);
        if (!ids.delete(s.id)) ids.add(s.id);
        o.ids = ids.size ? ids : null;
        render();
        const again = dlg.querySelector(`[data-k="scope:${i}"]`); // stays open to tick the next one
        open(again, scopeItems(o, i));
      } })),
    ];
  }

  function outputCard(o, i) {
    const list = screens.filter((s) => checked.has(s.id) && (!o.ids || o.ids.has(s.id))).length;
    const result = o.format === 'pdf' && list ? count(list, '1 arquivo, 1 página', '1 arquivo, {n} páginas') : fileCount(o.format === 'fig' ? Math.min(list, 1) : list);
    return h('div', { class: 'xp-output' },
      h('div', { class: 'xp-output-row' },
        select(`format:${i}`, FORMATS[o.format], () => Object.entries(FORMATS).map(([f, label]) => ({ label, on: f === o.format, run: () => { o.format = f; render(); } })), { 'aria-label': 'Formato' }),
        RASTER.has(o.format) && select(`scale:${i}`, `${o.scale}×`, () => SCALES.map((x) => ({ label: `${x}×`, on: x === o.scale, run: () => { o.scale = x; render(); } })), { class: 'xp-select xp-scale', 'aria-label': 'Escala' }),
        h('button', { type: 'button', class: 'xp-x', 'data-k': `remove:${i}`, 'aria-label': 'Remover formato', title: 'Remover formato', onclick: () => removeOutput(o) }, ic('trash-2'))),
      h('div', { class: 'xp-output-row' },
        select(`scope:${i}`, o.ids ? count(o.ids.size, '1 tela escolhida', '{n} telas escolhidas') : 'Telas selecionadas', () => scopeItems(o, i), { class: 'xp-select xp-scope' }),
        h('span', { class: 'xp-count' }, result)));
  }

  function summary(files) {
    const n = files.length;
    if (!n) return 'Selecione pelo menos uma tela';
    if (outputs) return bundle && !compact && n > 1 ? tf('{n} arquivos em um .zip', { n }) : fileCount(n);
    const vars = { f: FORMATS[format], s: scale };
    if (format === 'pdf') return count(checked.size, '1 arquivo PDF, 1 página', '1 arquivo PDF, {n} páginas');
    if (RASTER.has(format)) return count(n, '1 arquivo {f} em {s}×', '{n} arquivos {f} em {s}×', vars);
    return count(n, '1 arquivo {f}', '{n} arquivos {f}', vars);
  }

  function setupSide() {
    const files = plan();
    const zipRow = !compact && h('label', { class: 'xp-zip' }, h('span', {}, 'Juntar tudo em um .zip'),
      h('input', { type: 'checkbox', class: 'st-switch', role: 'switch', 'data-k': 'zip', checked: bundle, onchange: (e) => { bundle = e.target.checked; render(); } }));
    const body = outputs
      ? [h('section', { class: 'xp-section' }, h('h3', {}, 'Formatos'), outputs.map(outputCard),
          btn('ghost', 'plus', 'Adicionar formato', addOutput))]
      : [h('section', { class: 'xp-section' }, h('h3', {}, 'Formato'),
          GROUPS.map(([label, items]) => seg(label, items, format, (x) => (format = x)))),
        h('section', { class: `xp-section${RASTER.has(format) || format === 'pdf' ? '' : ' off'}` }, h('h3', {}, 'Tamanho'),
          seg('Escala', SCALES, scale, (x) => (scale = x), (x) => `${x}×`)),
        !compact && btn('ghost', 'plus', 'Adicionar outro formato', addOutput)];
    const label = outputs ? count(files.length, 'Exportar 1 arquivo', 'Exportar {n} arquivos') : count(checked.size, 'Exportar 1 tela', 'Exportar {n} telas');
    return [title('Exportar'), ...body, zipRow,
      h('footer', {}, h('p', {}, summary(files)), btn('primary', 'download', label, () => run(files), { disabled: !files.length, 'data-k': 'run' }))];
  }

  function formatRows() {
    const by = new Map();
    for (const f of job.files) by.set(f.format, [...(by.get(f.format) ?? []), f]);
    return h('section', { class: 'xp-section xp-formats' }, h('h3', {}, 'Formatos'), [...by].map(([fmt, files]) => {
      const done = files.filter((f) => f.status === 'done').length, n = files.length;
      let icon = 'circle', tone = 'muted', note;
      if (step === 'done') {
        const failed = done < n, pages = files[0].screens.length;
        icon = failed ? 'circle-alert' : 'circle-check'; tone = failed ? 'bad' : 'ok';
        note = failed ? tf('{n} de {m}', { n: done, m: n }) : fmt === 'pdf' && n === 1 ? count(pages, '1 arquivo, 1 página', '1 arquivo, {n} páginas') : fileCount(n);
      } else if (files.some((f) => f.status === 'running')) {
        icon = 'loader-circle'; tone = 'ok spin'; note = tf('{n} de {m}', { n: done, m: n });
      } else if (files.every((f) => f.status === 'done' || f.status === 'failed')) {
        icon = done < n ? 'circle-alert' : 'circle-check'; tone = done < n ? 'bad' : 'ok';
        note = done < n ? tf('{n} de {m}', { n: done, m: n }) : fileCount(n);
      } else note = BUNDLED.has(fmt) && !done ? 'Na fila' : tf('{n} de {m}', { n: done, m: n });
      return h('div', { class: 'xp-format' }, h('span', { class: `xp-status ${tone}` }, ic(icon, 18)), h('b', {}, FORMATS[fmt]), h('span', {}, note));
    }));
  }

  function progress() {
    const done = job.files.filter((f) => f.status === 'done' || f.status === 'failed').length;
    const now = job.files.find((f) => f.status === 'running');
    return h('div', { class: 'xp-progress', role: 'status' },
      !compact && h('b', {}, tf('{n} de {m} arquivos', { n: done, m: job.files.length })),
      h('div', { class: 'xp-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(job.files.length), 'aria-valuenow': String(done) },
        h('i', { style: { width: `${(done / job.files.length) * 100}%` } })),
      h('p', {}, now ? tf('Gerando {name}', { name: now.name }) : job.saving ? 'Salvando…' : ''));
  }

  function runningSide() {
    if (!compact) return [title('Exportando'), progress(), formatRows(), h('footer', {}, btn('outline', 'x', 'Cancelar exportação', cancel))];
    const f = job.files.find((x) => x.status === 'running') ?? job.files.at(-1), s = f.screens[0];
    const sc = RASTER.has(f.format) || f.format === 'pdf' ? scaleFor(s, f.scale) : 1;
    const line = (label, value) => h('div', { class: 'xp-line' }, h('span', {}, label), h('span', {}, value));
    const n = new Set(job.files.flatMap((x) => x.screens)).size;
    return [title(count(n, 'Exportando 1 tela', 'Exportando {n} telas')), progress(),
      h('section', { class: 'xp-details' }, h('h3', {}, 'Detalhes'),
        line('Formato', FORMATS[f.format]),
        (RASTER.has(f.format) || f.format === 'pdf') && line('Escala', `${f.scale}×`),
        line('Dimensões', `${Math.round(s.w * sc)} × ${Math.round(s.h * sc)} px`))];
  }

  function doneSide() {
    const failed = job.files.filter((f) => f.status === 'failed'), ok = job.files.length - failed.length;
    const failure = failed.length && h('div', { class: 'xp-failure', role: 'alert' },
      h('b', {}, count(failed.length, '{name} não foi exportado', '{n} arquivos não foram exportados', { name: failed[0].name })),
      h('p', {}, failed[0].error || 'Não foi possível gerar o arquivo. Tente de novo.'),
      btn('soft', 'rotate-cw', 'Tentar novamente', () => run(job.files)));
    let note = '';
    if (job.saveError) note = tf('Não foi possível salvar: {error}', { error: job.saveError });
    else if (job.saved.length === 1) note = tf(window.__TAURI__ ? '{name} exportado' : '{name} salvo em Downloads', { name: job.saved[0] });
    else if (job.saved.length) note = tf(window.__TAURI__ ? '{n} arquivos exportados' : '{n} arquivos salvos em Downloads', { n: job.saved.length });
    const action = !ok ? btn('primary', 'arrow-left', 'Voltar', () => { job = null; step = 'setup'; render(); })
      : ctx.reveal ? btn('primary', 'folder-open', 'Mostrar na pasta', () => ctx.reveal())
      : btn('primary', 'check', 'Concluir', close);
    return [title(count(job.files.length, '{ok} de 1 exportado', '{ok} de {n} exportados', { ok })), formatRows(), failure,
      h('footer', {}, note && h('p', {}, note), action)];
  }

  function caption(s) {
    if (step === 'setup') {
      if (outputs) {
        const list = [...new Set(outputs.filter((o) => checked.has(s.id) && (!o.ids || o.ids.has(s.id))).map((o) => FORMATS[o.format]))];
        return { text: list.length ? list.join(', ') : 'Não exportar' };
      }
      if (!compact) return { text: `${Math.round(s.w)} × ${Math.round(s.h)}` };
      const sc = RASTER.has(format) || format === 'pdf' ? scaleFor(s, scale) : 1;
      return { text: `${Math.round(s.w * sc)} × ${Math.round(s.h * sc)} px` };
    }
    const mine = job.files.filter((f) => f.screens.includes(s));
    const names = (list) => [...new Set(list.map((f) => FORMATS[f.format]))].join(', ');
    const running = mine.find((f) => f.status === 'running'), done = mine.filter((f) => f.status === 'done'), failed = mine.filter((f) => f.status === 'failed');
    if (running) return { icon: 'loader-circle', tone: 'muted spin', dim: true, text: compact ? 'Exportando...' : tf('Gerando {f}...', { f: FORMATS[running.format] }) };
    if (failed.length) return { icon: 'circle-alert', tone: 'bad', text: tf('{f} falhou', { f: names(failed) }) };
    if (!done.length) return { icon: 'circle', tone: 'muted', dim: true, text: 'Na fila' };
    return { icon: 'circle-check', tone: 'ok', text: compact ? 'Pronta' : step === 'done' ? names(done) : tf('{f} pronto', { f: names(done) }) };
  }

  function tile(s) {
    const c = caption(s), setup = step === 'setup', on = checked.has(s.id);
    const mark = setup
      ? [h('input', { type: 'checkbox', 'data-k': `screen:${s.id}`, checked: on, onchange: (e) => { checked[e.target.checked ? 'add' : 'delete'](s.id); render(); } }),
        h('span', { class: 'xp-check', 'aria-hidden': 'true' }, ic('check', 12))]
      : h('span', { class: `xp-status ${c.tone}` }, ic(c.icon, 18));
    return h(setup ? 'label' : 'div', { class: `xp-tile${(setup ? !on : c.dim) ? ' dim' : ''}`, 'data-id': s.id, hidden: setup && !!query && !fold(s.name).includes(query) },
      h('span', { class: 'xp-thumb' }, h('img', { alt: '', src: thumbs.get(s.id), style: { aspectRatio: `${s.w} / ${s.h}` } })),
      h('span', { class: 'xp-caption' }, mark,
        h('span', { class: 'xp-text' }, h('b', { 'data-i18n-ignore': true }, s.name), h('small', { class: c.tone === 'bad' ? 'bad' : '' }, c.text))));
  }

  function screensPane() {
    const shown = step === 'setup' ? screens : screens.filter((s) => job.files.some((f) => f.screens.includes(s)));
    let note = tf('{n} de {m} selecionadas', { n: checked.size, m: screens.length });
    if (step !== 'setup') note = compact ? tf('{n} de {m} prontas', { n: shown.filter((s) => caption(s).icon === 'circle-check').length, m: shown.length }) : count(shown.length, '1 selecionada', '{n} selecionadas');
    const all = checked.size === screens.length;
    const tools = !compact && step === 'setup' && [
      btn('ghost', 'list-checks', all ? 'Desmarcar todas' : 'Selecionar todas', () => { checked.clear(); if (!all) screens.forEach((s) => checked.add(s.id)); render(); }, { 'data-k': 'all' }),
      h('label', { class: 'xp-search' }, ic('search'), h('input', { type: 'search', placeholder: 'Buscar telas', 'aria-label': 'Buscar telas', 'data-k': 'search', value: query, oninput: (e) => {
        query = fold(e.target.value.trim());
        for (const el of left.querySelectorAll('.xp-tile')) el.hidden = !!query && !fold(screens.find((s) => s.id === el.dataset.id).name).includes(query);
        empty.hidden = !query || !!left.querySelector('.xp-tile:not([hidden])');
      } }))];
    const empty = h('p', { class: 'xp-empty', hidden: !query || shown.some((s) => fold(s.name).includes(query)) }, 'Nenhuma tela encontrada');
    return [h('div', { class: 'xp-head' }, h('b', {}, 'Telas'), h('span', {}, note), h('span', { class: 'xp-space' }), tools),
      h('div', { class: 'xp-list' }, h('div', { class: 'xp-grid' }, shown.map(tile)), empty)];
  }

  function render() {
    if (!dlg.isConnected) return;
    const key = dlg.contains(document.activeElement) ? document.activeElement.dataset?.k : null;
    const same = drawn === (drawn = step); // a new step starts at the top
    const top = same ? left.querySelector('.xp-list')?.scrollTop ?? 0 : 0, sideTop = same ? right.scrollTop : 0;
    dlg.querySelector('.menu')?.remove();
    left.replaceChildren(...screensPane().flat(3).filter(Boolean));
    right.replaceChildren(...(step === 'setup' ? setupSide() : step === 'running' ? runningSide() : doneSide()).flat(3).filter(Boolean));
    left.querySelector('.xp-list').scrollTop = top;
    right.scrollTop = sideTop;
    if (key) dlg.querySelector(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  function cancel() {
    job.cancelled = true;
    job = null; step = 'setup';
    render();
  }

  // Also the retry: only the files that are not done yet are generated.
  async function run(files) {
    const before = job?.files === files && !bundle ? new Set(files.filter((f) => f.status === 'done')) : new Set();
    const earlier = job?.files === files ? job.saved : [];
    const mine = (job = { files, saved: [], cancelled: false });
    const todo = files.filter((f) => f.status !== 'done');
    for (const f of todo) Object.assign(f, { status: 'queued', error: null });
    step = 'running';
    for (const f of todo) {
      f.status = 'running';
      render();
      await new Promise((r) => setTimeout(r)); // lets the progress paint between files
      try {
        f.blob = await generate(ctx, f);
        f.status = 'done';
      } catch (e) {
        console.warn(e);
        Object.assign(f, { status: 'failed', error: e?.message });
      }
      if (mine.cancelled) return;
    }
    const done = files.filter((f) => f.status === 'done' && !before.has(f));
    if (todo.some((f) => f.status === 'done') && done.length) {
      mine.saving = true;
      render();
      try {
        const out = bundle && !compact && done.length > 1 ? [{ name: `${safeName(ctx.name)}.zip`, blob: await zip(done) }] : done;
        for (const f of out) {
          if (mine.cancelled) return;
          await save(f.name, f.blob);
          mine.saved.push(f.name);
        }
      } catch (e) {
        mine.saveError = e?.message ?? String(e);
      }
    }
    if (mine.cancelled) return;
    if (!mine.saved.length) mine.saved = earlier; // a retry that saved nothing keeps saying where the rest went
    step = 'done';
    render();
  }

  document.body.append(dlg);
  dlg.showModal();
  render();
  (async () => {
    for (const s of screens) {
      if (!dlg.isConnected) return;
      try {
        const src = await ctx.exportNode(s.id, 'png', { scale: Math.min(2, 400 / Math.max(s.w, s.h)) });
        thumbs.set(s.id, src);
        const img = left.querySelector(`.xp-tile[data-id="${CSS.escape(s.id)}"] img`);
        if (img) img.src = src;
      } catch {} // a layer that can't be drawn keeps an empty thumbnail
    }
  })();
}
