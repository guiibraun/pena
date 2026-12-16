var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js
var HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow"
};
var MAX_COMMENTS = 2e3;
var digest = /* @__PURE__ */ __name(async (s) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))))), "digest");
var str = /* @__PURE__ */ __name((v, max) => typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null, "str");
var Comments = class {
  static {
    __name(this, "Comments");
  }
  constructor(ctx) {
    this.ctx = ctx;
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS c (id TEXT PRIMARY KEY, parent TEXT, screen TEXT, x REAL, y REAL,
      author TEXT NOT NULL, owner INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0)`);
  }
  async fetch(req) {
    if (req.method === "DELETE") {
      for (const ws of this.ctx.getWebSockets()) ws.close(1e3, "removed");
      await this.ctx.storage.deleteAll();
      return new Response("ok");
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, req.headers.get("x-pena-owner") === "1" ? ["owner"] : []);
    server.send(JSON.stringify({ type: "all", comments: this.all() }));
    this.presence();
    return new Response(null, { status: 101, webSocket: client });
  }
  all() {
    return this.ctx.storage.sql.exec("SELECT * FROM c ORDER BY at").toArray();
  }
  one(id) {
    return this.ctx.storage.sql.exec("SELECT * FROM c WHERE id = ?", id).toArray()[0];
  }
  send(msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) try {
      ws.send(s);
    } catch {
    }
  }
  // who is looking at the link right now (the app itself does not count)
  presence(leaving) {
    const names = this.ctx.getWebSockets().filter((ws) => ws !== leaving && !this.ctx.getTags(ws).includes("owner")).map((ws) => ws.deserializeAttachment()?.name ?? "");
    this.send({ type: "viewers", names });
  }
  webSocketMessage(ws, data) {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    const owner = this.ctx.getTags(ws).includes("owner");
    const sql = this.ctx.storage.sql;
    if (m.type === "hello") {
      ws.serializeAttachment({ name: str(m.name, 60) ?? "" });
      return this.presence();
    }
    if (m.type === "add") {
      const text = str(m.text, 4e3), author = owner ? str(m.author, 60) ?? "Autor" : str(m.author, 60);
      if (!text || !author) return ws.send(JSON.stringify({ type: "error", message: "Informe seu nome e o coment\xE1rio" }));
      if (sql.exec("SELECT count(*) AS n FROM c").one().n >= MAX_COMMENTS) return ws.send(JSON.stringify({ type: "error", message: "Este link j\xE1 recebeu coment\xE1rios demais" }));
      const parent = m.parent ? this.one(String(m.parent)) : null;
      if (m.parent && (!parent || parent.parent)) return;
      const screen = parent ? null : str(m.screen, 64), x = Number(m.x), y = Number(m.y);
      if (!parent && (!screen || !Number.isFinite(x) || !Number.isFinite(y))) return;
      const c = { id: crypto.randomUUID(), parent: parent?.id ?? null, screen, x: parent ? null : x, y: parent ? null : y, author, owner: owner ? 1 : 0, text, at: Date.now(), resolved: 0 };
      sql.exec("INSERT INTO c VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", ...Object.values(c));
      if (parent?.resolved) sql.exec("UPDATE c SET resolved = 0 WHERE id = ?", parent.id);
      return this.send({ type: "all", comments: this.all() });
    }
    if (!owner) return;
    if (m.type === "resolve") sql.exec("UPDATE c SET resolved = ? WHERE id = ? AND parent IS NULL", m.resolved ? 1 : 0, String(m.id));
    else if (m.type === "delete") sql.exec("DELETE FROM c WHERE id = ? OR parent = ?", String(m.id), String(m.id));
    else return;
    this.send({ type: "all", comments: this.all() });
  }
  webSocketClose(ws) {
    this.presence(ws);
  }
};
var worker_default = {
  async fetch(req, env) {
    const { pathname, origin } = new URL(req.url);
    const [, id, live] = pathname.match(/^\/s\/([a-f0-9]{32})(\/live)?$/) ?? [];
    const owner = env.SHARE_TOKEN && await digest(req.headers.get("authorization") ?? "") === await digest(`Bearer ${env.SHARE_TOKEN}`);
    if (live) {
      if (req.headers.get("upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      const { value, metadata: metadata2 } = await env.SNAPSHOTS.getWithMetadata(id, "stream");
      if (!value) return new Response("Not found", { status: 404 });
      await value.cancel();
      if (metadata2?.comments === false && !owner) return new Response("Comments are off", { status: 403 });
      const headers = new Headers(req.headers);
      headers.set("x-pena-owner", owner ? "1" : "0");
      return env.COMMENTS.get(env.COMMENTS.idFromName(id)).fetch(new Request(req, { headers }));
    }
    if (req.method === "GET") {
      const page = id && await env.SNAPSHOTS.get(id, "stream");
      return page ? new Response(page, { headers: HEADERS }) : new Response("This link does not exist or was removed.", { status: 404 });
    }
    if (!owner) return new Response("Unauthorized", { status: 401 });
    const metadata = { comments: new URL(req.url).searchParams.get("comments") !== "0" };
    if (req.method === "PUT" && (pathname === "/" || id)) {
      const key = id ?? crypto.randomUUID().replaceAll("-", "");
      if (id && !await env.SNAPSHOTS.get(id, "stream").then((s) => s?.cancel().then(() => true))) return new Response("Not found", { status: 404 });
      await env.SNAPSHOTS.put(key, req.body, { metadata });
      return Response.json({ id: key, url: `${origin}/s/${key}` });
    }
    if (req.method === "DELETE" && id) {
      await env.SNAPSHOTS.delete(id);
      await env.COMMENTS.get(env.COMMENTS.idFromName(id)).fetch("https://comments/", { method: "DELETE" });
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }
};

// ../../../../../../private/var/folders/lz/_c85tkl54pjbhh6dtwypxsy80000gn/T/bunx-501-wrangler@4/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../../../../../private/var/folders/lz/_c85tkl54pjbhh6dtwypxsy80000gn/T/bunx-501-wrangler@4/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-Yq8Os0/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// ../../../../../../private/var/folders/lz/_c85tkl54pjbhh6dtwypxsy80000gn/T/bunx-501-wrangler@4/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-Yq8Os0/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  Comments,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
