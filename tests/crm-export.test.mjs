import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CONSENT_WORDING, cleanConsent, consentHash, consentRecord } from '../netlify/lib/consent.mjs';
import { buildCrmExport, readCrmExport, toCrmEnquiry } from '../netlify/lib/crm-export.mjs';
import { createOperationsHandler } from '../netlify/functions/owner-operations.mjs';

const visibleConsent = async (file) => {
  const html = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
  const span = html.match(/<label class="referral-consent">.*?<span>(.*?)<\/span><\/label>/s)[1];
  return span.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
};

test('stored consent wording matches the exact text each form shows (bump the version if it changes)', async () => {
  assert.equal(await visibleConsent('contact.html'), CONSENT_WORDING.contact.text);
  assert.equal(await visibleConsent('book.html'), CONSENT_WORDING.booking.text);
  assert.equal(await visibleConsent('audit.html'), CONSENT_WORDING.audit.text);
});

test('consent records are reply-only and validated', () => {
  const record = consentRecord('contact', '2026-12-04T00:00:00.000Z');
  assert.deepEqual(record, { version: 'contact-2026-12', textSha256: consentHash(CONSENT_WORDING.contact.text), acceptedAt: '2026-12-04T00:00:00.000Z', serviceResponse: true, marketingOptIn: false });
  assert.equal(cleanConsent({ ...record, marketingOptIn: true }).marketingOptIn, false, 'marketing can never be smuggled in');
  assert.equal(cleanConsent({ ...record, textSha256: 'nope' }), null);
  assert.equal(cleanConsent(null), null);
  assert.throws(() => consentRecord('unknown'));
});

const lead = (over = {}) => ({ id: 'a'.repeat(32), type: 'contact', name: 'Alex', email: 'alex@example.test', company: '', phone: '',
  service: 'Workflow & AI Automation', message: 'Please help automate our quotes and reminders.', createdAt: '2026-12-03T00:00:00.000Z',
  auditSummary: [], consent: consentRecord('contact', '2026-12-03T00:00:00.000Z'), ...over });

test('only leads with recorded consent are exported, shaped for the desktop CRM', () => {
  const enquiry = toCrmEnquiry(lead());
  assert.equal(enquiry.submissionId, `web_${'a'.repeat(32)}`);
  assert.equal(enquiry.sourceFormUrl, 'https://blvckoak.com.au/contact.html');
  assert.deepEqual(enquiry.consent, { textSha256: consentHash(CONSENT_WORDING.contact.text), version: 'contact-2026-12', serviceResponse: true, marketingOptIn: false });
  assert.equal(toCrmEnquiry(lead({ consent: null })), null);
  assert.equal(toCrmEnquiry(lead({ type: 'manual' })), null);
  assert.match(toCrmEnquiry(lead({ type: 'audit', auditSummary: ['Fix titles'] })).enquiry, /- Fix titles/);
});

test('export is encrypted, round-trips with the passphrase and refuses a wrong one or tampering', async () => {
  const { file, counts } = await buildCrmExport([lead(), lead({ id: 'b'.repeat(32), consent: null })], 'correct horse battery', { iterations: 1000, now: () => '2026-12-04T00:00:00.000Z' });
  assert.deepEqual(counts, { included: 1, skippedNoConsent: 1 });
  const raw = JSON.stringify(file);
  assert.doesNotMatch(raw, /alex@example\.test|automate our quotes/);
  const plain = await readCrmExport(file, 'correct horse battery');
  assert.equal(plain.enquiries[0].email, 'alex@example.test');
  await assert.rejects(readCrmExport(file, 'wrong passphrase!!'), /Wrong passphrase/);
  await assert.rejects(readCrmExport({ ...file, data: file.data.slice(0, -4) + 'AAAA' }, 'correct horse battery'), /Wrong passphrase|changed/);
  await assert.rejects(buildCrmExport([lead()], 'short'), /12 characters/);
});

test('owner export action: owner only, needs a passphrase, never echoes it', async () => {
  const auth = { isOwner: true, account: { id: 'owner', name: 'Sam' }, session: { csrf: 'csrf' } };
  const make = (over = {}) => createOperationsHandler({ getPortalStore: () => ({}), getSalesStore: () => ({}), authenticate: async () => auth,
    listLeads: async () => [lead()], env: () => '', now: () => Date.parse('2026-12-04T00:00:00Z'), ...over });
  const post = (body) => new Request('https://blvckoak.com.au/api/owner-operations', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://blvckoak.com.au', 'x-csrf-token': 'csrf' }, body: JSON.stringify(body) });
  const ok = await make()(post({ action: 'export_crm', passphrase: 'a long owner passphrase' }));
  const data = await ok.json();
  assert.equal(ok.status, 200);
  assert.equal(data.counts.included, 1);
  assert.equal(data.file.format, 'blvckoak-crm-export');
  assert.doesNotMatch(JSON.stringify(data), /a long owner passphrase|alex@example\.test/);
  assert.equal((await make()(post({ action: 'export_crm', passphrase: 'short' }))).status, 400);
  const notOwner = make({ authenticate: async () => ({ ...auth, isOwner: false }), listLeads: async () => { throw new Error('must not read'); } });
  assert.equal((await notOwner(post({ action: 'export_crm', passphrase: 'a long owner passphrase' }))).status, 403);
});
