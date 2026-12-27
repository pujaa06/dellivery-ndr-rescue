// PII masking. Used before anything is written to logs or sent to the LLM.

export function maskPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 4 ? `${'X'.repeat(d.length - 2)}${d.slice(-2)}` : 'XX';
}

export function maskName(name) {
  return String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0] + '***')
    .join(' ');
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// known = { name, phone, addressLine } from the shipment, if we have it.
export function maskText(text, known = {}) {
  let out = String(text ?? '');
  const secrets = [known.addressLine, known.name, ...(known.name || '').split(/\s+/), known.phone];
  for (const s of secrets) {
    if (s && String(s).length >= 3) out = out.replace(new RegExp(escapeRegex(String(s)), 'gi'), '[PII]');
  }
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[EMAIL]')
    .replace(/(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/g, '[PHONE]')
    .replace(/(?<!\d)\d{3}\s?\d{3}(?!\d)/g, '[PINCODE]')
    .replace(/(?<![\d-])\d{4,}(?!\d|-\d\d-)/g, '[NUMBER]');
}

export function log(event, details = {}) {
  const safe = maskText(JSON.stringify(details));
  console.log(`${new Date().toISOString()} ${event} ${safe}`);
}
