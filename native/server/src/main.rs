// Pena's native server. One binary, two modes:
//   pena [file.pen]   the server (PORT, default 4500; HOST, default 127.0.0.1)
//   pena mcp [file]   the stdio design-tool MCP server agent CLIs spawn
// As the desktop app's sidecar (PENA_SIDECAR, set by src-tauri) it takes the first free of 4517-4519 (else any port),
// prints its URL as the first line, and exits when the app closes stdin, like sidecar.mjs did.
mod app;
mod chat;
mod mcp;

// returns freed memory to the system (glibc and macOS malloc kept hundreds of MB after each big document parse)
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
// mi_option_purge_delay in mimalloc v3 (what the crate builds; the Rust bindings lack the constant). 0: freed pages go
// back right away instead of 1 s later on the thread's next allocation, which idle worker threads never make (~250 MB
// more held on a big file)
const MI_OPTION_PURGE_DELAY: libmimalloc_sys::mi_option_t = 15;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    unsafe { libmimalloc_sys::mi_option_set(MI_OPTION_PURGE_DELAY, 0) };
    let arg = std::env::args().nth(1);
    if arg.as_deref() == Some("mcp") { return mcp::stdio().await }
    let sidecar = std::env::var_os("PENA_SIDECAR").is_some();
    let ports = if sidecar { vec![4517, 4518, 4519, 0] } else { vec![std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4500)] };
    app::start(arg, &ports, sidecar).await
}
