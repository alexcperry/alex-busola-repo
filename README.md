# Busola web pricing candidate

The public demo searches connected firm/supplier APIs first and falls back to public websites when no valid request-matched API quote is available. All ten travel categories use the same source-neutral web pipeline; no supplier-domain allowlist limits discovery.

Public pages are read using the existing server-side Firecrawl integration, with a bounded rendered-page/browser fallback. API access remains an extension point: see `src/lib/supplier-api-registry.ts`. Register a firm adapter from a server startup module; no chat-plugin credentials or accounts are automatically connected.

Published prices retain the exact currency, amount, From qualifier, basis, conditions, source URL, and observation time. They are not guaranteed date-specific availability or booking totals. Pages with no readable price remain source links. No mock inventory fills a failed public lookup. Mock adapters remain available for explicit local development with public preview disabled and supplier mode mock.

Each public request has bounded work. Search cannot cover every page on the internet, bypass access restrictions, or guarantee a price exists. Dynamic checkout/date selection and authenticated booking are outside this implementation. Read-only browser escalation does not purchase or log in.

Build and start only through `node scripts/sandbox.mjs build|start`. The build receipt guards source/public-flag identity. Do not edit an active build. The implementation/review/cutover packet is `/Users/atescivitci/cammy/_artifacts/busola-real-pricing-20261029`.
