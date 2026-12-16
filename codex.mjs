// Codex over `codex app-server` (JSON-RPC lines on stdio), the integration T3 Code uses: unlike `codex exec`, it takes
// `turn/steer`, a user message injected into the turn that is running. One process per turn; the thread resumed by id.
import crypto from 'node:crypto';
import { openAcp } from './acp.mjs';

// `-c key=value` overrides, in TOML
const toml = (v) =>
  Array.isArray(v) ? `[${v.map(toml).join(', ')}]`
  : v && typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)} = ${toml(x)}`).join(', ')}}`
  : JSON.stringify(v);
export const configArgs = (o, prefix = '') =>
  Object.entries(o).flatMap(([k, v]) => {
    const key = prefix + k;
    return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length ? configArgs(v, `${key}.`) : ['-c', `${key}=${toml(v)}`];
  });

const input = ({ text, images = [] }) => [{ type: 'text', text, text_elements: [] }, ...images.map((path) => ({ type: 'localImage', path }))];
const status = (it) => (it.status === 'failed' || it.status === 'declined' ? 'error' : it.status === 'completed' ? 'done' : 'running');
const textOf = (c) => (Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '').slice(0, 4000);
const imagesOf = (c) => (Array.isArray(c) ? c.filter((x) => x.type === 'image').map((x) => `data:${x.mimeType ?? 'image/png'};base64,${x.data}`) : []);
const PLAN = { completed: 'completed', inProgress: 'in_progress' };

// One turn. `args` are the config overrides, `images` local files. `onSteer` gets a function ({ text, images }) that
// injects a message into the running turn (false when the turn is already over). Returns the usage.
export async function codexTurn({ bin, args = [], env, cwd, signal, threadId, onThread, model, effort, sandbox, text, images, say, onSteer = () => {} }) {
  const run = crypto.randomUUID().slice(0, 8); // ids are unique per chat: the history drops a repeated one
  const id = (x) => `${run}:${x}`;
  const usage = { input: 0, cacheRead: 0, output: 0 };
  const streamed = new Map();
  let thread = threadId, done, fail;
  const finished = new Promise((ok, no) => ((done = ok), (fail = no)));
  finished.catch(() => {});
  const stream = (kind, itemId, delta) => {
    const t = (streamed.get(itemId) ?? '') + delta;
    streamed.set(itemId, t);
    say(kind, { id: id(itemId), text: t }, id(itemId));
  };
  const item = (it, completed) => {
    if (it.type === 'agentMessage' && completed) say('text', { id: id(it.id), text: it.text, done: true });
    if (it.type === 'reasoning' && completed) {
      const t = (it.summary?.length ? it.summary : it.content ?? []).join('\n\n');
      if (t) say('thinking', { id: id(it.id), text: t, done: true });
    }
    if (it.type === 'mcpToolCall') say('tool', { id: id(it.id), name: it.tool, input: it.arguments, status: status(it), output: textOf(it.result?.content) || it.error?.message, images: imagesOf(it.result?.content) });
    if (it.type === 'commandExecution') say('tool', { id: id(it.id), name: 'shell', input: { command: it.command }, status: status(it), output: (it.aggregatedOutput ?? '').slice(-4000) });
    if (it.type === 'webSearch') say('tool', { id: id(it.id), name: 'web_search', input: { query: it.query }, status: completed ? 'done' : 'running' });
  };
  const rpc = openAcp(bin, ['app-server', ...args], {
    cwd, env, signal,
    onRequest: async (method) => {
      // approvalPolicy is `never`: anything that still asks is refused
      if (method === 'mcpServer/elicitation/request') return { action: 'decline' };
      if (/requestApproval$/.test(method)) return { decision: 'decline' };
      throw new Error(`Método não suportado: ${method}`);
    },
    onNotify: (method, p) => {
      if (p?.threadId && p.threadId !== thread) return; // Codex's own subagents run in other threads
      if (method === 'item/started' || method === 'item/completed') item(p.item, method === 'item/completed');
      else if (method === 'item/agentMessage/delta') stream('text', p.itemId, p.delta);
      else if (method === 'item/reasoning/summaryTextDelta') stream('thinking', p.itemId, p.delta);
      else if (method === 'turn/plan/updated') say('todos', { items: (p.plan ?? []).map((s) => ({ text: s.step, status: PLAN[s.status] ?? 'pending' })) });
      else if (method === 'thread/tokenUsage/updated') {
        const u = p.tokenUsage?.last ?? {};
        usage.input += u.inputTokens ?? 0; usage.cacheRead += u.cachedInputTokens ?? 0; usage.output += u.outputTokens ?? 0;
      } else if (method === 'turn/completed') {
        p.turn.status === 'failed' ? fail(new Error(p.turn.error?.message ?? 'O Codex falhou')) : done();
      }
    },
  });
  try {
    await rpc.request('initialize', { clientInfo: { name: 'pena', title: 'Pena', version: '0.1.0' }, capabilities: null });
    const params = { cwd, approvalPolicy: 'never', ...(model && { model }), ...(sandbox && { sandbox }) };
    const r = threadId
      // a thread Codex no longer has comes back as a JSON-RPC error: say it the way runTurn recognizes, to start a new one
      ? await rpc.request('thread/resume', { threadId, ...params }).catch((e) => { throw typeof e.code === 'number' ? new Error(`thread not found (${e.message})`) : e; })
      : await rpc.request('thread/start', params);
    thread = r.thread.id;
    onThread?.(thread);
    const { turn } = await rpc.request('turn/start', { threadId: thread, input: input({ text, images }), ...(effort && { effort }) });
    say('model', { model: model ?? r.model ?? 'codex' });
    onSteer((msg) => rpc.request('turn/steer', { threadId: thread, expectedTurnId: turn.id, input: input(msg) }).then(() => true, () => false));
    // a process that dies (or is aborted) mid-turn never sends turn/completed
    await Promise.race([finished, rpc.closed]);
    return usage;
  } finally {
    onSteer(null);
    rpc.close();
  }
}
