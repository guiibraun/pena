//! Antigravity (Google's `agy` CLI), driven over ACP (Agent Client Protocol, agentclientprotocol.com) like T3 Code does:
//! `agy acp` on stdio, the `oauth-personal` login `agy` already holds, the system prompt appended through
//! _meta.antigravity, MCP servers handed over in session/new. One process per turn; the session is resumed by id.
//! (agy.mjs + acp.mjs)

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Result, anyhow, bail};
use regex::Regex;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::*;

/// Pena's own MCP server. agy also loads ~/.gemini/config/mcp_config.json, where a `pena` of the installed app may
/// live, and a global server beats a session's one of the same name: this one has its own name.
pub const AGY_SERVER: &str = "pena-agy";
const LEVELS: [&str; 4] = ["low", "medium", "high", "xhigh"];

// --- catalog -------------------------------------------------------------------------------

/// `agy models` prints "<id>\t<name>" per line, one per thinking level (`gemini-4-neon-high`). ACP sets the level apart
/// (config option thought_level), so models with several levels become one entry with efforts.
pub fn parse_agy_models(text: &str) -> Vec<Value> {
    static PAREN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\([^)]*\)$").unwrap());
    let mut groups: Vec<(String, Vec<(String, String, Option<&str>)>)> = vec![];
    for line in text.split('\n') {
        let mut cols = line.split('\t').map(str::trim);
        let (Some(id), Some(name)) = (cols.next(), cols.next()) else { continue };
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let level = LEVELS.into_iter().find(|l| id.ends_with(&format!("-{l}")));
        let base = level.map_or(id, |l| &id[..id.len() - l.len() - 1]).to_string();
        let item = (id.to_string(), name.to_string(), level);
        match groups.iter_mut().find(|g| g.0 == base) {
            Some(g) => g.1.push(item),
            None => groups.push((base, vec![item])),
        }
    }
    groups
        .into_iter()
        .flat_map(|(base, items)| {
            let efforts: Vec<&str> = LEVELS.into_iter().filter(|l| items.iter().any(|i| i.2 == Some(*l))).collect();
            if efforts.len() < 2 {
                return items.into_iter().map(|(id, name, _)| json!({ "id": id, "name": name, "efforts": [] })).collect::<Vec<_>>();
            }
            let default = if efforts.contains(&"high") { "high" } else { efforts[0] };
            vec![json!({ "id": base, "name": PAREN.replace(&items[0].1, "").into_owned(), "efforts": efforts, "defaultEffort": default })]
        })
        .collect()
}

/// `agy models` asks Google for your account's models: it only answers when the login works. Caching is the caller's.
pub async fn list_agy_models(bin: &Path) -> Result<Vec<Value>> {
    let run = Command::new(bin).arg("models").stdin(Stdio::null()).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(60), run).await.map_err(|_| anyhow!("Command failed: {} models (timed out)", bin.display()))??;
    let list = if out.status.success() { parse_agy_models(&String::from_utf8_lossy(&out.stdout)) } else { vec![] };
    if list.is_empty() {
        bail!("Antigravity sem modelos");
    }
    Ok(list)
}

// --- permissions ---------------------------------------------------------------------------

/// A secret by name (.env, keys) or inside a home folder that holds credentials.
pub(crate) fn is_secret(p: &str) -> bool {
    let base = Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let matches = |g: &str| match (g.strip_prefix('*'), g.strip_suffix('*')) {
        (Some(ext), _) => base.ends_with(ext),
        (_, Some(pre)) => base.starts_with(pre),
        _ => base == g,
    };
    SECRETS.iter().any(|g| matches(g)) || home_secrets().iter().any(|d| inside(p, Path::new(d)))
}

/// A command that only reads: no redirects, substitutions or chaining beyond `&&` and pipes.
/// ponytail: a short allowlist, not a shell parser; widen it when agents miss a command.
fn read_only(cmd: &str) -> bool {
    static RO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(ls|cat|head|tail|wc|grep|pwd|git (status|diff|log|show))(\s[^;&|<>$`\n(){}\\]*)?$").unwrap());
    static BAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"--output|--ext-diff|--textconv").unwrap());
    static SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&&|\|").unwrap());
    !BAD.is_match(cmd) && SPLIT.split(cmd).all(|c| RO.is_match(c.trim()))
}

/// What agy may do, answered from its permission requests (mode `default`). Refusing one makes agy end the whole turn
/// (it cancels the invocation), so the rules let it search and read the way it likes and refuse only what is off
/// limits. Reads inside the workspace never ask, so secrets there are the seatbelt's job: searching and shell reads
/// are allowed only when `sandboxed` says the seatbelt is on. Pena's tools, and the MCP servers you gave Pena, are the
/// only MCP tools allowed.
pub struct Rules {
    pub roots: Vec<PathBuf>,
    pub servers: Vec<String>,
    pub sandboxed: bool,
}

impl Rules {
    pub fn allows(&self, call: &Value) -> bool {
        let name = call["name"].as_str().unwrap_or("");
        if call["toolCallId"].as_str().unwrap_or("").starts_with("interaction_") {
            return false; // a question for the user: Pena has no way to show it
        }
        let raw = &call["rawInput"];
        // direct, or through `call_mcp_tool`
        if self.servers.iter().any(|s| name.starts_with(&format!("mcp_{s}_"))) || raw["ServerName"].as_str().is_some_and(|n| self.servers.iter().any(|s| s == n)) {
            return true;
        }
        let paths: Vec<&str> = call["locations"].as_array().map(|a| a.iter().filter_map(|l| l["path"].as_str()).collect()).unwrap_or_default();
        let ok = paths.iter().all(|p| self.roots.iter().any(|r| inside(p, r)) && !is_secret(p));
        match call["kind"].as_str().unwrap_or("") {
            "fetch" => true,
            "read" => ok,
            "search" => self.sandboxed && ok,
            "execute" => self.sandboxed && read_only(raw["CommandLine"].as_str().unwrap_or("")),
            "edit" => !paths.is_empty() && ok && !paths.iter().any(|p| p.to_lowercase().ends_with(".pen")),
            _ => false,
        }
    }
}

/// macOS seatbelt profile (what Claude's sandbox is made of): secrets in the project and the home folders that hold
/// credentials can't be read by agy, nor by the shell and MCP servers it starts. `root` must be a real path.
pub fn seatbelt(root: &str, secret_dirs: &[String]) -> String {
    let esc: String = root.chars().flat_map(|c| if ".*+?^${}()|[]\\".contains(c) { vec!['\\', c] } else { vec![c] }).collect();
    let re = format!(r"^{esc}/(.*/)?(\.env(\.[^/]*)?|[^/]*\.(key|pem|p12))$");
    let dirs: Vec<String> = secret_dirs.iter().map(|d| format!("(subpath {})", json!(d))).collect();
    format!("(version 1)(allow default)(deny file-read* (regex #\"{re}\") {})", dirs.join(" "))
}

// --- ACP over stdio --------------------------------------------------------------------------

/// A JSON-RPC error the agent answered with (a lost session comes back as one).
#[derive(Debug)]
pub(crate) struct RpcError {
    pub message: String,
}
impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for RpcError {}

/// What the agent sends us between our requests: its own requests (permissions) and notifications (session/update).
pub(crate) trait Peer {
    fn request(&mut self, method: &str, params: &Value) -> Result<Value>;
    fn notify(&mut self, method: &str, params: &Value);
}

/// JSON-RPC lines over a child's stdio. Requests are sequential (a turn never has two in flight), so the reply is read
/// inline, answering the agent's own requests on the way.
pub(crate) struct Acp {
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    stderr: Option<JoinHandle<String>>,
    next: u64,
    cmd: String,
}

impl Acp {
    pub(crate) fn spawn(cmd: &Path, args: &[String], cwd: &Path, env: &BTreeMap<String, String>) -> Result<Self> {
        let mut child = Command::new(cmd)
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| anyhow!("{}: {e}", cmd.display()))?;
        let mut err = child.stderr.take().unwrap();
        let stderr = tokio::spawn(async move {
            let mut b = Vec::new();
            let _ = err.read_to_end(&mut b).await;
            tail(&String::from_utf8_lossy(&b), 2000)
        });
        Ok(Acp { stdin: child.stdin.take().unwrap(), lines: BufReader::new(child.stdout.take().unwrap()).lines(), child, stderr: Some(stderr), next: 0, cmd: cmd.display().to_string() })
    }

    async fn write(&mut self, mut msg: Value) {
        msg["jsonrpc"] = json!("2.0");
        // the agent died while we were writing: reading reports it
        let _ = self.stdin.write_all(format!("{msg}\n").as_bytes()).await;
    }

    /// The agent exited: its last stderr line says why.
    async fn died(&mut self) -> anyhow::Error {
        let code = self.child.wait().await.ok().and_then(|s| s.code());
        let err = match self.stderr.take() {
            Some(h) => h.await.unwrap_or_default(),
            None => String::new(),
        };
        let last = err.trim().split('\n').next_back().unwrap_or("").to_string();
        if last.is_empty() { anyhow!("{} saiu com código {}", self.cmd, code.map_or("?".into(), |c| c.to_string())) } else { anyhow!(last) }
    }

    pub(crate) async fn request(&mut self, method: &str, params: Value, cancel: &CancellationToken, peer: &mut (dyn Peer + Send)) -> Result<Value> {
        self.next += 1;
        let id = self.next;
        self.write(json!({ "id": id, "method": method, "params": params })).await;
        loop {
            let line = tokio::select! {
                l = self.lines.next_line() => l?,
                _ = cancel.cancelled() => { let _ = self.child.kill().await; bail!("The operation was aborted") }
            };
            let Some(line) = line else { return Err(self.died().await) };
            let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(method) = m["method"].as_str() {
                if m["id"].is_null() {
                    peer.notify(method, &m["params"]);
                } else {
                    let reply = match peer.request(method, &m["params"]) {
                        Ok(result) => json!({ "id": m["id"], "result": result }),
                        Err(e) => json!({ "id": m["id"], "error": { "code": -32601, "message": e.to_string() } }),
                    };
                    self.write(reply).await;
                }
            } else if m["id"].as_u64() == Some(id) {
                if m["error"].is_object() {
                    return Err(RpcError { message: m["error"]["message"].as_str().unwrap_or("ACP error").into() }.into());
                }
                return Ok(m["result"].clone());
            }
        }
    }

    pub(crate) async fn close(mut self) {
        let _ = self.child.kill().await;
    }
}

/// initialize + authenticate: signs in and names your plan, without a model request.
pub(crate) async fn handshake(acp: &mut Acp, cancel: &CancellationToken, peer: &mut (dyn Peer + Send)) -> Result<(Value, Option<String>)> {
    let caps = json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "pena", "version": "0.1.0" } });
    let init = acp.request("initialize", caps, cancel, peer).await?;
    let auth = acp.request("authenticate", json!({ "methodId": "oauth-personal" }), cancel, peer).await?;
    Ok((init, auth["_meta"]["antigravity"]["tier"]["name"].as_str().map(String::from)))
}

// --- one turn ---------------------------------------------------------------------------------

const STATUS: [(&str, &str); 2] = [("completed", "done"), ("failed", "error")];

fn content_text(u: &Value) -> String {
    let parts: Vec<String> = u["content"].as_array().map(|a| a.iter().filter(|c| c["type"] == "content" && c["content"]["type"] == "text").map(|c| str_of(&c["content"]["text"])).collect()).unwrap_or_default();
    let t = parts.join("\n");
    if !t.is_empty() { t } else { u["rawOutput"]["output"].as_str().unwrap_or("").to_string() }
}

fn content_images(u: &Value) -> Vec<Value> {
    u["content"]
        .as_array()
        .map(|a| a.iter().filter(|c| c["type"] == "content" && c["content"]["type"] == "image").map(|c| json!(format!("data:{};base64,{}", str_of(&c["content"]["mimeType"]), str_of(&c["content"]["data"])))).collect())
        .unwrap_or_default()
}

/// The turn's side of the conversation: streamed text/thinking segments, tool cards, plans, and the permission answers.
struct Stream<'a> {
    run: String,
    n: u32,
    /// (kind, id, text) of the segment being streamed
    seg: Option<(String, String, String)>,
    servers: Vec<String>,
    rules: &'a Rules,
    say: Say<'a>,
}

impl Stream<'_> {
    fn flush(&mut self) {
        if let Some((kind, id, text)) = self.seg.take() {
            (self.say)(&kind, json!({ "id": id, "text": text, "done": true }), None);
        }
    }

    fn stream(&mut self, kind: &str, text: &str) {
        if self.seg.as_ref().is_none_or(|s| s.0 != kind) {
            self.flush();
            self.n += 1;
            self.seg = Some((kind.into(), format!("{}:{}", self.run, self.n), String::new()));
        }
        let seg = self.seg.as_mut().unwrap();
        seg.2 += text;
        (self.say)(kind, json!({ "id": seg.1, "text": seg.2 }), Some(seg.1.clone()));
    }

    /// mcp_<server>_<tool> -> <tool>: the design tools are told apart by their bare name
    fn bare(&self, name: &str) -> String {
        self.servers.iter().find_map(|s| name.strip_prefix(&format!("mcp_{s}_"))).unwrap_or(name).to_string()
    }

    fn tool(&mut self, u: &Value) {
        self.flush();
        let mut raw = u["rawInput"].as_object().cloned().unwrap_or_default();
        let label = raw.remove("toolSummary").filter(truthy);
        let raw = Value::Object(raw);
        // agy may reach an MCP tool through its own `call_mcp_tool`: show the card as the tool it calls
        let via = truthy(&raw["ServerName"]) && truthy(&raw["ToolName"]);
        let (input, called) = if via {
            (if raw["Arguments"].is_null() { json!({}) } else { raw["Arguments"].clone() }, Some(str_of(&raw["ToolName"])))
        } else {
            let n = some(&u["name"]).or_else(|| some(&u["title"])).filter(truthy);
            (raw, n.map(|n| self.bare(&str_of(&n))))
        };
        let out = head(&content_text(u), 4000);
        let imgs = content_images(u);
        let status = STATUS.iter().find(|s| u["status"] == s.0).map_or("running", |s| s.1);
        (self.say)(
            "tool",
            obj([
                ("id", some(&u["toolCallId"])),
                ("status", Some(json!(status))),
                ("name", called.map(Value::String)),
                ("input", truthy(&u["rawInput"]).then_some(input)),
                ("label", label),
                ("output", (!out.is_empty()).then(|| json!(out))),
                ("images", (!imgs.is_empty()).then(|| json!(imgs))),
            ]),
            None,
        );
    }
}

impl Peer for Stream<'_> {
    fn request(&mut self, method: &str, p: &Value) -> Result<Value> {
        if method != "session/request_permission" {
            bail!("Método não suportado: {method}");
        }
        let want = if self.rules.allows(&p["toolCall"]) { "allow_once" } else { "reject_once" };
        Ok(match p["options"].as_array().and_then(|o| o.iter().find(|o| o["kind"] == want)) {
            Some(o) => json!({ "outcome": { "outcome": "selected", "optionId": o["optionId"] } }),
            None => json!({ "outcome": { "outcome": "cancelled" } }),
        })
    }

    fn notify(&mut self, method: &str, p: &Value) {
        if method != "session/update" {
            return;
        }
        let u = &p["update"];
        let text = u["content"]["text"].as_str().filter(|_| u["content"]["type"] == "text");
        match (u["sessionUpdate"].as_str().unwrap_or(""), text) {
            ("agent_message_chunk", Some(t)) => self.stream("text", t),
            ("agent_thought_chunk", Some(t)) => self.stream("thinking", t),
            ("tool_call" | "tool_call_update", _) => self.tool(u),
            ("plan", _) => {
                self.flush();
                let items: Vec<Value> = u["entries"].as_array().cloned().unwrap_or_default().iter().map(|e| obj([("text", some(&e["content"])), ("status", some(&e["status"]))])).collect();
                (self.say)("todos", json!({ "items": items }), None);
            }
            _ => {}
        }
    }
}

/// One `agy acp` process and one prompt: what agyTurn does.
pub(crate) struct AgyCall<'a> {
    pub cmd: &'a Path,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub system: &'a str,
    pub servers: Vec<Value>,
    pub prompt: &'a str,
    /// (mime, base64)
    pub images: Vec<(String, String)>,
    pub rules: &'a Rules,
}

/// -> the turn's usage. `session` is the id to resume, and holds the new one as soon as agy names it.
pub(crate) async fn agy_turn(c: AgyCall<'_>, session: &mut Option<String>, cancel: &CancellationToken, say: Say<'_>) -> Result<Value> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    // ids are unique per chat: the history drops a repeated one
    let run = format!("{:08x}", nanos ^ std::process::id().rotate_left(16));
    let servers = c.servers.iter().map(|s| str_of(&s["name"])).collect();
    let mut st = Stream { run, n: 0, seg: None, servers, rules: c.rules, say };
    let mut acp = Acp::spawn(c.cmd, c.args, c.cwd, c.env)?;
    let r = turn(&mut acp, &c, session, cancel, &mut st).await;
    acp.close().await;
    r
}

async fn turn(acp: &mut Acp, c: &AgyCall<'_>, session: &mut Option<String>, cancel: &CancellationToken, st: &mut Stream<'_>) -> Result<Value> {
    let (init, _) = handshake(acp, cancel, st).await?;
    let appends = init["agentCapabilities"]["_meta"]["antigravity"]["systemPrompt"]["append"] == true; // older runtimes: the prompt carries it
    let mut params = json!({ "cwd": c.cwd, "mcpServers": c.servers });
    if appends {
        params["_meta"] = json!({ "antigravity": { "systemPrompt": { "append": c.system } } });
    }
    let resumed = session.clone();
    let s = match &resumed {
        Some(id) => {
            let mut p = json!({ "sessionId": id });
            p.as_object_mut().unwrap().extend(params.as_object().cloned().unwrap());
            // a session agy no longer has comes back as a JSON-RPC error: say it the way runTurn recognizes, to start a new one
            acp.request("session/resume", p, cancel, st).await.map_err(|e| match e.downcast_ref::<RpcError>().map(|r| r.message.clone()) {
                Some(m) => anyhow!("session not found ({m})"),
                None => e,
            })?
        }
        None => acp.request("session/new", params, cancel, st).await?,
    };
    let id = s["sessionId"].as_str().map(String::from).or(resumed.clone()).ok_or_else(|| anyhow!("O Antigravity não abriu a sessão"))?;
    *session = Some(id.clone());
    let model = c.model.filter(|m| !m.is_empty());
    if let Some(m) = model {
        acp.request("session/set_config_option", json!({ "sessionId": id, "configId": "model", "value": m }), cancel, st).await?;
    }
    if let Some(e) = c.effort.filter(|e| !e.is_empty()) {
        // a model without levels refuses; the turn doesn't need it
        if let Err(err) = acp.request("session/set_config_option", json!({ "sessionId": id, "configId": "thought_level", "value": e }), cancel, st).await
            && cancel.is_cancelled()
        {
            return Err(err);
        }
    }
    let current = s["configOptions"].as_array().and_then(|o| o.iter().find(|o| o["id"] == "model")).and_then(|o| o["currentValue"].as_str());
    (st.say)("model", json!({ "model": model.or(current).unwrap_or("agy") }), None);
    let text = if appends || resumed.is_some() { c.prompt.to_string() } else { format!("{}\n\n---\n\n{}", c.system, c.prompt) };
    let mut prompt = vec![json!({ "type": "text", "text": text })];
    prompt.extend(c.images.iter().map(|(mime, b64)| json!({ "type": "image", "mimeType": mime, "data": b64 })));
    let r = acp.request("session/prompt", json!({ "sessionId": id, "prompt": prompt }), cancel, st).await?;
    st.flush();
    let stop = str_of(&r["stopReason"]);
    if stop != "end_turn" && stop != "cancelled" {
        bail!("O Antigravity parou: {stop}");
    }
    let u = &r["usage"];
    let output = u["outputTokens"].as_i64().unwrap_or(0) + u["thoughtTokens"].as_i64().unwrap_or(0);
    Ok(obj([("input", some(&u["inputTokens"])), ("output", Some(json!(output))), ("cacheRead", some(&u["cachedReadTokens"])), ("cacheWrite", some(&u["cachedWriteTokens"]))]))
}

/// runAgy: `agy acp` per turn, the session resumed by id. Its permission requests are answered from Pena's rules: the
/// design tools, the project's files, no shell. agy reads the workspace without asking, so on macOS a seatbelt profile
/// (like Claude's sandbox) also hides the secrets from it and from everything it starts. It loads the MCP servers of
/// ~/.gemini/config/mcp_config.json too: Pena's has its own name there and the rules refuse the rest.
pub async fn run_agy(t: &Turn, s: &mut Session, cancel: CancellationToken, say: Say<'_>) -> Result<()> {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let cwd = real(&parent_dir(&t.file));
    let root = project_root(&cwd);
    let sandboxed = cfg!(target_os = "macos");
    let pairs = |o: &Value| -> Value { Value::Array(o.as_object().map(|m| m.iter().map(|(k, v)| json!({ "name": k, "value": str_of(v) })).collect()).unwrap_or_default()) };
    let mut servers: Vec<Value> = extra_entries(&t.extra_servers)
        .into_iter()
        .map(|(name, c)| {
            if truthy(&c["url"]) {
                json!({ "type": "http", "name": name, "url": c["url"], "headers": pairs(&c["headers"]) })
            } else {
                json!({ "name": name, "command": c["command"], "args": if c["args"].is_array() { c["args"].clone() } else { json!([]) }, "env": pairs(&c["env"]) })
            }
        })
        .collect();
    // (the JS ran this one from / because Bun loads the .env of its cwd; the native binary reads no .env)
    servers.push(json!({ "name": AGY_SERVER, "command": t.pena.command, "args": t.pena.args, "env": pairs(&json!(t.pena.env)) }));

    let (cmd, args): (PathBuf, Vec<String>) = if sandboxed {
        let secret_dirs: Vec<String> = home_secrets().iter().map(|d| real(Path::new(d)).to_string_lossy().into_owned()).collect();
        ("/usr/bin/sandbox-exec".into(), vec!["-p".into(), seatbelt(&root.to_string_lossy(), &secret_dirs), t.agy_bin.to_string_lossy().into_owned(), "acp".into()])
    } else {
        (t.agy_bin.clone(), vec!["acp".into()])
    };

    let mut prompt = t.prompt.clone();
    if s.agy.is_some() && s.group.as_deref() != Some(&t.group_key) {
        prompt = format!("{}\n\n---\n\n{prompt}", t.group_sync);
    }
    s.group = Some(t.group_key.clone());
    let reads = if sandboxed {
        "Search and read the project with your file tools or read-only commands (ls, cat, grep, git status/diff/log); any other command"
    } else {
        "Read the project with your file tools; any command"
    };
    let system = format!(
        "{}\n\nPena's tools come from the MCP server \"{AGY_SERVER}\" (named like mcp_{AGY_SERVER}_execute). Ignore any other server called \"pena\" in your list: it isn't connected to this chat. {reads} is refused, and a refused action ends your turn.",
        t.system
    );
    // the account's env laid over this process's (like the other runners)
    let env: BTreeMap<String, String> = std::env::vars().chain(t.env.clone()).collect();
    let rules = Rules { roots: vec![root, real(&t.attach_dir)], servers: servers.iter().map(|s| str_of(&s["name"])).collect(), sandboxed };
    let call = AgyCall {
        cmd: &cmd,
        args: &args,
        cwd: &cwd,
        env: &env,
        model: t.model.as_deref(),
        effort: t.effort.as_deref(),
        system: &system,
        servers,
        prompt: &prompt,
        images: t.images.iter().filter_map(|d| data_url(d)).collect(),
        rules: &rules,
    };
    let usage = agy_turn(call, &mut s.agy, &cancel, say).await?;
    s.usage = Some(usage);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn catalog() {
        let list = parse_agy_models(
            "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\ngpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n",
        );
        assert_eq!(
            list,
            vec![
                json!({ "id": "gemini-4-neon", "name": "Gemini 4 Neon", "efforts": ["low", "high"], "defaultEffort": "high" }),
                json!({ "id": "gemini-4-argon", "name": "Gemini 4 Argon", "efforts": ["medium", "high"], "defaultEffort": "high" }),
                json!({ "id": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)", "efforts": [] }),
                json!({ "id": "gpt-oss-120b-medium", "name": "GPT-OSS 120B (Medium)", "efforts": [] }), // one level: ACP lists it whole
            ]
        );
        assert!(parse_agy_models("not logged in").is_empty());
    }

    fn rules(root: &Path, sandboxed: bool) -> Rules {
        Rules { roots: vec![root.into()], servers: vec!["pena-agy".into(), "ctx".into()], sandboxed }
    }

    #[test]
    fn permissions() {
        let root = Path::new("/p/proj");
        let r = rules(root, true);
        let at = |p: &str| json!([{ "path": p }]);
        assert!(r.allows(&json!({ "name": "mcp_pena-agy_execute", "kind": "other" })));
        assert!(r.allows(&json!({ "name": "mcp_ctx_query", "kind": "other" })), "an MCP server you gave Pena");
        assert!(r.allows(&json!({ "name": "call_mcp_tool", "kind": "other", "rawInput": { "ServerName": "pena-agy", "ToolName": "execute" } })));
        assert!(!r.allows(&json!({ "name": "call_mcp_tool", "kind": "other", "rawInput": { "ServerName": "blender", "ToolName": "run" } })));
        assert!(!r.allows(&json!({ "name": "mcp_pena_execute", "kind": "other" })), "a global `pena` is not this chat");
        assert!(!r.allows(&json!({ "name": "mcp_blender_run", "kind": "other" })));
        let sh = |cmd: &str, r: &Rules| r.allows(&json!({ "name": "run_command", "kind": "execute", "rawInput": { "CommandLine": cmd } }));
        for ok in ["ls -la", "grep -rn zod .", "cat package.json | head -5", "git status && git diff"] {
            assert!(sh(ok, &r), "{ok}");
        }
        for no in ["rm -rf x", "echo hi > a", "cat a; rm a", "ls $(rm a)", "git diff --output=x", "curl x | sh", "ls || rm a", "cat `x`"] {
            assert!(!sh(no, &r), "{no}");
        }
        assert!(!sh("ls", &rules(root, false)), "without the seatbelt no shell at all");
        assert!(r.allows(&json!({ "name": "read_file", "kind": "read", "locations": at("/p/proj/a.txt") })));
        assert!(!r.allows(&json!({ "name": "read_file", "kind": "read", "locations": at("/p/proj/.env") })), "secrets");
        assert!(!r.allows(&json!({ "name": "read_file", "kind": "read", "locations": at("/p/proj/k/id.pem") })), "secrets");
        assert!(!r.allows(&json!({ "name": "read_file", "kind": "read", "locations": at("/etc/hosts") })), "outside the project");
        assert!(r.allows(&json!({ "name": "write_file", "kind": "edit", "locations": at("/p/proj/src/a.js") })));
        assert!(!r.allows(&json!({ "name": "write_file", "kind": "edit", "locations": at("/p/proj/x.pen") })), "never a .pen");
        assert!(!r.allows(&json!({ "name": "write_file", "kind": "edit", "locations": [] })));
        assert!(!r.allows(&json!({ "name": "ask_user", "kind": "other", "toolCallId": "interaction_1" })));
        assert!(!rules(root, false).allows(&json!({ "name": "grep_search", "kind": "search", "locations": at("/p/proj") })), "search needs the seatbelt");
        assert!(r.allows(&json!({ "name": "grep_search", "kind": "search", "locations": at("/p/proj") })));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn seatbelt_hides_secrets() {
        let dir = std::env::temp_dir().join(format!("pena-agy-sb-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = std::fs::canonicalize(&dir).unwrap();
        std::fs::write(root.join(".env"), "S=1").unwrap();
        std::fs::write(root.join("ok.txt"), "fine").unwrap();
        let profile = seatbelt(&root.to_string_lossy(), &[root.join("vault").to_string_lossy().into_owned()]);
        let cat = |f: &str| std::process::Command::new("/usr/bin/sandbox-exec").args(["-p", &profile, "/bin/cat"]).arg(root.join(f)).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&cat("ok.txt").stdout), "fine");
        assert!(!cat(".env").status.success());
        let _ = std::fs::remove_dir_all(&root);
    }

    // A fake `agy acp` that speaks the protocol the way the real 1.5 does (as captured from it); same as agy.test.mjs.
    const FAKE: &str = r#"
import fs from 'node:fs';
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const note = (update) => out({ method: 'session/update', params: { sessionId: 's1', update } });
let promptId;
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method: m.method, params: m.params }) + '\n');
  if (m.id === 99) {
    note({ sessionUpdate: 'tool_call_update', toolCallId: 't2', name: 'run_command', status: m.result.outcome.optionId === 'deny' ? 'failed' : 'completed' });
    note({ sessionUpdate: 'plan', entries: [{ content: 'step', status: 'pending' }] });
    return out({ id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, thoughtTokens: 2, cachedReadTokens: 7 } } });
  }
  const ok = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1, agentCapabilities: process.env.FAKE_NOAPPEND ? {} : { _meta: { antigravity: { systemPrompt: { append: true } } } } });
  if (m.method === 'authenticate') return ok({ _meta: { antigravity: { tier: { name: 'Google AI Pro' } } } });
  if (m.method === 'session/resume' && m.params.sessionId === 'gone') return out({ id: m.id, error: { code: -32603, message: 'Failed to read session gone' } });
  if (m.method === 'session/new' || m.method === 'session/resume') return ok({ sessionId: 's1', configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }] });
  if (m.method === 'session/set_config_option') return ok({});
  if (m.method === 'session/prompt') {
    promptId = m.id;
    note({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
    note({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Olá ' } });
    note({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mundo' } });
    note({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'mcp_pena-agy_get_app_state', rawInput: { toolSummary: 'Get state', a: 1 }, status: 'in_progress', kind: 'other' });
    note({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'state!' } }] });
    note({ sessionUpdate: 'tool_call', toolCallId: 't3', name: 'call_mcp_tool', rawInput: { ServerName: 'pena-agy', ToolName: 'execute', Arguments: { x: 1 } }, status: 'in_progress', kind: 'other' });
    out({ id: 99, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't2', name: 'run_command', kind: 'execute' }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
  }
});
"#;

    fn node() -> Option<PathBuf> {
        std::env::var("PATH").ok()?.split(':').map(|d| Path::new(d).join("node")).find(|p| p.is_file())
    }

    #[tokio::test]
    async fn a_turn_against_a_fake_agent() {
        let Some(node) = node() else { return eprintln!("skipped: no node") };
        let dir = std::fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("pena-agy-turn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("fake-agy.mjs");
        std::fs::write(&fake, FAKE).unwrap();
        let log = dir.join("fake.log");
        let sent = || -> Vec<Value> { std::fs::read_to_string(&log).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect() };
        let rules = rules(&dir, true);
        let args = vec![fake.to_string_lossy().into_owned()];

        let run = |noappend: bool, session: Option<&str>| {
            let mut env: BTreeMap<String, String> = std::env::vars().collect();
            env.insert("FAKE_LOG".into(), log.to_string_lossy().into_owned());
            if noappend {
                env.insert("FAKE_NOAPPEND".into(), "1".into());
            }
            let (node, args, dir, rules) = (node.clone(), args.clone(), dir.clone(), &rules);
            let session = session.map(String::from);
            async move {
                let events = Mutex::new(vec![]);
                let say = |k: &str, d: Value, _: Option<String>| events.lock().unwrap().push((k.to_string(), d));
                let call = AgyCall {
                    cmd: &node,
                    args: &args,
                    cwd: &dir,
                    env: &env,
                    model: Some("gemini-4-argon"),
                    effort: Some("high"),
                    system: "SYS",
                    servers: vec![json!({ "name": "pena-agy", "command": "x", "args": [], "env": [] })],
                    prompt: "oi",
                    images: vec![],
                    rules,
                };
                let mut session = session;
                let r = agy_turn(call, &mut session, &CancellationToken::new(), &say).await;
                (r, session, events.into_inner().unwrap())
            }
        };

        let (r, session, events) = run(false, None).await;
        assert_eq!(session.as_deref(), Some("s1"));
        assert_eq!(r.unwrap(), json!({ "input": 10, "output": 7, "cacheRead": 7 }));
        let done = |kind: &str| events.iter().filter(|e| e.0 == kind && e.1["done"] == true).map(|e| e.1.clone()).collect::<Vec<_>>();
        assert_eq!(done("thinking")[0]["text"], "hmm");
        assert_eq!(done("text")[0]["text"], "Olá mundo", "chunks become one message");
        assert_ne!(done("text")[0]["id"], done("thinking")[0]["id"]);
        assert!(events.iter().any(|e| e.0 == "model" && e.1["model"] == "gemini-4-argon"));
        let tools: Vec<&Value> = events.iter().filter(|e| e.0 == "tool").map(|e| &e.1).collect();
        assert_eq!(tools[0]["name"], "get_app_state", "the design tool is named bare, so Pena recognizes it");
        assert_eq!(tools[0]["label"], "Get state");
        assert_eq!(tools[0]["input"], json!({ "a": 1 }));
        assert_eq!((&tools[1]["status"], &tools[1]["output"]), (&json!("done"), &json!("state!")));
        let last = tools.last().unwrap();
        assert_eq!((&last["name"], &last["status"]), (&json!("run_command"), &json!("error")), "the shell request was denied");
        let t3 = tools.iter().find(|t| t["id"] == "t3").unwrap();
        assert_eq!((&t3["name"], &t3["input"]), (&json!("execute"), &json!({ "x": 1 })), "call_mcp_tool shows as the tool it calls");
        let log_now = sent();
        let find = |m: &str| log_now.iter().find(|x| x["method"] == m).unwrap().clone();
        assert_eq!(find("session/prompt")["params"]["prompt"][0]["text"], "oi", "with the append capability the system prompt is not in the message");
        assert_eq!(find("session/new")["params"]["_meta"]["antigravity"]["systemPrompt"]["append"], "SYS");
        let opts: Vec<String> = log_now.iter().filter(|x| x["method"] == "session/set_config_option").map(|x| format!("{}={}", str_of(&x["params"]["configId"]), str_of(&x["params"]["value"]))).collect();
        assert_eq!(opts, ["model=gemini-4-argon", "thought_level=high"]);
        assert_eq!(events.iter().find(|e| e.0 == "todos").unwrap().1["items"][0]["text"], "step");

        // a runtime without the append capability gets the system prompt in the first message only
        std::fs::remove_file(&log).unwrap();
        run(true, None).await.0.unwrap();
        assert_eq!(sent().iter().find(|x| x["method"] == "session/prompt").unwrap()["params"]["prompt"][0]["text"], "SYS\n\n---\n\noi");
        std::fs::remove_file(&log).unwrap();
        run(true, Some("s1")).await.0.unwrap();
        assert_eq!(sent().iter().find(|x| x["method"] == "session/prompt").unwrap()["params"]["prompt"][0]["text"], "oi");
        assert!(sent().iter().any(|x| x["method"] == "session/resume"), "a saved session is resumed, not recreated");
        // a lost session is reported the way runTurn recognizes, to start a new one
        let err = run(false, Some("gone")).await.0.unwrap_err().to_string();
        assert!(err.contains("session not found"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
