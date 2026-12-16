// "Compartilhar": picks the screens, publishes a read-only snapshot and lists the links still alive. Same two-column
// dialog as the export screen in docs/v2/layout.pen (34 and 60): screens on the left, options on the right.
import { h, ic } from './ui.js';
import { getLocale } from './i18n.js';

const api = (method, url, body) => fetch(url, { method, body: body && JSON.stringify(body) }).then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(await r.text()))));
const CF_TOKEN_URL = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify([
  { key: 'workers_scripts', type: 'edit' },
  { key: 'workers_kv_storage', type: 'edit' },
]))}&accountId=*&zoneId=all&name=${encodeURIComponent('Pena Share')}`;

// screens: [{ id, name, w, h }]; checked: ids ticked at the start; thumb(screen) → image url; build(ids, opts) → the page;
// onComments(): show the comments panel of this file
export async function openShare({ name, screens, checked, thumb, build, toast, onComments }) {
  const picked = new Set(checked);
  const copy = (url) => navigator.clipboard.writeText(url).then(() => toast('Link copiado'), () => toast('Selecione o link e copie'));
  let job = null; // AbortController of the snapshot being prepared
  const close = () => { job?.abort(); bg.remove(); removeEventListener('keydown', esc); };
  const esc = (e) => e.key === 'Escape' && close();
  const error = h('p', { class: 'st-note st-error', role: 'alert' });
  const count = h('span', { class: 'share-count' });
  const summary = h('p', { class: 'share-summary' });
  let publish = null; // the primary button, while the panel shows it
  let allowComments = true, mode = 'canvas', replace = null; // replace: the id of this file's link to update in place, or null for a new one

  const refresh = () => {
    allLabel.textContent = picked.size === screens.length ? 'Desmarcar todas' : 'Selecionar todas';
    count.textContent = `${picked.size} de ${screens.length} selecionadas${mode === 'present' && picked.size > 1 ? ' · arraste para reordenar' : ''}`;
    summary.textContent = picked.size === 1 ? '1 tela' : `${picked.size} telas`;
    if (publish) publish.disabled = !picked.size;
    let n = 0;
    for (const c of ordered) {
      c.box.checked = picked.has(c.s.id);
      c.card.classList.toggle('off', !c.box.checked);
      const on = mode === 'present' && c.box.checked;
      c.badge.textContent = on ? String(++n) : '';
      c.badge.hidden = !on;
      c.card.draggable = mode === 'present';
      c.card.classList.toggle('reorder', mode === 'present');
    }
  };
  let dragged = null;
  const grid = h('div', { class: 'share-grid' });
  const ordered = screens.map((s) => {
    const img = h('img', { alt: '' });
    const badge = h('span', { class: 'share-order', hidden: true });
    const box = h('input', { type: 'checkbox', onchange: () => { picked[box.checked ? 'add' : 'delete'](s.id); refresh(); } });
    const card = h('label', { class: `share-card${picked.has(s.id) ? '' : ' off'}` },
      h('span', { class: 'share-thumb' }, img, badge),
      h('span', { class: 'share-name' }, box, h('span', { 'data-i18n-ignore': true }, h('b', {}, s.name), h('small', {}, `${Math.round(s.w)} × ${Math.round(s.h)}`))));
    const item = { card, img, badge, box, s };
    card.ondragstart = (e) => {
      if (mode !== 'present') return e.preventDefault();
      dragged = item;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    };
    card.ondragover = (e) => {
      if (!dragged || dragged === item || mode !== 'present') return;
      e.preventDefault();
      const from = ordered.indexOf(dragged), to = ordered.indexOf(item);
      if (from < 0 || to < 0) return;
      ordered.splice(from, 1);
      ordered.splice(to, 0, dragged);
      grid.replaceChildren(...ordered.map((c) => c.card));
      refresh();
    };
    card.ondragend = () => { dragged = null; card.classList.remove('dragging'); };
    return item;
  });
  grid.append(...ordered.map((c) => c.card));
  const cards = ordered;
  const allLabel = h('span', {});
  const all = h('button', { class: 'btn', onclick: () => {
    if (picked.size === screens.length) picked.clear();
    else for (const s of screens) picked.add(s.id);
    refresh();
  } }, ic('list-checks'), allLabel);

  const panel = h('div', { class: 'share-options' });
  const bg = h('div', { class: 'modal-bg', onclick: (e) => e.target === bg && !job && close() },
    h('div', { class: 'share', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Compartilhar' },
      h('div', { class: 'share-screens' },
        h('div', { class: 'share-head' }, h('b', {}, 'Telas'), count, h('span', { style: { flex: 1 } }), screens.length > 1 && all),
        grid),
      panel));
  addEventListener('keydown', esc);
  document.body.append(bg);
  refresh();

  // runs a button's action once at a time, with its error shown in the panel
  const action = (props, content, run) => {
    const b = h('button', { ...props, onclick: async () => {
      b.disabled = true; error.textContent = '';
      try { await run(b); } catch (e) { error.textContent = e.message; }
      b.disabled = false;
      refresh();
    } }, ...content);
    return b;
  };
  const title = () => h('div', { class: 'share-title' }, h('h2', {}, 'Compartilhar'), h('button', { class: 'btn icon', title: 'Fechar (Esc)', 'aria-label': 'Fechar (Esc)', onclick: close }, ic('x')));
  const section = (name, ...children) => h('section', {}, h('h3', {}, name), ...children);
  const line = (label, value) => h('div', { class: 'share-line' }, h('span', {}, label), h('span', {}, value));
  const field = (label, input) => h('label', { class: 'st-field' }, h('span', {}, label), h('span', { class: 'st-control' }, input));

  function setup(state) {
    publish = null;
    error.textContent = '';
    const apiToken = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Cole o API Token da Cloudflare' });
    const accountSelect = h('select', {});
    const accountWrap = field('Conta Cloudflare', accountSelect);
    accountWrap.hidden = true;
    const label = h('span', {}, 'Conectar automaticamente');
    const go = action({ class: 'btn primary share-main' }, [label], async () => {
      label.textContent = 'Configurando na Cloudflare…';
      try {
        const res = await api('POST', '/api/share/cloudflare', {
          apiToken: apiToken.value,
          accountId: accountWrap.hidden ? undefined : accountSelect.value,
        });
        if (res.needsAccount) {
          accountSelect.replaceChildren(...res.accounts.map((a) => h('option', { value: a.id }, a.name)));
          accountWrap.hidden = false;
          accountSelect.focus();
          return;
        }
        toast('Cloudflare conectada');
        main(res);
      } finally { label.textContent = 'Conectar automaticamente'; }
    });
    apiToken.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) go.click(); });
    panel.replaceChildren(...[title(),
      section('Conectar Cloudflare',
        h('p', { class: 'st-note' }, 'Os links ficam na sua conta gratuita da Cloudflare. O Pena cria e publica tudo automaticamente.'),
        h('a', { class: 'btn share-cf-btn', href: CF_TOKEN_URL, target: '_blank', rel: 'noopener' }, ic('external-link'), '1. Gerar token na Cloudflare'),
        h('p', { class: 'st-note share-hint' }, 'Abre já preenchido. Clique em Continuar → Criar token → Copiar.'),
        field('2. Cole o token aqui', apiToken),
        h('p', { class: 'st-note share-hint' }, 'Usado só agora para publicar o Worker — não fica salvo.'),
        accountWrap,
        error),
      h('button', { class: 'btn share-server', onclick: () => manualSetup(state) }, 'Já tenho um Worker (manual)'),
      state.configured ? h('button', { class: 'btn share-server', onclick: () => main(state) }, '← Voltar') : null,
      h('footer', {}, go)].filter(Boolean));
    apiToken.focus();
  }

  function manualSetup(state) {
    publish = null;
    error.textContent = '';
    const label = h('input', { type: 'text', placeholder: 'Ex.: Trabalho (opcional)' });
    const url = h('input', { type: 'url', placeholder: 'https://pena-share.sua-conta.workers.dev' });
    const token = h('input', { type: 'password', autocomplete: 'off' });
    panel.replaceChildren(...[title(),
      section('Configuração manual',
        h('p', { class: 'st-note' }, 'Informe o endereço e o token de um Worker já publicado.'),
        field('Nome', label), field('Endereço do Worker', url), field('Token', token), error),
      h('button', { class: 'btn share-server', onclick: () => setup(state) }, '← Configurar automaticamente'),
      state.configured ? h('button', { class: 'btn share-server', onclick: () => main(state) }, '← Voltar') : null,
      h('footer', {}, action({ class: 'btn primary share-main' }, ['Salvar'], async () => main(await api('POST', '/api/share/config', { name: label.value, url: url.value, token: token.value }))))].filter(Boolean));
    url.focus();
  }

  const serverName = (state, link) => {
    const origin = link.server || (() => { try { return new URL(link.url).origin; } catch { return ''; } })();
    return state.servers?.find((s) => s.url === origin)?.name ?? '';
  };
  const row = (state) => (link) => h('div', { class: 'share-link' },
    h('span', { class: 'share-link-text', 'data-i18n-ignore': true },
      h('a', { href: link.url, target: '_blank', rel: 'noopener' }, link.name || link.url),
      h('small', {}, [state.servers?.length > 1 && serverName(state, link), link.at && new Date(link.at).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' }), link.comments === false && 'sem comentários'].filter(Boolean).join(' · '))),
    link.mine && link.comments !== false && onComments && h('button', { class: 'btn icon', title: 'Ver comentários', 'aria-label': 'Ver comentários', onclick: () => { close(); onComments(); } }, ic('message-circle')),
    h('button', { class: 'btn icon', title: 'Copiar link', 'aria-label': 'Copiar link', onclick: () => copy(link.url) }, ic('copy')),
    action({ class: 'btn icon', title: 'Despublicar', 'aria-label': 'Despublicar' }, [ic('trash-2')], async () => main(await api('DELETE', `/api/share?id=${link.id}`))));

  async function run(state) {
    const ctl = job = new AbortController();
    const bar = h('progress', { class: 'share-progress', 'aria-label': 'Publicando…' });
    const step = h('p', { class: 'st-note', role: 'status' }, 'Preparando telas…');
    const cancel = h('button', { class: 'btn share-main', onclick: () => ctl.abort() }, 'Cancelar');
    publish = null;
    bg.querySelector('.share-screens').inert = true;
    panel.replaceChildren(title(), section('Criando o link', bar, step, h('p', { class: 'st-note share-hint' }, 'Arquivos grandes podem levar um minuto. Fechar esta janela cancela.')), h('footer', {}, cancel));
    try {
      const comments = state.commentsReady && allowComments;
      const html = await build(ordered.filter((c) => picked.has(c.s.id)).map((c) => c.s.id), {
        signal: ctl.signal, comments, mode,
        thumbnails: new Map(ordered.map(({ s, img }) => [s.id, img.getAttribute('src')])),
        progress: (done, total) => { bar.max = total; bar.value = done; step.textContent = `${done} de ${total} telas prontas`; },
      });
      ctl.signal.throwIfAborted();
      bar.removeAttribute('value'); // indeterminate: the upload has no progress
      step.textContent = 'Enviando…';
      cancel.hidden = true; // once it is on its way, the link will exist
      const link = await api('POST', '/api/share', { name, html, comments, replace });
      done(link);
    } catch (e) {
      main(state);
      if (!ctl.signal.aborted) error.textContent = e.message;
    } finally {
      job = null;
      bg.querySelector('.share-screens').inert = false;
    }
  }

  function done(link) {
    publish = null;
    error.textContent = '';
    const url = h('input', { type: 'text', readOnly: true, value: link.url, 'aria-label': 'Link', onfocus: () => url.select() });
    const label = h('span', {}, 'Copiar link');
    const doCopy = () => navigator.clipboard.writeText(link.url).then(() => { label.textContent = 'Link copiado'; }, () => { url.focus(); toast('Selecione o link e copie'); });
    panel.replaceChildren(title(),
      section('Link pronto',
        h('span', { class: 'share-ok' }, ic('check')),
        h('p', { class: 'st-note', role: 'status' }, link.expires ? 'Este link vence em 7 dias. Para links sem prazo, atualize o Worker em “Trocar servidor”.' : link.comments ? 'Quem tiver o link vê as telas e pode comentar. Os comentários chegam no painel Comentários.' : 'Quem tiver o link vê as telas, sem poder editar. Fica no ar até você despublicar.'),
        h('span', { class: 'st-control' }, url),
        h('a', { class: 'btn share-cf-btn', href: link.url, target: '_blank', rel: 'noopener' }, ic('external-link'), 'Abrir link')),
      h('footer', {},
        h('button', { class: 'btn primary share-main', onclick: doCopy }, ic('copy'), label),
        h('button', { class: 'btn share-main', onclick: async () => { try { main(await api('GET', '/api/share')); } catch (e) { error.textContent = e.message; } } }, 'Ver links ativos'),
        error));
    doCopy();
  }

  function main(state) {
    if (!state.configured) return setup(state);
    error.textContent = '';
    for (const l of state.links) l.mine = l.file === state.file;
    const mine = state.links.filter((l) => l.mine);
    if (!mine.some((l) => l.id === replace)) replace = mine[0]?.id ?? null; // updating keeps the address and its comments
    const label = h('span', {});
    publish = h('button', { class: 'btn primary share-main', onclick: () => run(state) }, ic(replace ? 'refresh-cw' : 'link'), label);
    label.textContent = replace ? 'Atualizar e copiar link' : 'Publicar e copiar link';
    const toggle = h('input', { type: 'checkbox', class: 'st-switch', checked: allowComments, 'aria-label': 'Permitir comentários', onchange: () => { allowComments = toggle.checked; } });
    const modeSelect = h('select', { class: 'share-mode-select', 'aria-label': 'Abrir em', onchange: () => { mode = modeSelect.value; refresh(); } },
      h('option', { value: 'canvas', selected: mode === 'canvas' }, 'Canvas'),
      h('option', { value: 'present', selected: mode === 'present' }, 'Apresentação'));
    const choice = (id, text, note) => h('label', { class: `share-choice${replace === id ? ' on' : ''}` },
      h('input', { type: 'radio', name: 'share-target', checked: replace === id, onchange: () => { replace = id; main(state); } }),
      h('span', {}, h('b', {}, text), h('small', {}, note)));
    const servers = state.servers ?? [];
    const srvSelect = h('select', {
      class: 'share-srv-select',
      'aria-label': 'Servidor',
      onchange: async () => { try { main(await api('POST', '/api/share/server', { url: srvSelect.value })); } catch (e) { error.textContent = e.message; } },
    }, ...servers.map((s) => h('option', { value: s.url, selected: s.url === state.active, 'data-i18n-ignore': true }, s.name)));
    const srvBar = h('div', { class: 'share-srv-row' },
      srvSelect,
      h('button', { class: 'btn icon', title: 'Adicionar ou atualizar servidor', 'aria-label': 'Adicionar ou atualizar servidor', onclick: () => setup(state) }, ic('plus')),
      servers.length > 1 && action({ class: 'btn icon', title: 'Remover servidor', 'aria-label': 'Remover servidor' }, [ic('trash-2')], async () => {
        if (!confirm('Remover este servidor da lista? Os links continuam no ar na Cloudflare.')) return;
        main(await api('DELETE', `/api/share/server?url=${encodeURIComponent(state.active)}`));
      }));
    panel.replaceChildren(...[title(),
      section('Servidor', srvBar),
      section('Link', line('Acesso', 'Quem tiver o link'),
        line('Abrir em', modeSelect),
        state.commentsReady ? line('Comentários', toggle) : h('p', { class: 'st-note share-hint' }, 'Para receber comentários, clique em + ao lado do servidor → Conectar automaticamente.')),
      state.links.length ? section('Links ativos', h('div', { class: 'share-links' }, state.links.map(row(state)))) : null,
      h('footer', {},
        mine.length ? h('div', { class: 'share-choices' },
          mine.slice(0, 3).map((l) => choice(l.id, `Atualizar “${l.name || 'link'}”`, 'Mesmo endereço. Os comentários continuam presos às telas.')),
          choice(null, 'Criar um link novo', 'Endereço novo, começa sem comentários.')) : null,
        error, summary, publish)].filter(Boolean));
    refresh();
  }

  try { main(await api('GET', '/api/share')); } catch (e) { error.textContent = e.message; panel.replaceChildren(title(), error); }
  for (const { img, s } of cards) {
    while (job) await new Promise((r) => setTimeout(r, 300)); // thumbnails wait while a link is being made
    if (!bg.isConnected) return;
    try { img.src = await thumb(s); } catch {} // a layer that can't be drawn keeps an empty card
  }
}
