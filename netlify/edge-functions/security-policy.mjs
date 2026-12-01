// SAM-64: path-scoped capability policy.
// netlify.toml sets a strict default for every page (no microphone, no
// geolocation, no loopback model origin). This edge function relaxes it only
// where a feature needs it, and replaces (never appends) the headers so each
// response carries exactly one Permissions-Policy and one CSP. If this function
// fails, Netlify bypasses it and the strict toml default applies (fail closed).

const LOOPBACK_MODEL = 'http://127.0.0.1:11434';

export const BASE_CSP = "default-src 'self'; script-src 'self' https://www.googletagmanager.com https://challenges.cloudflare.com; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://raw.githubusercontent.com/SVMKVPV/CAUTION-CO/ https://glow-with-xia.higgsfield.app/assets/ https://www.googletagmanager.com https://*.google-analytics.com; media-src 'self'; connect-src 'self' https://challenges.cloudflare.com https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com; frame-src 'self' https://*.netlify.app https://*.chatgpt.site https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; upgrade-insecure-requests";

const HOME_PATHS = new Set(['/', '/index.html']);
const PARTNER_PATHS = new Set(['/partners', '/partners.html']);

export function policyFor(pathname) {
  const path = typeof pathname === 'string' ? pathname : '';
  const home = HOME_PATHS.has(path);
  const partners = PARTNER_PATHS.has(path);
  return {
    permissions: `camera=(), microphone=${home ? '(self)' : '()'}, geolocation=${partners ? '(self)' : '()'}`,
    csp: home ? BASE_CSP.replace("connect-src 'self' ", `connect-src 'self' ${LOOPBACK_MODEL} `) : BASE_CSP
  };
}

export default async (request, context) => {
  const response = await context.next();
  const { permissions, csp } = policyFor(new URL(request.url).pathname);
  const headers = new Headers(response.headers);
  headers.set('Permissions-Policy', permissions);
  headers.set('Content-Security-Policy', csp);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

export const config = {
  path: '/*',
  excludedPath: ['/assets/*', '/*.css', '/*.png', '/*.jpg', '/*.svg', '/*.ico', '/*.webmanifest'],
  onError: 'bypass'
};
