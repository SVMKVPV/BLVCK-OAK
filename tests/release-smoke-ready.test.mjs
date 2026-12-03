import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const smoke = await readFile(new URL('../scripts/release-smoke.mjs', import.meta.url), 'utf8');

test('release smoke only probes the fallback preview host after Netlify reports the deploy ready (SAM-61)', () => {
  const fallback = smoke.split('\n').find((line) => line.includes('deploy-preview-${process.env.RELEASE_PR}--blvckoak.netlify.app'));
  assert.ok(fallback, 'fallback preview host is still supported');
  assert.match(fallback, /if \(candidates\.length && /, 'fallback must wait for a successful Netlify status');
});
