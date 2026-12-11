import type { CookieOptions } from 'express';

export const AUTH_COOKIE = 'bg_session';

/** Parses "7d" / "12h" / "30m" into milliseconds for the cookie's maxAge. */
export function durationMs(value: string): number {
  const m = /^(\d+)\s*([dhm])$/.exec(value.trim());
  if (!m) return 7 * 24 * 3600 * 1000;
  const n = Number(m[1]);
  return n * { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2] as 'd' | 'h' | 'm'];
}

export function cookieOptions(expiresIn: string): CookieOptions {
  return {
    httpOnly: true, // not readable by page scripts
    sameSite: 'lax', // not sent on cross-site POSTs (CSRF)
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: durationMs(expiresIn),
  };
}
