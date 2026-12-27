# Dellivery NDR Rescue

An agent that reaches customers after a failed delivery, on a WhatsApp-style chat in English, Hinglish, Hindi or Tamil, fixes the problem and writes the result back to the TMS. Node 20+, no third-party packages.

```
TMS (poll + webhook) -> orchestrator (src/agent.js) -> web chat / voice (public/chat.*)
        ^                        |
        +---- idempotent writes -+-> ops console (public/index.html)
```

**Live link:** add after deploying.
**Test logins:** none needed. The console and chat open without a password.
**Design:** see [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/discovery.md](docs/discovery.md).

## Try it
1. Open the live link, choose a reason and language, and press **Create test NDR**.
2. Press **Open customer chat** and reply as the customer, for example "tomorrow evening", then "yes".
3. Back in the console, read the **Timeline** and **Decision receipt** tabs.

## Feature status
| Feature | Status |
|---|---|
| M1 to M6 | Built; covered by local tests against a mock TMS |
| G1 eval harness and cost, G2 brand config | Built. Tone changes the English and Hinglish greeting only |
| Pincode serviceability check, Hindi and Tamil script replies | Built |
| Outbound voice call | Simulated in the browser: the open chat page rings and speaks. No telephone network |
| Real WhatsApp, payment collection | Not built |

## AI usage log
| Tool | Used for |
|---|---|
| Claude (Anthropic) | Wrote the application code, tests and documents from the client brief and pilot pack |
| Gemini (optional, at run time) | Labels customer messages the rules do not understand; never writes replies |

## Run locally
```
npm run mock                                   # terminal 1: flaky mock TMS on :4000
TMS_BASE_URL=http://127.0.0.1:4000 npm start   # terminal 2: http://localhost:3000
npm test
npm run eval                                   # 300 sample conversations
node scripts/probe.js                          # check the real sandbox's response shapes
```

## Environment
| Variable | Purpose |
|---|---|
| `TMS_API_KEY` | Sandbox key for the console. Created automatically if empty (a new one each restart) |
| `EVAL_HOOKS=1` | Enables `/api/eval/...` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional model fallback (default `gemini-3.5-flash-lite`) |
| `UPSTASH_REDIS_REST_URL`, `_TOKEN` | Optional: keeps state across redeploys |
| `OPS_PASSWORD` | Optional console password |
| `AUTO_OUTREACH_LIMIT` | NDRs messaged automatically (default 60) |
| `REMINDER_MINUTES` | Reminder delay, then same again before desk handoff (default 30) |
| `POLL_SECONDS` | NDR polling interval (default 300) |
| `SYNC_PAGE_DELAY_MS` | Pause between TMS pages during sync (default 4000) |

## Where each requirement lives
| Item | Code |
|---|---|
| M1 discovery | `docs/discovery.md` |
| M2 TMS client | `src/tms.js` |
| M3 agent | `src/agent.js`, `src/nlu.js`, `src/address.js`, `src/dates.js`, `src/messages.js` |
| M4 write-back, timeline | `Agent.writeBack`, `Agent.event` |
| M5 console | `public/`, `src/metrics.js` |
| M6 safety | `src/mask.js`, `PROMISE` check in `src/server.js`, templates |
| G1 eval, cost | `eval/run.js`, `src/metrics.js` |
| G2 brand config | `config/brands.json`, "Brand settings" tab |
| Bonus: pincode check | `TmsClient.checkPincode`, `Agent.collectAddress` |
| Bonus: Hindi and Tamil script | `src/messages.js` |
| Extra: decision receipt | `src/receipt.js`, console tab "Decision receipt" |
| Bonus: voice call (browser) | `Agent.queueCall`, `public/chat.js` |

## Eval result
`npm run eval` scores 300/300 with no duplicate writes, against a mock TMS that fails 15% of requests and loses 20% of write responses. The rules were tuned on these samples, so treat this as a regression check, not as expected live accuracy. The model is switched off in the eval.

## Cost per rescued shipment
Model tokens at configurable prices plus an assumed INR 0.15 messaging charge per contacted shipment (`MESSAGING_INR_PER_CONVERSATION`), divided by rescued shipments. Replace the assumption with the actual WhatsApp rate before quoting it to finance.

## Known limits
- Single server process; state is a snapshot, not a database.
- TMS keys sent to the eval hooks are kept in memory only, so those conversations cannot write after a restart.
- The voice call uses the browser's speech features; recognition works in Chrome and Edge.
