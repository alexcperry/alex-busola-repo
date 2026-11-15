# Busola workflow: live status and target design

Recorded November 14, 2026 (America/New_York).

## Live verified path

```mermaid
flowchart TD
 U["Traveler: text or voice"] --> A["LIVE · Busola conversation + trip state"]
 A <--> M["LIVE · One Brain shared brief
Opt-in, scoped read/write + version readback"]
 A --> H["LIVE · Headroom :8791
Context processing + cache; no forced bypass"]
 H --> O["LIVE · OmniRoute :20128
Central task-aware model selection"]
 O --> S["LIVE · Eligible models ranked by
fitness, capabilities, health, quota, latency and policy"]
 S --> R["Selected model: reason, ask, search or revise"]
 R --> T["LIVE · Busola travel tools"]
 T --> W["LIVE · Public source search + HTML reads"]
 W --> B["LIVE · Browserbase browser reader
Local Chrome fallback when safe"]
 W --> E["LIVE · Evidence + price parsing
source URL, amount, basis, timestamp"]
 B --> E
 E --> H
 R --> V["LIVE · Validate itinerary
dates, nights, budget, protected tour, evidence"]
 V -->|contradiction| H
 V -->|valid| P["LIVE · Itinerary + price links + reply"]
 P --> U
 A --> C["LIVE · Budget change / resume
Reuse fresh sources; preserve protected items"]
 C --> H
 O --> F["LIVE · Deadline / failure handling
Central recovery; app retains resumable state"]
 F --> A
 P -.-> N["NOT VERIFIED · Supplier-confirmed booking
No automatic purchase proof"]
 classDef live fill:#e4f3f2,stroke:#087f85,color:#102745;
 classDef limit fill:#fff3d1,stroke:#b78a22,color:#102745;
 class A,M,H,O,S,R,T,W,B,E,V,P,C,F live;
 class N limit;
```

## Evidence and limits

- Active release: `/Users/atescivitci/cammy/busola-sandboxes/releases/busola-routing-contract-20261114`; build `msGiDvpKH7iZmhHDIwDMa`; application source commit `6951320`, evidence through `6c13254`.
- Public app authenticated HTTP 200 rechecked; anonymous HTTP 401 is the login gate. Headroom health reports healthy/ready and OmniRoute `/api/monitoring/health` reports healthy. Health is not a fresh conversation test.
- Last full public trip test: May 11–20, 2027, London–Lisbon–Madrid–London, three adults, double/single rooms, four Lisbon nights and five Madrid nights. All 10 published price components and source links; €5,500→€5,250 after reload retains exact Alfama product. Initial 17.008s, revision 21.564s; revision source search 0ms. Warm model cache, not a cold benchmark. 667 tests and typecheck pass.
- Browserbase is wired into the actual app reader; real page read 4.89s, session independently confirmed closed. Direct HTML is used when adequate; this does not mean Browserbase served every itinerary component.
- One Brain public brief writes independently read back with exact version and content digest. Existing memory opt-in is respected; browser identity is scoped, not a verified cross-device account link. Shared quote prices are not treated as fresh inventory.
- Headroom’s built-in memory is disabled; the Busola One Brain adapter is a distinct live integration. Headroom handles context; OmniRoute selects models. No client pins or forced Headroom bypass. Router build stamps no longer gate Busola inference.
- Direct grading of response intelligence is not verified. Published starting prices are estimates, not guaranteed exact-date quotes. Supplier-confirmed bookings, payment execution and every wider specialist capability in the target drawing are not verified live.
- The editable full target workflow and model-selection zoom accompany this live-only flow. Target cards do not imply deployed specialist agents.

## Durable evidence

`/Users/atescivitci/cammy/_artifacts/busola-routing-contract-20261114/`: final-public-sanitized.json, RELEASE-RECEIPT.json, app-browser-proof.json, one-brain-final-public-exact-readback.json; source repository docs/releases/2026-11-14-routing-contract contains copies.
