// "Apresentar" (docs/v2/layout.pen 33, 43): the screens full window, one at a time, drawn from their HTML export.
// Pagination and arrow keys walk the screens; a layer with a connection (prototype link) opens its target screen.
//
// openPresentation(ctx), ctx = {
//   doc,                                        the editor's document (connections are read from doc.children)
//   screens:    [{ id, name }]                  top-level screens, in presentation order
//   start:      id                              a screen or any layer inside one (default: the first screen)
//   title:      'Pedido no celular'             text in the middle of the bar
//   exportNode: (id, format, options) => html   the editor's exportNode
// }
import { h, ic } from './ui.js';
import { indexNodes, isConnection } from './pen-core.js';

// The prototype links that leave each screen: screen id -> [{ source: layer path, target: screen id }].
export function linksOf(doc) {
  const index = indexNodes(doc);
  const rootOf = (path) => {
    let n = typeof path === 'string' && index.get(path.split('/')[0]);
    while (n?.parent && n.parent !== doc) n = index.get(n.parent.id);
    return n?.parent === doc ? n.node : null;
  };
  const links = new Map();
  for (const c of doc.children.filter(isConnection)) {
    const from = rootOf(c.source?.path), to = rootOf(c.target?.path);
    if (!from || !to || from === to) continue;
    if (!links.has(from.id)) links.set(from.id, []);
    links.get(from.id).push({ source: c.source.path, target: to.id, name: to.name ?? to.id });
  }
  return { links, rootOf };
}

// Orders screens by prototype flow (BFS from entry screens with outgoing links), then remaining screens by (y, x).
export function flowOrder(screens, links) {
  const byPos = [...screens].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
  const ids = new Set(byPos.map((s) => s.id));
  const byId = new Map(byPos.map((s) => [s.id, s]));
  const posIdx = new Map(byPos.map((s, i) => [s.id, i]));
  const out = new Map(), inDeg = new Map(byPos.map((s) => [s.id, 0]));
  for (const s of byPos) {
    const targets = [...new Set((links.get(s.id) ?? []).map((l) => l.target).filter((t) => t !== s.id && ids.has(t)))]
      .sort((a, b) => posIdx.get(a) - posIdx.get(b));
    out.set(s.id, targets);
    for (const t of targets) inDeg.set(t, inDeg.get(t) + 1);
  }
  const seen = new Set(), result = [];
  const walk = (start) => {
    const q = [start];
    while (q.length) {
      const id = q.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(byId.get(id));
      for (const t of out.get(id) ?? []) if (!seen.has(t)) q.push(t);
    }
  };
  for (const s of byPos) if (inDeg.get(s.id) === 0 && out.get(s.id).length) walk(s.id);
  for (const s of byPos) if (out.get(s.id).length) walk(s.id);
  for (const s of byPos) if (!seen.has(s.id)) result.push(s);
  return result;
}

let dlg;
export function openPresentation(ctx) {
  if (dlg?.open || !ctx.screens.length) return;
  const { links, rootOf } = linksOf(ctx.doc);
  const pages = [...ctx.screens];
  let at = Math.max(0, pages.findIndex((s) => s.id === (ctx.start && rootOf(ctx.start)?.id)));
  let frame = null, size = null, turn = 0, ownFullscreen = false;

  const icon = (name, label, onclick) => h('button', { type: 'button', class: 'pres-icon', 'aria-label': label, title: label, onclick }, ic(name));
  const close = () => dlg.close();
  const expand = icon('expand', 'Tela cheia', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().then(() => (ownFullscreen = true), () => {})));
  expand.hidden = !document.fullscreenEnabled;
  const back = h('button', { type: 'button', class: 'pres-back', onclick: close }, ic('arrow-left'), h('span', {}, 'Voltar ao editor'));
  const prev = icon('chevron-left', 'Tela anterior', () => go(at - 1));
  const next = icon('chevron-right', 'Próxima tela', () => go(at + 1));
  const counter = h('span', {}), name = h('span', { 'data-i18n-ignore': true });
  const stage = h('div', { class: 'pres-stage' });
  dlg = h('dialog', { class: 'pres', 'aria-label': 'Apresentação' },
    h('header', {}, back, h('span', { class: 'pres-space' }), h('b', { 'data-i18n-ignore': true }, ctx.title ?? ''), h('span', { class: 'pres-space' }), expand, icon('x', 'Fechar (Esc)', close)),
    stage,
    h('footer', {}, prev, h('span', { class: 'pres-page', 'aria-live': 'polite' }, counter, name), next));

  const keys = (e) => {
    e.stopPropagation(); // the editor's shortcuts
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') return e.preventDefault(), close();
    if ((e.key === ' ' || e.key === 'Enter') && e.target.closest?.('button')) return; // the focused button acts
    const d = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (d) e.preventDefault(), go(at + d);
  };
  addEventListener('keydown', keys, true);
  const sync = () => expand.firstChild.replaceWith(ic(document.fullscreenElement ? 'shrink' : 'expand'));
  document.addEventListener('fullscreenchange', sync);

  const fit = () => {
    if (!frame || !size) return;
    const s = Math.min(1, (stage.clientWidth - 48) / size.w, (stage.clientHeight - 48) / size.h);
    Object.assign(frame.style, { width: `${size.w * s}px`, height: `${size.h * s}px`, borderRadius: size.radius.map((r) => `${r * s}px`).join(' ') });
    Object.assign(frame.firstChild.style, { width: `${size.w}px`, height: `${size.h}px`, transform: `scale(${s})` });
  };
  const resize = new ResizeObserver(fit);
  resize.observe(stage);

  // A button over each layer that has a connection. They live in this document: the screen's iframe runs no scripts,
  // and WebKit doesn't call listeners in a document like that. In % of the screen, so they follow its scale.
  function wire(root, id, box) {
    const o = root.getBoundingClientRect(), pct = (v, of) => `${(v / of) * 100}%`;
    const spots = (links.get(id) ?? []).flatMap((link) => {
      const r = root.ownerDocument.querySelector(`[data-id="${CSS.escape(link.source)}"]`)?.getBoundingClientRect();
      return r ? [{ link, r }] : [];
    });
    spots.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height); // a link inside a linked layer stays on top
    box.append(...spots.map(({ link, r }) => h('button', { type: 'button', class: 'pres-link', 'data-i18n-ignore': true, 'aria-label': link.name, title: link.name,
      style: { left: pct(r.left - o.left, o.width), top: pct(r.top - o.top, o.height), width: pct(r.width, o.width), height: pct(r.height, o.height) },
      onclick: () => open(link.target) })));
  }
  function open(id) {
    let i = pages.findIndex((s) => s.id === id);
    if (i < 0) i = pages.push({ id, name: rootOf(id)?.name ?? id }) - 1; // a target outside the listed screens
    go(i);
  }

  async function go(i) {
    if (i < 0 || i >= pages.length) return;
    at = i;
    const mine = ++turn, page = pages[i];
    counter.textContent = `${i + 1} / ${pages.length}    `; // four spaces before the name, as drawn
    name.textContent = page.name;
    prev.disabled = i === 0;
    next.disabled = i === pages.length - 1;
    let html;
    try {
      html = await ctx.exportNode(page.id, 'html-css', { includeLayerIds: true });
    } catch (e) {
      if (mine !== turn) return;
      frame = null;
      return stage.replaceChildren(h('p', { class: 'pres-error', role: 'alert' }, e?.message || 'Não foi possível mostrar esta tela'));
    }
    if (mine !== turn || !dlg.open) return;
    // the new screen loads hidden and replaces the current one when it is ready
    const iframe = h('iframe', { title: page.name, sandbox: 'allow-same-origin', scrolling: 'no', tabindex: '-1' });
    const box = h('div', { class: 'pres-screen loading' }, iframe);
    stage.querySelectorAll('.loading').forEach((el) => el.remove());
    iframe.addEventListener('load', () => {
      const root = iframe.contentDocument?.body?.firstElementChild;
      if (mine !== turn || !root) return;
      const css = iframe.contentWindow.getComputedStyle(root);
      size = { w: root.offsetWidth, h: root.offsetHeight, radius: ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map((c) => parseFloat(css[`border${c}Radius`]) || 0) };
      wire(root, page.id, box);
      for (const el of [...stage.children]) if (el !== box) el.remove();
      box.classList.remove('loading');
      frame = box;
      fit();
    });
    iframe.srcdoc = html;
    stage.append(box);
  }

  dlg.addEventListener('close', () => {
    removeEventListener('keydown', keys, true);
    document.removeEventListener('fullscreenchange', sync);
    resize.disconnect();
    if (ownFullscreen && document.fullscreenElement) document.exitFullscreen();
    dlg.remove();
  });
  document.body.append(dlg);
  dlg.showModal();
  go(at);
}
