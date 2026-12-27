# Discovery note: Dellivery NDR rescue pilot

## Problem
About 18% of cash-on-delivery shipments fail on the first attempt. A 40-person desk in Gurugram calls customers from a spreadsheet, reaches about 35% of them, and usually gets there after the parcel is already marked for return. Each return (RTO) costs the brand INR 150 to 200, and brands are leaving.

## Users
| User | Need |
|---|---|
| Customer | Fix the delivery quickly, in their own language, and stop messages when asked |
| NDR desk (Fatima) | Handle only the hard cases, see the full history, take over at any time |
| Ops head (Ritu) | See how many shipments were rescued and what each rescue costs |
| TMS team (Karan) | No double re-attempts, no hammering of a slow legacy API |
| Brand | No promises of refunds or discounts in its name |

## Today's process
1. Courier fails to deliver and records a reason code; the TMS raises an NDR.
2. The desk exports NDRs to a spreadsheet and calls customers one by one.
3. Outcomes are typed back into the TMS by hand. Unreached customers drift to RTO.

Sandbox data (2,000 NDRs): not reachable 38%, address issue 23%, asked for later 14%, refused or not ordered 13%, cash not ready 12%. All are COD.

## Success metrics (4 weeks, pilot brands)
| Metric | Definition | Baseline | Target |
|---|---|---|---|
| RTO rate | returns / shipments | 31% | below 24% |
| Re-attempt success | delivered / re-attempts booked | measure in week 1 | above 70% |
| Time to resolve | median, first message to TMS write | hours to days | under 2 hours |
| Time to first contact | failed attempt to first message | not measured | under 30 minutes |
| Cost per rescue | (model + messaging) / rescued | not measured | under INR 10 |
| Guardrails | double bookings, messages after STOP, promises made | - | zero |

The console reports "rescued" as a confirmed new slot, address or prepaid switch. That is a leading indicator only. True RTO and delivery success need courier delivery scans, which the sandbox does not provide.

## Scope
- Ingest NDRs by polling (all pages), with the webhook as a speed-up, because the webhook drops events.
- One chat conversation per failed shipment in English, Hinglish, Hindi and Tamil.
- Outcomes: new slot, corrected address with pincode check and landmark, switch to prepaid, confirmed return, opt-out.
- Confirm before every write, one reminder, then hand to the desk.
- Console: queue, filters, conversation, timeline, takeover, metrics, per-brand settings.

## Not in scope, and why
- **Real WhatsApp:** needs a business account and template approval, which does not fit in 5 days. The web chat uses the same message flow.
- **Real phone calls:** the voice bonus is a browser call simulation, not telephony.
- **Payments:** the TMS sends the payment link; we only switch the mode.
- **Refunds, discounts, compensation:** forbidden by legal and brands.
- **Arguing about "I never ordered":** one check that someone at home did not order it, then return.

## Key decisions
- **Rules first, model second.** Rules handle the common phrasings at no cost and behave predictably. The model only labels unclear messages and never writes customer text.
- **Templates for all replies,** so no promise can be invented.
- **Addresses are parsed on our server,** so they never reach a third-party model.
- **Ambiguity goes to a person** rather than to a write.

## Risks
| Risk | Mitigation |
|---|---|
| Lost response causes a second re-attempt | Same Idempotency-Key on every retry; local ledger; a different second re-attempt goes to the desk |
| TMS outage | Backoff and retry; customer is told the request is noted, not done |
| 30 requests/minute | Shared sliding-window limiter at 28; outreach reads each page once |
| Misread message causes a wrong write | Explicit confirmation step; "no" is checked before "yes" |
| Unseen phrasing | Model fallback, redirect, then desk after 3 unclear messages |
| Accuracy overstated | The 300 samples were used to tune the rules; measure real accuracy on live chats in week 1 |
| PII leak | Masked in logs, model prompts and console; TMS keys never saved |
| Public console | Set OPS_PASSWORD before real customer data |
| State lost on restart | Snapshot to Redis; a database is needed for production |
