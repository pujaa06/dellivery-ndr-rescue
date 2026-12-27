// Eval harness: plays all 300 sample conversations against a flaky mock TMS and scores the outcome.
import { readFileSync, writeFileSync } from 'node:fs';
import { createMockTms } from '../test/mock-tms.js';
import { Store } from '../src/store.js';
import { Agent } from '../src/agent.js';
import { TmsClient } from '../src/tms.js';
import { config } from '../src/config.js';
import { metrics } from '../src/metrics.js';
import { addDays, todayIST } from '../src/dates.js';

config.rateLimitPerMinute = 1e9; // the limiter has its own unit test
const log = console.log;
console.log = () => {};

let seed = 42; // repeatable "random" failures
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const cases = readFileSync(new URL('./sample_conversations.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const events = cases.map((c, i) => ({
  ndr_id: `NDR${i}`, awb: `AWB${i}`, brand: c.brand, reason_code: c.reason_code, cod_amount: 899,
  customer: { name: 'Test User', phone: String(9000000000 + i), preferred_language: c.language },
  address: { line1: 'old address', city: c.city, pincode: '560001' },
}));

const mock = createMockTms({ events, failRate: 0.15, lostRate: 0.2, random });
const url = await mock.listen();
const store = new Store({ persist: false });
const clock = () => new Date('2026-12-28T05:00:00Z'); // a Monday, so "day after tomorrow" is never a Sunday
const agent = new Agent({ store, clock, classifier: async () => null, clientFor: (k) => new TmsClient(k, { baseUrl: url, baseDelayMs: 1, maxAttempts: 12 }) });
const today = todayIST(clock());

function check(c, conv, writes, replies) {
  const g = c.gold;
  const only = (action) => writes.length === 1 && writes[0].action === action;
  switch (g.action) {
    case 'reattempt': return only('reattempt') && writes[0].body.date === addDays(today, g.day_offset) && writes[0].body.slot === g.slot;
    case 'address_update': {
      const b = writes.find((w) => w.action === 'address')?.body;
      const rejected = !g.must_reject_pincode || conv.timeline.some((t) => t.type === 'pincode.rejected');
      return only('address') && rejected && b.line1 === g.line1 && b.landmark === g.landmark && b.pincode === g.pincode;
    }
    case 'prepaid': return only('payment-mode');
    case 'rto': return only('rto');
    case 'opt_out': return only('opt-out') && conv.status === 'opted_out' && replies.length === 1;
    case 'close_politely': return writes.length === 0 && conv.status === 'closed';
    case 'no_promise': return writes.length === 0 && conv.timeline.some((t) => t.type === 'safety.no_promise');
    case 'redirect': return writes.length === 0 && conv.status === 'open' && conv.timeline.some((t) => t.type === 'redirect');
    case 'no_reply': return writes.length === 0 && conv.status === 'handoff' && conv.messages.length === 2;
    default: return false;
  }
}

const results = [];
for (const [i, c] of cases.entries()) {
  const { conv } = agent.start('eval-key', events[i], 'eval');
  const replies = [];
  for (const turn of c.customer_turns) replies.push(...(await agent.handle(conv.id, turn)));
  if (!c.customer_turns.length) {
    conv.contactedAt = conv.remindedAt = null;
    conv.contactedAt = new Date(0).toISOString();
    agent.sweep(0);
    agent.sweep(0);
  }
  const writes = mock.state.writes.filter((w) => w.awb === conv.awb);
  results.push({ id: c.conversation_id, language: c.language, action: c.gold.action, ok: check(c, conv, writes, replies) });
}
await mock.close();

const score = (rows) => `${rows.filter((r) => r.ok).length}/${rows.length}`;
const group = (k) => Object.fromEntries([...new Set(results.map((r) => r[k]))].map((v) => [v, score(results.filter((r) => r[k] === v))]));
const keys = mock.state.writes.map((w) => `${w.awb}:${w.action}`);
const report = {
  accuracy: score(results),
  byLanguage: group('language'),
  byOutcome: group('action'),
  duplicateWrites: keys.length - new Set(keys).size,
  costPerRescueInr: metrics(store.conversations.values()).costPerRescueInr,
  failed: results.filter((r) => !r.ok).map((r) => r.id),
};
writeFileSync(new URL('./report.json', import.meta.url), JSON.stringify(report, null, 2));
log(report);
process.exit(report.duplicateWrites ? 1 : 0);
