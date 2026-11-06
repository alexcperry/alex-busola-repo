import { createDurableConversationContextStore } from './durable-conversation-context';
import { store } from './store';

const prefixFor = (tripId?: string) => `dialogue:${tripId ? encodeURIComponent(tripId) : 'general'}:`;

/** The store supplies browser ownership; this namespace separates its trips. */
export function conversationForTrip(tripId?: string) {
  const prefix = prefixFor(tripId);
  return createDurableConversationContextStore({ persistence: {
    get: id => store.getConversation(`${prefix}${id}`),
    set: (id, value) => store.saveConversation(`${prefix}${id}`, value),
    remove: id => store.removeConversation(`${prefix}${id}`),
    list: () => store.listConversations().filter(row => row.id.startsWith(prefix)).map(row => ({ id: row.id.slice(prefix.length), value: row.value })),
  } });
}

/** Saving the first search result should retain its conversation and references. */
export function inheritDraftConversation(tripId: string): void {
  const prefix = prefixFor(tripId), source = prefixFor();
  const rows = store.listConversations();
  if (rows.some(row => row.id.startsWith(prefix))) return;
  for (const row of rows) if (row.id.startsWith(source)) store.saveConversation(`${prefix}${row.id.slice(source.length)}`, row.value);
}
