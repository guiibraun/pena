// Pena share links: PUT / stores one self-contained snapshot page for a week, GET /s/<id> serves it, DELETE /s/<id>
// removes it. Only the holder of SHARE_TOKEN writes; KV deletes expired pages by itself.
const TTL = 7 * 24 * 60 * 60;
// The page is Pena's own (inline images and pan/zoom); it may load or send nothing else.
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};
const digest = async (s) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))));

export default {
  async fetch(req, env) {
    const { pathname, origin } = new URL(req.url);
    const id = pathname.match(/^\/s\/([a-f0-9]{32})$/)?.[1];
    if (req.method === 'GET') {
      const page = id && await env.SNAPSHOTS.get(id, 'stream');
      return page ? new Response(page, { headers: HEADERS }) : new Response('This link has expired or was removed.', { status: 404 });
    }
    // comparing digests keeps the timing independent of the token
    if (!env.SHARE_TOKEN || await digest(req.headers.get('authorization') ?? '') !== await digest(`Bearer ${env.SHARE_TOKEN}`)) return new Response('Unauthorized', { status: 401 });
    if (req.method === 'PUT' && pathname === '/') {
      const key = crypto.randomUUID().replaceAll('-', '');
      await env.SNAPSHOTS.put(key, req.body, { expirationTtl: TTL });
      return Response.json({ id: key, url: `${origin}/s/${key}`, expires: Date.now() + TTL * 1000 });
    }
    if (req.method === 'DELETE' && id) {
      await env.SNAPSHOTS.delete(id);
      return Response.json({ ok: true });
    }
    return new Response('Not found', { status: 404 });
  },
};
