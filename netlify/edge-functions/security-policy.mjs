// SAM-64: path-scoped capability policy.
// netlify.toml sets a strict default for every page (no microphone, no
// geolocation, no loopback model origin). This edge function relaxes it only
// where a feature needs it (mic on the home page, the loopback model only for a
// server-verified owner on the home page, geolocation on partners), and replaces (never appends) the headers so each
// response carries exactly one Permissions-Policy and one CSP. If this function
// fails, Netlify bypasses it and the strict toml default applies (fail closed).

const LOOPBACK_MODEL = 'http://127.0.0.1:11434';

export const BASE_CSP = "default-src 'self'; script-src 'self' https://www.googletagmanager.com https://challenges.cloudflare.com; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://raw.githubusercontent.com/SVMKVPV/CAUTION-CO/ https://glow-with-xia.higgsfield.app/assets/ https://www.googletagmanager.com https://*.google-analytics.com; media-src 'self'; connect-src 'self' https://challenges.cloudflare.com https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com; frame-src 'self' https://*.netlify.app https://*.chatgpt.site https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; upgrade-insecure-requests";

const HOME_PATHS = new Set(['/', '/index.html']);
const SESSION_COOKIE = '__Host-blackoak-session';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const OWNER_CHECK_MS = 1500;

function sessionToken(request) {
  const cookies = String(request.headers.get('cookie') || '').split(';').map((part) => part.trim());
  const token = cookies.find((part) => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1) || '';
  return TOKEN_PATTERN.test(token) ? token : '';
}

// The loopback model origin is granted only to a server-verified owner, using the
// same auth boundary as the HUD (voice-hud-session). Anonymous visitors never
// trigger the check. Any error, timeout or non-owner answer denies (fail closed).
export async function isVerifiedOwner(request, fetchImpl = globalThis.fetch) {
  const token = sessionToken(request);
  if (!token) return false;
  try {
    const url = new URL('/.netlify/functions/voice-hud-session', request.url);
    const response = await fetchImpl(url.toString(), {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(OWNER_CHECK_MS),
      headers: { accept: 'application/json', cookie: `${SESSION_COOKIE}=${token}` }
    });
    if (!response.ok) return false;
    const data = await response.json();
    return data?.owner === true;
  } catch { return false; }
}
const PARTNER_PATHS = new Set(['/partners', '/partners.html']);

export function policyFor(pathname, { owner = false } = {}) {
  const path = typeof pathname === 'string' ? pathname : '';
  const home = HOME_PATHS.has(path);
  const ownerHome = home && owner === true;
  const partners = PARTNER_PATHS.has(path);
  return {
    permissions: `camera=(), microphone=${home ? '(self)' : '()'}, geolocation=${partners ? '(self)' : '()'}`,
    csp: ownerHome ? BASE_CSP.replace("connect-src 'self' ", `connect-src 'self' ${LOOPBACK_MODEL} `) : BASE_CSP
  };
}

export function createHandler(fetchImpl = globalThis.fetch) {
  return async (request, context) => {
    const pathname = new URL(request.url).pathname;
    const owner = HOME_PATHS.has(pathname) ? await isVerifiedOwner(request, fetchImpl) : false;
    const response = await context.next();
    const { permissions, csp } = policyFor(pathname, { owner });
    const headers = new Headers(response.headers);
    headers.set('Permissions-Policy', permissions);
    headers.set('Content-Security-Policy', csp);
    // An owner-only policy must never be cached and replayed to anyone else.
    if (owner) headers.set('Cache-Control', 'private, no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

const defaultHandler = createHandler();
export default (request, context) => defaultHandler(request, context);


export const config = {
  path: '/*',
  excludedPath: ['/assets/*', '/*.css', '/*.png', '/*.jpg', '/*.svg', '/*.ico', '/*.webmanifest'],
  onError: 'bypass'
};
