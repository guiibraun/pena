// The canvas view, modeled on pen.dev's SkiaRenderer: the visible scene (plus a 512px margin) is rendered once into
// an offscreen GPU surface; every frame just draws that texture with the camera delta. Pan costs one textured rect;
// the content re-renders after edits, when the viewport leaves the rendered area, or 200 ms after zooming stops.
// Zoom uses the existing texture; newly exposed areas use a half-resolution preview, then refine in small batches.
import { CK } from './skia.js';
import { assetsSettled } from './scene.js';

const PAD = 512; // device px of margin rendered around the viewport
const CACHE_BYTES = 48 * 1024 * 1024;
const SLEEP_MS = 10_000; // a window without focus this long drops its GPU memory

export function createView(canvasEl, scene, { background = [0.094, 0.094, 0.106, 1], overlay } = {}) {
  const ck = CK();
  let damage = null; // world rect to redraw on the next frame (edits), when the rest of the content is still valid
  let gr, surface, content, snapshot, rendered = null, dirty = true, raf = 0, zoomTimer = 0;
  let cam = { x: 0, y: 0, z: 1 };
  let zooming = false, refining = false;
  const dpr = () => devicePixelRatio || 1;

  function resize() {
    const r = canvasEl.getBoundingClientRect(), d = document.hidden ? 0 : dpr(); // hidden: a 1×1 canvas frees its buffers
    canvasEl.width = Math.max(1, Math.round(r.width * d));
    canvasEl.height = Math.max(1, Math.round(r.height * d));
    snapshot?.delete(); snapshot = null;
    content?.delete(); content = null;
    surface?.delete();
    if (!gr) {
      const handle = ck.GetWebGLContext(canvasEl, { antialias: 0, alpha: 1, preserveDrawingBuffer: 0 });
      gr = ck.MakeWebGLContext(handle);
      gr.setResourceCacheLimitBytes(CACHE_BYTES); // Skia's default lets glyph atlases/textures grow to 256 MB+
    }
    surface = ck.MakeOnScreenGLSurface(gr, canvasEl.width, canvasEl.height, ck.ColorSpace.SRGB);
    dirty = true;
    frame();
  }

  // Render the scene into the content surface for the current camera.
  function renderContent() {
    const scale = zooming || refining ? 0.5 : 1;
    const W = Math.ceil((canvasEl.width + 2 * PAD) * scale), H = Math.ceil((canvasEl.height + 2 * PAD) * scale);
    if (!content || content.width() !== W || content.height() !== H) {
      content?.delete();
      content = surface.makeSurface({ width: W, height: H, alphaType: ck.AlphaType.Premul, colorType: ck.ColorType.RGBA_8888, colorSpace: ck.ColorSpace.SRGB });
    }
    const c = content.getCanvas();
    const d = dpr();
    // partial: same camera as the last render, only a damaged area changed
    const partial = damage && !dirty && !refining && rendered && rendered.scale === scale && rendered.x === cam.x && rendered.y === cam.y && rendered.z === cam.z;
    if (!partial) c.clear(ck.TRANSPARENT);
    c.save();
    c.translate(PAD * scale, PAD * scale);
    c.scale(d * scale, d * scale);
    c.translate(cam.x, cam.y);
    c.scale(cam.z, cam.z);
    // world-space cull rect of the content surface
    let cull = [(-PAD / d - cam.x) / cam.z, (-PAD / d - cam.y) / cam.z, ((canvasEl.width + PAD) / d - cam.x) / cam.z, ((canvasEl.height + PAD) / d - cam.y) / cam.z];
    if (partial) {
      const m = 2 / (cam.z * d); // 2 device px of slack for anti-aliased edges
      cull = [damage[0] - m, damage[1] - m, damage[2] + m, damage[3] + m];
      c.clipRect(ck.LTRBRect(...cull), ck.ClipOp.Intersect, false);
      c.clear(ck.TRANSPARENT);
    }
    damage = null;
    snapshot?.delete(); // before drawing: a live snapshot makes Skia copy the whole content texture on write
    snapshot = null;
    const t = performance.now();
    const pending = scene.draw(c, cull, cam.z * d, { partial, interactive: zooming, budgetMs: refining ? 6 : Infinity });
    c.restore();
    snapshot = content.makeImageSnapshot();
    rendered = { ...cam, scale };
    dirty = false;
    refining = !!pending;
    view.lastRenderMs = performance.now() - t;
    if (!document.hasFocus()) idle(); // an agent edited a background window: sleep again afterwards
  }

  // Background window (one per open file): drop the offscreen content and purge Skia's cache — over 100 MB of GPU
  // memory each. The last frame stays on screen; the next draw (an edit, focus) renders the content again.
  let sleepTimer = 0;
  function sleep() {
    snapshot?.delete(); snapshot = null;
    content?.delete(); content = null;
    rendered = null;
    gr?.setResourceCacheLimitBytes(0); // there is no freeGpuResources() in CanvasKit: a zero limit purges the cache
    gr?.setResourceCacheLimitBytes(CACHE_BYTES);
  }
  const idle = () => { clearTimeout(sleepTimer); sleepTimer = setTimeout(sleep, SLEEP_MS); };
  addEventListener('blur', idle);
  addEventListener('focus', () => { clearTimeout(sleepTimer); frame(); });
  // Minimized, covered or on another Space: nothing to show, so the screen-sized buffers go too.
  document.addEventListener('visibilitychange', () => { if (document.hidden) sleep(); resize(); });

  function needsRender() {
    if (dirty || !rendered || damage || refining || (!zooming && rendered.scale !== 1)) return true;
    const k = cam.z / rendered.z;
    if (!zooming && (k > 3 || k < 1 / 3)) return true;
    // does the viewport still fit inside the rendered area?
    const d = dpr();
    const dx = (cam.x - rendered.x * k) * d, dy = (cam.y - rendered.y * k) * d; // offset of rendered origin (scaled)
    const left = dx - PAD * k, top = dy - PAD * k;
    const right = left + (canvasEl.width + 2 * PAD) * k, bottom = top + (canvasEl.height + 2 * PAD) * k;
    return left > 0 || top > 0 || right < canvasEl.width || bottom < canvasEl.height;
  }

  function draw() {
    raf = 0;
    if (!surface || document.hidden) return; // hidden window: renders when it shows again (resize)
    if (needsRender()) renderContent();
    const c = surface.getCanvas();
    c.clear(Float32Array.from(background));
    const k = cam.z / rendered.z, d = dpr();
    c.save();
    // Preview pixels are scaled back to device pixels before applying the camera delta.
    c.translate((cam.x - k * rendered.x) * d - k * PAD, (cam.y - k * rendered.y) * d - k * PAD);
    const scale = k / rendered.scale;
    c.scale(scale, scale);
    if (scale === 1) c.drawImage(snapshot, 0, 0, null);
    else c.drawImageOptions(snapshot, 0, 0, ck.FilterMode.Linear, ck.MipmapMode.None, null);
    c.restore();
    const animating = overlay?.(c, cam, d); // agent cursors/flashes keep frames coming while they move
    surface.flush();
    if (animating || refining || (!zooming && rendered.scale !== 1)) frame();
    // @time shaders on screen: redraw their roots ~30×/s (only in the focused window)
    if (scene.animated.size && !animTimer && document.hasFocus())
      animTimer = setTimeout(() => { animTimer = 0; if (!zooming) for (const r of scene.animate()) view.damage(r); else frame(); }, 33);
  }
  let animTimer = 0;
  const frame = () => { if (!raf) raf = requestAnimationFrame(draw); };

  const view = {
    lastRenderMs: 0,
    gpuCacheBytes: () => gr?.getResourceCacheUsageBytes() ?? 0, // for profiling (window.__pena.view())
    setCamera(next) {
      const zoomed = next.z !== cam.z;
      cam = { ...next };
      if (zoomed) {
        zooming = true;
        refining = false;
        clearTimeout(zoomTimer);
        zoomTimer = setTimeout(() => { zooming = false; refining = true; frame(); }, 200);
      }
      frame();
    },
    invalidate() { dirty = true; frame(); },
    redraw: () => frame(), // overlay only (content texture unchanged)
    // redraw only a world-space area [x0, y0, x1, y1] (falls back to a full render if the camera moved)
    damage(r) { damage = damage ? [Math.min(damage[0], r[0]), Math.min(damage[1], r[1]), Math.max(damage[2], r[2]), Math.max(damage[3], r[3])] : [...r]; frame(); },
    renderNow() { dirty = true; draw(); },
    resize,
    // render a node (or the whole scene) to PNG/JPEG/WebP bytes at a scale, on a CPU surface
    async exportImage(node, scale = 2, format = 'png', quality = 92) {
      view.drawExport(node, scale, 'none'); // first pass only requests the images/icons at this scale
      await assetsSettled();
      return view.drawExport(node, scale, format, quality);
    },
    drawExport(node, scale, format, quality) {
      const b = node.bounds(), [w, h] = [Math.max(1, Math.ceil(b.w * scale)), Math.max(1, Math.ceil(b.h * scale))];
      // GPU surface: images are textures; reading the result back works on it
      const s = surface.makeSurface({ width: w, height: h, alphaType: ck.AlphaType.Premul, colorType: ck.ColorType.RGBA_8888, colorSpace: ck.ColorSpace.SRGB });
      let img;
      try {
      const c = s.getCanvas();
      if (format !== 'png' && format !== 'webp' && format !== 'raw') c.clear(ck.WHITE); else c.clear(ck.TRANSPARENT);
      c.scale(scale, scale);
      c.translate(-b.x, -b.y);
      const pm = node.parent ? node.parent.worldMatrix() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
      c.concat(pm);
      scene.time = 0; // animated shaders export their first frame (pen.dev does the same)
      scene.drawNode(c, node, [b.x - 1e5, b.y - 1e5, b.x + 1e5, b.y + 1e5], scale, pm);
      if (format === 'none') return null;
      img = s.makeImageSnapshot();
      // raw: unencoded pixels, for callers that encode in a worker
      if (format === 'raw') return { width: w, height: h, pixels: img.readPixels(0, 0, { width: w, height: h, alphaType: ck.AlphaType.Unpremul, colorType: ck.ColorType.RGBA_8888, colorSpace: ck.ColorSpace.SRGB }).slice() }; // a copy: CanvasKit's array can be a view of the WASM heap
      return img.encodeToBytes(ck.ImageFormat[{ png: 'PNG', jpeg: 'JPEG', jpg: 'JPEG', webp: 'WEBP' }[format] ?? 'PNG'], quality);
      } finally { img?.delete(); s.delete(); }
    },
  };
  new ResizeObserver(resize).observe(canvasEl);
  resize();
  return view;
}
