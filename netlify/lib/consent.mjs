import { createHash } from 'node:crypto';

// SAM-89: the exact consent wording each form shows (visible text, link text kept,
// HTML removed). tests/crm-export.test.mjs fails if the HTML forms drift from this,
// so a wording change always gets a new version.
export const CONSENT_WORDING = Object.freeze({
  contact: Object.freeze({ version: 'contact-2026-12', text: 'I agree that Black Oak may use these details to respond to my enquiry, as described in the privacy policy.' }),
  booking: Object.freeze({ version: 'booking-2026-12', text: 'I agree that Black Oak may use these details to arrange the consultation, as described in the privacy policy.' }),
  audit: Object.freeze({ version: 'audit-2026-12', text: 'I agree that Black Oak may use these details to provide the audit and contact me about the result, as described in the privacy policy.' }),
});

export const consentHash = (text) => createHash('sha256').update(String(text)).digest('hex');

/** Proof of what the person agreed to. Reply permission only; never marketing. */
export function consentRecord(form, acceptedAt = new Date().toISOString()) {
  const wording = CONSENT_WORDING[form];
  if (!wording) throw new Error('Unknown consent form.');
  return { version: wording.version, textSha256: consentHash(wording.text), acceptedAt, serviceResponse: true, marketingOptIn: false };
}

export function cleanConsent(value) {
  if (!value || typeof value !== 'object') return null;
  const { version, textSha256, acceptedAt } = value;
  if (typeof version !== 'string' || !/^[a-z]+-\d{4}-\d{2}$/.test(version)) return null;
  if (typeof textSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(textSha256)) return null;
  if (typeof acceptedAt !== 'string' || !Number.isFinite(Date.parse(acceptedAt))) return null;
  return { version, textSha256, acceptedAt: new Date(acceptedAt).toISOString(), serviceResponse: true, marketingOptIn: false };
}
