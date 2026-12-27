// All delivery dates are in India time (IST, UTC+5:30).

export const todayIST = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const weekday = (date) => new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

const WEEKDAYS = [
  [/\bsunday\b|\bravivar\b|\bitvaar\b|रविवार|इतवार|ஞாயிறு/i, 0],
  [/\bmonday\b|\bsomvaar\b|\bsomwar\b|सोमवार|திங்கள்/i, 1],
  [/\btuesday\b|\bmangalvaar\b|\bmangalwar\b|मंगलवार|செவ்வாய்/i, 2],
  [/\bwednesday\b|\bbudhvaar\b|\bbudhwar\b|बुधवार|புதன்/i, 3],
  [/\bthursday\b|\bguruvaar\b|\bguruwar\b|गुरुवार|வியாழன்/i, 4],
  [/\bfriday\b|\bshukravaar\b|\bshukrawar\b|शुक्रवार|வெள்ளி/i, 5],
  [/\bsaturday\b|\bshanivaar\b|\bshaniwar\b|शनिवार|சனிக்கிழமை/i, 6],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Returns a YYYY-MM-DD the customer asked for, or null. Range rules are checked by the agent.
export function parseDate(text, today) {
  const t = text.toLowerCase();
  // "day after tomorrow" must be tested before "tomorrow".
  if (/day\s*after|\bovermorrow\b|\bpars[ou]n?\b|परसो|நாளை\s*மறு|நாளன்னைக்கு/.test(t)) return addDays(today, 2);
  if (/\btomorrow\b|\btmrw\b|\btmr\b|\bkal\b|कल|நாளை|\bnaalai\b|\bnalaiku\b/.test(t)) return addDays(today, 1);
  if (/\btoday\b|\baaj\b|आज|இன்று|இன்னைக்கு/.test(t)) return today;

  const inDays = t.match(/(?:in|after)\s+(\d)\s+days?|(\d)\s*(?:days? later|din\s*(?:baad|ke baad)|दिन बाद|நாள் கழித்து)/);
  if (inDays) return addDays(today, Number(inDays[1] || inDays[2]));

  for (const [re, day] of WEEKDAYS) {
    if (re.test(t)) return addDays(today, (day - weekday(today) + 7) % 7 || 7);
  }

  // "29 Dec", "29th December", "on 29th", "29 tarikh". A bare "2nd Cross" in an address is ignored.
  const m =
    t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS.join('|')})[a-z]*`)) ||
    t.match(/\bon\s+(\d{1,2})(?:st|nd|rd|th)\b|\b(\d{1,2})\s*(?:tarikh|tareekh|तारीख|தேதி)/);
  if (m) {
    const day = Number(m[1] || m[2]);
    const month = MONTHS.indexOf(m[2]);
    let [y, mo] = today.split('-').map(Number);
    if (month >= 0) mo = month + 1;
    else if (day < Number(today.slice(8))) mo += 1;
    let d = new Date(Date.UTC(y, mo - 1, day)).toISOString().slice(0, 10);
    if (d < today) d = new Date(Date.UTC(y + 1, mo - 1, day)).toISOString().slice(0, 10);
    return d;
  }
  return null;
}

export function parseSlot(text) {
  const t = text.toLowerCase();
  if (/\bmorning\b|\bsubah\b|\bsuba\b|सुबह|காலை|\bkaalai\b/.test(t)) return 'morning';
  if (/\bafternoon\b|\bnoon\b|\bdopahar\b|\bdupahar\b|\bdopehar\b|दोपहर|மதியம்|பிற்பகல்|\bmadhiyam\b/.test(t)) return 'afternoon';
  if (/\bevening\b|\bshaam\b|\bsham\b|शाम|மாலை|\bmaalai\b/.test(t)) return 'evening';
  return null;
}
