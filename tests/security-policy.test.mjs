import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import handler, { BASE_CSP, config, policyFor } from '../netlify/edge-functions/security-policy.mjs';

const toml = await readFile(new URL('../netlify.toml', import.meta.url), 'utf8');
const tomlValue = (name) => toml.match(new RegExp(`${name} = "([^"]+)"`))[1];

test('netlify.toml default denies microphone, geolocation and the loopback model origin on every page', () => {
  assert.equal(tomlValue('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()');
  assert.doesNotMatch(tomlValue('Content-Security-Policy'), /127\.0\.0\.1/);
});

test('edge-function base CSP is identical to the toml default (no drift)', () => {
  assert.equal(BASE_CSP, tomlValue('Content-Security-Policy'));
});

test('only the home page gets the microphone and the loopback model origin', () => {
  for (const path of ['/', '/index.html']) {
    const p = policyFor(path);
    assert.equal(p.permissions, 'camera=(), microphone=(self), geolocation=()');
    assert.match(p.csp, /connect-src 'self' http:\/\/127\.0\.0\.1:11434 /);
  }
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
