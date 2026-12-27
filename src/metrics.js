import { config } from './config.js';

const RESCUED = ['reattempt', 'address_update', 'prepaid'];

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

export function metrics(conversations) {
  const all = [...conversations];
  const contacted = all.filter((c) => c.contactedAt);
  const replied = contacted.filter((c) => c.repliedAt);
  const resolved = contacted.filter((c) => c.status === 'resolved');
  const rescued = resolved.filter((c) => RESCUED.includes(c.outcome));
  const minutes = resolved.map((c) => (Date.parse(c.resolvedAt) - Date.parse(c.contactedAt)) / 60000);

  const llmInr = all.reduce(
    (sum, c) => sum + ((c.tokens.in * config.llmInputUsdPerM + c.tokens.out * config.llmOutputUsdPerM) / 1e6) * config.usdInr,
    0,
  );
  const totalInr = llmInr + contacted.length * config.messagingInrPerConversation;
  const count = (key) => all.reduce((acc, c) => ((acc[c[key] || 'none'] = (acc[c[key] || 'none'] || 0) + 1), acc), {});

  return {
    total: all.length,
    contacted: contacted.length,
    replied: replied.length,
    resolved: resolved.length,
    rescued: rescued.length,
    rescuedPct: pct(rescued.length, contacted.length),
    rescuedOfRepliedPct: pct(rescued.length, replied.length),
    medianResolveMinutes: median(minutes),
    handoffs: all.filter((c) => c.status === 'handoff').length,
    optOuts: all.filter((c) => c.status === 'opted_out').length,
    totalCostInr: Math.round(totalInr * 100) / 100,
    costPerRescueInr: rescued.length ? Math.round((totalInr / rescued.length) * 100) / 100 : null,
    byStatus: count('status'),
    byReason: count('reason'),
    byOutcome: count('outcome'),
  };
}
