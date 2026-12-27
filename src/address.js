// Address parsing runs on our own server, so addresses never reach a third-party model.

export const KEYWORDS =
  /\b(flat|house|h\.?no|plot|door|road|rd|street|st|nagar|sector|colony|apartments?|apt|lane|cross|floor|block|phase|layout|extension|enclave|vihar|society|tower|gali|salai|village)\b|मकान|गली|नगर|कॉलोनी|सड़क|தெரு|நகர்|சாலை|வீடு/i;

const NEAR_PREFIX = /^(?:near(?:by)?|landmark\s*(?:is|:|-)?|opp(?:osite)?\.?|behind|next to|beside)\s+(.+)$/i;
const NEAR_SUFFIX = /^(.+?)\s*(?:ke\s+p[a]{1,2}s|ke\s+saamne|ke\s+piche|के\s*पास|के\s*सामने|அருகில்|அருகே|பக்கத்தில்)\s*(?:hai|है)?$/i;

const clean = (s) => s.replace(/^[\s,.:;|।-]+|[\s,.:;|।-]+$/g, '').trim();

export function extractPincode(text) {
  const joined = text.replace(/(?<!\d)([1-9]\d{2})\s(\d{3})(?!\d)/g, '$1$2');
  const all = [...joined.matchAll(/(?<![\d\/-])\d{4,7}(?!\d)/g)];
  if (!all.length) return null;
  const last = all[all.length - 1][0];
  // A 10-digit phone number never matches; a lone year-like number without context is unlikely in chat.
  return last;
}

export function parseLandmark(text) {
  const s = clean(text);
  const m = s.match(NEAR_PREFIX) || s.match(NEAR_SUFFIX);
  return m ? clean(m[1]) : null;
}

export function extractAddress(text) {
  const pincode = extractPincode(text);
  let body = text.replace(/(?<!\d)([1-9]\d{2})\s(\d{3})(?!\d)/g, '$1$2');

  // Drop a leading sentence that only says "the address is wrong".
  body = body.replace(/^[^,.।]*?(address|\bpata\b|पता|முகவரி|house (?:no|number)|ghar ka number)[^,.।]*[.।]\s*/i, '');
  body = body.replace(/^\s*(?:(?:it is|it's|full address|new address|correct address|address)\s*(?:is)?\s*:?\s*)+/i, '');
  if (pincode) {
    body = body.replace(new RegExp(`(?:pin\\s*code|pincode|\\bpin\\b|पिन\\s*कोड|பின்கோடு|அஞ்சல் குறியீடு)?\\s*(?:is\\b|:|-)?\\s*${pincode}\\s*(?:hai\\b|है)?`, 'i'), ',');
  }

  let landmark = null;
  const rest = [];
  for (const part of body.split(/[,\n;]+/).map(clean).filter(Boolean)) {
    const lm = parseLandmark(part);
    if (lm && !landmark) landmark = lm;
    else rest.push(part);
  }
  const line1 = rest.join(', ');
  const hasStreet = KEYWORDS.test(line1) && (rest.length >= 2 || /\d/.test(line1));
  const looksLikeAddress = hasStreet || Boolean(pincode && KEYWORDS.test(line1));

  return { line1: looksLikeAddress ? line1 : null, landmark, pincode };
}
