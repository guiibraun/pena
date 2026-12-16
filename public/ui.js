// Small UI helpers shared by the dashboard and the editor.
import { getLocale, localizedTextNode, t } from './i18n.js';
import { brandIcon } from './brands.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

// Lucide icons (same set pen.dev uses), drawn with CSS masks so they take the text color.
export const ic = (name, size = 16) => {
  const i = document.createElement('i');
  i.className = 'ic';
  i.style.setProperty('--i', `url("${name === 'figma' ? '/brand-figma.svg' : `/icons/lucide-static/icons/${name}.svg`}")`); // Lucide dropped its brand icons
  if (size !== 16) i.style.width = i.style.height = `${size}px`;
  return i;
};
// Blocking overlay for long work (imports): busy('Importando…') → { done(), fail(message) }.
export function busy(text) {
  const box = h('div', { class: 'busy-box' }, h('span', { class: 'spinner' }), text);
  const bg = h('div', { class: 'modal-bg' }, box);
  document.body.append(bg);
  return { done: () => bg.remove(), fail: (msg) => box.replaceChildren(h('span', {}, msg), h('button', { class: 'btn', onclick: () => bg.remove() }, 'OK')) };
}

// Full-screen "opening file" screen, like Figma's: the file name, a progress bar and what is happening.
// set(percent, text) is exact; step(text, from, to) shows `from` and then creeps towards `to` while the work goes on.
export function loading(name, text) {
  const bar = h('i'), label = h('span', {}, text);
  const box = h('div', { class: 'loading' }, ic('file', 32), h('b', { 'data-i18n-ignore': true }, name), h('div', { class: 'bar' }, bar), label);
  document.body.append(box);
  let pct = 0, goal = 0, timer;
  const paint = () => (bar.style.width = `${pct}%`);
  const stop = () => clearInterval(timer);
  const set = (p, msg) => { stop(); pct = p; goal = p; paint(); if (msg) label.textContent = msg; };
  return {
    set,
    step(msg, from, to) {
      set(from, msg);
      goal = to;
      timer = setInterval(() => { pct += (goal - pct) * 0.06; paint(); }, 200);
    },
    done: () => (stop(), box.remove()),
    fail: (msg) => (stop(), box.replaceChildren(ic('triangle-alert', 28), h('span', {}, msg), h('button', { class: 'btn', onclick: () => box.remove() }, 'OK'))),
  };
}

export const hydrateIcons = (root = document) => {
  for (const el of $$('[data-icon]', root)) {
    el.prepend(ic(el.dataset.icon, Number(el.dataset.size ?? 16)));
    delete el.dataset.icon;
  }
};

export const h = (tag, props = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined) continue; // `el.innerHTML = undefined` would print "undefined"
    if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'innerHTML' || k === 'textContent' || k === 'value' || (k in el && typeof v !== 'string')) el[k] = v; // these are properties, not attributes
    else if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false).map((c) => typeof c === 'string' ? localizedTextNode(el, c) : c));
  return el;
};

// Tooltips from `title`: the app's WebView (WKWebView) never shows them, so the app draws them (a browser has its own).
if (window.__TAURI__) {
  let tip, timer, over;
  const hide = () => { clearTimeout(timer); tip?.remove(); tip = over = null; };
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[title]');
    if (el === over) return;
    hide();
    if (!el?.title) return;
    over = el;
    timer = setTimeout(() => {
      tip = h('div', { class: 'tooltip', 'data-i18n-ignore': true, textContent: el.title });
      document.body.append(tip);
      const r = el.getBoundingClientRect(), w = tip.offsetWidth, ht = tip.offsetHeight;
      tip.style.left = `${Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6))}px`;
      tip.style.top = `${r.bottom + 6 + ht > innerHeight ? r.top - 6 - ht : r.bottom + 6}px`;
    }, 500);
  });
  document.addEventListener('pointerout', (e) => !e.relatedTarget && hide());
  for (const ev of ['pointerdown', 'wheel', 'keydown']) addEventListener(ev, hide, true);
  addEventListener('blur', hide);
}

// Popup menu anchored to an element: items = [{ label, icon?, on?, run, sub? }] | 'sep' | { head }.
// `sub` opens a submenu on hover; `search` (a placeholder) adds a filter box that matches item and section names.
let openMenu;
export function menu(anchor, items, { align = 'left', above = false, search } = {}) {
  openMenu?.remove();
  let sub;
  const closeSub = () => (sub?.remove(), (sub = null));
  const row = (it, nested) =>
    it === 'sep' ? h('div', { class: 'sep' })
      : it.head ? h('div', { class: 'head' }, it.icon && ic(it.icon), it.brand && brandIcon(it.brand, 13), it.raw ? h('span', { 'data-i18n-ignore': true }, it.head) : it.head)
      : h('button', { class: `item${it.on ? ' on' : ''}`, onclick: () => (m.remove(), it.run()), onpointerenter: nested ? undefined : (e) => { closeSub(); if (it.sub?.length) sub = submenu(e.currentTarget, it.sub); } },
        it.icon && ic(it.icon), it.raw ? h('span', { 'data-i18n-ignore': true }, it.label) : it.label,
        (it.on || it.sub?.length || it.note) && h('span', { class: 'trail' }, it.note && h('span', { class: 'note' }, it.note), it.on && ic('check', 14), it.sub?.length && ic('chevron-right', 14)));
  const submenu = (el, list) => {
    const s = h('div', { class: 'menu' }, list.map((it) => row(it, true)));
    m.append(s); // inside the menu: closes with it, and clicks in it aren't "outside"
    const r = el.getBoundingClientRect();
    s.style.left = `${r.right + s.offsetWidth + 4 > innerWidth ? r.left - s.offsetWidth - 4 : r.right + 4}px`;
    s.style.top = `${Math.max(8, Math.min(r.top - 6, innerHeight - s.offsetHeight - 8))}px`;
    return s;
  };
  const list = h('div', {}, items.map((it) => row(it)));
  const empty = h('div', { class: 'head', hidden: true }, 'Nada encontrado');
  const filter = () => {
    const q = input.value.trim().toLowerCase();
    closeSub();
    let head, any = false;
    for (const el of list.children) {
      if (el.classList.contains('head')) (head = el).hidden = !!q;
      else if (el.classList.contains('sep')) el.hidden = !!q;
      else {
        el.hidden = !!q && !`${head?.textContent ?? ''} ${el.textContent}`.toLowerCase().includes(q);
        if (!el.hidden) { any = true; if (head) head.hidden = false; }
      }
    }
    empty.hidden = any;
  };
  const input = search && h('input', { class: 'menu-search', placeholder: search, oninput: filter, onkeydown: (e) => {
    e.stopPropagation(); // the editor's shortcuts
    if (e.key === 'Enter') list.querySelector('.item:not([hidden])')?.click();
    if (e.key === 'Escape') m.remove();
  } });
  const m = h('div', { class: 'menu' }, input, list, empty);
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = align === 'right' ? r.right - m.offsetWidth : r.left;
  m.style.left = `${Math.max(8, Math.min(left, innerWidth - m.offsetWidth - 8))}px`;
  let up = above;
  if (!up && r.bottom + 6 + m.offsetHeight > innerHeight) up = true;
  // above the anchor: pinned by its bottom, so it stays attached while the search shrinks it
  if (up) m.style.bottom = `${Math.max(8, innerHeight - r.top + 6)}px`;
  else m.style.top = `${r.bottom + 6}px`;
  input?.focus();
  openMenu = m;
  setTimeout(() => addEventListener('pointerdown', function close(e) { if (!m.contains(e.target)) m.remove(), removeEventListener('pointerdown', close); }), 0);
  return m;
}

export const timeAgo = (ms) => {
  const s = (Date.now() - ms) / 1000;
  if (getLocale() === 'en') {
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
    if (s < 172800) return 'yesterday';
    return `${Math.floor(s / 86400)} days ago`;
  }
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 172800) return 'ontem';
  return `há ${Math.floor(s / 86400)} dias`;
};
export const date = (ms) => new Date(ms).toLocaleDateString(getLocale());

// Model picker shared by the dashboard prompt and the editor composer (lists come from your accounts).
export const PROVIDERS = { claude: 'Claude', codex: 'Codex / ChatGPT', opencode: 'OpenCode', agy: 'Antigravity' };
let modelsPromise;
export const loadModels = () => (modelsPromise ??= fetch('/models').then((r) => r.json()).catch(() => ({ accounts: [], claude: [], codex: [], opencode: [], agy: [] })));
export const clearModels = () => (modelsPromise = undefined);
export const pref = () => {
  const provider = localStorage.getItem('pena.provider') ?? 'claude';
  return { provider, ...JSON.parse(localStorage.getItem(`pena.${provider}`) ?? '{}') };
};
export const savePref = ({ provider, model, effort }) => {
  localStorage.setItem('pena.provider', provider);
  localStorage.setItem(`pena.${provider}`, JSON.stringify({ model, effort }));
};
// Models switched off in Settings › Agents › account stay out of the chat picker ("account model-id").
export const hiddenModels = () => new Set(JSON.parse(localStorage.getItem('pena.hiddenModels') ?? '[]'));
export const setHiddenModels = (set) => localStorage.setItem('pena.hiddenModels', JSON.stringify([...set]));
// The picker's groups: one per account (default accounts keep the provider's id).
const accountList = (models) => models.accounts?.length ? models.accounts : Object.entries(PROVIDERS).map(([id, name]) => ({ id, provider: id, name }));
// First run: default to the account's first concrete model (not the "default" alias) and its default effort.
// An account removed in Settings falls back to the first account that still has models.
export async function ensurePref() {
  const p = pref(), models = await loadModels();
  const list = models[p.provider] ?? [];
  if (list.some((x) => x.id === p.model)) return p;
  const provider = list.length ? p.provider : accountList(models).map((a) => a.id).find((id) => (models[id] ?? []).some((x) => x.id !== 'default')) ?? p.provider;
  const m = (models[provider] ?? []).find((x) => x.id !== 'default') ?? (models[provider] ?? [])[0];
  if (m) savePref({ provider, model: m.id, effort: m.defaultEffort ?? m.efforts[0] });
  return pref();
}
// `effort: true` adds the reasoning level, for the single composer button: "Sonnet 5.5 · Alto".
export async function modelLabel({ effort = false } = {}) {
  const p = await ensurePref(), models = await loadModels();
  const m = models[p.provider]?.find((x) => x.id === p.model);
  const name = m?.name ?? accountList(models).find((a) => a.id === p.provider)?.name ?? PROVIDERS[p.provider] ?? 'Claude';
  return effort && m?.efforts.includes(p.effort) ? `${name} · ${t(EFFORT_LABEL[p.effort] ?? p.effort)}` : name;
}
// Reasoning effort levels as shown to you (the ids are what the CLIs take).
export const EFFORT_LABEL = { none: 'Nenhum', minimal: 'Mínimo', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' };
const effortItems = (m, p, onChange, provider = p.provider) => (m?.efforts ?? []).map((e) => ({
  label: `${t(EFFORT_LABEL[e] ?? e)}${e === m.defaultEffort ? ` (${t('Padrão')})` : ''}`, icon: 'zap',
  on: p.provider === provider && p.model === m.id && e === p.effort,
  run: () => (savePref({ provider, model: m.id, effort: e }), onChange?.()),
}));
// Favorite models of the picker, same keys as hiddenModels ("account model-id").
const favoriteModels = () => new Set(JSON.parse(localStorage.getItem('pena.favoriteModels') ?? '[]'));
const PICKER_NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' };
const pickerBrand = (provider) => {
  const i = brandIcon(provider);
  if (i && provider !== 'claude' && provider !== 'agy') i.style.backgroundColor = 'var(--foreground)'; // black-and-white marks follow the theme
  return i ?? ic('bot');
};
// One panel for model and reasoning: providers on the left, searchable models on the right, effort levels below.
export async function pickModel(anchor, onChange) {
  if (openMenu?.anchor === anchor && openMenu.isConnected) return openMenu.close(); // the button toggles it
  openMenu?.remove();
  const models = await loadModels(), hidden = hiddenModels(), favs = favoriteModels();
  const groups = accountList(models)
    .map((a) => ({ ...a, label: a.id === a.provider ? PICKER_NAMES[a.id] ?? a.name : a.name, list: (models[a.id] ?? []).filter((m) => !hidden.has(`${a.id} ${m.id}`)) }))
    .filter((a) => a.list.length);
  let p = pref();
  let tab = groups.some((a) => a.list.some((m) => favs.has(`${a.id} ${m.id}`))) ? null // null = Favoritos
    : (groups.find((a) => a.id === p.provider) ?? groups[0])?.id ?? null;

  const nav = h('div', { class: 'mp-nav' });
  const input = h('input', { type: 'text', placeholder: 'Buscar modelo…', 'aria-label': 'Buscar modelo', spellcheck: 'false', autocomplete: 'off', oninput: () => drawList() });
  const clear = h('button', { type: 'button', class: 'mp-clear', 'aria-label': 'Limpar busca', onclick: () => { input.value = ''; drawList(); input.focus(); } }, ic('x'));
  const esc = h('kbd', {}, 'Esc');
  const list = h('div', { class: 'mp-list' });
  const effort = h('div', { class: 'mp-effort' });
  const panel = h('div', { class: 'model-picker', role: 'dialog', 'aria-label': 'Modelo e raciocínio' },
    h('div', { class: 'mp-catalog' }, nav,
      h('div', { class: 'mp-results' }, h('label', { class: 'mp-search' }, ic('search'), input, esc, clear), list)),
    effort);

  const controller = new AbortController();
  const close = () => {
    controller.abort();
    const hadFocus = panel.contains(document.activeElement);
    panel.remove();
    if (hadFocus) anchor.focus();
  };
  Object.assign(panel, { anchor, close });

  const save = (provider, m, level) => {
    savePref({ provider, model: m.id, effort: level });
    p = pref();
    onChange?.();
  };
  const select = (a, m) => {
    save(a.id, m, m.efforts.includes(p.effort) ? p.effort : m.defaultEffort ?? m.efforts[0]);
    close();
  };
  const toggleFav = (key, i) => {
    if (!favs.delete(key)) favs.add(key);
    localStorage.setItem('pena.favoriteModels', JSON.stringify([...favs]));
    drawList();
    ($$('.mp-star', list)[i] ?? input).focus();
  };

  function drawNav() {
    const item = (id, icon, label, raw) => h('button', { type: 'button', class: `mp-provider${!input.value.trim() && tab === id ? ' on' : ''}`, 'aria-pressed': String(!input.value.trim() && tab === id),
      onclick: () => { tab = id; input.value = ''; drawList(); $('.mp-provider.on', nav)?.focus(); } },
      icon, h('span', raw ? { 'data-i18n-ignore': true } : {}, label));
    nav.replaceChildren(item(null, ic('star'), 'Favoritos'),
      ...groups.map((a) => item(a.id, pickerBrand(a.provider), a.label, true)),
      h('button', { type: 'button', class: 'mp-provider mp-manage', onclick: () => { close(); import('./settings.js').then((s) => s.openSettings('agents')); } }, ic('settings'), h('span', {}, 'Gerenciar')));
  }
  function drawList() {
    const q = input.value.trim().toLowerCase();
    esc.hidden = !!q;
    clear.hidden = !q;
    drawNav();
    const rows = [], out = [];
    const head = (text, raw) => out.push(h('div', { class: 'mp-group', ...(raw && { 'data-i18n-ignore': true }) }, text));
    if (q) {
      for (const a of groups) {
        const found = a.list.filter((m) => `${a.label} ${m.name} ${m.id}`.toLowerCase().includes(q));
        if (!found.length) continue;
        head(a.label, true);
        for (const m of found) out.push(rows[rows.push([a, m]) - 1]);
      }
    } else if (tab === null) {
      for (const a of groups) for (const m of a.list) if (favs.has(`${a.id} ${m.id}`)) rows.push([a, m]);
      const order = [...favs]; // in the order they were favorited
      rows.sort(([a, m], [b, n]) => order.indexOf(`${a.id} ${m.id}`) - order.indexOf(`${b.id} ${n.id}`));
      head('Favoritos');
      out.push(...rows);
    } else {
      const a = groups.find((x) => x.id === tab);
      head(a.label, true);
      for (const m of a.list) rows.push([a, m]);
      out.push(...rows);
    }
    let i = 0;
    list.replaceChildren(...out.map((x) => {
      if (!Array.isArray(x)) return x;
      const [a, m] = x, key = `${a.id} ${m.id}`, on = p.provider === a.id && p.model === m.id, fav = favs.has(key), n = i++;
      return h('div', { class: `mp-model${on ? ' on' : ''}` },
        h('button', { type: 'button', class: 'mp-pick', 'aria-current': on && 'true', title: m.name, onclick: () => select(a, m) },
          pickerBrand(a.provider), h('span', { 'data-i18n-ignore': true }, m.name), on && ic('check')),
        h('button', { type: 'button', class: `mp-star${fav ? ' on' : ''}`, 'aria-pressed': String(fav), 'aria-label': fav ? 'Remover dos favoritos' : 'Adicionar aos favoritos', onclick: () => toggleFav(key, n) }, ic('star')));
    }));
    if (!rows.length) list.append(h('div', { class: 'mp-empty' },
      !groups.length ? 'Nenhum modelo — verifique o login.' : q ? 'Nada encontrado' : 'Marque a estrela de um modelo para ele aparecer aqui.'));
    list.scrollTop = 0;
  }
  function drawEffort() {
    const m = models[p.provider]?.find((x) => x.id === p.model), efforts = m?.efforts ?? [];
    effort.replaceChildren(ic('brain'), h('span', { class: 'mp-effort-label' }, 'Raciocínio'),
      efforts.length
        ? h('div', { class: 'mp-levels', role: 'group', 'aria-label': 'Raciocínio' }, efforts.map((e) => h('button', { type: 'button', class: e === p.effort ? 'on' : '', 'aria-pressed': String(e === p.effort),
          onclick: () => { save(p.provider, m, e); drawEffort(); $('.mp-levels .on', effort)?.focus(); } }, EFFORT_LABEL[e] ?? e)))
        : h('span', { class: 'mp-effort-none' }, 'Este modelo não tem níveis de raciocínio'));
  }

  panel.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the editor's shortcuts
    if (e.key === 'Escape') return e.preventDefault(), close();
    const picks = $$('.mp-pick', list), at = picks.indexOf(document.activeElement);
    if (e.key === 'Enter' && e.target === input) return e.preventDefault(), void (input.value.trim() && picks[0]?.click());
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && picks.length && (e.target === input || at >= 0)) {
      e.preventDefault();
      const next = at + (e.key === 'ArrowDown' ? 1 : -1);
      (next < 0 ? input : picks[Math.min(next, picks.length - 1)]).focus();
    }
  });
  const opts = { signal: controller.signal, capture: true };
  addEventListener('pointerdown', (e) => {
    if (!panel.isConnected) return controller.abort(); // another menu replaced it
    if (!panel.contains(e.target) && !anchor.contains(e.target)) close();
  }, opts);
  addEventListener('keydown', (e) => {
    if (!panel.isConnected) return controller.abort();
    if (e.key === 'Escape' && !panel.contains(e.target)) e.stopPropagation(), close();
  }, opts);

  drawList();
  drawEffort();
  document.body.append(panel);
  // above the button when it fits, otherwise below; in the editor it floats over the composer as in the design
  const place = () => {
    const box = anchor.closest('#composer'), gap = box ? 63 : 6;
    const r = (box ?? anchor).getBoundingClientRect(), up = r.top > panel.offsetHeight + gap + 8 || r.top > innerHeight - r.bottom;
    panel.style.left = `${Math.max(8, Math.min(r.left - (box ? 0 : 9), innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = up ? '' : `${r.bottom + 6}px`;
    panel.style.bottom = up ? `${Math.max(8, innerHeight - r.top + gap)}px` : '';
    panel.style.maxHeight = `${Math.max(160, (up ? r.top - gap : innerHeight - r.bottom) - 8)}px`;
  };
  place();
  addEventListener('resize', place, { signal: controller.signal });
  openMenu = panel;
  input.focus();
}
export async function pickEffort(anchor, onChange) {
  const models = await loadModels(), p = pref();
  const m = models[p.provider]?.find((x) => x.id === p.model);
  const efforts = m?.efforts ?? [];
  if (!efforts.length) return menu(anchor, [{ head: 'Este modelo não tem níveis de raciocínio' }], { above: true });
  menu(anchor, [{ head: `Raciocínio · ${m.name}` }, ...effortItems(m, p, onChange)], { above: true });
}
