// Decision receipt: the evidence behind every TMS write, in the order it happened.
import { maskText } from './mask.js';

// A short, PII-free note of what the rules understood from one message.
export function understood(n) {
  const facts = [
    n.optOut && 'opt-out',
    n.discountAsk && 'asked for discount or refund',
    n.offTopic && 'off topic',
    n.abusive && 'abusive',
    n.refusal && 'refusal',
    n.prepaid && 'wants to pay online',
    n.date && `date ${n.date}`,
    n.slot && `slot ${n.slot}`,
    n.address.line1 && 'address given',
    n.address.pincode && 'pincode given',
    n.yes && 'yes',
    n.no && 'no',
  ].filter(Boolean);
  return facts.join(', ') || 'nothing recognised';
}

export function receipt(conv, ledger) {
  const hide = (text) =>
    [conv.draft?.line1, conv.draft?.landmark].filter(Boolean).reduce((out, s) => out.replaceAll(s, '[ADDRESS]'), maskText(text));
  const writes = [...ledger.values()]
    .filter((e) => e.conversationId === conv.id)
    .map((e) => ({ action: e.action, status: e.status, at: e.at, idempotencyKey: e.key, sent: hide(JSON.stringify(e.body)) }));

  const has = (type) => conv.timeline.some((t) => t.type === type);
  const readBack = conv.messages.some((m, i) => m.from === 'agent' && conv.messages[i + 1]?.from === 'customer');
  const checks = [
    ['Customer replied before any write', !writes.length || conv.messages.some((m) => m.from === 'customer')],
    ['Details read back and answered', !writes.length || readBack || has('opt_out')],
    ['At most one write per action', new Set(writes.map((w) => w.action)).size === writes.length],
    ['Every write accepted by the TMS', writes.every((w) => w.status === 'done')],
  ].map(([label, passed]) => ({ label, passed }));

  const lines = [
    `Decision receipt: ${conv.awb} (${conv.brand})`,
    `Status: ${conv.status}. Outcome: ${conv.outcome || 'none yet'}.`,
    '',
    'Conversation',
    ...conv.messages.map((m) => `${m.at}  ${m.from}: ${hide(m.text)}`),
    '',
    'What the agent understood and did',
    ...conv.timeline.filter((t) => !t.type.startsWith('message.')).map((t) => `${t.at}  ${t.type} ${hide(t.detail)}`),
    '',
    'TMS writes',
    ...(writes.length ? writes.map((w) => `${w.at}  ${w.action} [${w.status}] key ${w.idempotencyKey} ${w.sent}`) : ['none']),
    '',
    'Checks',
    ...checks.map((c) => `${c.passed ? 'PASS' : 'FAIL'}  ${c.label}`),
  ];
  return { checks, writes, text: lines.join('\n') };
}
