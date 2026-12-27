// In-memory state with a snapshot to disk, and optionally to free Upstash Redis so it survives redeploys.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';
import { log } from './mask.js';

export class Store {
  constructor({ persist = true } = {}) {
    this.persist = persist;
    this.conversations = new Map();
    this.optedOut = new Set(); // hashed phone numbers, per tenant
    this.ledger = new Map(); // idempotency record: "tenant:awb:action" -> { key, status, at }
    this.brands = JSON.parse(readFileSync(new URL('../config/brands.json', import.meta.url), 'utf8'));
    this.timer = null;
  }

  brand(name) {
    return { ...this.brands.default, ...(this.brands.brands?.[name] || {}) };
  }

  snapshot() {
    return JSON.stringify({
      conversations: [...this.conversations.values()],
      optedOut: [...this.optedOut],
      ledger: [...this.ledger],
      brands: this.brands,
    });
  }

  restore(json) {
    const s = JSON.parse(json);
    this.conversations = new Map(s.conversations.map((c) => [c.id, c]));
    this.optedOut = new Set(s.optedOut);
    this.ledger = new Map(s.ledger);
    this.brands = s.brands || this.brands;
  }

  async upstash(command) {
    const res = await fetch(config.upstashUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.upstashToken}` },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(8000),
    });
    return (await res.json()).result;
  }

  async load() {
    if (!this.persist) return;
    try {
      const json = config.upstashUrl
        ? await this.upstash(['GET', 'ndr-state'])
        : await readFile(`${config.dataDir}/state.json`, 'utf8');
      if (json) this.restore(json);
    } catch (err) {
      if (err.code !== 'ENOENT') log('store.load_failed', { error: err.message });
    }
  }

  save() {
    if (!this.persist || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      try {
        if (config.upstashUrl) return void (await this.upstash(['SET', 'ndr-state', this.snapshot()]));
        mkdirSync(config.dataDir, { recursive: true });
        writeFileSync(`${config.dataDir}/state.tmp`, this.snapshot());
        renameSync(`${config.dataDir}/state.tmp`, `${config.dataDir}/state.json`);
      } catch (err) {
        log('store.save_failed', { error: err.message });
      }
    }, config.upstashUrl ? 5000 : 500);
  }
}
