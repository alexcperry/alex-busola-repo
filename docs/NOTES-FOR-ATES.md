# Notes for Ates (working draft for the handover README)

Running notes on changes Ates should know about. To be turned into the final README.

## Baseline and merge

- This repo started from the handover baseline `f681ca9` (tag `busola-live-baseline-v2-20261115`).
- On 17 Dec 2026, Ates's work through `busola-speculative-adviser-20261216` (`b4bf636`, 46 commits) was merged in.
  Branches after that commit are not included.
- Merge conflicts were in 5 files. Resolutions:
  - `run-offline-tests.mjs`, `sandbox-config.mjs`: kept both sides' additions.
  - `busola-brain-memory.mjs`, `busola-profile-memory.mjs`: kept Ates's retry and error handling, with the
    configurable memory URL and namespace applied. Five new `namespace:NAMESPACE` lines in the profile file
    were also switched to `brainNamespace()`; they would otherwise have failed at runtime.
  - `busola-omniroute.mjs`: Ates's request function is kept intact as the `omniroute` gateway profile
    (`requestOmniRoute`). See "AI gateway" below.
- Tests after the merge: 1,540 of 1,540 pass on Node 26 (Mac). On Node 22, 7 tests in
  `test-travel-ai-agent.mjs` are cancelled ("Promise resolution is still pending"). The same 7 are cancelled on
  Ates's unmerged branch under Node 22, so this is a Node-version effect, not a merge problem.
- **Coordination:** new work should happen in this repo from now on (or be merged here regularly), or the two
  will keep diverging.

## Configuration layer (`src/lib/runtime-config.mjs`)

- All secrets are read in one place: an environment variable of the same name first, then the file named by
  `BUSOLA_SECRETS_FILE`. `CAMMY_SECRET_VAULT_PATH` is still accepted.
- **There is no default secrets path any more.** On Ates's machine, set `BUSOLA_SECRETS_FILE` or
  `CAMMY_SECRET_VAULT_PATH` in `.env.sandbox` to keep reading the existing vault.
- Service addresses are settings, with the old loopback ports as defaults: `BUSOLA_BRAIN_URL`, `BUSOLA_SMS_URL`,
  `BUSOLA_PHONE_URL`, `BUSOLA_STT_URL`, `BUSOLA_TTS_URL` and `BUSOLA_APP_URL`. `BUSOLA_OMNIROUTE_URL` covers
  quality feedback. Headroom's retrieve endpoint now follows the configured gateway's host.
- The memory namespace is configurable (`BUSOLA_BRAIN_NAMESPACE`, default `cammy`), so each client can have its own.
- `noise-input-broker.mjs` (LiveKit) read the vault path directly; it now uses the config layer.
  `SANDBOX_NOISE_CONFIG_PATH` still works as a dedicated file.
- `npm run config:check` lists what is configured and what is missing, without printing values.
- A test fails if `/Users/atescivitci` reappears in the application files.

## AI gateway (`src/lib/llm-gateway.mjs`)

- Any OpenAI-compatible provider can be configured: `BUSOLA_LLM_URL`, `BUSOLA_LLM_MODEL` and the secret
  `BUSOLA_LLM_API_KEY`. There is an optional fallback gateway (`BUSOLA_LLM_FALLBACK_*`).
- The original Headroom/OmniRoute address and route are recognised automatically as the `omniroute` profile
  and keep all of Ates's behaviour: foreground/background combos, streaming, Headroom retrieval, quality
  feedback and identity checks. `LOCAL_LLM_URL`/`LOCAL_LLM_MODEL` and the keys `OMNIROUTE_KEY_BUSOLA` and
  `OMNIROUTE_ENDPOINT_TOKEN` still work.
- **Deliberate behaviour change:** the app no longer refuses gateways other than Ates's. `sandboxEnabled()` and
  `sandbox-config.mjs` accept any valid gateway. Two tests that asserted the old restriction were rewritten for
  the new rule.
- Safety rules: https is required unless the gateway is on the same machine, credentials are not allowed in the
  URL, and the foreground combo cannot be configured as the base route.
- Fallback is tried only when the first gateway is unreachable, returns an HTTP error or has no key. It is never
  tried after an integrity failure or once content has been published to the traveller.
- The standard profile includes Ates's portable improvements: coalescing adjacent messages, stating the output
  contract when the provider can't enforce a schema, and accepting complete JSON cut off at the token limit.
  Streaming callers get one final snapshot.

## Docker deployment (`deploy/`)

- `./deploy/setup.sh` asks for the address, login and AI provider, writes the private `deploy/busola.env` and
  `deploy/caddy.env` files (git-ignored), and runs `docker compose up -d --build`.
- There are two containers. `caddy` is the only public entrance: HTTPS, basic auth, origin checks, size limits,
  and admin/monitor blocked. `app` is never exposed. Trips persist in the `busola-data` volume.
- `deploy/Caddyfile` is adapted from `docs/BUSOLA-ACCESS-CHANNELS.caddy` and updated for routes added since
  14 Nov. As in Ates's proxy, it rewrites Host/Origin to `127.0.0.1:3221`, so the app's existing guards are
  unchanged.
- **Found in testing:** without a `route { }` block, Caddy reorders directives, and the admin block and the
  foreign-origin check were skipped. This is fixed, and verified with real requests.
- Verified: a Linux production build, plus an end-to-end rehearsal with the app, Caddy and a stand-in AI
  provider covering login, blocking, origin checks, size limits and chat through the gateway.
- Tested for real on 17 Dec 2026 on a Mac (Apple silicon, Docker Desktop 29.10, Compose v5.8), with
  `./deploy/setup.sh` and `localhost`. Both containers started and the app reported healthy. The login (401/200),
  the admin block (403) and the foreign-origin block (403) all behaved correctly, and a conversation survived
  `docker compose restart`.
- Without an AI key, the site runs but chat answers "I couldn't finish that request. Your message is saved."
  (`busola_ai_unavailable`). The current code has no non-AI fallback reply; the November version did.
- `deploy/setup.sh` must be executable in git (mode 100755). This is fixed; check it if the file is ever re-added.
- Not included in the containers: the phone adapter and Twilio callbacks, One Brain, the Cammy SMS
  orchestrator, Whisper/Kokoro, and the local Chrome price-page fallback. Memory, SMS and phone stay off unless
  their services are configured; Firecrawl and Browserbase cover price reading.

## Issues for Ates to decide

- **The avatar library blocked any Linux build.** `simli-client` 3.0.2 requires `./Client`, but the file is
  `client.js`. macOS ignores the case; Linux (Docker, servers) does not, so `next build` failed.
  `scripts/fix-case-sensitive-imports.mjs` adds an alias during the Docker build. The proper fix is upgrading to
  `simli-client` 3.0.3, which fixes this upstream; Ates should decide, since the avatar was tested on 3.0.2.
- **Feature flags:** which of `BUSOLA_CONCURRENT_ADVISOR`, `BUSOLA_SPECIALIST_TEAM`,
  `BUSOLA_SPECULATIVE_ADVISER` and the others does the live demo use? Deployments default to all off
  (see `deploy/busola.env.example`).
- `SANDBOX_VOICE_ID` is still restricted to Ates's ElevenLabs voice in `sandbox-config.mjs`.
