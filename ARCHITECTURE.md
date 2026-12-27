# Architecture

## Diagram
```mermaid
flowchart LR
  TMS[(Dellivery TMS)] -- poll and webhook --> S[server.js]
  S --> A[agent.js state machine]
  C[Customer web chat and browser voice] <--> S
  T[Automated test hooks] --> S
  A --> R[nlu.js, address.js, dates.js]
  A -. unclear messages, masked .-> L[Gemini]
  A -- idempotent writes via tms.js --> TMS
  A --> D[(Store: memory, disk, optional Upstash)]
  O[Ops console] <--> S
```

## Conversation states
`stage`: collecting -> confirming -> done.
`status`: open, resolved, pending_write, closed, handoff, takeover, opted_out.

## Data model
| Record | Fields |
|---|---|
| Conversation | id, tenantId, awb, ndrId, brand, reason, lang, status, stage, draft, outcome, masked name and phone, messages[], timeline[], token counts, timestamps |
| Ledger entry (one per tenant, NDR, action) | idempotency key, status (sending, pending, done), action, body, conversationId |
| Opt-out set | hash of tenant and phone |
| Brand settings | tone, allowed actions, languages |

TMS keys are held in memory only and are never saved or logged.

## How a write stays single
1. The key is a hash of tenant, AWB, NDR, action and body.
2. Every retry sends that key in `Idempotency-Key`, so a lost response is safe.
3. The ledger refuses a second, different re-attempt and sends it to the desk.
4. Messages for one conversation are processed one at a time.

## Rate limit
30 requests a minute per key. The client allows 28 in any 60 seconds, and sync pauses between pages so desk actions are not starved.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| Rules first, model second | Predictable, free, addresses stay on the server | Unusual phrasing may reach the desk |
| Fixed reply templates | No invented promises | Less natural |
| One process, snapshot storage | Simple to build and explain | Cannot run several copies; needs a database for production |
| Web chat, browser voice | No WhatsApp or telephony approval needed | Not the real channels |
| Outreach capped (default 60) | Readable demo queue | Production would contact every NDR |
