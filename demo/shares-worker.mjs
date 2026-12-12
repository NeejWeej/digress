// Optional Worker for the demo site's /shares route. ASSETS serves the ordinary site.
import { boundedBytes, HOSTED_LIMIT, shareId } from '../web/js/hosted-share.js';

const TTL = 30 * 86400;
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path !== '/shares' && !path.startsWith('/shares/')) return env.ASSETS.fetch(request);
    const error = (text, status) => new Response(text, { status, headers: { 'Cache-Control': 'no-store' } });
    if (!env.SHARES) return error('Hosted sharing is unavailable.', 503);
    try {
      if (request.method === 'POST' && path === '/shares') {
        if (!env.UPLOAD_SECRET || request.headers.get('Authorization') !== 'Bearer ' + env.UPLOAD_SECRET) return error('Unauthorized', 401);
        if (request.headers.get('Content-Type') !== 'application/octet-stream') return error('Expected encrypted bytes', 415);
        const bytes = await boundedBytes(request.body, HOSTED_LIMIT);
        if (bytes.length <= 28) return error('Empty snapshot', 400);
        const id = crypto.randomUUID().replaceAll('-', '');
        const now = Date.now();
        const expiration = Math.floor(now / 1000) + TTL;
        await env.SHARES.put(id, bytes, { expiration, metadata: { expires: expiration * 1000, updated: now } });
        return Response.json({ id, expires: expiration * 1000 }, { status: 201 });
      }
      const id = path.slice('/shares/'.length);
      if (request.method === 'PUT' && shareId.test(id)) {
        if (!env.UPLOAD_SECRET || request.headers.get('Authorization') !== 'Bearer ' + env.UPLOAD_SECRET) return error('Unauthorized', 401);
        if (request.headers.get('Content-Type') !== 'application/octet-stream') return error('Expected encrypted bytes', 415);
        const bytes = await boundedBytes(request.body, HOSTED_LIMIT);
        if (bytes.length <= 28) return error('Empty snapshot', 400);
        const now = Date.now();
        const expiration = Math.floor(now / 1000) + TTL;
        await env.SHARES.put(id, bytes, { expiration, metadata: { expires: expiration * 1000, updated: now } });
        return Response.json({ id, expires: expiration * 1000 }, { status: 200 });
      }
      if (request.method === 'DELETE' && shareId.test(id)) {
        if (!env.UPLOAD_SECRET || request.headers.get('Authorization') !== 'Bearer ' + env.UPLOAD_SECRET) return error('Unauthorized', 401);
        await env.SHARES.delete(id);
        return new Response(null, { status: 204 });
      }
      if (request.method !== 'GET' || !shareId.test(id)) return error('Unknown snapshot', 404);
      const { value, metadata } = await env.SHARES.getWithMetadata(id, 'arrayBuffer');
      if (!value || !metadata || metadata.expires <= Date.now()) return error('Snapshot unavailable or expired', 404);
      return new Response(value, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'X-Share-Expires': String(metadata.expires),
        ...(metadata.updated ? { 'X-Share-Updated': String(metadata.updated) } : {}) } });
    } catch (e) { return e instanceof RangeError ? error('Snapshot too large', 413) : error('Storage unavailable', 503); }
  },
};
