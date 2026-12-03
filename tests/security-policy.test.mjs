import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import handler, { BASE_CSP, config, createHandler, isVerifiedOwner, policyFor } from '../netlify/edge-functions/security-policy.mjs';

const toml = await readFile(new URL('../netlify.toml', import.meta.url), 'utf8');
const tomlValue = (name) => toml.match(new RegExp(`${name} = "([^"]+)"`))[1];

test('netlify.toml default denies microphone, geolocation and the loopback model origin on every page', () => {
  assert.equal(tomlValue('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()');
  assert.doesNotMatch(tomlValue('Content-Security-Policy'), /127\.0\.0\.1/);
});

test('edge-function base CSP is identical to the toml default (no drift)', () => {
  assert.equal(BASE_CSP, tomlValue('Content-Security-Policy'));
});

test('home page gets the microphone for everyone, but the loopback model only for a verified owner', () => {
  for (const path of ['/', '/index.html']) {
    const anon = policyFor(path);
    assert.equal(anon.permissions, 'camera=(), microphone=(self), geolocation=()');
    assert.doesNotMatch(anon.csp, /127\.0\.0\.1/, 'anonymous home visitors must not get the loopback origin');
    assert.match(policyFor(path, { owner: true }).csp, /connect-src 'self' http:\/\/127\.0\.0\.1:11434 /);
  }
  assert.doesNotMatch(policyFor('/pay.html', { owner: true }).csp, /127\.0\.0\.1/, 'owner flag never grants loopback off the home page');
  assert.doesNotMatch(policyFor('/', { owner: 'true' }).csp, /127\.0\.0\.1/, 'only a strict boolean counts');
});

const TOKEN = 'a'.repeat(43);
const ownerFetch = (body, status = 200) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
  return { fn, calls };
};
const homeRequest = (cookie) => new Request('https://blvckoak.com.au/', cookie ? { headers: { cookie } } : {});

test('anonymous visitors never trigger an owner check and never get loopback', async () => {
  const { fn, calls } = ownerFetch({ owner: true });
  assert.equal(await isVerifiedOwner(homeRequest(), fn), false);
  assert.equal(await isVerifiedOwner(homeRequest('__Host-blackoak-session=short'), fn), false);
  assert.equal(await isVerifiedOwner(homeRequest('other=' + TOKEN), fn), false);
  assert.equal(calls.length, 0);
});

test('signed-in non-owner, errors and timeouts are denied (fail closed)', async () => {
  const cookie = `x=1; __Host-blackoak-session=${TOKEN}`;
  assert.equal(await isVerifiedOwner(homeRequest(cookie), ownerFetch({ owner: false }).fn), false);
  assert.equal(await isVerifiedOwner(homeRequest(cookie), ownerFetch({ owner: 'true' }).fn), false);
  assert.equal(await isVerifiedOwner(homeRequest(cookie), ownerFetch({ error: 'x' }, 503).fn), false);
  assert.equal(await isVerifiedOwner(homeRequest(cookie), async () => { throw new Error('timeout'); }), false);
});

test('verified owner check uses only the session cookie on the same origin', async () => {
  const { fn, calls } = ownerFetch({ owner: true });
  assert.equal(await isVerifiedOwner(homeRequest(`ga=tracking; __Host-blackoak-session=${TOKEN}`), fn), true);
  assert.equal(calls[0].url, 'https://blvckoak.com.au/.netlify/functions/voice-hud-session');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.cookie, `__Host-blackoak-session=${TOKEN}`);
});

test('handler: anonymous home gets mic but no loopback; owner home gets loopback and is never cached', async () => {
  const next = async () => new Response('home', { headers: { 'Cache-Control': 'public, max-age=60' } });
  const anon = await createHandler(ownerFetch({ owner: true }).fn)(homeRequest(), { next });
  assert.doesNotMatch(anon.headers.get('Content-Security-Policy'), /127\.0\.0\.1/);
  assert.equal(anon.headers.get('Cache-Control'), 'public, max-age=60');
  const owner = await createHandler(ownerFetch({ owner: true }).fn)(homeRequest(`__Host-blackoak-session=${TOKEN}`), { next });
  assert.match(owner.headers.get('Content-Security-Policy'), /127\.0\.0\.1:11434/);
  assert.equal(owner.headers.get('Cache-Control'), 'private, no-store');
  const nonOwner = await createHandler(ownerFetch({ owner: false }).fn)(homeRequest(`__Host-blackoak-session=${TOKEN}`), { next });
  assert.doesNotMatch(nonOwner.headers.get('Content-Security-Policy'), /127\.0\.0\.1/);
});

test('owner check is skipped entirely off the home page', async () => {
  const { fn, calls } = ownerFetch({ owner: true });
  await createHandler(fn)(new Request('https://blvckoak.com.au/pay.html', { headers: { cookie: `__Host-blackoak-session=${TOKEN}` } }), { next: async () => new Response('x') });
  assert.equal(calls.length, 0);
});

test('only the partners page gets geolocation', () => {
  for (const path of ['/partners', '/partners.html']) {
    assert.equal(policyFor(path).permissions, 'camera=(), microphone=(), geolocation=(self)');
    assert.doesNotMatch(policyFor(path).csp, /127\.0\.0\.1/);
  }
});

test('payment, portal, operations, quote, API and unknown routes get the strict default', () => {
  for (const path of ['/pay.html', '/oakpay-app.html', '/progress.html', '/operations.html', '/quote.html', '/contact.html',
    '/api/contact', '/.netlify/functions/owner-operations', '/index.html/', '//', '/partners.html.evil', '', undefined]) {
    const p = policyFor(path);
    assert.equal(p.permissions, 'camera=(), microphone=(), geolocation=()', String(path));
    assert.equal(p.csp, BASE_CSP, String(path));
  }
});

test('handler replaces (never appends) the policy headers and preserves status, body and other headers', async () => {
  const upstream = new Response('ok', { status: 201, headers: {
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': BASE_CSP, 'X-Frame-Options': 'SAMEORIGIN' } });
  const res = await handler(new Request('https://blvckoak.com.au/'), { next: async () => upstream });
  assert.equal(res.status, 201);
  assert.equal(await res.text(), 'ok');
  assert.equal(res.headers.get('X-Frame-Options'), 'SAMEORIGIN');
  assert.equal(res.headers.get('Permissions-Policy'), 'camera=(), microphone=(self), geolocation=()');
  assert.equal(res.headers.get('Content-Security-Policy').split('default-src').length, 2, 'exactly one CSP');
});

test('edge function fails closed and covers function routes', () => {
  assert.equal(config.onError, 'bypass');
  assert.equal(config.path, '/*');
  assert.ok(!config.excludedPath.some((p) => p.includes('.html') || p.includes('netlify/functions') || p.startsWith('/api')));
});
