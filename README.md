# Dellivery NDR Rescue

An agent that reaches customers after a failed cash-on-delivery attempt, fixes the problem over a WhatsApp-style chat in their language, and writes the result back to the transport management system (TMS).

**Live app:** https://dellivery-ndr-rescue-t6vz.onrender.com
**Test login:** none needed. The ops console and customer chat open without a password.
**Documents:** [Discovery note](docs/discovery.md) · [Architecture](ARCHITECTURE.md)

## Try it in two minutes
1. Open the live app. Pick a failure reason and language, then press **Create test NDR**.
2. Press **Open customer chat** and reply as the customer: `tomorrow evening`, then `yes`.
3. Back in the console, open **Timeline** and **Decision receipt** for that shipment.

The free host may take a short while to respond after being idle.

## Results from the live app
**Ops console:** live queue, metrics and the conversation for one shipment. The queue also shows reminders sent in English, Hindi and Tamil to customers who had not replied.

![Ops console with live queue and metrics](docs/screenshots/console.png)

**Customer chat in Hindi:** a refused order. The agent checks before returning the parcel, then confirms once the customer agrees.

<img src="docs/screenshots/chat-hindi.png" alt="Customer chat in Hindi confirming a return" width="420">

**Customer chat in English:** day, time slot and an explicit Yes before anything is booked. A second Yes does not book again.

<img src="docs/screenshots/chat-english.png" alt="Customer chat booking a re-delivery after confirmation" width="420">

**Timeline:** every step is recorded. Here the rules did not recognise a reply, the model classified it as unclear, and the agent steered the customer back to the delivery.

![Shipment timeline showing the model fallback and redirect](docs/screenshots/timeline.png)

These screenshots come from test shipments in the TMS sandbox, not real customers.

## What it does
- Reads NDRs from the TMS by polling every page, with a webhook as a speed-up.
- Opens a conversation suited to each failure reason, in English, Hinglish, Hindi or Tamil.
- Collects a new delivery slot, a corrected address with pincode and landmark, a switch to prepaid, or a return.
- Reads the details back and writes to the TMS only after the customer confirms.
- Gives the ops desk a live queue, filters, takeover, timelines, reports and per-brand settings.

## Requirements and status
| ID | Requirement | Status | Code |
|---|---|---|---|
| M1 | Discovery note | Done | `docs/discovery.md` |
| M2 | Retries, backoff, rate limit, pagination, idempotent writes | Done | `src/tms.js` |
| M3 | Conversation agent, reminder, polite close | Done | `src/agent.js`, `src/nlu.js`, `src/address.js`, `src/dates.js` |
| M4 | TMS write-back and per-shipment timeline | Done | `src/agent.js` |
| M5 | Ops console with takeover and metrics | Done | `public/`, `src/metrics.js` |
| M6 | PII masking, no promises, STOP | Done | `src/mask.js`, `src/llm.js`, `src/messages.js` |
| G1 | Eval harness and cost per rescue | Done | `eval/run.js`, `src/metrics.js` |
| G2 | Per-brand tone, actions, languages | Done; tone changes the English and Hinglish greeting only | `config/brands.json` |
| Bonus | Pincode serviceability check | Done | `src/tms.js`, `src/agent.js` |
| Bonus | Hindi and Tamil script replies | Done | `src/messages.js` |
| Bonus | Outbound voice call | Browser simulation: the open chat page rings and speaks. No telephone network | `public/chat.js` |
| Extra | Decision receipt | Done | `src/receipt.js` |

**Decision receipt:** for any shipment, one tab shows what the customer wrote, what the agent understood, what was sent to the TMS with which idempotency key, and four checks. It can be copied as an incident report.

## Automated test endpoints
Enabled with `EVAL_HOOKS=1`.

| Method and path | Body | Returns |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb", "tms_api_key"}` | `{"conversation_id", "messages": [{"text"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages": [{"text"}]}`, after any write-back attempt |

## Reliability and safety
- Each write carries an `Idempotency-Key` that stays the same across retries, so a lost response does not book twice.
- A second, different re-attempt for the same failed delivery goes to the desk.
- If the TMS stays unavailable, the write is held as pending and the customer is not told it is done.
- The client stays under the limit of 30 requests a minute per key.
- Replies are fixed templates, so the agent cannot offer a refund or discount.
- Phone numbers are masked, and messages that look like an address are not sent to the model.
- `STOP` opts the customer out and is written to the TMS.
- Complaints and call requests after a booking go to the desk.

## Testing
```
npm test       # 20 tests, against a mock TMS
npm run eval   # the 300 sample conversations
```
The eval scores **300/300 with no duplicate writes** against a mock TMS that fails 15% of requests and loses 20% of write responses, with the model switched off. The rules were tuned on these samples, so this is a regression check, not a prediction of live accuracy.

## Cost per rescued shipment
Model token cost plus an assumed INR 0.15 messaging charge for each contacted shipment, divided by rescued shipments. The eval run comes to about INR 0.25. A live console with many unanswered chats shows more. Replace the assumed charge with the actual WhatsApp rate before using the figure.

## Setup
Requires Node.js 20 or later. There are no third-party packages.

```
git clone https://github.com/pujaa06/dellivery-ndr-rescue.git
cd dellivery-ndr-rescue
npm start            # http://localhost:3000, against the TMS sandbox
```
To run offline, start `npm run mock` in one terminal, then start the app with `TMS_BASE_URL=http://127.0.0.1:4000`.

### Environment variables
Set these in the shell or the host's settings. [.env.example](.env.example) lists the common ones; the app does not load a `.env` file.

| Variable | Purpose | Default |
|---|---|---|
| `TMS_API_KEY` | Sandbox key for the console | a new one is created at each start |
| `EVAL_HOOKS` | `1` enables the test endpoints | off |
| `GEMINI_API_KEY` | Model for messages the rules do not understand | off |
| `GEMINI_MODEL` | Model name | `gemini-3.5-flash-lite` |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Keeps state across restarts | local file |
| `OPS_PASSWORD` | Protects the console | none |
| `AUTO_OUTREACH_LIMIT` | Shipments messaged automatically | 60 |
| `REMINDER_MINUTES` | Wait before the reminder, and again before desk handoff | 30 |
| `POLL_SECONDS` | How often NDRs are polled | 300 |

## Project layout
```
src/      server, agent, TMS client, language rules, safety, storage
public/   ops console and customer chat
config/   brand settings
docs/     discovery note
eval/     sample conversations and eval harness
test/     automated tests and mock TMS
scripts/  TMS response probe
data/     sample NDR events for the mock TMS
```

## Known limits
- One server process with snapshot storage; production needs a database.
- TMS keys sent to the test endpoints are held in memory only, so those conversations cannot write after a restart.
- No real WhatsApp or telephony. Speech recognition for the voice call needs a browser that supports it.
- The console is open for review. Set `OPS_PASSWORD` before using real customer data.

## AI usage log
| Tool | Used for |
|---|---|
| Claude (Anthropic) | took help for the application code, tests and documents from the client brief and pilot pack |
| Gemini, at run time | Classifies messages the rules do not understand; never writes replies |
| Chatgpt | For planning the architecture , test cases , approach |

