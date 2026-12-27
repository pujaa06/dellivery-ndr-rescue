// A local stand-in for the Dellivery TMS, built from its documentation.
// It can fail randomly and can "lose" the response to a write that succeeded.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function loadEvents(file = new URL('../data/ndr_events.sample.jsonl', import.meta.url)) {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
}

export function createMockTms({ events = loadEvents(), failRate = 0, lostRate = 0, random = Math.random } = {}) {
  const state = { events: events.map((e) => ({ ...e, status: 'open' })), writes: [], seen: new Map(), requests: 0 };
  let seq = 0;

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    state.requests++;
    if (url.pathname === '/v1/sandbox/tenants') return send(200, { api_key: `mock-${++seq}` });
    if (!req.headers.authorization) return send(401, { error: 'no key' });
    if (random() < failRate) return send(500, { error: 'flaky' });

    let m;
    if (url.pathname === '/v1/ndr') {
      const awb = url.searchParams.get('awb');
      const list = state.events.filter((e) => (awb ? e.awb === awb : true) && e.status === (url.searchParams.get('status') || 'open'));
      const page = Number(url.searchParams.get('page') || 1);
      const per = Number(url.searchParams.get('per_page') || 50);
      return send(200, { data: list.slice((page - 1) * per, page * per), next_page: page * per < list.length ? page + 1 : null });
    }
    if ((m = url.pathname.match(/^\/v1\/pincodes\/(.+)$/))) {
      const ok = /^[1-9]\d{5}$/.test(m[1]) && !m[1].startsWith('9');
      return send(ok ? 200 : 404, { pincode: m[1], serviceable: ok });
    }
    if (url.pathname === '/v1/sandbox/ndr') {
      const n = ++seq;
      const event = {
        ndr_id: `NDRDEMO${n}`, awb: `DLVDEMO${1000 + n}`, brand: 'boAt', reason_code: body.reason_code, attempt_no: 1,
        attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 899, courier_remark: 'demo', status: 'open',
        customer: { name: body.customer_name || 'Demo', phone: `90000${String(10000 + n)}`, preferred_language: body.language || null },
        address: { line1: '1, Demo Street', city: 'Bengaluru', pincode: '560038' },
      };
      state.events.unshift(event);
      return send(200, event);
    }
    if (url.pathname === '/v1/webhooks') return send(200, { ok: true });
    if ((m = url.pathname.match(/^\/v1\/shipments\/([^/]+)(?:\/([\w-]+))?$/))) {
      const [, awb, action] = m;
      if (!action) return send(200, { awb, timeline: state.writes.filter((w) => w.awb === awb) });
      const key = req.headers['idempotency-key'];
      if (key && state.seen.has(key)) return send(200, state.seen.get(key));
      const result = { ok: true, awb, action };
      state.writes.push({ awb, action, body, key });
      if (key) state.seen.set(key, result);
      if (random() < lostRate) return send(500, { error: 'response lost after write' });
      return send(200, result);
    }
    send(404, { error: 'not found' });
  });

  return {
    server,
    state,
    listen: (port = 0) => new Promise((r) => server.listen(port, () => r(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  createMockTms({ failRate: 0.1, lostRate: 0.1 }).listen(4000).then((u) => console.log('mock TMS on', u));
}
