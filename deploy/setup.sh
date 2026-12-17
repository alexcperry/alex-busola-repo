#!/usr/bin/env bash
# Busola one-step deployment. Run from the repository root on a machine with Docker:
#   ./deploy/setup.sh
# Asks for the site address, a login, and the AI provider; writes deploy/busola.env and
# deploy/caddy.env (private, not in git); then builds and starts everything.
# Re-running asks before replacing existing settings. Safe to run on a laptop for a
# local test: answer "localhost" for the address and open https://localhost.
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
ask() { # ask VAR "Question" "default"
  local __var=$1 __q=$2 __def=${3-} __ans
  if [ -n "${!__var-}" ]; then return; fi
  read -r -p "$__q${__def:+ [$__def]}: " __ans
  printf -v "$__var" '%s' "${__ans:-$__def}"
}
ask_secret() { # ask_secret VAR "Question" (blank allowed)
  local __var=$1 __q=$2 __ans
  if [ -n "${!__var-}" ]; then return; fi
  read -r -s -p "$__q: " __ans; echo
  printf -v "$__var" '%s' "$__ans"
}
no_space() { case "$2" in *[[:space:]\'\"]*) die "$1 must not contain spaces or quotes";; esac; }

command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker Desktop (Mac/Windows) or Docker Engine (Linux) first."
docker compose version >/dev/null 2>&1 || die "'docker compose' is not available. Update Docker."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker and try again."

if [ -s deploy/busola.env ] || [ -s deploy/caddy.env ]; then
  read -r -p "Settings already exist in deploy/. Replace them? [y/N]: " replace
  case "$replace" in
    y|Y|yes) ;;
    *) say "Keeping existing settings. Starting Busola..."; docker compose up -d --build; exit 0;;
  esac
fi

say ""
say "== Site =="
ask BUSOLA_DOMAIN "Site address (a domain pointing at this server, or localhost to test)" "localhost"
no_space "Site address" "$BUSOLA_DOMAIN"
case "$BUSOLA_DOMAIN" in *://*|*/*|*:*) die "Enter only the host name, for example busola.example.com";; esac
ask BUSOLA_LOGIN_USER "Login username" "tester"
no_space "Login username" "$BUSOLA_LOGIN_USER"
ask_secret BUSOLA_LOGIN_PASSWORD "Login password (blank = generate one)"
if [ -z "$BUSOLA_LOGIN_PASSWORD" ]; then
  BUSOLA_LOGIN_PASSWORD=$(head -c 300 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-20)
  [ ${#BUSOLA_LOGIN_PASSWORD} -eq 20 ] || die "Could not generate a password; please type one."
  GENERATED_PASSWORD=1
fi

say ""
say "== AI provider (any OpenAI-compatible chat-completions endpoint) =="
ask BUSOLA_LLM_URL "AI endpoint URL" "https://api.openai.com/v1/chat/completions"
no_space "AI endpoint URL" "$BUSOLA_LLM_URL"
ask BUSOLA_LLM_MODEL "Model name" ""
[ -n "$BUSOLA_LLM_MODEL" ] || die "A model name is required."
no_space "Model name" "$BUSOLA_LLM_MODEL"
ask_secret BUSOLA_LLM_API_KEY "AI API key (input hidden)"
[ -n "$BUSOLA_LLM_API_KEY" ] || say "  No key given: the site will start, but chat cannot answer until a key is added (re-run this script)."
no_space "AI API key" "$BUSOLA_LLM_API_KEY"

say ""
say "== Optional: live travel price search (blank to skip) =="
ask_secret FIRECRAWL_API_KEY "Firecrawl API key"
ask_secret BROWSERBASE_API_KEY "Browserbase API key"
ask BROWSERBASE_PROJECT_ID "Browserbase project ID" ""
for v in FIRECRAWL_API_KEY BROWSERBASE_API_KEY BROWSERBASE_PROJECT_ID; do no_space "$v" "${!v}"; done

say ""
say "Hashing the login password..."
BUSOLA_LOGIN_HASH=$(docker run --rm caddy:2 caddy hash-password --plaintext "$BUSOLA_LOGIN_PASSWORD" | tr -d '\r\n')
case "$BUSOLA_LOGIN_HASH" in \$2*) ;; *) die "Could not hash the password with Caddy.";; esac

umask 077
{
  echo "# Written by deploy/setup.sh. Private: keep out of git and share with no one."
  echo "BUSOLA_DOMAIN='$BUSOLA_DOMAIN'"
  echo "BUSOLA_LOGIN_USER='$BUSOLA_LOGIN_USER'"
  echo "BUSOLA_LOGIN_HASH='$BUSOLA_LOGIN_HASH'"
} > deploy/caddy.env
{
  echo "# Written by deploy/setup.sh. Private: keep out of git and share with no one."
  echo "# Every available setting is described in deploy/busola.env.example."
  echo "BUSOLA_LLM_URL='$BUSOLA_LLM_URL'"
  echo "BUSOLA_LLM_MODEL='$BUSOLA_LLM_MODEL'"
  echo "BUSOLA_LLM_API_KEY='$BUSOLA_LLM_API_KEY'"
  echo "FIRECRAWL_API_KEY='$FIRECRAWL_API_KEY'"
  echo "BROWSERBASE_API_KEY='$BROWSERBASE_API_KEY'"
  echo "BROWSERBASE_PROJECT_ID='$BROWSERBASE_PROJECT_ID'"
} > deploy/busola.env

say ""
say "Building and starting Busola (the first build takes a few minutes)..."
docker compose up -d --build

say ""
say "Busola is starting at: https://$BUSOLA_DOMAIN"
say "Login: $BUSOLA_LOGIN_USER"
[ -n "${GENERATED_PASSWORD-}" ] && say "Password (shown once, save it now): $BUSOLA_LOGIN_PASSWORD"
[ "$BUSOLA_DOMAIN" = "localhost" ] && say "Local test: your browser may warn about the certificate the first time; that is expected."
say "Check status: docker compose ps    Logs: docker compose logs -f app"
