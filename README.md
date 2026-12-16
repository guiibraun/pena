# Pena

An agent-powered design editor inspired by [pen.dev](https://pen.dev), that runs on the AI subscriptions you already pay for. No API keys.

- **Claude**: your `claude` login (Pro/Max), through `@anthropic-ai/claude-agent-sdk`
- **Codex**: your `codex login` (ChatGPT), through `codex app-server`
- **OpenCode**: the `opencode` CLI with your own logins (`opencode auth login`: Zen, Go, OpenRouter, OpenAI…), one `opencode run --format json` per turn
- **Antigravity**: your `agy` login (Google account), through `agy acp` (Agent Client Protocol, the same integration T3 Code uses), one process per turn with the session resumed by id

Pena drives the `claude`, `codex`, `opencode` and `agy` CLIs you have installed; it doesn't ship copies of them. Even when launched from Finder, it finds them through your login shell's `PATH`.

## 100% vibecoded

Every line of this app was written by AI agents (Claude Code and friends), steered by prompts, screenshots and "no, not like that". No line was typed by hand. Read the code with that in mind.

## How we built it: reverse engineering pen.dev with REA

pen.dev's `.pen` format, its MCP tools and its agent skills aren't publicly documented. To stay compatible, we used **REA (Reverse Engineer Anything)**, a reverse-engineering MCP server, to study the pen.dev desktop app we had installed. REA let the agent inspect the Electron bundle, recover the JavaScript sources, and trace how features work. That's how we matched:

- the `.pen` document format (version 2.21) and how older files (2.6–2.13) are migrated,
- the JSON Schema the files are validated against,
- the MCP tools agents use (`execute`, `get_app_state`, `read_skill`, `spawn_agents`) and the skills model,
- the rendering, so Pena's renders match pen.dev's,
- the Figma import (paste and `.fig`).

Pena is an independent reimplementation. It contains no pen.dev code or assets, and the official schema is read from your own pen.dev installation at test time, not redistributed. It is not affiliated with or endorsed by pen.dev.

## Download

Grab the installer for your system from the [latest release](https://github.com/guiibraun/pena/releases/latest): `.dmg` for macOS (14+), `-setup.exe` for Windows, `.AppImage` or `.deb` for Linux. The app checks for new releases when it starts and offers to install them (AppImage only on Linux; `.deb` users update by hand).

The macOS build isn't notarized by Apple. On first launch macOS blocks it: open System Settings › Privacy & Security and click **Open Anyway**. If it says the app "is damaged", run `xattr -cr /Applications/Pena.app` in Terminal.

## Development

```bash
bun install
bun run app                      # desktop app (Tauri; opens on the dashboard)
bun start                        # or in the browser: http://localhost:4500
bun start my-design.pen          # opening a file directly
bun run test                     # (`bun test` is Bun's test runner, not this script)
bun run install-app              # builds Pena.app (~85 MB) and copies it to /Applications
bun run package                  # builds the installer for the current OS
```

You need [Bun](https://bun.sh) and, to build the desktop app, Rust (`curl https://sh.rustup.rs -sSf | sh`). The app builds for the machine it runs on: the Windows installer is built on Windows (with Rust/MSVC and WebView2, which ships with Windows 10/11). There, prefer the native CLI installers (`claude.exe`, `opencode.exe`); with `codex` from npm, Pena uses the `codex.exe` bundled inside the package.

Releases are built by GitHub Actions on every `v*` tag (`.github/workflows/release.yml`).

## pen.dev compatibility

- Opens and saves pen.dev `.pen` files (format 2.21; older 2.6–2.13 files are migrated the way pen.dev does it).
- `bun run test` validates files against pen.dev's official JSON Schema, read from your Pen installation.
- 2.21 files opened and saved by Pena keep byte-identical content, and renders match pen.dev's.
- Shader fills and shader effects (GLSL with `@annotations`, pen.dev's format): a shader effect post-processes a whole layer (warp, pixelate, color-grade, distort), a shader fill can read what's behind it (glass, water). Pena ships its own library of 15 shaders and draws files made with pen.dev's built-in library by reading it from your local Pen install.
- Figma import, like pen.dev: copy layers in Figma and paste them on the canvas (no images), or drop/import a `.fig` (File > Save local copy, with images). Components become plain frames; multi-page files ask which page to import.
- pen.dev's browser extension: copy an element with it and paste on the canvas (macOS reads it from the system clipboard). Layers come in absolutely positioned (no auto layout or gradients yet), with images and SVGs.
- Figma export: Export › Figma (.fig) writes a `.fig` (the whole document when nothing is selected) to drag into Figma. Keeps auto layout, editable text, vectors, gradients, shadows and images; icons go in as images.
- The dashboard also shows pen.dev's recents, drafts and thumbnails (read-only).

## Models and effort

In the chat you pick provider, model and effort; the choice is saved per provider. The lists come from your accounts, not a hardcoded list:

- **Claude**: the SDK's `supportedModels()`, with each model's supported efforts.
- **OpenCode** (v2): `opencode api model.list`, only models that call tools; `variants` become reasoning levels.
- **Codex**: `~/.codex/models_cache.json`, which the `codex` CLI keeps up to date for your account; only visible models and their reasoning levels.
- **Antigravity**: `agy models` (Gemini, plus the Claude/GPT models your plan includes); the `-low/-medium/-high/-xhigh` ids become one model with reasoning levels.

Claude and Codex accept more than one account (Settings › Agents › Add account): each extra account is a separate CLI config dir (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` under `~/.pena/accounts/<id>`) with its own login, and shows up in the model picker as its own group. OpenCode and Antigravity keep a single CLI login.

Switching model or effort mid-conversation keeps the context.
In Pena sessions, Codex turns off the global MCP servers from your `config.toml`, so the agent only sees Pena's tools; the file itself isn't changed. OpenCode does the same with `~/.config/opencode/opencode.json` (via `OPENCODE_CONFIG_CONTENT`, with `opencode run --standalone` so the config applies) and leaves other tools on `ask`, which `opencode run` refuses on its own.

Every agent may read and change the code of the project the `.pen` belongs to (its git root, else its folder), like pen.dev's agents, but never touch secrets (`.env*`, `*.key`, `*.pem`, `*.p12`, `~/.ssh`, `~/.aws`, `~/.config`...) nor edit `.pen` files directly. Claude edits with its file tools and runs Bash inside the macOS sandbox (no network, writes only in the project); Codex runs under the workspace permission profile with those paths denied; OpenCode gets `read`, `glob` and `edit` (its `grep` and `shell` stay off, since their rules can't exclude files).

Antigravity answers to Pena's rules through ACP permission requests: Pena's tools, the MCP servers you gave Pena, reads and edits inside the project (never `.pen` files or secrets). `agy` reads the workspace without asking, so on macOS it also runs under a seatbelt profile that makes secrets unreadable, which is what lets it search with read-only shell commands (`ls`, `cat`, `grep`, `git status/diff/log`). Elsewhere it gets no shell and no search, and a `.env` in the folder of the `.pen` stays readable. Refusing any action ends the agent's turn, so everything else it tries (other commands, other MCP servers, questions) stops it. Pena's tools reach it as the MCP server `pena-agy`: a global `pena` in `~/.gemini/config/mcp_config.json` would otherwise take its place.

## Browser

Pena has a built-in browser (the compass in the top bar, opening in the right sidebar) that you and the agents share: ask for a reference, a site or your app on localhost and watch the agent open, read and use it, or click and type in the page yourself. While you are using a tab, agents wait for you.

It follows [T3 Code](https://github.com/pingdotgg/t3code)'s server browser (MIT): `browser.mjs` runs a headless Chromium through Playwright, agents get the `browser_*` tools (`browser_open`, `browser_snapshot`, `browser_act`, `browser_evaluate`, `browser_wait_for`, `browser_close`) on accessibility snapshots with element refs, and the editor shows the page's live screencast. It uses your installed Chrome, Chromium, Edge or Brave (or `PENA_BROWSER=/path/to/chromium`) with its own profile, never yours; without one it downloads Chrome's headless shell (~110 MB) once to `~/.pena/tools`. Logins made in it stay in `~/.pena/browser`, which agents can't read as a file, but they do browse with those logins. Pages can't reach Pena's own API. No file uploads, downloads or HTTP sign-in prompts yet.

## Share links

**Compartilhar** publishes a read-only snapshot of the screens you tick and copies its link. Each one goes as an image in a
page with pan and zoom; the `.pen` isn't sent. Links live in your own Cloudflare account, anyone who has one
can open it, and it stays up until you remove it with **Despublicar** (which can take a minute to reach every region).

Click **Compartilhar** in Pena, click **1. Gerar token na Cloudflare** (the permissions page opens pre-filled), paste the token and click **Conectar automaticamente**. Pena creates the KV namespace, deploys the Worker with a generated `SHARE_TOKEN`, enables `workers.dev` and discards the Cloudflare API token.

If you prefer to deploy manually (e.g. for a custom domain):

```bash
cd share
bunx wrangler login
bunx wrangler deploy                          # creates the KV namespace and prints the address
openssl rand -hex 32                          # your token
bunx wrangler secret put SHARE_TOKEN          # paste it
```

Then choose **Já tenho um Worker (manual)** in the **Compartilhar** dialog.

### Comments

With **Comentários** on, people with the link click **Comentar** and then a point on a screen to start a thread, and
reply to others; their name is asked once and kept in their browser. Each link has its own Durable Object (SQLite, on
the Workers free plan) that keeps the threads and pushes them live over a WebSocket to the page and to Pena. In Pena
the **Comentários** panel lists them with pins on the canvas: reply, resolve, delete, or **Enviar ao agente**, which
asks the agent to fix the design and then answer and resolve the thread (`reply_comment`). Publishing again can update
the same link, so the address and its comments stay. A Worker deployed before comments existed needs **Trocar
servidor → Conectar automaticamente** once.

## How it works

```
WebKit / browser (public/)   ⇄ SSE/HTTP ⇄  server.mjs ── agents (Claude / Codex / OpenCode)
                                               │                 │ stdio MCP
                                          .pen file  ⇄  mcp.mjs (get_document, execute, read_skill)
```

The `.pen` file (JSON) is the transport. The agent writes to it through MCP; the server notices the change and updates the canvas live.

The desktop app (`src-tauri/`) opens a window using the system's WebKit (no bundled Chromium), with native menus and dialogs.
The server runs as `pena-server`, a single binary compiled with `bun build --compile` from `sidecar.mjs`.
The same binary, with the `mcp` argument, is the agents' MCP server.

## Skills

Same model as pen.dev. `skills/pena/SKILL.md`, `execute.md` and `schema.md` go into the system prompt; the guides in `guide/` are read on demand with `read_skill`.
To add your own skills, drop `.md` files in `skills/pena/guide/` or `~/.pena/skills/`. They show up in `read_skill()` automatically.

## MCP (external agents: Claude Code, Codex, Antigravity, Cursor…)

Same tools as pen.dev: `execute` (with `edits`/`editId`), `get_app_state`, `read_skill`, `spawn_agents`.

```bash
claude mcp add pena -s user -- "$(which bun)" "$PWD/mcp.mjs"
codex mcp add pena -- "$(which bun)" "$PWD/mcp.mjs"
agy mcp add pena -- "$(which bun)" "$PWD/mcp.mjs"
```

Settings › MCP also registers it in the Antigravity CLI (`~/.gemini/config/mcp_config.json`) and in the Antigravity app (`~/.gemini/antigravity/mcp_config.json`).

- With the app open, the MCP server finds it on its own (`~/.pena/servers/`, one entry per window) and edits the file open in the
  last focused window (or the window that has `PENA_FILE` open): changes show up live, edits from several agents are serialized,
  and `TakeScreenshot`/`Export` work. Each window runs its own server, so several files can be open at once; opening a file that is
  already open focuses its window.
- Without the app, set `PENA_FILE=/path/to/file.pen`: the MCP server edits the file directly (no screenshots).
- If you move the project folder, register it again.
- Links, like Figma's "Copy link to selection": select a layer and press ⌘L (or "Copiar link para o agente" in the Código panel) to copy `pena://node/<id>?file=<path>`. Paste it in the agent ("implement this in Next.js") and the `get_node` tool returns that node's tree (instances expanded, exact SVG paths), the variables and components it uses, plus a screenshot when the file is open in the app. It works with the app closed too. The skill's `guide/code.md` and `guide/tailwind.md` tell the agent how to turn it into code that fits the project (pen.dev ships the same kind of guides).

## Hosting (personal use on a server)

Run Pena on a VPS and use it from any browser, with agents working on it from any machine. Meant for one person: the agents
run on **your** subscriptions logged in on the server, so don't give anyone else access.

- `compose.yaml` runs Pena plus a Cloudflare Tunnel, with no published ports. Put Cloudflare Access (Google or GitHub login) on
  the tunnel's hostname and add a **Bypass** policy for the path `/mcp`, which checks its own token.
- A headless Chromium inside the container keeps an editor open, so `TakeScreenshot`/`Export` work with no browser of yours
  connected. No GPU needed: it draws WebGL on the CPU (SwiftShader).
- The server opens `/data/main.pen` at startup. Your `.pen` files live in the `designs` volume (`/data`); the CLI logins, chats and
  settings live in the `home` volume (`/root`).

```bash
# .env next to compose.yaml
PENA_TOKEN=$(openssl rand -hex 32)
TUNNEL_TOKEN=...                       # Cloudflare Zero Trust > Networks > Tunnels; route the hostname to http://pena:4500

docker compose up -d --build
docker compose exec pena claude        # then /login, once
docker compose exec pena codex login --device-auth
```

Connect an agent on another machine to the hosted MCP:

```bash
claude mcp add --transport http pena https://pena.example.com/mcp --header "Authorization: Bearer $PENA_TOKEN"
agy mcp add --header "Authorization: Bearer $PENA_TOKEN" pena https://pena.example.com/mcp
```

`/mcp` is off unless `PENA_TOKEN` is set. One document is open at a time: opening another one from the dashboard switches it for
the browser, the renderer and the MCP alike. On Linux, Claude gets no Bash (its sandbox only runs on macOS), so agents read project
code with their file tools only.
