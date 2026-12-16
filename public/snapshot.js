// The page behind a share link: each shared screen as an image, where it sits on the canvas, with pan and zoom, dressed
// like the editor (docs/v2/layout.pen tokens). Self-contained (images and font inline); the .pen itself never leaves.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Runs in the shared page (serialized with toString), so it can't use anything from this module.
function viewer(W, H) {
  const BAR = 48, world = document.getElementById('w'), level = document.getElementById('level');
  let x = 0, y = 0, z = 1;
  const draw = () => { world.style.transform = `translate(${x}px,${y}px) scale(${z})`; world.style.setProperty('--z', z); level.textContent = `${Math.round(z * 100)}%`; };
  const fit = () => { z = Math.min(1, (innerWidth - 96) / W, (innerHeight - BAR - 128) / H); x = (innerWidth - W * z) / 2; y = BAR + (innerHeight - BAR - H * z) / 2; draw(); };
  const zoom = (f, cx = innerWidth / 2, cy = innerHeight / 2) => {
    const next = Math.min(8, Math.max(0.02, z * f)), k = next / z;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = next; draw();
  };
  const pan = (dx, dy) => { x += dx; y += dy; draw(); };
  addEventListener('wheel', (e) => { e.preventDefault(); if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); else pan(-e.deltaX, -e.deltaY); }, { passive: false });
  const pts = new Map(); // one pointer drags, two pinch
  const mid = () => { const [a, b = a] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  addEventListener('pointerdown', (e) => { if (!e.target.closest('nav, header')) pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const before = mid();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = mid();
    pan(now.x - before.x, now.y - before.y);
    if (before.d && now.d) zoom(now.d / before.d, now.x, now.y);
  });
  for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, (e) => pts.delete(e.pointerId));
  addEventListener('keydown', (e) => {
    const move = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    if (move) pan(...move); else if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(0.8); else if (e.key === '0') fit();
  });
  for (const [id, run] of [['in', () => zoom(1.25)], ['out', () => zoom(0.8)], ['fit', fit]]) document.getElementById(id).onclick = run;
  addEventListener('resize', fit);
  fit();
}

// items: [{ x, y, w, h, src, name }] in canvas units; font: a data: url of Instrument Sans
export function snapshotHtml(title, items, { font } = {}) {
  const left = Math.min(...items.map((i) => i.x)), top = Math.min(...items.map((i) => i.y));
  const W = Math.max(...items.map((i) => i.x + i.w)) - left, H = Math.max(...items.map((i) => i.y + i.h)) - top;
  const screens = items.map((i) => `<figure style="left:${i.x - left}px;top:${i.y - top}px;width:${i.w}px;height:${i.h}px"><figcaption>${esc(i.name)}</figcaption><img src="${esc(i.src)}" alt="${esc(i.name)}" draggable="false"></figure>`).join('\n');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
${font ? `@font-face{font-family:'Instrument Sans';src:url(${font}) format('woff2');font-weight:400 700}` : ''}
:root{--background:#0C0D10;--card:#18191E;--foreground:#F5F6F8;--muted:#A5ABBB;--border:#30323A;--hover:#30323A;--primary:#8EAFFF;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--background:#ECEEF2;--card:#FFFFFF;--foreground:#16181F;--muted:#555F72;--border:#DCE0E8;--hover:#E3E7EF;--primary:#2754CC;color-scheme:light}}
html,body{margin:0;height:100%;overflow:hidden;background:var(--background);color:var(--foreground);touch-action:none;cursor:grab;font:13px 'Instrument Sans',system-ui,sans-serif}
#w{position:absolute;top:0;left:0;transform-origin:0 0}
figure{position:absolute;margin:0}
img{display:block;width:100%;height:100%;user-select:none}
figcaption{position:absolute;bottom:100%;left:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(12px / var(--z,1));line-height:2;color:var(--muted)}
header{position:fixed;inset:0 0 auto;height:48px;display:flex;align-items:center;gap:12px;padding:0 16px;box-sizing:border-box;background:var(--card);border-bottom:1px solid var(--border);cursor:default}
header b{font-size:15px;color:var(--primary)}
header span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
header small{margin-left:auto;white-space:nowrap;font-size:12px;color:var(--muted)}
header i{width:1px;height:20px;background:var(--border)}
nav{position:fixed;right:16px;bottom:16px;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:12px;cursor:default}
nav button{min-width:32px;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-weight:500;cursor:pointer}
nav button:hover{background:var(--hover)}
nav output{min-width:46px;text-align:center;font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<div id="w">
${screens}
</div>
<header><b>Pena</b><i></i><span>${esc(title)}</span><small>Somente leitura</small></header>
<nav><button id="out" aria-label="Diminuir zoom">−</button><output id="level"></output><button id="in" aria-label="Aumentar zoom">+</button><button id="fit">Ajustar</button></nav>
<script>(${viewer})(${W},${H})</script>
</body>
</html>
`;
}
