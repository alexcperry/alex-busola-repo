import { randomBytes } from 'node:crypto';
import type { InventoryResult } from './contract';
import { store } from './store';

const PREFIX = 'option:';
const TTL = 30 * 60 * 1000;
type Receipt = { result: InventoryResult; expiresAt: number };

/** Keep a selected option tied to the actual server result, including its source. */
export function issueOptionReceipt(result: InventoryResult, now = Date.now()): string {
  const rows = store.listConversations<Receipt>().filter(row => row.id.startsWith(PREFIX));
  const fresh = rows.filter(row => row.value.expiresAt > now);
  for (const row of rows) if (row.value.expiresAt <= now) store.removeConversation(row.id);
  for (const row of fresh.slice(0, Math.max(0, fresh.length - 127))) store.removeConversation(row.id);
  const token = randomBytes(32).toString('base64url');
  store.saveConversation(`${PREFIX}${token}`, { result: structuredClone(result), expiresAt: now + TTL });
  return token;
}

export function resolveOptionReceipt(token: unknown, now = Date.now()): InventoryResult | null {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const receipt = store.getConversation<Receipt>(`${PREFIX}${token}`);
  return receipt && receipt.expiresAt > now ? structuredClone(receipt.result) : null;
}
