// Rule-based understanding for English, Hinglish, Hindi and Tamil.
// It is fast, free and predictable. The LLM is only asked when these rules find nothing.
import { parseDate, parseSlot } from './dates.js';
import { extractAddress } from './address.js';

const HINGLISH =
  /\b(hai|hain|haan|nahi|nahin|kal|parso|karo|kar|chahiye|ghar|paas|bhej|bhejo|bhejna|kya|main|mein|hoon|lunga|dunga|batao|theek|thik|sahi|galat|aaj|shaam|subah|dopahar|mat|band|tha|abhi|bhaiya|tum|aap|kyun|kyu)\b/i;

// Returns null when the message gives no clue (for example just a pincode or "ok").
export function detectLanguage(text) {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (HINGLISH.test(text)) return 'hinglish';
  if ((text.match(/\b[a-z]{2,}\b/gi) || []).length >= 3) return 'en';
  return null;
}

const OPT_OUT = [
  /^\W*(stop|unsubscribe|opt[\s-]?out)\W*$/i,
  /\b(stop|quit)\s+(the\s+)?(messag\w*|msg\w*|texting|sending|contacting)/i,
  /\b(don'?t|do not|never)\s+(message|msg|text|contact|whatsapp)\b/i,
  /\bunsubscribe\b/i,
  /\bstop\b.*\b(bhej\w*|band)\b/i,
  /\b(message|msg|sms)\s*(mat|nahi)\s*(bhej\w*|karo|karna)/i,
  /\b(message|msg|sms)\b.*\bband\s*(karo|kar do|karein)/i,
  /(मैसेज|संदेश|मेसेज).*(मत\s*(भेज|कर)|बंद)/,
  /^\W*(बंद करो|रोको|स्टॉप)\W*$/,
  /(மெசேஜ்|செய்தி|குறுஞ்செய்தி).*(அனுப்பாதீர்|அனுப்ப வேண்டாம்|நிறுத்து)/,
  /^\W*(நிறுத்து|நிறுத்துங்கள்|ஸ்டாப்)\W*$/,
];

const DISCOUNT = /discount|cash\s*back|refund|free\s*(delivery|shipping)|\boffer\b|coupon|\d+\s*%|\bchh?oot\b|\bpaise wapas\b|छूट|रिफंड|रिफ़ंड|पैसे वापस|தள்ளுபடி|பணத்தை திரும்ப|ரீஃபண்ட்/i;

const OFF_TOPIC = /cricket|\bmatch\b|\bscore\b|\bjeeta\b|movie|weather|recommend|phone batao|\bjoke\b|election|who are you|मैच|मौसम|फिल्म|மேட்ச்|வானிலை|படம்/i;

const ABUSE =
  /idiot|useless|stupid|nonsense|worst|go to hell|shut up|fraud|scam|\bbakwa+s\b|bekaa?r|\bpagal\b|dimaa?g mat|chutiya|bhosdi|madarchod|behenchod|\bfuck|\bbc\b|\bmc\b|बेकार|बकवास|पागल|परेशान मत|दिमाग मत|பயனற்ற|தொல்லை|முட்டாள்/i;

const REFUSAL =
  /never ordered|did\s*n[o']?t order|not ordered|\bcancel|don'?t want|do not want|not interested|return (it|the|this)|send it back|take it back|order (hi )?nahi|nahi chahiye|nahin chahiye|\bwapa?s\b|\bvapa?s\b|mat bhejo|ऑर्डर (ही )?नहीं|आर्डर (ही )?नहीं|रद्द|कैंसल|नहीं चाहिए|वापस|ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி/i;

const PREPAID = /\bonline\b|\bupi\b|pre-?paid|payment link|pay (now|online|by card|by upi)|\bgpay\b|phonepe|paytm|ऑनलाइन|यूपीआई|ஆன்லைன்|ஆன்லைனில்/i;

const YES =
  /^\W*(yes|yeah|yea|yep|yup|ya|yaa|haa|y|ok|okay|sure|correct|confirm(ed)?|right|done|haan?|han|ji|theek|thik|sahi|bilkul|aam|aama|sari)(?![a-z])|^\s*(हाँ|हां|जी|सही|ठीक|ஆம்|ஆமாம்|சரி)|sahi hai|that'?s (right|correct)|सही है/i;

const NO = /^\W*(no|nope|nahi|nahin|wrong|change|galat|illai)(?![a-z])|^\s*(नहीं|गलत|இல்லை|தவறு)/i;

const HUMAN = /\b(agent|human|person|customer care|call me|talk to)\b|इंसान|அதிகாரி|किसी से बात/i;

const WANTS_DELIVERY = /\b(want it|deliver|send it|chahiye|bhej do|aa jao|come)\b|चाहिए|भेज|வேண்டும்|அனுப்புங்கள்|வாருங்கள்/i;

// "Tomorrow is not possible" must not book tomorrow.
const CANNOT =
  /not possible|can'?t\b|can’t|cannot|won'?t\b|won’t|not (available|free|today|tomorrow)|(don'?t|don’t|do not) (come|deliver|send)|\bbusy\b|(kal|aaj|parso) (ko )?nahi\b|nahi (ho ?(ga|paa?yega|sakta)|aa sak)|mumkin nahi|(कल|आज|परसों) (को )?नहीं|नहीं हो (पाएगा|सकता)|संभव नहीं|முடியாது|வேண்டாம் (இன்று|நாளை)/i;
const POSTPONE = /postpone|re-?schedule|\blater\b|some other (day|time)|another (day|time)|baad mein|बाद में|பிறகு/i;
const CLAUSES = /[,.;!?।]+|\bbut\b|\binstead\b|\bcan (?:we|you)\b|\blekin\b|\bmagar\b|लेकिन|ஆனால்/i;

export function analyze(raw, today) {
  const text = String(raw || '').normalize('NFC').trim();
  const address = extractAddress(text);
  // Read the date and time only from the parts the customer did not rule out.
  const usable = text.split(CLAUSES).filter((c) => !CANNOT.test(c)).join(', ');
  return {
    text,
    language: detectLanguage(address.line1 ? text.replace(address.line1, '') : text),
    optOut: OPT_OUT.some((re) => re.test(text)),
    discountAsk: DISCOUNT.test(text),
    offTopic: OFF_TOPIC.test(text),
    abusive: ABUSE.test(text),
    refusal: REFUSAL.test(text),
    prepaid: PREPAID.test(text),
    yes: YES.test(text),
    no: NO.test(text),
    wantsHuman: HUMAN.test(text),
    wantsDelivery: WANTS_DELIVERY.test(text),
    date: parseDate(usable, today),
    slot: parseSlot(usable),
    cannot: CANNOT.test(text),
    postpone: POSTPONE.test(text),
    address,
  };
}
