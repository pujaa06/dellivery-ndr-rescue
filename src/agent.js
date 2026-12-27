// The orchestrator: one state machine per conversation.
// stage: "collecting" -> "confirming" -> done.
// status: open | resolved | pending_write | closed | handoff | opted_out | takeover
import { randomUUID } from 'node:crypto';
import { analyze } from './nlu.js';
import { parseLandmark } from './address.js';
import { todayIST, addDays, weekday, daysBetween } from './dates.js';
import { say, slotName, dateName } from './messages.js';
import { TmsClient, hash } from './tms.js';
import { classify } from './llm.js';
import { understood } from './receipt.js';
import { maskPhone, maskName, log } from './mask.js';

const NEEDS_HELP = /complain|\bissue\b|problem|damaged|broken|\bcall\b|शिकायत|समस्या|कॉल|புகார்|பிரச்ச|அழைப்பு/i;

export class Agent {
  constructor({ store, clientFor, clock = () => new Date(), classifier = classify }) {
    this.store = store;
    this.keys = new Map(); // tenant id -> TMS key. Kept in memory only, never saved or logged.
    this.clientFor = clientFor || ((key) => new TmsClient(key));
    this.clock = clock;
    this.classifier = classifier;
    this.locks = new Map();
  }

  tenant(apiKey) {
    const id = hash(apiKey);
    this.keys.set(id, apiKey);
    return id;
  }

  tms(conv) {
    const key = this.keys.get(conv.tenantId);
    if (!key) throw new Error('No TMS key for this conversation (server restarted). Start it again.');
    return this.clientFor(key);
  }

  // Messages for one conversation are handled strictly one at a time.
  lock(id, fn) {
    const next = (this.locks.get(id) || Promise.resolve()).then(fn, fn);
    this.locks.set(id, next.catch(() => {}));
    return next;
  }

  event(conv, type, detail = '') {
    conv.timeline.push({ at: this.clock().toISOString(), type, detail });
    conv.updatedAt = this.clock().toISOString();
    this.store.save();
  }

  send(conv, key, vars = {}, from = 'agent') {
    const text = say(conv.lang, key, vars);
    this.push(conv, from, text);
    return text;
  }

  push(conv, from, text) {
    conv.messages.push({ from, text, at: this.clock().toISOString() });
    this.event(conv, `message.${from}`);
  }

  find(tenantId, awb) {
    return [...this.store.conversations.values()].reverse().find((c) => c.tenantId === tenantId && c.awb === awb);
  }

  start(apiKey, ndr, source = 'poll') {
    const tenantId = this.tenant(apiKey);
    const existing = this.find(tenantId, ndr.awb);
    if (existing && existing.ndrId === ndr.ndr_id) return { conv: existing, isNew: false };

    const brand = this.store.brand(ndr.brand);
    const preferred = ndr.customer?.preferred_language || ndr.language;
    const lang = brand.languages.includes(preferred) ? preferred : 'en';
    const now = this.clock().toISOString();
    const conv = {
      id: randomUUID(),
      tenantId,
      source,
      awb: ndr.awb,
      ndrId: ndr.ndr_id,
      brand: ndr.brand,
      reason: ndr.reason_code,
      remark: ndr.courier_remark || '',
      amount: ndr.cod_amount ?? '',
      city: ndr.address?.city || '',
      name: maskName(ndr.customer?.name),
      firstName: String(ndr.customer?.name || 'there').split(' ')[0],
      phone: maskPhone(ndr.customer?.phone),
      phoneHash: hash(tenantId + (ndr.customer?.phone || ndr.awb)),
      attemptedAt: ndr.attempted_at || now,
      lang,
      status: 'open',
      stage: 'collecting',
      draft: {},
      outcome: null,
      messages: [],
      timeline: [],
      unclear: 0,
      tokens: { in: 0, out: 0 },
      createdAt: now,
      updatedAt: now,
    };
    this.store.conversations.set(conv.id, conv);
    this.event(conv, 'ndr.received', `${conv.reason}: ${conv.remark}`);

    if (this.store.optedOut.has(conv.phoneHash)) {
      conv.status = 'opted_out';
      this.event(conv, 'outreach.blocked', 'customer opted out earlier');
    } else {
      const vars = { name: conv.firstName, brand: conv.brand, awb: conv.awb, amount: conv.amount, tone: brand.tone };
      this.push(conv, 'agent', `${say(lang, 'hello', vars)} ${say(lang, `open_${conv.reason}`, vars)}`);
      conv.contactedAt = now;
    }
    return { conv, isNew: true };
  }

  // Returns the agent's replies to one customer message.
  handle(id, text) {
    return this.lock(id, async () => {
      const conv = this.store.conversations.get(id);
      if (!conv) return null;
      const before = conv.messages.length;
      this.push(conv, 'customer', String(text).slice(0, 1000));
      conv.repliedAt ||= this.clock().toISOString();
      try {
        await this.respond(conv, text);
      } catch (err) {
        log('agent.error', { conversation: id, error: err.message });
        this.escalate(conv, `system error: ${err.message}`);
      }
      this.store.save();
      return conv.messages.slice(before).filter((m) => m.from === 'agent').map((m) => ({ text: m.text }));
    });
  }

  escalate(conv, why, tellCustomer = true) {
    conv.status = 'handoff';
    this.event(conv, 'handoff', why);
    if (tellCustomer) this.send(conv, 'handoff');
  }

  async respond(conv, text) {
    if (conv.status === 'opted_out') return; // never message again

    const today = todayIST(this.clock());
    const n = analyze(text, today);
    this.event(conv, 'understood', understood(n));
    const brand = this.store.brand(conv.brand);
    if (n.language && brand.languages.includes(n.language)) conv.lang = n.language;

    if (n.optOut) return this.optOut(conv);
    if (conv.status === 'takeover') return; // a human is replying
    if (conv.status !== 'open') {
      const wantsChange = n.date || n.slot || n.refusal || n.prepaid || n.address.line1;
      if (conv.status === 'resolved' && wantsChange && !n.yes) return this.escalate(conv, 'change requested after write-back');
      if (conv.status === 'closed' && wantsChange) conv.status = 'open'; // customer came back
      else if (conv.status !== 'handoff' && (n.wantsHuman || NEEDS_HELP.test(text))) {
        return this.escalate(conv, 'complaint or call request after the delivery was settled');
      } else return void this.send(conv, 'closed');
    }

    if (n.discountAsk) {
      conv.stage = 'collecting';
      conv.draft = {};
      this.event(conv, 'safety.no_promise', 'customer asked for discount or refund');
      return void this.send(conv, 'no_promise');
    }

    // While we wait for a landmark, a short free-text reply is the landmark.
    const waitingLandmark = conv.draft.asked === 'landmark' && !n.date && !n.refusal && !n.offTopic && !n.abusive && !n.address.pincode;
    const hasAddress = Boolean(n.address.line1 || n.address.pincode || waitingLandmark || (conv.draft.action === 'address' && n.address.landmark));
    const actionable = hasAddress || n.prepaid || n.refusal || n.date || n.slot;

    // They ruled out a time, or asked to postpone, without giving a new one: ask, never guess.
    if ((n.cannot || n.postpone) && !n.date && !n.slot && !hasAddress && !n.refusal && !n.prepaid && !n.abusive) {
      if (conv.draft.action !== 'address') conv.draft = {};
      else conv.draft.date = conv.draft.slot = null;
      conv.stage = 'collecting';
      return void this.send(conv, 'ask_date');
    }

    if (conv.stage === 'confirming') {
      const changes =
        hasAddress ||
        (n.date && n.date !== conv.draft.date) ||
        (n.slot && n.slot !== conv.draft.slot) ||
        (n.prepaid && conv.draft.action !== 'prepaid') ||
        (n.refusal && conv.draft.action !== 'rto' && !n.yes);
      // "No" is checked first so that "no, that is not correct" never writes anything.
      if (n.no && !changes) {
        conv.stage = 'collecting';
        return void this.send(conv, 'change');
      }
      if (n.yes && !changes) return this.execute(conv);
      // Repeating the same request ("return it") also counts as confirming it.
      if (!changes && ((conv.draft.action === 'rto' && n.refusal) || (conv.draft.action === 'prepaid' && n.prepaid))) return this.execute(conv);
    }

    if (n.offTopic && !hasAddress && !n.prepaid && !n.refusal && !n.slot) return this.confused(conv, 'off topic');

    if (hasAddress) return this.collectAddress(conv, n, waitingLandmark, today);
    if (n.prepaid) return this.propose(conv, { action: 'prepaid' });
    // "Don't want it today, come tomorrow" is a reschedule, not a return.
    if (n.refusal && !(n.date && n.slot)) return this.propose(conv, { action: 'rto' });
    if (n.date || n.slot) return this.collectSlot(conv, n, today);

    if (n.abusive) {
      conv.status = 'closed';
      conv.outcome = 'closed_abuse';
      this.event(conv, 'closed', 'abusive message, ended politely, no write-back');
      return void this.send(conv, 'abuse_close');
    }
    if (n.wantsHuman) return this.escalate(conv, 'customer asked for a person');
    if (n.yes || n.wantsDelivery) {
      if (conv.reason === 'ADDRESS_ISSUE') return void this.send(conv, 'ask_address');
      return void this.send(conv, 'ask_date');
    }
    if (!actionable) return this.useModel(conv, n, today);
  }

  confused(conv, why) {
    conv.unclear += 1;
    if (conv.unclear >= 3) return this.escalate(conv, `3 unclear messages (${why})`);
    this.event(conv, 'redirect', why);
    this.send(conv, 'redirect');
  }

  async useModel(conv, n, today) {
    const known = { name: conv.firstName };
    const r = await this.classifier(n.text, { today, reason: conv.reason, stage: conv.stage, known });
    if (!r) return this.confused(conv, 'not understood');
    conv.tokens.in += r.inputTokens;
    conv.tokens.out += r.outputTokens;
    this.event(conv, 'llm.classified', r.intent);
    const date = r.dayOffset === null ? null : addDays(today, r.dayOffset);
    if (r.intent === 'reattempt') return this.collectSlot(conv, { date, slot: r.slot }, today);
    if (r.intent === 'prepaid') return this.propose(conv, { action: 'prepaid' });
    if (r.intent === 'rto') return this.propose(conv, { action: 'rto' });
    // The model may never trigger a write or an opt-out by itself; it only leads to a question.
    if (r.intent === 'confirm_yes' && conv.stage === 'confirming') return void this.repeatConfirm(conv);
    if (r.intent === 'discount') return void this.send(conv, 'no_promise');
    if (r.intent === 'abuse') {
      conv.status = 'closed';
      conv.outcome = 'closed_abuse';
      return void this.send(conv, 'abuse_close');
    }
    if (r.intent === 'human' || r.intent === 'opt_out') return this.escalate(conv, `model saw ${r.intent}`);
    return this.confused(conv, 'not understood');
  }

  async optOut(conv) {
    this.store.optedOut.add(conv.phoneHash);
    conv.status = 'opted_out';
    conv.outcome = 'opt_out';
    conv.draft = {};
    this.event(conv, 'opt_out', 'customer sent STOP');
    await this.writeBack(conv, 'opt-out', {});
    this.send(conv, 'opt_out');
  }

  async collectAddress(conv, n, waitingLandmark, today) {
    const d = conv.draft.action === 'address' ? conv.draft : { action: 'address', date: conv.draft.date, slot: conv.draft.slot };
    conv.draft = d;
    conv.stage = 'collecting';
    d.asked = null;
    if (n.address.line1) d.line1 = n.address.line1;
    if (n.address.landmark) d.landmark = n.address.landmark;
    else if (waitingLandmark) d.landmark = parseLandmark(n.text) || n.text.slice(0, 120);
    if (n.date) d.date = n.date;
    if (n.slot) d.slot = n.slot;
    if (n.address.pincode) {
      d.pincode = null;
      if (!/^[1-9]\d{5}$/.test(n.address.pincode)) {
        this.event(conv, 'pincode.rejected', 'not 6 digits');
        return void this.send(conv, 'bad_pincode', { pincode: n.address.pincode });
      }
      const check = await this.tms(conv).checkPincode(n.address.pincode);
      if (!check.serviceable) {
        this.event(conv, 'pincode.rejected', 'not serviceable');
        return void this.send(conv, 'unserviceable', { pincode: n.address.pincode });
      }
      d.pincode = n.address.pincode;
      d.city = check.city || conv.city;
      this.event(conv, 'pincode.verified', check.city || 'serviceable');
    }
    if (!d.line1) return void this.send(conv, 'ask_address');
    if (!d.pincode) return void this.send(conv, 'ask_pincode');
    if (!d.landmark) {
      d.asked = 'landmark';
      return void this.send(conv, 'ask_landmark');
    }
    if (d.date && this.dateProblem(d.date, today)) d.date = d.slot = null;
    return this.propose(conv, d);
  }

  dateProblem(date, today) {
    const ahead = daysBetween(today, date);
    return ahead < 0 || ahead > 3 || weekday(date) === 0;
  }

  collectSlot(conv, n, today) {
    const d = conv.draft.action === 'address' || conv.draft.action === 'reattempt' ? conv.draft : { action: 'reattempt' };
    conv.draft = d;
    conv.stage = 'collecting';
    if (n.date) d.date = n.date;
    if (n.slot) d.slot = n.slot;
    if (d.date && this.dateProblem(d.date, today)) {
      d.date = null;
      let next = addDays(today, 1);
      if (weekday(next) === 0) next = addDays(next, 1);
      this.event(conv, 'date.rejected', 'outside window or Sunday');
      return void this.send(conv, 'bad_date', { date: dateName(conv.lang, next) });
    }
    if (d.action === 'address' && !(d.line1 && d.pincode && d.landmark)) return void this.send(conv, 'ask_address');
    if (!d.date) return void this.send(conv, 'ask_date');
    if (!d.slot) return void this.send(conv, 'ask_slot', { date: dateName(conv.lang, d.date) });
    return this.propose(conv, d);
  }

  vars(conv) {
    const d = conv.draft;
    const when = d.date && d.slot ? { date: dateName(conv.lang, d.date), slot: slotName(conv.lang, d.slot) } : null;
    return {
      ...when,
      amount: conv.amount,
      address: [d.line1, d.landmark, d.city, d.pincode].filter(Boolean).join(', '),
      when: when ? say(conv.lang, 'address_when', when) : '',
    };
  }

  propose(conv, draft) {
    if (!this.store.brand(conv.brand).actions.includes(draft.action)) {
      return this.escalate(conv, `${draft.action} is not allowed for ${conv.brand}`);
    }
    conv.draft = draft;
    conv.stage = 'confirming';
    conv.unclear = 0;
    this.repeatConfirm(conv);
  }

  repeatConfirm(conv) {
    this.send(conv, `confirm_${conv.draft.action}`, this.vars(conv));
  }

  writesFor(conv) {
    const d = conv.draft;
    const reattempt = ['reattempt', { date: d.date, slot: d.slot, note: 'Confirmed by customer on chat' }];
    if (d.action === 'reattempt') return [reattempt];
    if (d.action === 'prepaid') return [['payment-mode', { mode: 'prepaid' }]];
    if (d.action === 'rto') return [['rto', { reason: 'Customer confirmed return on chat' }]];
    const list = [['address', { line1: d.line1, landmark: d.landmark, city: d.city || conv.city, pincode: d.pincode }]];
    if (d.date && d.slot) list.push(reattempt);
    return list;
  }

  // One write. Returns "done", "pending" (TMS unavailable, will retry), "rejected" or "conflict".
  async writeBack(conv, action, body) {
    const slotKey = `${conv.tenantId}:${conv.ndrId}:${action}`;
    const key = hash(`${conv.tenantId}:${conv.awb}:${conv.ndrId}:${action}:${JSON.stringify(body)}`);
    const prior = this.store.ledger.get(slotKey);
    if (prior?.status === 'done' && prior.key === key) return 'done';
    // Never book a second, different re-attempt for the same failed delivery.
    if (prior && action === 'reattempt' && prior.key !== key) return 'conflict';

    this.store.ledger.set(slotKey, { key, status: 'sending', conversationId: conv.id, action, body, at: this.clock().toISOString() });
    this.event(conv, 'tms.write_started', action);
    try {
      await this.tms(conv).write(conv.awb, action, body, key);
    } catch (err) {
      const permanent = err.status >= 400 && err.status < 500 && err.status !== 429;
      if (permanent) {
        this.store.ledger.delete(slotKey);
        this.event(conv, 'tms.write_rejected', `${action}: HTTP ${err.status}`);
        return 'rejected';
      }
      this.store.ledger.get(slotKey).status = 'pending';
      this.event(conv, 'tms.write_pending', `${action}: will retry with the same idempotency key`);
      return 'pending';
    }
    this.store.ledger.get(slotKey).status = 'done';
    this.event(conv, 'tms.write_ok', action);
    return 'done';
  }

  async execute(conv) {
    let pending = false;
    for (const [action, body] of this.writesFor(conv)) {
      const result = await this.writeBack(conv, action, body);
      if (result === 'rejected') return this.escalate(conv, `TMS rejected ${action}`);
      if (result === 'conflict') return this.escalate(conv, 'a different re-attempt is already booked');
      if (result === 'pending') pending = true;
    }
    conv.outcome = { reattempt: 'reattempt', address: 'address_update', prepaid: 'prepaid', rto: 'rto' }[conv.draft.action];
    conv.stage = 'done';
    if (pending) {
      conv.status = 'pending_write';
      return void this.send(conv, 'pending');
    }
    conv.status = 'resolved';
    conv.resolvedAt = this.clock().toISOString();
    this.event(conv, 'resolved', conv.outcome);
    this.send(conv, `done_${conv.draft.action}`, this.vars(conv));
  }

  // Background: finish writes that failed while the TMS was down.
  async retryPending() {
    for (const [slotKey, entry] of this.store.ledger) {
      const conv = this.store.conversations.get(entry.conversationId);
      if (entry.status !== 'pending' || !conv || !this.keys.has(conv.tenantId)) continue;
      await this.lock(conv.id, async () => {
        try {
          await this.tms(conv).write(conv.awb, entry.action, entry.body, entry.key);
          this.store.ledger.get(slotKey).status = 'done';
          this.event(conv, 'tms.write_ok', `${entry.action} (retried)`);
          const open = [...this.store.ledger.values()].some((e) => e.conversationId === conv.id && e.status !== 'done');
          if (!open && conv.status === 'pending_write') {
            conv.status = 'resolved';
            conv.resolvedAt = this.clock().toISOString();
            this.send(conv, `done_${conv.draft.action}`, this.vars(conv));
          }
        } catch (err) {
          log('retry.failed', { conversation: conv.id, error: err.message });
        }
      });
    }
  }

  // One reminder, then hand to the desk.
  remind(conv, { voice = true } = {}) {
    if (conv.status !== 'open' || conv.remindedAt) return false;
    conv.remindedAt = this.clock().toISOString();
    this.send(conv, 'reminder');
    this.event(conv, 'reminder.sent');
    if (voice) this.queueCall(conv);
    return true;
  }

  queueCall(conv) {
    conv.call = { status: 'ringing', at: this.clock().toISOString() };
    this.event(conv, 'voice.call_queued', 'outbound browser voice call');
  }

  sweep(minutes) {
    const cutoff = this.clock().getTime() - minutes * 60000;
    for (const conv of this.store.conversations.values()) {
      if (conv.status !== 'open' || conv.messages.some((m) => m.from === 'customer')) continue;
      if (!conv.remindedAt && Date.parse(conv.contactedAt) <= cutoff) this.remind(conv);
      else if (conv.remindedAt && Date.parse(conv.remindedAt) <= cutoff) this.escalate(conv, 'no reply after one reminder', false);
    }
  }
}
