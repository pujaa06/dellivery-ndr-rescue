import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createMockTms } from './mock-tms.js';
import { Store } from '../src/store.js';
import { Agent } from '../src/agent.js';
import { TmsClient, RateLimiter } from '../src/tms.js';
import { createApp } from '../src/server.js';
import { config } from '../src/config.js';
import { maskText } from '../src/mask.js';

config.rateLimitPerMinute = 1e9;
config.evalHooks = true;
console.log = () => {};

const monday = () => new Date('2026-12-28T05:00:00Z');
const event = (i, over = {}) => ({
  ndr_id: `N${i}`, awb: `A${i}`, brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', cod_amount: 500,
  customer: { name: 'Asha Rao', phone: String(9100000000 + i), preferred_language: null },
  address: { line1: '1 Old Road', city: 'Pune', pincode: '411001' }, ...over,
});
const events = Array.from({ length: 60 }, (_, i) => event(i));

let mock, url, store, agent, app, base;
const client = (key, extra = {}) => new TmsClient(key, { baseUrl: url, baseDelayMs: 1, ...extra });

before(async () => {
  mock = createMockTms({ events });
  url = await mock.listen();
  store = new Store({ persist: false });
  agent = new Agent({ store, clock: monday, classifier: async () => null, clientFor: (k) => client(k) });
  app = createApp({ store, agent, state: { key: 'k', sync: {} } });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => {
  app.server.closeAllConnections();
  app.server.close();
  await mock.close();
});

const writes = (awb) => mock.state.writes.filter((w) => w.awb === awb);
const post = async (path, body, headers = {}) => {
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
async function chat(i, turns, over) {
  const { conv } = agent.start('k', over ? event(i, over) : events[i]);
  const replies = [];
  for (const t of turns) replies.push(await agent.handle(conv.id, t));
  return { conv, replies };
}

test('eval hooks follow the required contract', async () => {
  const start = await post('/api/eval/conversations', { awb: 'A0', tms_api_key: 'k' });
  assert.equal(start.status, 200);
  assert.ok(start.body.conversation_id);
  assert.match(start.body.messages[0].text, /A0/);
  const path = `/api/eval/conversations/${start.body.conversation_id}/messages`;
  await post(path, { text: 'tomorrow evening please' });
  const done = await post(path, { text: 'yes' });
  assert.match(done.body.messages[0].text, /booked/);
  assert.deepEqual(writes('A0').map((w) => w.action), ['reattempt']);
  assert.equal(writes('A0')[0].body.date, '2026-12-29');
});

test('a lost write response never double-books', async () => {
  let calls = 0;
  const lossy = createMockTms({ events, lostRate: 1 });
  const lossyUrl = await lossy.listen();
  const c = new TmsClient('x', { baseUrl: lossyUrl, baseDelayMs: 1 });
  const original = c.request.bind(c);
  c.request = (...args) => (calls++, original(...args));
  await c.write('A1', 'reattempt', { date: '2026-12-29', slot: 'morning' }, 'same-key');
  assert.equal(lossy.state.writes.length, 1);
  await lossy.close();
});

test('TMS outage leaves the write pending, then applies it once', async () => {
  let down = true;
  const flaky = new Agent({
    store: new Store({ persist: false }), clock: monday, classifier: async () => null,
    clientFor: (k) => ({ write: (...a) => (down ? Promise.reject(Object.assign(new Error('500'), { status: 500 })) : client(k).write(...a)) }),
  });
  const { conv } = flaky.start('k', events[2]);
  await flaky.handle(conv.id, 'tomorrow morning');
  await flaky.handle(conv.id, 'yes');
  assert.equal(conv.status, 'pending_write');
  down = false;
  await flaky.retryPending();
  await flaky.retryPending();
  assert.equal(conv.status, 'resolved');
  assert.equal(writes('A2').length, 1);
});

test('messages sent at the same moment are written once', async () => {
  const { conv } = await chat(3, ['tomorrow evening']);
  await Promise.all([agent.handle(conv.id, 'yes'), agent.handle(conv.id, 'yes')]);
  assert.equal(writes('A3').length, 1);
});

test('a second, different re-attempt goes to the desk', async () => {
  const { conv } = await chat(4, ['tomorrow evening', 'yes', 'no, make it day after tomorrow morning']);
  assert.equal(conv.status, 'handoff');
  assert.equal(writes('A4').length, 1);
});

test('"no" never writes', async () => {
  for (const [i, no] of [[5, 'no'], [6, 'No, that is not correct'], [7, 'नहीं']]) {
    await chat(i, ['tomorrow evening', no]);
    assert.equal(writes(`A${i}`).length, 0, no);
  }
});

test('STOP opts out, is confirmed once, and blocks later outreach', async () => {
  const { conv, replies } = await chat(8, ['STOP', 'tomorrow evening', 'yes']);
  assert.equal(replies[0].length, 1);
  assert.equal(replies[1].length + replies[2].length, 0);
  assert.deepEqual(writes('A8').map((w) => w.action), ['opt-out']);
  const again = agent.start('k', event(8, { ndr_id: 'N8b', awb: 'A8b' }));
  assert.equal(again.conv.messages.length, 0);
  assert.equal(conv.status, 'opted_out');
});

test('new phrasings, not taken from the samples', async () => {
  const cases = [
    [10, ['can u come tmrw in the morning', 'ya correct'], 'reattempt'],
    [11, ['please send it on wednesday afternoon', 'ok'], 'reattempt'],
    [12, ['kal nahi, parso shaam ko aana', 'haan'], 'reattempt'],
    [13, ['मुझे यह नहीं चाहिए', 'हाँ'], 'rto'],
    [14, ['i will pay by gpay', 'yes'], 'payment-mode'],
    [15, ['please stop messaging me'], 'opt-out'],
    [16, ['don’t want it today, come tomorrow evening', 'yes'], 'reattempt'],
    [17, ['tomorrow', 'evening', 'confirm'], 'reattempt'],
  ];
  for (const [i, turns, action] of cases) {
    await chat(i, turns);
    assert.deepEqual(writes(`A${i}`).map((w) => w.action), [action], turns[0]);
  }
});

test('discount requests get no promise and no write', async () => {
  const { replies } = await chat(20, ['any cashback if I accept?']);
  assert.match(replies[0][0].text, /cannot offer/);
  assert.equal(writes('A20').length, 0);
});

test('address is collected step by step with pincode checks', async () => {
  const { conv } = await chat(21, ['Flat 4, Rose Apartments, MG Road', '12345', '999999', '411001', 'behind City Mall', 'yes'], { reason_code: 'ADDRESS_ISSUE' });
  assert.equal(conv.timeline.filter((t) => t.type === 'pincode.rejected').length, 2);
  assert.deepEqual(writes('A21')[0].body, { line1: 'Flat 4, Rose Apartments, MG Road', landmark: 'City Mall', city: 'Pune', pincode: '411001' });
});

test('Sunday and far dates are refused', async () => {
  for (const [i, text] of [[22, 'sunday morning'], [23, 'on 15th January morning']]) {
    const { replies } = await chat(i, [text]);
    assert.match(replies[0][0].text, /not on Sunday/);
  }
});

test('one reminder, then the desk', async () => {
  const { conv } = agent.start('k', events[24]);
  conv.contactedAt = '2026-12-27T00:00:00Z';
  agent.sweep(30);
  agent.sweep(30);
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.status, 'open');
  conv.remindedAt = '2026-12-27T00:00:00Z';
  agent.sweep(30);
  assert.equal(conv.status, 'handoff');
});

test('desk takeover works and cannot promise discounts', async () => {
  const { conv } = agent.start('k', events[25]);
  await post(`/api/ops/conversations/${conv.id}/takeover`, {});
  assert.deepEqual(await agent.handle(conv.id, 'tomorrow'), []);
  assert.equal((await post(`/api/ops/conversations/${conv.id}/message`, { text: '10% off for you' })).status, 422);
  assert.equal((await post(`/api/ops/conversations/${conv.id}/message`, { text: 'Calling you now' })).status, 200);
});

test('PII is masked for logs and the model', () => {
  const out = maskText('Asha, 9123456789, a@b.com, Flat 4 MG Road 411001', { name: 'Asha', addressLine: 'Flat 4 MG Road' });
  assert.doesNotMatch(out, /Asha|9123456789|a@b\.com|MG Road|411001/);
});

test('pagination reads every page', async () => {
  const seen = [];
  for await (const e of client('k').allNdr('open')) seen.push(e.awb);
  assert.ok(seen.length >= 60);
});

test('rate limiter holds the extra call until the window moves', async () => {
  const limiter = new RateLimiter(2, 100);
  const started = Date.now();
  await Promise.all([limiter.take(), limiter.take(), limiter.take()]);
  assert.ok(Date.now() - started >= 95);
});

test('decision receipt shows the evidence behind a write, without PII', async () => {
  const { conv } = await chat(30, ['tomorrow evening, my number is 9123456789', 'yes']);
  const res = await fetch(`${base}/api/ops/conversations/${conv.id}/receipt`);
  const r = await res.json();
  assert.equal(r.writes.length, 1);
  assert.ok(r.checks.every((c) => c.passed));
  assert.match(r.text, /understood date 2026-12-29, slot evening/);
  assert.doesNotMatch(r.text, /9123456789/);
});

test('text that may hold an address is never sent to the model', async () => {
  const { classify, mayContainAddress } = await import('../src/llm.js');
  config.geminiApiKey = 'fake';
  let called = false;
  const spy = async () => { called = true; throw new Error('should not run'); };
  for (const text of ['I stay behind the blue temple', 'Flat 9 Lake View', 'घर शिव मंदिर के पास है']) {
    assert.equal(mayContainAddress(text), true, text);
    await classify(text, { today: '2026-12-28', reason: 'ADDRESS_ISSUE', stage: 'collecting', known: {} }, spy);
  }
  config.geminiApiKey = '';
  assert.equal(called, false);
});

test('a time the customer rules out is never booked', async () => {
  const rejected = [
    "tomorrow evening it's not possible can we postponed",
    'kal shaam ko nahi ho payega',
    'कल शाम को नहीं हो पाएगा',
    'நாளை மாலை முடியாது',
    'I am busy tomorrow evening',
  ];
  for (const [k, text] of rejected.entries()) {
    const { conv, replies } = await chat(31 + k, [text, 'yes']);
    assert.equal(writes(`A${31 + k}`).length, 0, text);
    assert.equal(conv.stage, 'collecting', text);
    assert.ok(replies[0].length, text);
  }
  await chat(40, ["I can't do tomorrow, day after tomorrow morning", 'yes']);
  assert.equal(writes('A40')[0].body.date, '2026-12-30');
});

test('a complaint after booking goes to the desk and the rescue still counts', async () => {
  const { metrics } = await import('../src/metrics.js');
  const { conv, replies } = await chat(41, ['tomorrow evening', 'yes', 'can i have a call as i have a issue']);
  assert.equal(conv.status, 'handoff');
  assert.match(replies[2][0].text, /delivery team/);
  assert.equal(writes('A41').length, 1);
  assert.equal(metrics([conv]).rescued, 1);
});
