// Comments made on this file's share links (docs/v2/layout.pen 67-68): the Comentários panel, pins on the canvas and
// the thread popover. The server holds the live sockets to the Worker; it says "comments" (SSE) on every change.
import { $, h, ic, timeAgo } from './ui.js';

// rectOf(id): world rect of a node or null; nameOf(id): its name; toScreen(rect); center(wx, wy): pan the canvas there; redraw(): the
// overlay; ask(text): a prompt for the agent; events: the editor's EventSource
export function createComments({ rectOf, nameOf, toScreen, center, redraw, ask, toast, events }) {
  let links = [], filter = 'open', only = '', open = null, editing = null; // open: { link, id }
  const seen = JSON.parse(localStorage.getItem('pena-comments-seen') ?? '{}'); // thread id -> last read time
  const pins = new Map(), pop = h('div', { class: 'cm-pop', hidden: true });
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'contextmenu']) pop.addEventListener(ev, (e) => e.stopPropagation()); // the canvas's own handlers stay out
  $('#canvas').append(pop);

  const post = (link, msg) => fetch('/api/comments', { method: 'POST', body: JSON.stringify({ link, ...msg }) }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); }).catch((e) => toast(e.message));
  const threads = () => links.flatMap((l) => l.comments.filter((c) => !c.parent).map((c) => ({ ...c, link: l, replies: l.comments.filter((r) => r.parent === c.id) })));
  const pointOf = (t) => {
    if (!t) return null;
    if (!t.screen) return { x: t.x, y: t.y };
    const r = rectOf(t.screen);
    return r && { x: r.x + t.x, y: r.y + t.y };
  };
  const placeName = (t) => (t.screen ? (rectOf(t.screen) ? nameOf(t.screen) : 'Tela removida') : 'Canvas');
  const last = (t) => Math.max(...[t, ...t.replies].filter((m) => !m.owner).map((m) => m.at), 0);
  const unread = (t) => !t.resolved && last(t) > (seen[t.id] ?? 0);
  const who = (m) => (m.owner && m.author === 'Autor' ? 'Você' : m.author);
  const hue = (name) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const avatar = (m) => h('span', { class: 'cm-av', style: m.owner ? undefined : { background: `hsl(${hue(m.author)} 55% 52%)` }, 'data-i18n-ignore': true }, m.owner && m.author === 'Agente Pena' ? ic('feather', 12) : initials(m.author));
  const markSeen = (t) => { seen[t.id] = Date.now(); localStorage.setItem('pena-comments-seen', JSON.stringify(seen)); };

  let loading = null;
  const load = () => (loading ??= fetch('/api/comments').then((r) => r.json()).then((l) => { links = l; render(); }, () => {}).finally(() => { loading = null; }));
  let timer = 0;
  events.addEventListener('comments', () => { clearTimeout(timer); timer = setTimeout(load, 100); });

  function render() {
    const all = threads(), badge = all.filter(unread).length;
    $('#rail-comments .cm-badge').textContent = badge || '';
    const online = links.some((l) => l.online);
    $('#cm-live').replaceChildren(...(links.length ? [h('i', { class: online ? 'on' : '' }), online ? 'Ao vivo' : 'Conectando…'] : []));
    const select = $('#cm-link');
    select.replaceChildren(h('option', { value: '' }, 'Todos os links'), ...links.map((l) => h('option', { value: l.id, selected: l.id === only, 'data-i18n-ignore': true }, `${l.name || 'Link'} · ${new Date(l.at ?? 0).toLocaleDateString()}`)));
    select.hidden = links.length < 2;
    const mine = all.filter((t) => !only || t.link.id === only), openN = mine.filter((t) => !t.resolved).length;
    $('#cm-open').textContent = `Abertos ${openN}`; $('#cm-done').textContent = `Resolvidos ${mine.length - openN}`;
    $('#cm-open').classList.toggle('on', filter === 'open'); $('#cm-done').classList.toggle('on', filter === 'done');
    const shown = mine.filter((t) => !t.resolved === (filter === 'open')).sort((a, b) => Math.max(b.at, ...b.replies.map((r) => r.at)) - Math.max(a.at, ...a.replies.map((r) => r.at)));
    $('#cm-list').replaceChildren(...shown.map((t) => h('button', { class: `cm-item${open?.id === t.id ? ' on' : ''}`, onclick: () => show(t, true) },
      h('span', { class: 'cm-line' }, unread(t) && h('i', { class: 'cm-dot' }), avatar(t), h('b', { 'data-i18n-ignore': true }, who(t)), h('small', {}, timeAgo(t.at))),
      h('span', { class: 'cm-text', 'data-i18n-ignore': true }, t.text),
      h('span', { class: 'cm-line' }, h('small', { class: 'cm-tag', 'data-i18n-ignore': true }, placeName(t)),
        t.replies.length > 0 && h('small', {}, t.replies.length === 1 ? '1 resposta' : `${t.replies.length} respostas`)))));
    if (!shown.length) $('#cm-list').append(h('div', { class: 'cm-empty' }, links.length
      ? h('p', {}, filter === 'open' ? 'Nenhum comentário aberto.' : 'Nada resolvido ainda.')
      : [h('p', {}, 'Compartilhe telas por link para receber comentários aqui.'), h('button', { class: 'btn outline', onclick: () => $('#share-btn').click() }, ic('link'), 'Compartilhar')]));
    if (open) { const t = all.find((k) => k.id === open.id); t ? thread(t) : close(); }
    redraw();
  }

  function thread(t) {
    const msg = (m) => {
      const isEdit = editing === m.id;
      const acts = !isEdit && h('span', { class: 'cm-msg-act' },
        m.owner && h('button', { class: 'btn icon sm', title: 'Editar', onclick: () => { editing = m.id; thread(t); pop.querySelector('.cm-edit textarea')?.focus(); } }, ic('pencil', 13)),
        m.parent && h('button', { class: 'btn icon sm', title: 'Excluir resposta', onclick: () => confirm('Excluir esta resposta?') && post(t.link.id, { type: 'delete', id: m.id }) }, ic('trash-2', 13)));
      let body;
      if (isEdit) {
        const ta = h('textarea', { rows: 2, maxlength: 4000, value: m.text });
        const save = () => { const v = ta.value.trim(); if (v && v !== m.text) post(t.link.id, { type: 'edit', id: m.id, text: v }); editing = null; thread(t); };
        const cancel = () => { editing = null; thread(t); };
        ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
        body = h('div', { class: 'cm-edit' }, ta, h('div', { class: 'cm-edit-act' },
          h('button', { class: 'btn sm', onclick: cancel }, 'Cancelar'),
          h('button', { class: 'btn primary sm', onclick: save }, 'Salvar')));
      } else {
        body = h('p', { 'data-i18n-ignore': true }, m.text);
      }
      return h('div', { class: 'cm-msg' }, avatar(m), h('div', {},
        h('div', { class: 'cm-line' }, h('b', { 'data-i18n-ignore': true }, who(m)), h('small', {}, `${m.owner ? '' : 'pelo link · '}${timeAgo(m.at)}${m.edited ? ' · editado' : ''}`), acts),
        body));
    };
    const keep = pop.querySelector('.cm-reply textarea')?.value; // a live update must not eat what is being typed
    const text = h('textarea', { rows: 1, placeholder: 'Responder…', maxlength: 4000 });
    const reply = () => { if (text.value.trim()) post(t.link.id, { type: 'add', parent: t.id, text: text.value.trim() }); text.value = ''; };
    text.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reply(); } if (e.key === 'Escape') close(); };
    pop.replaceChildren(...[
      h('div', { class: 'cm-head' }, h('b', { 'data-i18n-ignore': true }, placeName(t)),
        h('button', { class: 'btn icon', title: 'Enviar ao agente', onclick: () => toAgent(t) }, ic('sparkles')),
        h('button', { class: 'btn icon', title: t.resolved ? 'Reabrir' : 'Resolver', onclick: () => post(t.link.id, { type: 'resolve', id: t.id, resolved: !t.resolved }) }, ic(t.resolved ? 'rotate-ccw' : 'circle-check')),
        h('button', { class: 'btn icon', title: 'Excluir comentário', onclick: () => confirm('Excluir este comentário e as respostas? Quem tem o link também deixa de ver.') && post(t.link.id, { type: 'delete', id: t.id }) }, ic('trash-2')),
        h('button', { class: 'btn icon', title: 'Fechar (Esc)', onclick: close }, ic('x'))),
      h('div', { class: 'cm-msgs' }, msg(t), t.replies.map(msg)),
      t.resolved ? h('div', { class: 'cm-resolved' }, ic('circle-check', 15), 'Resolvido') : null,
      h('div', { class: 'cm-reply' }, text, h('button', { class: 'send', title: 'Responder (Enter)', onclick: reply }, ic('arrow-up', 16)))].filter(Boolean));
    if (keep) text.value = keep;
    pop.hidden = false;
    markSeen(t);
    place();
  }
  function show(t, pan) {
    open = { link: t.link.id, id: t.id };
    editing = null;
    const p = pointOf(t);
    if (pan && p) center(p.x, p.y);
    render();
    pop.querySelector('.cm-reply textarea')?.focus();
  }
  function close() { open = null; editing = null; pop.hidden = true; pop.replaceChildren(); redraw(); }

  // the agent fixes the design, then answers and resolves through the reply_comment tool
  function toAgent(t) {
    const quote = (m) => `${who(m)}${m.owner ? '' : ' (pelo link)'}: "${m.text}"`;
    const whereText = t.screen
      ? `na tela "${nameOf(t.screen)}" (pena://node/${encodeURIComponent(t.screen)}), no ponto x=${Math.round(t.x)}, y=${Math.round(t.y)} da tela`
      : `no canvas, no ponto x=${Math.round(t.x)}, y=${Math.round(t.y)}`;
    ask(`Ajuste o design conforme este comentário deixado no link compartilhado, ${whereText}:\n` +
      [t, ...t.replies].map(quote).join('\n') +
      `\n\nDepois responda e resolva com reply_comment({ link: "${t.link.id}", comment: "${t.id}", text: "<o que você mudou>", resolve: true }).`);
  }

  // where the popover sits: right of its pin, inside the window
  function place() {
    if (!open || pop.hidden) return;
    const t = threads().find((k) => k.id === open.id), p = pointOf(t);
    if (!p) return Object.assign(pop.style, { left: `${innerWidth / 2 - 160}px`, top: '120px' });
    const s = toScreen({ x: p.x, y: p.y, w: 0, h: 0 });
    pop.style.left = `${Math.min(innerWidth - pop.offsetWidth - 16, s.left + 28)}px`;
    pop.style.top = `${Math.max(64, Math.min(innerHeight - pop.offsetHeight - 16, s.top - pop.offsetHeight / 2))}px`;
  }

  // pins only while the panel is open, like a comment mode: the rest of the time the canvas is for designing
  const visible = () => $('#pane-comments').classList.contains('on') && !document.body.classList.contains('no-left');
  $('#rail').addEventListener('click', () => setTimeout(() => { if (visible()) load(); else if (open) close(); redraw(); }));
  $('#cm-link').onchange = (e) => { only = e.target.value; render(); };
  $('#cm-open').onclick = () => { filter = 'open'; render(); };
  $('#cm-done').onclick = () => { filter = 'done'; render(); };
  load();

  return {
    load,
    // the pins for the overlay (screen space), reused between frames; resolved ones only while listed
    pins() {
      if (!visible()) return [];
      place();
      const out = [], keep = new Set();
      for (const t of threads()) {
        const pt = pointOf(t);
        if (!pt || (t.resolved && filter !== 'done') || (only && t.link.id !== only)) continue;
        keep.add(t.id);
        let p = pins.get(t.id);
        if (!p) pins.set(t.id, p = h('button', { class: 'cm-pin', onpointerdown: (e) => { e.stopPropagation(); show(threads().find((k) => k.id === t.id)); } }));
        p.className = `cm-pin${open?.id === t.id ? ' on' : ''}${t.resolved ? ' done' : ''}${unread(t) ? ' new' : ''}`;
        p.style.background = t.owner || t.resolved || open?.id === t.id ? '' : `hsl(${hue(t.author)} 55% 52%)`;
        p.textContent = initials(t.author);
        p.title = `${who(t)}: ${t.text}`;
        const s = toScreen({ x: pt.x, y: pt.y, w: 0, h: 0 });
        p.style.transform = `translate(${s.left}px, ${s.top}px) translateY(-100%)`;
        out.push(p);
      }
      for (const id of pins.keys()) if (!keep.has(id)) pins.delete(id);
      return out;
    },
  };
}
