> **Start here:** [HANDOVER.md](HANDOVER.md) explains the portable deployment and everything that changed in this repository.

# Busola web pricing candidate

The public demo searches connected firm/supplier APIs first and falls back to public websites when no valid request-matched API quote is available. All ten travel categories use the same source-neutral web pipeline; no supplier-domain allowlist limits discovery.

Public pages are read using the existing server-side Firecrawl integration, with a bounded rendered-page/browser fallback. API access remains an extension point: see `src/lib/supplier-api-registry.ts`. Register a firm adapter from a server startup module; no chat-plugin credentials or accounts are automatically connected.

Published prices retain the exact currency, amount, From qualifier, basis, conditions, source URL, and observation time. They are not guaranteed date-specific availability or booking totals. Pages with no readable price remain source links. No mock inventory fills a failed public lookup. Mock adapters remain available for explicit local development with public preview disabled and supplier mode mock.

Each public request has bounded work. Search cannot cover every page on the internet, bypass access restrictions, or guarantee a price exists. Dynamic checkout/date selection and authenticated booking are outside this implementation. Read-only browser escalation does not purchase or log in.

Build and start only through `node scripts/sandbox.mjs build|start`. The build receipt guards source/public-flag identity. Do not edit an active build. The implementation/review/cutover packet is `/Users/atescivitci/cammy/_artifacts/busola-real-pricing-20261029`.


## Public web itinerary release — 6 November 2026

Branch: `ates/trip-planner-20261106`. Public sandbox: https://busola-sandbox.simplesmartai.io/

The public conversation collects only missing trip details and folds traveler-authored corrections into a persistent browser-scoped brief. It assembles flight, stay, airport travel and activity costs from actual public pages, preserves a protected activity during a budget revision, and restores the conversation and plan after reload. Search eligibility is not limited to named suppliers. Existing API integration interfaces remain available; Coral is not required for this demo.

Prices are evidence-backed advertised planning estimates unless the public source establishes exact dates and party. One-way fares, whole-party rates, room/night quantities and exchange rates retain their distinct bases. Forums, supplements, city guides and unknown prices must not become whole-trip quotes. A saved plan is not a reservation. Traveler checkout takes place with the supplier.

Public pages can be read directly and, when needed, through an isolated system Chrome worker (`scripts/public-price-browser.mjs`), which uses no traveler browser profile. An optional structured locator uses the existing qualified model route and accepts only locally verified literal page evidence; model failure does not invent a price. A business upgrade requires genuinely comparable supported fares and keeps the whole estimated trip within budget.

Run `npm test`, `npm run typecheck`, then the existing supported `npm run sandbox:build` / `npm run sandbox:start` lifecycle with a separately provisioned `.env.sandbox`. Node26 was used for the deployed SQLite runtime. The existing host configuration supplies routing and provider credentials; none are included here. Chrome must be installed for the optional rendered-page reader. Four inherited router fixtures remain explicitly tracked in `docs/WATCH-LIST.md`; do not call the entire suite green.

Exact deployment and live source/timing proof is recorded outside the app in `/Users/atescivitci/cammy/_artifacts/busola-trip-planner-20261106`. Preserve the previous frozen release and stable SQLite state for rollback.


## Configuration (runtime-config layer)

All secrets and service addresses are read through `src/lib/runtime-config.mjs`. For each secret, an environment variable of the same name wins; otherwise the file named by `BUSOLA_SECRETS_FILE` is read (`CAMMY_SECRET_VAULT_PATH` still works). There is no default secrets path. Service addresses (`BUSOLA_BRAIN_URL`, `BUSOLA_SMS_URL`, etc.) default to the original single-host loopback ports.

See `.env.example` for every setting, and run `npm run config:check` to see what is configured (values are never printed). For the local sandbox, put `BUSOLA_SECRETS_FILE` and any service URLs in `.env.sandbox`; keep secret values in the secrets file, outside the repository.

### AI gateway

The AI endpoint is configurable (`src/lib/llm-gateway.mjs`): set `BUSOLA_LLM_URL`, `BUSOLA_LLM_MODEL` and the secret `BUSOLA_LLM_API_KEY` to use any OpenAI-compatible provider, with an optional `BUSOLA_LLM_FALLBACK_*` gateway. The original Headroom/OmniRoute address and route are still supported and automatically use the `omniroute` profile, which keeps its provider-identity checks and Headroom tags. The app serves requests whenever any valid gateway is configured.

## Deployment

To run Busola on a server (or locally in Docker), see [deploy/README.md](deploy/README.md): `./deploy/setup.sh` asks a few questions and starts everything.
