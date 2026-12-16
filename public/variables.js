// Variables dialog, from docs/v2/layout.pen screen 30: the file's variables by collection (type), one column per value
// of a theme axis. Linked libraries show up as read-only sources. Every edit is one commit (undoable, saved by the editor).
import { h, ic, menu } from './ui.js';
import { t } from './i18n.js';
import { resolveValue, themeDefaults } from './pen-core.js';

const COLLECTIONS = [['color', 'Cores', 'palette', 'droplet'], ['number', 'Números', 'hash', 'hash'], ['string', 'Textos', 'type', 'type'], ['boolean', 'Booleanos', 'toggle-left', 'toggle-left']];
const NEW_VALUE = { color: '#D9D9D9', number: 0, string: '', boolean: false };
// the usual theme values get the design's label and icon; any other one shows its own name
const COLUMN = { light: ['Claro', 'sun'], claro: ['Claro', 'sun'], dark: ['Escuro', 'moon'], escuro: ['Escuro', 'moon'] };

let dialog = null;

// getDoc: () => the current document (it is replaced on reloads); commit: the editor's commit(); toast: optional.
export function openVariables({ getDoc, commit, toast = () => {} }) {
  if (dialog?.open) return dialog;
  let source = null; // null = this file, otherwise the alias of a linked library
  let type = 'color', axis = null, query = '', renaming = null;

  const raw = (s) => h('span', { 'data-i18n-ignore': true }, s);
  const icon = (name, label, run) => h('button', { class: 'vx-icon', type: 'button', title: label, 'aria-label': label, onclick: run }, ic(name));
  // menus are appended to <body>, which is inert (and below) while a modal dialog is open
  const pop = (anchor, items) => dialog.append(menu(anchor, items, { align: 'right' }));
  const edit = async (mutate) => { await commit(mutate); draw(); };

  const doc = () => getDoc();
  const all = () => (source === null ? doc().variables ?? {}
    : Object.fromEntries(Object.entries(doc()._lib?.variables ?? {}).filter(([k]) => k.startsWith(`${source}:`))));
  const themes = () => ({ ...doc()._lib?.themes, ...doc().themes });
  const setVar = (name, def) => edit((api) => api.SetVariables({ [name]: def }));

  function setValue(name, column, value) {
    const def = structuredClone(doc().variables[name]);
    if (column === null) {
      if (Array.isArray(def.value)) def.value.forEach((e) => (e.value = value));
      else def.value = value;
    } else {
      // a plain value becomes one entry per column, then only the edited one changes
      if (!Array.isArray(def.value)) def.value = themes()[axis].map((v) => ({ value: def.value, theme: { [axis]: v } }));
      const own = def.value.filter((e) => e.theme?.[axis] === column);
      if (own.length) own.forEach((e) => (e.value = value));
      else def.value.push({ value, theme: { [axis]: column } });
    }
    setVar(name, def);
  }

  // Rewrites every "$name" in the document to what `to` returns (a new reference, or a literal when deleting).
  function replaceRefs(api, name, to) {
    const ref = `$${name}`, needle = JSON.stringify(ref);
    const walk = (v) => {
      for (const [k, x] of Object.entries(v)) {
        if (x === ref) v[k] = to;
        else if (x && typeof x === 'object') walk(x);
      }
    };
    for (const root of doc().children) if (JSON.stringify(root).includes(needle)) { api.touch(root.id); walk(root); }
  }
  function rename(name, next) {
    renaming = null;
    next = next.trim().replace(/^\$/, '');
    if (!next || next === name) return draw();
    if (next.includes(':')) return toast(t('O nome não pode ter “:”')), draw();
    if (doc().variables[next]) return toast(t('Já existe uma variável com esse nome')), draw();
    edit((api) => {
      const vars = Object.fromEntries(Object.entries(structuredClone(doc().variables)).map(([k, d]) => [k === name ? next : k, d]));
      for (const d of Object.values(vars)) {
        if (d.value === `$${name}`) d.value = `$${next}`;
        else if (Array.isArray(d.value)) d.value.forEach((e) => e.value === `$${name}` && (e.value = `$${next}`));
      }
      api.SetVariables(vars, true);
      replaceRefs(api, name, `$${next}`);
    });
  }
  function remove(name) {
    edit((api) => {
      // ponytail: what used it keeps the value of the default theme; per-node themes are not resolved one by one
      const value = resolveValue(doc(), `$${name}`, themeDefaults(doc()));
      const vars = structuredClone(doc().variables);
      delete vars[name];
      for (const d of Object.values(vars)) {
        if (d.value === `$${name}`) d.value = value;
        else if (Array.isArray(d.value)) d.value.forEach((e) => e.value === `$${name}` && (e.value = value));
      }
      api.SetVariables(vars, true);
      if (value !== undefined) replaceRefs(api, name, value);
    });
  }
  function add() {
    const base = t('Nova variável');
    let name = base;
    for (let i = 2; doc().variables?.[name]; i++) name = `${base} ${i}`;
    query = search.value = '';
    renaming = name;
    setVar(name, { type, value: NEW_VALUE[type] });
  }
  async function addColumn() {
    const name = axis ?? 'Mode';
    const values = themes()[name] ?? [];
    const value = values.length ? prompt(t('Nome do novo valor de tema'))?.trim() : 'Dark';
    if (!value || values.includes(value)) return;
    axis = name;
    edit(() => {
      const d = doc(); // themes are document metadata: commit() notices the change and saves it
      (d.themes ??= {})[name] = values.length ? [...(d.themes[name] ?? values), value] : ['Light', value];
    });
  }

  function cell(name, def, column) {
    const theme = { ...themeDefaults(doc()), ...(column !== null && { [axis]: column }) };
    const value = resolveValue(doc(), `$${name}`, theme);
    const ro = source !== null;
    const label = column === null ? name : `${name} · ${column}`;
    const set = (v) => setValue(name, column, v);
    if (def.type === 'boolean')
      return h('div', { class: 'vx-cell' }, h('button', { class: 'vx-bool', type: 'button', disabled: ro, role: 'switch', 'aria-checked': String(!!value), 'aria-label': label, 'data-i18n-ignore-attrs': true, onclick: () => set(!value) }, ic(value ? 'toggle-right' : 'toggle-left', 24), raw(String(!!value))));
    const input = h('input', { value: value ?? '', readOnly: ro, spellcheck: false, 'aria-label': label, 'data-i18n-ignore-attrs': true, onkeydown: (e) => e.key === 'Enter' && e.target.blur() });
    input.onchange = () => {
      let v = input.value.trim();
      if (def.type === 'number') { v = Number(v.replace(',', '.')); if (!Number.isFinite(v) || !input.value.trim()) return draw(); }
      if (def.type === 'color') {
        v = `#${v.replace(/^#/, '')}`.toUpperCase();
        if (!/^#([0-9A-F]{3,4}|[0-9A-F]{6}|[0-9A-F]{8})$/.test(v)) return draw();
      }
      set(v);
    };
    if (def.type !== 'color') return h('div', { class: 'vx-cell' }, input);
    let hex = /^#[0-9a-f]+$/i.test(value ?? '') ? value.slice(1) : '000000';
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('');
    const picker = !ro && h('input', { type: 'color', value: `#${hex.slice(0, 6).toLowerCase()}`, 'aria-label': label, 'data-i18n-ignore-attrs': true, onchange: (e) => set(e.target.value.toUpperCase() + hex.slice(6).toUpperCase()) });
    return h('div', { class: 'vx-cell' }, h('span', { class: 'vx-swatch', style: { background: value } }, picker), input);
  }

  function row(name, def, columns) {
    const shown = source === null ? name : name.slice(source.length + 1);
    let label = h('span', { class: 'vx-name', 'data-i18n-ignore': true, 'data-i18n-ignore-attrs': true, title: shown, ondblclick: source === null ? () => ((renaming = name), draw()) : undefined }, shown);
    if (renaming === name) {
      let done = false;
      const finish = (save) => { if (done) return; done = true; save ? rename(name, label.value) : ((renaming = null), draw()); };
      label = h('input', { class: 'vx-rename', value: name, spellcheck: false, 'aria-label': 'Nome da variável', onblur: () => label.isConnected && finish(true),
        onkeydown: (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.preventDefault(); finish(false); } } });
    }
    return h('div', { class: 'vx-row', role: 'row' },
      h('span', { class: 'vx-first' }, ic(COLLECTIONS.find((c) => c[0] === def.type)?.[3] ?? 'braces', 15), label),
      ...columns.map((c) => cell(name, def, c)),
      source === null
        ? icon('ellipsis', 'Mais ações', (e) => pop(e.currentTarget, [
          { label: 'Renomear', icon: 'pencil', run: () => { renaming = name; draw(); } },
          { label: 'Excluir', icon: 'trash-2', run: () => remove(name) },
        ]))
        : h('span', { class: 'vx-icon' }));
  }

  function draw() {
    if (!dialog) return;
    const vars = Object.entries(all());
    const axes = Object.keys(themes());
    if (!axes.includes(axis)) axis = axes.find((a) => themes()[a].some((v) => COLUMN[v.toLowerCase()])) ?? axes[0] ?? null;
    const columns = axis ? themes()[axis] : [null];
    const aliases = Object.keys(doc().imports ?? {});
    const sourceName = source ?? t('Neste arquivo');
    // collections with nothing in them yet have no tab: they are offered in the source menu
    const empty = COLLECTIONS.filter(([key]) => source === null && key !== 'color' && key !== type && !vars.some(([, d]) => d.type === key));

    addBtn.hidden = source !== null;
    filters.replaceChildren(
      h('button', { class: 'vx-chip outline', type: 'button', 'aria-haspopup': 'menu', onclick: (e) => pop(e.currentTarget, [
        { head: 'Bibliotecas' },
        { label: 'Neste arquivo', icon: 'file', on: source === null, run: () => { source = null; renaming = null; draw(); } },
        ...aliases.map((a) => ({ label: a, raw: true, icon: 'library', on: source === a, run: () => { source = a; renaming = null; draw(); } })),
        ...(empty.length ? [{ head: 'Nova coleção' }, ...empty.map(([key, name, chipIcon]) => ({ label: name, icon: chipIcon, run: () => { type = key; renaming = null; draw(); } }))] : []),
      ]) }, ic(source === null ? 'file' : 'library'), raw(sourceName)),
      ...COLLECTIONS.map(([key, name, chipIcon]) => {
        const count = vars.filter(([, d]) => d.type === key).length;
        if (!count && key !== 'color' && key !== type) return null;
        return h('button', { class: `vx-chip${key === type ? ' on' : ''}`, type: 'button', 'aria-pressed': String(key === type), onclick: () => { type = key; renaming = null; draw(); } },
          ic(chipIcon), h('span', { 'data-i18n-ignore': true }, `${t(name)} · ${count}`));
      }).filter(Boolean),
      h('span', { class: 'vx-space' }),
      searchBox);

    const q = query.trim().toLowerCase();
    const rows = vars.filter(([name, d]) => d.type === type && (!q || name.toLowerCase().includes(q) || name === renaming));
    table.style.setProperty('--vx-cols', columns.length);
    table.replaceChildren(
      h('div', { class: 'vx-head', role: 'row' },
        h('span', { class: 'vx-first' }, 'Nome'),
        ...columns.map((c) => {
          const [name, colIcon] = c === null ? ['Valor', null] : COLUMN[c.toLowerCase()] ?? [null, null];
          const content = [colIcon && ic(colIcon, 14), name ? h('span', {}, name) : raw(c)];
          return axes.length > 1
            ? h('button', { class: 'vx-col', type: 'button', title: axis, 'data-i18n-ignore-attrs': true, onclick: (e) => pop(e.currentTarget, [{ head: 'Temas' }, ...axes.map((a) => ({ label: a, raw: true, on: a === axis, run: () => { axis = a; draw(); } }))]) }, content)
            : h('span', { class: 'vx-col' }, content);
        }),
        source === null ? icon('plus', 'Adicionar valor de tema', addColumn) : h('span', { class: 'vx-icon' })),
      h('div', { class: 'vx-rows', role: 'rowgroup' },
        rows.length ? rows.map(([name, d]) => row(name, d, columns)) : h('p', { class: 'vx-empty' }, q ? 'Nada encontrado' : 'Nenhuma variável nesta coleção')));
    const input = table.querySelector('.vx-rename');
    if (input) { input.focus(); input.select(); input.scrollIntoView({ block: 'nearest' }); }
  }

  const search = h('input', { type: 'search', placeholder: 'Buscar variáveis', 'aria-label': 'Buscar variáveis', spellcheck: false, oninput: () => { query = search.value; draw(); search.focus(); } });
  const searchBox = h('label', { class: 'vx-search' }, ic('search'), search);
  const addBtn = h('button', { class: 'vx-add', type: 'button', onclick: add }, ic('plus'), 'Adicionar variável');
  const filters = h('div', { class: 'vx-filters' });
  const table = h('div', { class: 'vx-table', role: 'table' });
  const close = () => dialog.close();
  dialog = h('dialog', { class: 'vx', 'aria-label': 'Variáveis' },
    h('header', {}, ic('braces', 22), h('h2', {}, 'Variáveis'), h('span', { class: 'vx-space' }), addBtn, icon('x', 'Fechar', close)),
    filters, table,
    h('footer', {}, ic('check', 15), h('span', { class: 'vx-saved' }, 'Alterações salvas'), h('span', { class: 'vx-space' }),
      h('button', { class: 'vx-chip outline', type: 'button', onclick: close }, ic('check'), 'Concluir')));
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // the editor's shortcuts
  dialog.addEventListener('pointerdown', (e) => { // click on the backdrop
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) close();
  });
  dialog.addEventListener('close', () => { dialog.remove(); dialog = null; });
  document.body.append(dialog);
  draw();
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus(); // otherwise the first button opens with a focus ring
  return dialog;
}
