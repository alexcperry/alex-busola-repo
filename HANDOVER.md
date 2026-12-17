# Busola: portable deployment handover

From Alex to Ates, 17 December 2026. Branch `main`.

## In short

- **Busola now runs anywhere Docker runs.** `./deploy/setup.sh` asks a few questions and starts the app behind
  HTTPS and a login. It no longer depends on your Mac, your vault or your file paths.
- **Each client supplies their own keys**, including their own AI provider: any OpenAI-compatible endpoint, with an
  optional fallback. Your Headroom/OmniRoute setup still works unchanged as one option.
- **Your work through 16 December is merged in** (`busola-speculative-adviser-20261216`, 46 commits). All
  1,540 tests pass.

## Try it (about 10 minutes, mostly the first build)

```bash
git clone <this repository> busola && cd busola
./deploy/setup.sh       # press Enter for localhost; give an AI URL, model and key
```

Open https://localhost and accept the test-certificate warning. Log in with the username and password from the
script. Full instructions are in [deploy/README.md](deploy/README.md).

## What you need to do

1. **Work in this repository from now on**, or merge here regularly. Your branches after `b4bf636` (16 Dec) are
   not included, and the two repos will drift apart otherwise.
2. **On your Mac, point the sandbox at your vault.** There is no built-in vault path any more. Add one line to
   `.env.sandbox`:
   `BUSOLA_SECRETS_FILE=/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env`
   (`CAMMY_SECRET_VAULT_PATH` also still works). Your `LOCAL_LLM_URL`/`LOCAL_LLM_MODEL` settings and
   `OMNIROUTE_KEY_BUSOLA`/`OMNIROUTE_ENDPOINT_TOKEN` keys continue to work as before.
3. **For your local sandbox launcher, branch from `main`** (for example `git switch -c ates/my-change`).
   `scripts/sandbox.mjs` still runs only on `ates/*` branches. Docker deployments are not affected.

## Decisions for you

- **Upgrade `simli-client` to 3.0.3?** Version 3.0.2 requires `./Client`, but the file is `client.js`. macOS
  ignores the case; Linux does not, so the app could not be built on any Linux server or in Docker. The Docker
  build works around it (`scripts/fix-case-sensitive-imports.mjs`). 3.0.3 fixes it upstream, but you tested the
  avatar on 3.0.2.
- **Which adviser flags does the live demo use?** `BUSOLA_CONCURRENT_ADVISOR`, `BUSOLA_SPECIALIST_TEAM`,
  `BUSOLA_SPECULATIVE_ADVISER` and the others are all off by default in a deployment. They are listed in
  `deploy/busola.env.example`.
- **One deliberate reversal of your design:** the app no longer refuses AI gateways other than yours.
  `sandboxEnabled()` and `scripts/sandbox-config.mjs` accept any valid gateway, so clients can use their own
  keys. Two tests that asserted the old restriction were rewritten. The safety checks that remain are described
  under "AI gateway" below.
- `SANDBOX_VOICE_ID` is still restricted to your ElevenLabs voice in `scripts/sandbox-config.mjs`.

## What changed

### Configuration layer: `src/lib/runtime-config.mjs`

- All secrets are read in one place. An environment variable of the same name wins; otherwise the code reads the
  file named by `BUSOLA_SECRETS_FILE`. A missing secret is reported as missing, never read from a default path.
- Service addresses are settings, defaulting to the old loopback ports:
  - `BUSOLA_BRAIN_URL`
  - `BUSOLA_SMS_URL`
  - `BUSOLA_PHONE_URL`
  - `BUSOLA_STT_URL`
  - `BUSOLA_TTS_URL`
  - `BUSOLA_APP_URL`
  - `BUSOLA_OMNIROUTE_URL` (quality feedback)

  Headroom retrieval follows the configured gateway's host.
- The memory namespace is configurable (`BUSOLA_BRAIN_NAMESPACE`, default `cammy`), so each client can have its own.
- `npm run config:check` shows what is configured, without printing any values.
- These files no longer contain machine paths, and a test fails if `/Users/atescivitci` reappears in them:
  - Firecrawl, Simli and voice keys
  - Browserbase
  - the persona, Cammy channels, both memory adapters
  - the gateway client, `qualify-gateway.mjs`
  - the phone adapter
  - the LiveKit noise-input broker

### AI gateway: `src/lib/llm-gateway.mjs`, `src/lib/busola-omniroute.mjs`

- Settings: `BUSOLA_LLM_URL`, `BUSOLA_LLM_MODEL` and the secret `BUSOLA_LLM_API_KEY`, plus optional
  `BUSOLA_LLM_FALLBACK_*`.
- Two profiles:
  - **`omniroute`** is chosen automatically for your original address and route. It is your request function,
    unchanged (`requestOmniRoute`): foreground/background combos, streaming, Headroom retrieval, quality
    feedback and identity checks.
  - **`openai-compatible`** is for any other provider. It sends plain requests and includes your portable
    improvements:
    - merging adjacent turns
    - stating the output contract when the provider can't enforce a schema
    - accepting complete JSON cut off at the token limit

    Streaming callers receive one final snapshot.
- Safety checks:
  - https is required unless the gateway is on the same machine
  - credentials in URLs are refused
  - the foreground combo cannot be set as the base route
- Fallback is used only when the gateway is unreachable, returns an HTTP error or has no key. It is never used
  after an integrity failure or once content has been shown to the traveller.

### Docker deployment: `Dockerfile`, `docker-compose.yml`, `deploy/`

- There are two containers:
  - **`caddy`** is the only public entrance. It provides automatic HTTPS (Let's Encrypt for a real domain), basic
    auth, origin checks and body-size limits, and admin/monitor are never served.
  - **`app`** is not exposed. Trips persist in the `busola-data` volume.
- `deploy/Caddyfile` is adapted from your `docs/BUSOLA-ACCESS-CHANNELS.caddy` and covers the routes you added
  after 14 Nov. Like yours, it presents requests to the app as `127.0.0.1:3221`, so the app's own guards are
  unchanged.
- The rules sit inside `route { }`. Without it, Caddy reorders directives; an earlier draft served
  `/api/monitor` and skipped the origin check. This was caught in testing and fixed.
- `scripts/start-container.mjs` refuses to start without a valid AI gateway and logs what is configured.

### Merge of your work (5 conflicting files)

- `run-offline-tests.mjs`, `sandbox-config.mjs`: kept both sides.
- `busola-brain-memory.mjs`, `busola-profile-memory.mjs`: kept your retry and error handling, with the
  configurable memory URL and namespace. Five new `namespace:NAMESPACE` lines would otherwise have failed at
  runtime.
- `busola-omniroute.mjs`: your function became the `omniroute` profile, as described above.

## Verified

- Tests: 1,540 of 1,540 pass on Node 26. On Node 22, 7 tests in `test-travel-ai-agent.mjs` are cancelled; the
  same happens on your unmerged branch, so this is a Node-version effect.
- A Linux production build succeeds.
- Rehearsal on Linux, with the app, Caddy and a stand-in AI provider: chat goes through the new gateway, and
  missing memory degrades gracefully.
- Real deployment on a Mac (Docker Desktop):
  - both containers start, and the app reports healthy
  - login: 401 without it, 200 with it
  - admin: 403
  - requests from another site: 403
  - a conversation survives `docker compose restart`

## Known limitations

- Without an AI key, chat answers "I couldn't finish that request. Your message is saved." There is no non-AI
  fallback reply in the current code.
- Not in the containers:
  - the phone adapter and Twilio callbacks
  - One Brain
  - the Cammy SMS orchestrator
  - Whisper/Kokoro
  - the local Chrome price-page fallback

  Memory, SMS and phone stay off unless their services are configured. Firecrawl and Browserbase cover price
  reading.
- Docker Desktop is free only for small companies (under 250 staff and $10M revenue). Servers use Docker Engine,
  which is free.
- Bigger questions remain open from the gap assessment, for the architecture meeting:
  - one deployment per client versus a shared app
  - the memory store and GDPR
  - public-web pricing versus the spec
  - the video concierge
