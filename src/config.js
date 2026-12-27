// All settings come from environment variables so nothing secret lives in the repo.
const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(env.PORT, 3000),
  tmsBaseUrl: (env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
  tmsApiKey: env.TMS_API_KEY || '',
  evalHooks: ['1', 'true'].includes(String(env.EVAL_HOOKS || '').toLowerCase()),
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  opsPassword: env.OPS_PASSWORD || '',
  geminiApiKey: env.GEMINI_API_KEY || '',
  geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  dataDir: env.DATA_DIR || './data',
  upstashUrl: env.UPSTASH_REDIS_REST_URL || '',
  upstashToken: env.UPSTASH_REDIS_REST_TOKEN || '',
  reminderMinutes: num(env.REMINDER_MINUTES, 30),
  pollSeconds: num(env.POLL_SECONDS, 300),
  autoOutreachLimit: num(env.AUTO_OUTREACH_LIMIT, 60),
  syncPageDelayMs: num(env.SYNC_PAGE_DELAY_MS, 4000), // leaves room for desk actions
  rateLimitPerMinute: num(env.TMS_RATE_LIMIT, 28), // TMS allows 30; keep headroom

  // Cost model (assumptions, override with env and state them to finance).
  usdInr: num(env.USD_INR, 85),
  llmInputUsdPerM: num(env.LLM_INPUT_USD_PER_M, 0.3),
  llmOutputUsdPerM: num(env.LLM_OUTPUT_USD_PER_M, 2.5),
  messagingInrPerConversation: num(env.MESSAGING_INR_PER_CONVERSATION, 0.15),
};
