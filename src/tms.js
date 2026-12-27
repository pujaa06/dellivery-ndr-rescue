// TMS client: per-key rate limiting, retries with backoff, pagination, idempotent writes.
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { log } from './mask.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 24);

export class TmsError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

// Sliding window: never more than `limit` calls in any 60 seconds for one key.
export class RateLimiter {
  constructor(limit, windowMs = 60000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.calls = [];
    this.queue = Promise.resolve();
  }
  take() {
    const run = async () => {
      for (;;) {
        const now = Date.now();
        this.calls = this.calls.filter((t) => now - t < this.windowMs);
        if (this.calls.length < this.limit) return void this.calls.push(now);
        await sleep(this.windowMs - (now - this.calls[0]) + 5);
      }
    };
    return (this.queue = this.queue.then(run));
  }
}

const limiters = new Map(); // shared by every client that uses the same key

export class TmsClient {
  constructor(apiKey, { baseUrl = config.tmsBaseUrl, maxAttempts = 7, timeoutMs = 8000, baseDelayMs = 300 } = {}) {
    Object.assign(this, { apiKey, baseUrl, maxAttempts, timeoutMs, baseDelayMs });
    const id = hash(baseUrl + apiKey);
    if (!limiters.has(id)) limiters.set(id, new RateLimiter(config.rateLimitPerMinute));
    this.limiter = limiters.get(id);
  }

  async request(method, path, { body, idempotencyKey } = {}) {
    let lastError;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      await this.limiter.take();
      let retryAfterMs = 0;
      try {
        const headers = { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' };
        // The SAME key is sent on every retry, so a write whose response was lost is not applied twice.
        if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
        const res = await fetch(this.baseUrl + path, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
        if (res.ok) return data;
        if (res.status !== 429 && res.status < 500) throw new TmsError(`TMS ${res.status}`, res.status, data);
        retryAfterMs = Number(res.headers.get('retry-after') || 0) * 1000;
        lastError = new TmsError(`TMS ${res.status}`, res.status, data);
      } catch (err) {
        if (err instanceof TmsError && err.status < 500 && err.status !== 429) throw err;
        lastError = err;
      }
      log('tms.retry', { method, path: path.split('?')[0], attempt, error: lastError.message });
      if (attempt < this.maxAttempts) {
        await sleep(Math.max(retryAfterMs, Math.min(this.baseDelayMs * 2 ** (attempt - 1), 5000) + Math.random() * this.baseDelayMs));
      }
    }
    throw lastError;
  }

  // Response field names are read defensively because the docs are thin.
  static items(data) {
    if (Array.isArray(data)) return data;
    return data?.data || data?.items || data?.events || data?.ndr || data?.results || (data?.awb ? [data] : []);
  }
  static nextPage(data) {
    return data?.next_page ?? data?.pagination?.next_page ?? data?.meta?.next_page ?? null;
  }

  async listNdr({ status = 'open', page = 1, perPage = 50 } = {}) {
    const data = await this.request('GET', `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`);
    return { items: TmsClient.items(data), nextPage: TmsClient.nextPage(data) };
  }

  async *allNdr(status = 'open') {
    for (let page = 1; page; ) {
      const { items, nextPage } = await this.listNdr({ status, page });
      yield* items;
      page = nextPage;
    }
  }

  async getNdr(awb) {
    for (const status of ['open', 'closed']) {
      const data = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}&status=${status}`);
      const found = TmsClient.items(data).find((e) => e.awb === awb);
      if (found) return found;
    }
    return null;
  }

  getShipment(awb) {
    return this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  async checkPincode(pincode) {
    try {
      const data = await this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
      const flag = data?.serviceable ?? data?.is_serviceable ?? data?.data?.serviceable ?? true;
      return { serviceable: Boolean(flag), city: data?.city || data?.data?.city || null };
    } catch (err) {
      if ([400, 404, 422].includes(err.status)) return { serviceable: false, city: null };
      throw err;
    }
  }

  write(awb, action, body, idempotencyKey) {
    return this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/${action}`, { body, idempotencyKey });
  }

  createTestNdr(body) {
    return this.request('POST', '/v1/sandbox/ndr', { body });
  }

  registerWebhook(url) {
    return this.request('POST', '/v1/webhooks', { body: { url } });
  }

  static async createTenant(name, baseUrl = config.tmsBaseUrl) {
    const anonymous = new TmsClient('new-tenant', { baseUrl });
    const data = await anonymous.request('POST', '/v1/sandbox/tenants', { body: { name } });
    const key = data?.api_key || data?.key || data?.token || data?.tenant?.api_key;
    if (!key) throw new Error('TMS did not return an API key');
    return key;
  }
}
