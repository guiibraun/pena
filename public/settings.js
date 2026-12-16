// Settings dialog (docs/v2/layout.pen, screens 16–20): Agents (provider status, live test, sign-in) and MCP
// (Pena inside other agents + extra MCP servers for Pena's own agents).
import { h, ic, hiddenModels, setHiddenModels, clearModels, EFFORT_LABEL } from './ui.js';
import { brandIcon } from './brands.js';
import { getLanguagePreference, setLanguagePreference, t } from './i18n.js';

const api = (url, body) => fetch(url, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }).then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(await r.text()))));
const state = (icon, text, kind = '', size = 14) => h('span', { class: `st-state ${kind}` }, icon && ic(icon, size), text);
// Marks that brands.js draws white or near-white follow the text color, or they vanish in the light theme.
const brand = (id) => {
  const b = brandIcon(id);
  if (b && ['rgb(255, 255, 255)', 'rgb(207, 206, 205)'].includes(b.style.backgroundColor)) b.style.backgroundColor = 'var(--foreground)';
  return b;
};
const accountName = (p) => (p.extra ? `${p.name} · ${p.label}` : p.name);
const section_ = (title, lead, ...children) => h('section', { class: 'st-sec' }, h('h3', {}, title), lead && h('p', { class: 'st-lead' }, lead), ...children);
// Providers that can keep more than one login: each account is its own CLI config dir.
const ACCOUNT_PROVIDERS = [['claude', 'Claude'], ['codex', 'Codex']];
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' };

let root, section = 'general', detail = null, cache = {}, shown = null, seq = 0;
const TITLES = { general: 'Geral', agents: 'Agentes', mcp: 'MCP' };
const syncLanguageChoice = () => {
  const select = root?.querySelector('#language-choice');
  if (select) select.value = getLanguagePreference();
};

export function openSettings(start = 'general') {
  section = start; detail = null; shown = null;
  root?.remove();
  root = h('div', { class: 'modal-bg settings-bg', onclick: (e) => e.target === root && close() },
    h('div', { class: 'settings', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'settings-title' },
      h('nav', {},
        h('h2', { id: 'settings-title' }, 'Configurações'),
        h('div', { class: 'st-tabs' },
          navItem('general', 'sliders-horizontal'),
          navItem('agents', 'bot'),
          navItem('mcp', 'plug'))),
      h('main', {},
        h('header', { class: 'st-top' },
          h('h2', { id: 'settings-heading' }),
          h('button', { class: 'btn icon', title: 'Fechar (Esc)', 'aria-label': 'Fechar (Esc)', onclick: close }, ic('x'))),
        h('div', { class: 'st-body', id: 'settings-main' }))));
  document.body.append(root);
  addEventListener('keydown', esc);
  addEventListener('pena:languagechange', syncLanguageChoice);
  render();
}
const close = () => { root?.remove(); root = null; removeEventListener('keydown', esc); removeEventListener('pena:languagechange', syncLanguageChoice); };
const esc = (e) => e.key === 'Escape' && close();
const navItem = (id, icon) => h('button', { class: 'st-nav', 'data-s': id, onclick: () => { section = id; detail = null; render(); } }, ic(icon), TITLES[id]);

const bone = (w, height) => h('i', { class: 'st-bone', style: { width: w, height: `${height}px` } });
const skeleton = () => [
  bone('380px', 14),
  section_('Contas', null, h('div', { class: 'st-list' }, [90, 105, 120, 135].map((w) => h('div', { class: 'st-item skeleton' },
    bone('28px', 28), h('span', { class: 'st-text' }, bone(`${w}px`, 12), bone('210px', 9)), bone('78px', 12))))),
  bone('152px', 16),
  bone('100%', 42),
];

function render() {
  if (!root) return;
  root.querySelectorAll('.st-nav').forEach((b) => {
    b.classList.toggle('on', b.dataset.s === section);
    b.setAttribute('aria-current', b.dataset.s === section);
  });
  const p = detail && cache.providers?.[detail];
  if (p || !detail) root.querySelector('#settings-heading').replaceChildren(...(p
    ? [brand(p.provider), h('span', { 'data-i18n-ignore': true }, accountName(p))].filter(Boolean)
    : [h('span', {}, TITLES[section])]));
  const main = root.querySelector('#settings-main');
  const key = `${section}/${detail ?? ''}`;
  if (key !== shown) { // a re-render of the same view keeps its content until the new one is ready
    main.replaceChildren(...(section === 'general' ? [] : skeleton()));
    main.scrollTop = 0;
    shown = key;
  }
  const mine = ++seq; // a slower, older page must not replace the current one
  (section === 'general' ? generalPage() : section === 'agents' ? (detail ? providerDetail(detail) : agentsPage()) : mcpPage())
    .then((nodes) => mine === seq && main.replaceChildren(...nodes.filter((n) => n && n !== true)))
    .catch((e) => mine === seq && main.replaceChildren(h('div', { class: 'st-error' }, e.message)));
}

async function generalPage() {
  const preference = getLanguagePreference();
  return [
    section_('Idioma', 'O Pena usa o idioma do sistema por padrão. Você pode escolher outro idioma para a interface neste dispositivo.',
      h('div', { class: 'st-language' },
        h('label', { class: 'st-field' },
          h('span', {}, 'Idioma da interface'),
          h('span', { class: 'st-control' },
            h('select', { id: 'language-choice', value: preference, onchange: (e) => setLanguagePreference(e.target.value) },
              h('option', { value: 'auto', selected: preference === 'auto' }, 'Automático (idioma do sistema)'),
              h('option', { value: 'en', selected: preference === 'en' }, 'English'),
              h('option', { value: 'pt-BR', selected: preference === 'pt-BR' }, 'Português (Brasil)')),
            ic('chevron-down', 15))),
        h('p', { class: 'st-note' }, 'A alteração é salva automaticamente.'))),
  ];
}

// ---------------------------------------------------------------- Agents
const status = (p, probe) =>
  probe?.running ? state('loader-circle', 'Testando…', 'spin')
    : probe ? (probe.status === 'connected' ? state('circle-check', `Conectado · ${(probe.ms / 1000).toFixed(1)} s`, 'ok') : state('circle-alert', 'Falhou no teste', 'bad'))
      : !p.installed ? state('circle', 'CLI indisponível')
        : p.connected ? state('circle-check', 'Conectado', 'ok') : state('circle', 'Desconectado');

async function agentsPage() {
  cache.providers = await api('/api/settings/providers');
  // the list shows right away: /models can take 20 s, so the model names fill in when it answers
  const loading = cache.models ? null : api('/models').catch(() => ({})).then((m) => (cache.models = m));
  const subtitle = (id, p) => {
    const models = (cache.models?.[id] ?? []).filter((m) => m.id !== 'default').map((m) => m.name);
    return p.installed && !p.connected ? h('small', {}, 'Faça login no terminal')
      : models.length ? h('small', { 'data-i18n-ignore': true }, models.slice(0, 4).join(' · '))
        : h('small', {}, p.connected ? 'Modelos da sua conta' : '—');
  };
  const mark = h('span', { class: 'st-mark' }, brand(ACCOUNT_PROVIDERS[0][0]));
  const provider = h('select', { onchange: () => mark.replaceChildren(brand(provider.value)) }, ...ACCOUNT_PROVIDERS.map(([id, name]) => h('option', { value: id }, name)));
  const name = h('input', { placeholder: 'Trabalho' });
  const msg = h('p', { class: 'st-note st-error', role: 'alert' });
  const add = h('button', { class: 'btn primary st-btn', onclick: async () => {
    add.disabled = true;
    try {
      await api('/api/settings/accounts', { provider: provider.value, name: name.value });
      cache.providers = null;
      clearModels();
      cache.models = null;
      render();
    } catch (e) { msg.textContent = e.message; add.disabled = false; }
  } }, ic('plus'), 'Adicionar conta');
  return [
    h('p', { class: 'st-lead' }, 'Conecte as contas que você já usa neste computador. O Pena usa o login de cada provedor, sem precisar de uma chave de API.'),
    section_('Contas', null, h('div', { class: 'st-list' }, Object.entries(cache.providers).map(([id, p]) => {
      const sub = subtitle(id, p);
      loading?.then(() => sub.replaceWith(subtitle(id, p)));
      return h('button', { class: 'st-item', onclick: () => { detail = id; render(); } },
        brand(p.provider),
        h('span', { class: 'st-text' },
          h('b', { 'data-i18n-ignore': true }, accountName(p)),
          sub),
        status(p, cache.probe?.[id]),
        ic('chevron-right'));
    }))),
    section_('Adicionar conta', null,
      h('p', { class: 'st-note' }, 'Claude Code e Codex aceitam mais de uma conta.'),
      h('div', { class: 'st-form' },
        h('label', { class: 'st-field provider' }, h('span', {}, 'Provedor'), h('span', { class: 'st-control' }, mark, provider, ic('chevron-down', 15))),
        h('label', { class: 'st-field grow' }, h('span', {}, 'Nome da conta'), h('span', { class: 'st-control' }, name)),
        add),
      msg),
  ];
}

async function providerDetail(id) {
  cache.providers ??= await api('/api/settings/providers');
  cache.models ??= await api('/models').catch(() => ({}));
  const p = cache.providers[id];
  const models = (cache.models?.[id] ?? []).filter((m) => m.id !== 'default');
  const probe = cache.probe?.[id];
  const runProbe = async () => {
    (cache.probe ??= {})[id] = { running: true };
    render();
    cache.probe[id] = await api('/api/settings/probe', { provider: id }).catch((e) => ({ status: 'not-connected', error: e.message, ms: 0 }));
    if (detail === id) render();
  };
  const remove = async () => {
    if (!confirm(t('Remove this account? The CLI login stays in ~/.pena/accounts.'))) return;
    await api('/api/settings/accounts', { remove: id });
    cache.providers = null;
    cache.models = null;
    clearModels();
    detail = null;
    render();
  };
  const row = (k, v, raw = false) => v && h('div', { class: 'st-kv' }, h('span', {}, k), h('span', { 'data-i18n-ignore': raw }, v));
  const verified = probe?.status === 'connected';
  return [
    h('div', { class: 'st-conn' },
      verified ? h('span', { class: 'st-state ok', title: `Teste ao vivo ok em ${(probe.ms / 1000).toFixed(1)} s${probe.model ? ` com ${probe.model}` : ''}${probe.reply ? ` — respondeu “${probe.reply}”` : ''}.` }, ic('circle-check', 18), 'Conexão verificada') : status(p, probe),
      h('button', { class: 'btn st-btn outlined', title: 'Testar conexão agora (faz uma chamada mínima ao modelo)', disabled: !!probe?.running, onclick: runProbe }, ic('refresh-cw'), 'Testar conexão')),
    probe && !probe.running && !verified && h('p', { class: 'st-note st-probe st-error' }, `O teste falhou${probe.error ? `: ${probe.error}` : '.'}`),
    section_('Conta', null, h('div', { class: 'st-list' },
      h('div', { class: 'st-item' },
        brand(p.provider),
        h('span', { class: 'st-text' }, h('b', { 'data-i18n-ignore': true }, p.extra || !p.account ? accountName(p) : `${p.name} · ${p.account}`)),
        h('button', { class: 'btn st-btn', onclick: async () => { await api('/api/settings/login', { provider: id }); } }, ic('log-in'), p.connected ? 'Trocar conta no terminal' : 'Fazer login no terminal')))),
    section_('Modelos disponíveis', 'Os modelos ativados aparecem no seletor do chat.',
      h('div', { class: 'st-list' }, models.length
        ? models.map((m) => h('label', { class: 'st-item' },
          brand(p.provider),
          h('span', { class: 'st-text' }, h('b', { 'data-i18n-ignore': true }, m.name)),
          m.defaultEffort && h('span', { class: 'st-effort', title: (m.efforts ?? []).map((e) => t(EFFORT_LABEL[e] ?? e)).join(' · '), 'data-i18n-ignore-attrs': true }, EFFORT_LABEL[m.defaultEffort] ?? m.defaultEffort),
          h('input', { type: 'checkbox', class: 'st-switch', role: 'switch', checked: !hiddenModels().has(`${id} ${m.id}`), title: 'Mostrar no seletor do chat', onchange: (e) => showModels(id, [m], e.target.checked) })))
        : h('div', { class: 'st-item empty' }, 'Nenhum modelo — verifique o login.')),
      models.length > 1 && h('div', { class: 'st-actions' },
        h('button', { class: 'btn st-btn', onclick: () => showModels(id, models, true) }, ic('check-check'), 'Ativar todos'),
        h('button', { class: 'btn st-btn', onclick: () => showModels(id, models, false) }, ic('minus'), 'Desativar todos'))),
    h('button', { class: 'btn st-btn', onclick: () => { detail = null; render(); } }, ic('arrow-left'), 'Voltar para agentes'),
    // Not in the design: kept below the designed content.
    h('details', { class: 'st-details', open: !p.connected },
        h('summary', {}, 'Detalhes da conexão', ic('chevron-down', 15)),
        row('Status', p.connected ? 'Logado' : p.detail ?? 'Não logado'),
        row('Método', p.method, true),
        row('Plano', p.plan && p.plan.toUpperCase(), true),
        row('Conta', p.account, true),
        row('Organização', p.org, true),
        p.extra && row('Nome da conta', p.label, true),
        row('CLI', p.installed ? `${CLI_NAMES[p.provider]} ${p.version}` : 'Não encontrado', p.installed),
        h('p', { class: 'st-note' }, {
          claude: 'Signing in opens Claude Code in Terminal; run /login there. Pena uses the same sign-in (claude.ai, Pro/Max).',
          codex: 'Signing in opens `codex login` in Terminal and connects your ChatGPT account.',
          opencode: 'Signing in opens `opencode auth login` in Terminal: OpenCode Zen/Go, OpenRouter, OpenAI, and others. Zen free models work without signing in.',
          agy: 'Signing in opens `agy acp --login` in Terminal and connects your Google account (Antigravity).',
        }[p.provider]),
        h('div', { class: 'st-actions' },
          h('button', { class: 'btn st-btn outlined', onclick: () => { cache.providers = null; render(); } }, ic('rotate-cw'), 'Verificar de novo'),
          p.extra && h('button', { class: 'btn st-btn danger', onclick: remove }, ic('trash-2'), 'Remover conta'))),
  ];
}

function showModels(id, models, on) {
  const hidden = hiddenModels();
  for (const m of models) hidden[on ? 'delete' : 'add'](`${id} ${m.id}`);
  setHiddenModels(hidden);
  if (models.length > 1) render();
}

// ---------------------------------------------------------------- MCP
const POPULAR = {
  'Chrome DevTools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] },
  Context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
  Linear: { url: 'https://mcp.linear.app/mcp' },
  Notion: { url: 'https://mcp.notion.com/mcp' },
};

async function mcpPage() {
  const [{ clients, launch }, { text }] = await Promise.all([api('/api/settings/integrations'), api('/api/settings/agent-mcp')]);
  const editor = h('textarea', { class: 'st-json', spellcheck: false, 'aria-label': 'Servidores MCP (JSON)' });
  editor.value = text;
  const msg = h('p', { class: 'st-note st-error', role: 'alert' });
  const undo = h('button', { class: 'btn st-btn', hidden: true, onclick: () => { editor.value = text; msg.textContent = ''; undo.hidden = true; } }, 'Desfazer');
  editor.addEventListener('input', () => { undo.hidden = editor.value === text; });
  const servers = (() => { try { return Object.keys(JSON.parse(text).mcpServers ?? {}); } catch { return []; } })();

  return [
    section_('Clientes MCP', 'Permita que outros agentes desenhem no arquivo aberto no Pena.',
      h('div', { class: 'st-list' }, clients.map((c) => clientRow(c)))),
    section_('Servidores MCP', 'Conecte os agentes do Pena a ferramentas externas.',
      h('div', { class: 'st-list' }, servers.length
        ? servers.map((name) => serverRow(name))
        : h('div', { class: 'st-item empty' }, 'Nenhum servidor extra. Os agentes do Pena usam só as ferramentas de design.')),
      editor,
      msg,
      h('div', { class: 'st-actions save' },
        undo,
        h('button', { class: 'btn primary st-btn', onclick: async () => {
          try { JSON.parse(editor.value); await api('/api/settings/agent-mcp', { text: editor.value }); render(); } catch (e) { msg.textContent = e.message; }
        } }, ic('check'), 'Salvar configuração')),
      ),
    // Not in the design: kept below the designed content.
    h('div', { class: 'st-actions popular' },
      h('span', { class: 'st-note' }, 'Populares'),
      ...Object.entries(POPULAR).map(([name, conf]) => h('button', { class: 'btn st-btn', onclick: () => {
        try { const d = JSON.parse(editor.value); d.mcpServers ??= {}; d.mcpServers[name.toLowerCase().replace(/\s+/g, '-')] = conf; editor.value = JSON.stringify(d, null, 2); undo.hidden = false; } catch (e) { msg.textContent = `JSON inválido: ${e.message}`; }
      } }, ic('plus', 14), name))),
    h('details', { class: 'st-more' },
      h('summary', {}, 'Como o Pena se registra'),
      h('p', { class: 'st-note' }, 'Registra o MCP do Pena nas suas ferramentas, para que elas desenhem no arquivo aberto aqui. Claude Code e Codex são configurados pelos próprios CLIs; os outros recebem um backup antes da primeira edição.'),
      h('p', { class: 'st-note mono' }, `Comando registrado: ${launch.command.split('/').slice(-3).join('/')} ${launch.args.map((a) => a.split('/').pop()).join(' ')}`)),
  ];
}

function clientRow(c) {
  const set = (on) => async (e) => {
    e.currentTarget.disabled = true;
    try { await api('/api/settings/integrations', { id: c.id, on }); } catch (err) { alert(t(err.message)); }
    render();
  };
  const result = h('span', { class: 'st-result' });
  return h('div', { class: 'st-item' },
    brand(c.id),
    h('span', { class: 'st-text', title: c.file, 'data-i18n-ignore-attrs': true }, h('b', { 'data-i18n-ignore': true }, c.name)),
    result,
    // the test button is not in the design: it shows on hover/focus, left of the designed controls
    c.registered && h('button', { class: 'btn icon st-test', title: 'Testar', 'aria-label': 'Testar', onclick: async (e) => {
      const b = e.currentTarget;
      b.disabled = true; result.textContent = 'Testando…';
      const r = await api('/api/settings/integrations/test', { id: c.id }).catch((err) => ({ ok: false, error: err.message }));
      result.textContent = result.title = r.ok ? `✓ ${r.tools.length} ferramentas · ${r.ms} ms` : `✗ ${r.error}`;
      b.disabled = false;
    } }, ic('play')),
    !c.present && state(null, 'Não instalado'),
    c.registered && (c.current ? state('circle-check', 'Configurado', 'ok', 15) : state('triangle-alert', 'Desatualizado', 'warn')),
    c.registered && !c.current && h('button', { class: 'btn st-btn outlined', title: 'Apontar para este app', onclick: set(true) }, ic('refresh-cw'), 'Atualizar'),
    c.registered && h('button', { class: 'btn st-btn', title: 'Remover o Pena deste cliente', disabled: !c.present, onclick: set(false) }, ic('unlink'), 'Remover'),
    !c.registered && c.present && h('button', { class: 'btn st-btn outlined', title: 'Registrar o Pena neste cliente', onclick: set(true) }, ic('plus'), 'Configurar'));
}

function serverRow(name) {
  const result = h('span', { class: 'st-result' });
  return h('div', { class: 'st-item server' },
    ic('server', 18),
    h('span', { class: 'st-text' }, h('b', { 'data-i18n-ignore': true }, name)),
    result,
    h('button', { class: 'btn st-btn outlined', title: 'Testar conexão', onclick: async (e) => {
      const b = e.currentTarget;
      b.disabled = true; result.replaceChildren(state(null, 'Conectando…'));
      const r = await api('/api/settings/agent-mcp/test', { name }).catch((err) => ({ ok: false, error: err.message }));
      result.replaceChildren(r.ok ? state(null, 'Conectado') : state('circle-alert', r.error, 'bad'));
      result.title = r.ok ? t(`${r.tools.length} ferramentas`) : r.error;
      b.disabled = false;
    } }, ic('play'), 'Testar'));
}
