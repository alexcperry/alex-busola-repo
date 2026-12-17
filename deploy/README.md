# Deploying Busola

One command sets up and starts Busola on any machine with Docker: a server for a
client, or your own laptop for a test.

## Requirements

- Docker with `docker compose` (Docker Desktop on Mac/Windows, Docker Engine on Linux).
- For a public site: a domain name whose DNS points at the server, with ports 80 and
  443 open. HTTPS certificates are obtained automatically.
- An API key for an OpenAI-compatible AI provider. Without one the site runs, but chat cannot answer.

## Deploy

```bash
git clone <this repository> busola && cd busola
./deploy/setup.sh
```

The script asks for the site address, a login username and password, and the AI
provider's URL, model and key (plus optional travel-search keys). It writes two
private files, `deploy/busola.env` and `deploy/caddy.env`, which git ignores, and then builds
and starts the site.

To test locally, answer `localhost` for the address and open https://localhost.
Your browser may warn about the certificate the first time.

## What runs

| Container | Role |
|---|---|
| `caddy` | The only public entrance: HTTPS, login, origin checks, request size limits. Admin and monitor pages are never served. |
| `app` | The Busola app. Not reachable directly. Trips are stored in the `busola-data` volume. |

## Day to day

```bash
docker compose ps                 # status
docker compose logs -f app        # app logs (shows which AI gateway and features are configured)
docker compose up -d --build      # apply changes to settings or code
docker compose down               # stop (data is kept)
./deploy/setup.sh                 # change the address, login or AI provider
```

Every available setting is listed in `deploy/busola.env.example`.

## Not included

- Shared traveller memory (One Brain), outbound SMS and phone calls need separately
  hosted services. They are off unless configured.
- The local Chrome fallback for reading price pages is not in the image; Firecrawl and
  Browserbase are used instead.
