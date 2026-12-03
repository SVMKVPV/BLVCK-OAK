import { createCipheriv, createDecipheriv, pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

// SAM-89: owner-only, passphrase-encrypted export of website enquiries for the
// desktop CRM. The passphrase is never stored or logged. Only enquiries with
// recorded consent are included; the reply permission never becomes marketing.
const derive = promisify(pbkdf2);
export const EXPORT_FORMAT = 'blvckoak-crm-export';
export const ITERATIONS = 600_000;
const FORM_PAGES = Object.freeze({ contact: 'contact.html', booking: 'book.html', audit: 'audit.html' });

export function validatePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 200) {
    throw new Error('Use a passphrase of at least 12 characters.');
  }
  return passphrase;
}

export function toCrmEnquiry(lead, origin = 'https://blvckoak.com.au') {
  if (!lead?.consent || !FORM_PAGES[lead.type]) return null;
  const enquiry = lead.type === 'audit'
    ? [lead.message, ...(lead.auditSummary || []).map((fix) => `- ${fix}`)].filter(Boolean).join('\n')
    : lead.message;
  return {
    submissionId: `web_${lead.id}`,
    sourceFormUrl: `${origin}/${FORM_PAGES[lead.type]}`,
    receivedAt: lead.createdAt,
    name: lead.name || '',
    email: lead.email,
    phone: lead.phone || '',
    company: lead.company || '',
    service: lead.service || 'Enquiry',
    enquiry: String(enquiry || '').slice(0, 4000),
    consent: { textSha256: lead.consent.textSha256, version: lead.consent.version, serviceResponse: true, marketingOptIn: false },
  };
}

export async function buildCrmExport(leads, passphrase, { now = () => new Date().toISOString(), iterations = ITERATIONS } = {}) {
  validatePassphrase(passphrase);
  const enquiries = [];
  let skippedNoConsent = 0;
  for (const lead of leads) {
    const enquiry = toCrmEnquiry(lead);
    if (enquiry) enquiries.push(enquiry); else skippedNoConsent += 1;
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derive(passphrase, salt, iterations, 32, 'sha256');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(EXPORT_FORMAT));
  const data = Buffer.concat([cipher.update(JSON.stringify({ exportedAt: now(), enquiries })), cipher.final()]);
  return {
    file: {
      format: EXPORT_FORMAT, version: 1, exportedAt: now(), count: enquiries.length,
      kdf: { alg: 'PBKDF2-SHA256', iterations, salt: salt.toString('base64') },
      cipher: { alg: 'AES-256-GCM', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
      data: data.toString('base64'),
    },
    counts: { included: enquiries.length, skippedNoConsent },
  };
}

/** Reference decryptor (the desktop CRM uses the same steps). */
export async function readCrmExport(file, passphrase) {
  validatePassphrase(passphrase);
  if (file?.format !== EXPORT_FORMAT || file.version !== 1 || file.kdf?.alg !== 'PBKDF2-SHA256' || file.cipher?.alg !== 'AES-256-GCM') {
    throw new Error('Not a BLVCK OAK CRM export file.');
  }
  const key = await derive(passphrase, Buffer.from(file.kdf.salt, 'base64'), file.kdf.iterations, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.cipher.iv, 'base64'));
  decipher.setAAD(Buffer.from(EXPORT_FORMAT));
  decipher.setAuthTag(Buffer.from(file.cipher.tag, 'base64'));
  try {
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8'));
  } catch {
    throw new Error('Wrong passphrase or the file was changed.');
  }
}
