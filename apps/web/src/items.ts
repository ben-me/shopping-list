import type { Item } from "@shopping-list/api/domain";
import { readIfModified } from "./api";
import type { ShoppingDb } from "./store";
import now from "./utils/now";

export async function addItem(db: ShoppingDb, listId: string, name: string): Promise<Item> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Give the item a name");
  }
  const timestamp = now();
  // New Items go on top: one step below the current first Item, so nothing is renumbered.
  const [first] = await db.getItems(listId);
  const item: Item = {
    id: crypto.randomUUID(),
    listId,
    name: trimmed,
    quantity: 1,
    checked: false,
    position: first ? first.position - 1 : 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.putItem(item);
  return item;
}

/**
 * The Item already on the List whose trimmed name matches, ignoring case.
 * This guards a submission only: independent offline adds are still not merged.
 */
export async function findDuplicateItem(
  db: ShoppingDb,
  listId: string,
  name: string,
): Promise<Item | undefined> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) {
    return undefined;
  }
  const items = await db.getItems(listId);
  return items.find((item) => item.name.trim().toLowerCase() === wanted);
}

export async function removeItem(db: ShoppingDb, item: Item): Promise<void> {
  await db.deleteItem(item.id, item.listId);
}

/** Pull the server's copy of a List's Items into the Store. */
export async function syncItemsFromServer(db: ShoppingDb, listId: string): Promise<void> {
  // Writes acknowledged after this point may not be in the response's snapshot.
  const pullStartedAt = now();
  await readIfModified<{ items?: Item[] }>(`/api/lists/${listId}/items`, async (body) => {
    const items = body?.items;
    // Only a complete list can say which rows are gone: a malformed body cannot.
    if (!Array.isArray(items)) {
      return;
    }
    for (const item of items) {
      await db.syncItem(item);
    }
    await db.reconcileItems(
      listId,
      items.map((item) => item.id),
      pullStartedAt,
    );
  });
}
