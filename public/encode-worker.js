// WebP encoding for share snapshots, off the UI thread: it is ~99% of the cost of a snapshot and freezes the editor there.
importScripts('/vendor/canvaskit.js?full');
// The page downloads the .wasm once and passes its blob: url (several workers fetching 7 MB at once abort each other).
let ready;
onmessage = async ({ data: { wasm, pixels, width, height, quality } }) => {
  ready ??= CanvasKitInit({ locateFile: () => wasm });
  try {
    const ck = await ready;
    const img = ck.MakeImage({ width, height, alphaType: ck.AlphaType.Unpremul, colorType: ck.ColorType.RGBA_8888, colorSpace: ck.ColorSpace.SRGB }, pixels, width * 4);
    const bytes = img?.encodeToBytes(ck.ImageFormat.WEBP, quality);
    img?.delete();
    if (!bytes) throw new Error('WebP encoding failed');
    postMessage({ bytes }, [bytes.buffer]);
  } catch (e) { postMessage({ error: String(e?.message ?? e) }); }
};
