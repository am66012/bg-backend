import { timingSafeEqual } from 'node:crypto';

/**
 * The visitor's real IP address, for rate limiting.
 *
 * In production requests arrive via the Cloudflare Worker (your site/api/*) and Render's load
 * balancer, so `req.ip` is a proxy address shared by every user. The Worker forwards the visitor's IP
 * in `x-bindgram-client-ip`, together with a shared secret in `x-bindgram-proxy-secret`. We trust the
 * forwarded IP only when that secret matches PROXY_SECRET — so a caller who hits the Render URL
 * directly can't spoof an IP to dodge the limits. Without the secret we fall back to `req.ip`.
 */
export function clientIp(req: { ip?: string; headers: Record<string, string | string[] | undefined> }): string {
  const secret = process.env.PROXY_SECRET;
  const given = header(req, 'x-bindgram-proxy-secret');
  const forwarded = header(req, 'x-bindgram-client-ip');
  if (secret && given && forwarded && safeEqual(given, secret)) return forwarded;
  return req.ip ?? 'unknown';
}

function header(req: { headers: Record<string, string | string[] | undefined> }, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
