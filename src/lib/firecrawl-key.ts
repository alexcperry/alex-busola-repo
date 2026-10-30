import { readFileSync } from 'node:fs';

// Server-only: read the Firecrawl API key from the vault live; never persist a duplicate.
// Pattern mirrors simli-key.ts.
export function getFirecrawlKey(): string | undefined {
  const path =
    process.env.CAMMY_SECRET_VAULT_PATH ||
    '/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
  try {
    const text = readFileSync(path, 'utf8');
    const rows = text
      .split(/\r?\n/)
      .filter((line) => /^\s*(?:export\s+)?FIRECRAWL_API_KEY\s*=/.test(line));
    if (rows.length !== 1) return undefined;
    let value = rows[0].slice(rows[0].indexOf('=') + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    return value && !/PASTE_|YOUR_KEY|\s/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
