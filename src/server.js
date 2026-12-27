// HTTP server: eval hooks, customer chat, ops console API, webhook, background jobs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { Store } from './store.js';
import { Agent } from './agent.js';
import { TmsClient, hash } from './tms.js';
import { metrics } from './metrics.js';
import { receipt } from './receipt.js';
import { log } from './mask.js';

const PAGES = {
  '/': ['index.html', 'text/html'],
  '/console.js': ['console.js', 'text/javascript'],
  '/chat.js': ['chat.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css'],
};
const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'CUSTOMER_REFUSED', 'FUTURE_DELIVERY_REQUESTED', 'COD_NOT_READY'];
// A desk agent must not be able to promise money off by accident.
const PROMISE = /discount|refund|cash\s*back|free (delivery|shipping)|\d+\s*%\s*off|छूट|रिफंड|தள்ளுபடி/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new HttpError(413, 'body too large');
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createApp({ store, agent, state = { key: config.tmsApiKey, sync: {} } }) {
  const publicView = (c) => ({
    id: c.id, awb: c.awb, brand: c.brand, reason: c.reason, lang: c.lang, status: c.status,
    outcome: c.outcome, name: c.name, phone: c.phone, city: c.city, source: c.source,
    createdAt: c.createdAt, updatedAt: c.updatedAt,
    last: c.messages.at(-1)?.text || '',
  });

  async function serverKey() {
    if (!state.key) {
      state.key = await TmsClient.createTenant('ndr-rescue-console');
      log('tms.tenant_created', {});
    }
    agent.tenant(state.key);
    return state.key;
  }

  // Pull open NDRs (all pages) and message customers we have not contacted yet, newest first.
  async function sync() {
    if (state.running) return state.sync;
    state.running = true;
    try {
      const key = await serverKey();
      const client = agent.clientFor(key);
      const tenantId = hash(key);
      let auto = [...store.conversations.values()].filter((c) => c.tenantId === tenantId && c.source === 'poll').length;
      let started = 0;
      let open = 0;
      // Contact customers page by page, so the queue fills while later pages are still loading.
      for (let page = 1; page; ) {
        const { items, nextPage } = await client.listNdr({ status: 'open', page });
        open += items.length;
        for (const ndr of items.sort((a, b) => String(b.attempted_at).localeCompare(String(a.attempted_at)))) {
          if (auto >= config.autoOutreachLimit) break;
          if (agent.start(key, ndr, 'poll').isNew) { auto++; started++; }
        }
        state.sync = { at: new Date().toISOString(), openInTms: open, started, limit: config.autoOutreachLimit };
        page = nextPage;
        if (page) await new Promise((r) => setTimeout(r, config.syncPageDelayMs));
      }
    } catch (err) {
      log('sync.failed', { error: err.message });
      state.sync = { at: new Date().toISOString(), error: err.message };
    } finally {
      state.running = false;
    }
    return state.sync;
  }

  const conv = (id) => {
    const c = store.conversations.get(id);
    if (!c) throw new HttpError(404, 'conversation not found');
    return c;
  };

  async function route(req, url) {
    const path = url.pathname;
    const m = req.method;
    let p;

    if (path === '/api/health') return { ok: true, sync: state.sync };

    // ---- automated test hooks (exact contract from the problem statement) ----
    if (path.startsWith('/api/eval/')) {
      if (!config.evalHooks) throw new HttpError(404, 'not found');
      if (m === 'POST' && path === '/api/eval/conversations') {
        const { awb, tms_api_key: key } = await readBody(req);
        if (!awb || !key) throw new HttpError(400, 'awb and tms_api_key are required');
        const ndr = await agent.clientFor(key).getNdr(awb);
        if (!ndr) throw new HttpError(404, 'no NDR for this awb');
        const { conv: c } = agent.start(key, ndr, 'eval');
        return { conversation_id: c.id, messages: c.messages.filter((x) => x.from === 'agent').slice(0, 1).map((x) => ({ text: x.text })) };
      }
      if (m === 'POST' && (p = path.match(/^\/api\/eval\/conversations\/([^/]+)\/messages$/))) {
        const { text } = await readBody(req);
        if (typeof text !== 'string') throw new HttpError(400, 'text is required');
        conv(p[1]);
        return { messages: await agent.handle(p[1], text) };
      }
    }

    // ---- customer chat (the random conversation id is the access token) ----
    if ((p = path.match(/^\/api\/chat\/([^/]+)(\/messages|\/call)?$/))) {
      const c = conv(p[1]);
      if (m === 'GET') return { brand: c.brand, awb: c.awb, lang: c.lang, messages: c.messages, call: c.call || null };
      if (m === 'POST' && p[2] === '/messages') {
        const { text } = await readBody(req);
        if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required');
        return { messages: await agent.handle(c.id, text) };
      }
      if (m === 'POST' && p[2] === '/call') {
        const { status } = await readBody(req);
        if (c.call && ['answered', 'declined', 'ended'].includes(status)) {
          c.call.status = status;
          agent.event(c, `voice.call_${status}`);
        }
        return { ok: true };
      }
    }

    if (m === 'POST' && path === '/api/webhooks/tms') {
      const body = await readBody(req);
      const e = body.data || body.ndr || body.event_data || body;
      if (state.key && e?.awb) {
        // Re-read from the TMS: never trust the webhook body itself.
        agent.clientFor(state.key).getNdr(e.awb)
          .then((ndr) => ndr && agent.start(state.key, ndr, 'webhook'))
          .catch((err) => log('webhook.failed', { error: err.message }));
      }
      return { received: true };
    }

    // ---- ops console ----
    if (path.startsWith('/api/ops/')) {
      if (config.opsPassword && !same(String(req.headers['x-ops-password'] || ''), config.opsPassword)) {
        throw new HttpError(401, 'password required');
      }
      if (path === '/api/ops/conversations') {
        const q = Object.fromEntries(url.searchParams);
        const needle = (q.q || '').toLowerCase();
        const list = [...store.conversations.values()]
          .filter((c) => ['status', 'reason', 'lang', 'brand'].every((k) => !q[k] || c[k] === q[k]))
          .filter((c) => !needle || `${c.awb} ${c.brand} ${c.city}`.toLowerCase().includes(needle))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return {
          total: list.length,
          conversations: list.slice(0, 200).map(publicView),
          brands: [...new Set([...store.conversations.values()].map((c) => c.brand))].sort(),
        };
      }
      if (path === '/api/ops/metrics') return { ...metrics(store.conversations.values()), sync: state.sync };
      if (path === '/api/ops/brands') {
        if (m === 'PUT') {
          const next = await readBody(req);
          const list = [next.default, ...Object.values(next.brands || {}).map((b) => ({ ...next.default, ...b }))];
          const valid = list.every((b) => b && ['friendly', 'formal'].includes(b.tone) && Array.isArray(b.actions) && Array.isArray(b.languages));
          if (!valid) throw new HttpError(400, 'each brand needs tone (friendly|formal), actions[] and languages[]');
          store.brands = next;
          store.save();
        }
        return store.brands;
      }
      if (m === 'POST' && path === '/api/ops/sync') {
        sync(); // runs in the background; progress shows in the header
        return { started: true };
      }
      if (m === 'POST' && path === '/api/ops/demo') {
        const { reason_code, language } = await readBody(req);
        if (!REASONS.includes(reason_code)) throw new HttpError(400, 'unknown reason_code');
        const key = await serverKey();
        const client = agent.clientFor(key);
        const made = await client.createTestNdr({ reason_code, language, customer_name: 'Demo Customer' });
        const awb = made?.awb || made?.data?.awb || made?.ndr?.awb;
        const ndr = (await client.getNdr(awb)) || made;
        const { conv: c } = agent.start(key, { ...ndr, language }, 'demo');
        return { id: c.id, awb: c.awb };
      }
      if ((p = path.match(/^\/api\/ops\/conversations\/([^/]+)(?:\/(\w+))?$/))) {
        const c = conv(p[1]);
        const action = p[2];
        if (m === 'GET' && !action) return { ...publicView(c), messages: c.messages, timeline: c.timeline, draft: c.draft, amount: c.amount, remark: c.remark };
        if (m === 'GET' && action === 'receipt') return receipt(c, store.ledger);
        if (m !== 'POST') throw new HttpError(405, 'method not allowed');
        if (c.status === 'opted_out') throw new HttpError(409, 'customer opted out; no further messages allowed');
        if (action === 'takeover') { c.status = 'takeover'; agent.event(c, 'takeover.start', 'desk took over'); }
        else if (action === 'release') { c.status = 'open'; c.stage = 'collecting'; c.draft = {}; agent.event(c, 'takeover.end', 'returned to agent'); }
        else if (action === 'message') {
          const { text } = await readBody(req);
          if (c.status !== 'takeover') throw new HttpError(409, 'take over the conversation first');
          if (!String(text || '').trim()) throw new HttpError(400, 'text is required');
          if (PROMISE.test(text)) throw new HttpError(422, 'Blocked: messages may not mention discounts, refunds or free delivery.');
          agent.push(c, 'ops', String(text).slice(0, 1000));
        } else if (action === 'remind') {
          if (!agent.remind(c, { voice: false })) throw new HttpError(409, 'a reminder was already sent, or the conversation is not open');
        } else if (action === 'call') agent.queueCall(c);
        else throw new HttpError(404, 'unknown action');
        return { ok: true, status: c.status };
      }
    }
    throw new HttpError(404, 'not found');
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const headers = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
    try {
      const page = req.method === 'GET' && (url.pathname.startsWith('/chat/') ? ['chat.html', 'text/html'] : PAGES[url.pathname]);
      if (page) {
        res.writeHead(200, { ...headers, 'content-type': `${page[1]}; charset=utf-8` });
        return res.end(await readFile(new URL(`../public/${page[0]}`, import.meta.url)));
      }
      const data = await route(req, url);
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 502;
      if (status >= 500) log('http.error', { path: url.pathname, error: err.message });
      res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  return { server, sync, serverKey };
}

async function main() {
  const store = new Store();
  await store.load();
  const agent = new Agent({ store });
  const { server, sync, serverKey } = createApp({ store, agent });

  server.listen(config.port, () => log('server.started', { port: config.port, evalHooks: config.evalHooks }));
  setInterval(() => agent.sweep(config.reminderMinutes), 15000);
  setInterval(() => agent.retryPending().catch((e) => log('retry.error', { error: e.message })), 30000);
  if (config.pollSeconds > 0) setInterval(sync, config.pollSeconds * 1000);

  try {
    const key = await serverKey();
    if (config.publicUrl) await agent.clientFor(key).registerWebhook(`${config.publicUrl}/api/webhooks/tms`);
  } catch (err) {
    log('startup.tms', { error: err.message });
  }
  await sync();
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
