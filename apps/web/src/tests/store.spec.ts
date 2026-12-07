import "fake-indexeddb/auto";

import Dexie from "dexie";
import { OUTBOX_RETENTION_MS, ShoppingDb, type OutboxEntry } from "../store";
import type { Item, List, Membership, Payment } from "@shopping-list/api/domain";
import now from "@/utils/now";

let dbNumber = 0;

const list: List = {
  id: "list-1",
  ownerId: "user-1",
  name: "Household",
  createdAt: now(),
  updatedAt: now(),
};

function item(id: string, name: string): Item {
  return {
    id,
    listId: list.id,
    name,
    quantity: 1,
    checked: false,
    position: 0,
    createdAt: now(),
    updatedAt: now(),
  };
}

function payment(id: string, memberId: string, amountInCents: number): Payment {
  return {
    id,
    listId: list.id,
    memberId,
    amountInCents,
    paidAt: now(),
    createdAt: now(),
    updatedAt: now(),
  };
}

const milk = item("item-1", "Milk");
const bread = item("item-2", "Bread");
const pay1 = payment("pay-1", "user-1", 1250);

let db: ShoppingDb;

beforeEach(() => {
  dbNumber += 1;
  db = new ShoppingDb(`test-db-${dbNumber}`);
});

describe("ShoppingDb", () => {
  it("round-trips Lists, Items, and Payments through the local database with no network", async () => {
    await db.putList(list);
    await db.putItem(milk);
    await db.putItem(bread);
    await db.putPayment(pay1);

    expect(await db.getLists()).toEqual([list]);
    expect(await db.getItems(list.id)).toEqual([milk, bread]);
    expect(await db.getPayments(list.id)).toEqual([pay1]);
  });

  it("moves one Item and queues only that row", async () => {
    await db.putItem({ ...milk, position: 0 });
    await db.putItem({ ...bread, position: 1 });
    await db.drainOutbox(async () => true);

    await db.moveItem(list.id, bread.id, 0);

    const items = await db.getItems(list.id);
    expect(items.map((i) => i.name)).toEqual(["Bread", "Milk"]);
    expect(items[0]!.position).toBeLessThan(items[1]!.position);
    expect(await db.pendingOutboxEntries()).toMatchObject([
      { targetType: "item", targetId: bread.id, operation: "update" },
    ]);
  });

  it("moves an Item between its neighbours without touching them", async () => {
    await db.putItem({ ...milk, position: 0 });
    await db.putItem({ ...bread, position: 5 });
    const eggs = { ...item("item-3", "Eggs"), position: 4 };
    await db.putItem(eggs);
    await db.drainOutbox(async () => true);

    await db.moveItem(list.id, bread.id, 1);

    expect((await db.getItem(bread.id))?.position).toBe(2);
    expect((await db.getItem(milk.id))?.position).toBe(0);
    expect((await db.getItem(eggs.id))?.position).toBe(4);
  });

  it("queues nothing when a move ends where it started", async () => {
    await db.putItem({ ...milk, position: 0 });
    await db.putItem({ ...bread, position: 1 });
    await db.drainOutbox(async () => true);

    await db.moveItem(list.id, milk.id, 0);

    expect(await db.pendingOutboxEntries()).toEqual([]);
  });

  it("refuses to write a position it cannot compute, instead of persisting NaN", async () => {
    await db.putItem({ ...milk, position: NaN });
    await db.putItem({ ...bread, position: 5 });
    await db.drainOutbox(async () => true);

    await db.moveItem(list.id, bread.id, 0);

    expect((await db.getItem(bread.id))?.position).toBe(5);
    expect(await db.pendingOutboxEntries()).toEqual([]);
  });

  it("round-trips Memberships through the local database with no network", async () => {
    const membership: Membership = { listId: list.id, memberId: "user-2", joinedAt: now() };
    await db.syncMembership(membership);

    expect(await db.getMemberships(list.id)).toEqual([membership]);
  });

  it("removeList drops the List and everything that belongs to it, including queued writes", async () => {
    await db.putList(list);
    await db.putItem(milk);
    await db.putPayment(pay1);
    await db.syncMembership({ listId: list.id, memberId: "user-2", joinedAt: now() });
    expect(await db.pendingOutboxEntries()).toHaveLength(3); // list + item + payment writes

    await db.removeList(list.id);

    expect(await db.getLists()).toEqual([]);
    expect(await db.getItems(list.id)).toEqual([]);
    expect(await db.getPayments(list.id)).toEqual([]);
    expect(await db.getMemberships(list.id)).toEqual([]);
    // The server drove this removal, so nothing is queued to ask it again.
    expect(await db.pendingOutboxEntries()).toEqual([]);
  });

  it("deleteList drops the List with its rows in one transaction and queues one server delete", async () => {
    const otherList: List = { ...list, id: "list-2", name: "Other" };
    await db.putList(list);
    await db.putItem(milk);
    await db.putPayment(pay1);
    await db.syncMembership({ listId: list.id, memberId: "user-2", joinedAt: now() });
    await db.putList(otherList);
    await db.putItem({ ...bread, listId: otherList.id });
    await db.putMemberNames([{ memberId: "user-2", name: "Sam" }]);

    await db.deleteList(list.id);

    expect(await db.getLists()).toEqual([otherList]);
    expect(await db.getItems(list.id)).toEqual([]);
    expect(await db.getPayments(list.id)).toEqual([]);
    expect(await db.getMemberships(list.id)).toEqual([]);
    expect(await db.getItems(otherList.id)).toEqual([{ ...bread, listId: otherList.id }]);
    // Every queued write for the List went with it: replaying a create or an
    // update would recreate the List the delete is asked to remove. Names
    // belong to the Member, so they stay — as do the other List's queued writes.
    expect(await db.pendingOutboxEntries()).toMatchObject([
      { targetType: "list", targetId: otherList.id, operation: "create" },
      { targetType: "item", targetId: bread.id, listId: otherList.id, operation: "update" },
      { targetType: "list", targetId: list.id, operation: "delete", syncedAt: null },
    ]);
    expect(await db.getMemberNames()).toEqual({ "user-2": "Sam" });

    // A second delete replaces the queued one instead of stacking a pair.
    await db.deleteList(list.id);
    expect(
      (await db.pendingOutboxEntries()).filter((entry) => entry.operation === "delete"),
    ).toHaveLength(1);
  });

  it("syncs a List into the local Store without queuing an outbox write", async () => {
    await db.syncList(list);

    expect(await db.getLists()).toEqual([list]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("does not resurrect a List the local outbox still owes a delete for", async () => {
    await db.putList(list);
    await db.deleteList(list.id);

    // A pull that was in flight when the List was deleted comes back with the
    // server's copy — it must not undo the local delete.
    await db.syncList({ ...list, name: "Renamed elsewhere" });

    expect(await db.getList(list.id)).toBeUndefined();
    expect((await db.pendingOutboxEntries()).map((entry) => entry.operation)).toEqual(["delete"]);
  });

  it("captures a write made with no connection into the outbox, tagged for the next Sync", async () => {
    await db.putItem(item("item-1", "Milk"));

    const pending = await db.pendingOutboxEntries();

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      targetType: "item",
      targetId: "item-1",
      listId: list.id,
      operation: "update",
      syncedAt: null,
    });
  });

  it("captures an Item delete in the outbox with the List id, even though the row is gone", async () => {
    await db.putItem(milk);
    await db.deleteItem(milk.id, list.id);

    const pending = await db.pendingOutboxEntries();

    expect(pending).toHaveLength(2);
    expect(pending[1]).toMatchObject({
      targetType: "item",
      targetId: milk.id,
      listId: list.id,
      operation: "delete",
    });
  });

  it("syncs an Item from the server into the local Store without queuing an outbox write", async () => {
    const serverItem = { ...milk, checked: true, checkedAt: now() };
    await db.syncItem(serverItem);

    expect(await db.getItems(list.id)).toEqual([serverItem]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("reads a single Item by id", async () => {
    await db.putItem(milk);

    expect(await db.getItem(milk.id)).toEqual(milk);
    expect(await db.getItem("item-nope")).toBeUndefined();
  });

  it("ticks and un-ticks an Item and nothing money-related happens", async () => {
    await db.putItem(milk);

    const ticked = await db.setItemChecked(milk.id, list.id, true);
    expect(ticked).toMatchObject({ name: "Milk", checked: true });
    expect(ticked.checkedAt).toBeTruthy();

    const unticked = await db.setItemChecked(milk.id, list.id, false);
    expect(unticked).toMatchObject({ name: "Milk", checked: false, checkedAt: undefined });

    expect(await db.getItems(list.id)).toEqual([unticked]);
    expect((await db.pendingOutboxEntries()).map((e) => e.targetType)).toEqual([
      "item",
      "item",
      "item",
    ]);
    expect(await db.getPayments(list.id)).toHaveLength(0);
  });

  it("reads the row fresh, so two taps in a row both land instead of undoing each other", async () => {
    await db.putItem(milk);

    // No await in between, so the second has no copy of the Item to build on.
    const ticked = db.setItemChecked(milk.id, list.id, true);
    const unticked = db.setItemChecked(milk.id, list.id, false);
    await Promise.all([ticked, unticked]);

    const stored = await db.getItem(milk.id);
    expect(stored?.checked).toBe(false);
    expect(stored?.checkedAt).toBeUndefined();
  });

  it("refuses to tick an Item that is not in this List", async () => {
    await db.putItem(milk);

    await expect(db.setItemChecked(milk.id, "list-other", true)).rejects.toThrow(
      `No Item ${milk.id} in List list-other`,
    );
    expect((await db.getItem(milk.id))?.checked).toBe(false);
    expect(await db.pendingOutboxEntries()).toHaveLength(1);
  });

  it("steps an Item's quantity on the latest row and clamps at one", async () => {
    const stored = { ...milk, quantity: 1, checked: true, checkedAt: now(), position: 7 };
    await db.putItem(stored);
    await db.drainOutbox(async () => true);

    // No await in between, so each tap must read what the previous one wrote.
    const increments = await Promise.all([
      db.adjustItemQuantity(milk.id, list.id, 1),
      db.adjustItemQuantity(milk.id, list.id, 1),
    ]);
    expect(increments.map((item) => item.quantity).sort()).toEqual([2, 3]);

    const decrements = await Promise.all([
      db.adjustItemQuantity(milk.id, list.id, -1),
      db.adjustItemQuantity(milk.id, list.id, -1),
      db.adjustItemQuantity(milk.id, list.id, -1),
    ]);
    expect(decrements.map((item) => item.quantity).sort()).toEqual([1, 1, 2]);

    expect(await db.getItem(milk.id)).toMatchObject({
      name: milk.name,
      quantity: 1,
      checked: true,
      checkedAt: stored.checkedAt,
      position: 7,
      createdAt: milk.createdAt,
    });
    expect(
      (await db.pendingOutboxEntries()).map((entry) => [
        entry.targetType,
        entry.targetId,
        entry.listId,
        entry.operation,
      ]),
    ).toEqual(Array.from({ length: 5 }, () => ["item", milk.id, list.id, "update"]));
    expect(await db.getPayments(list.id)).toEqual([]);
  });

  it("edits a Payment's amount without touching its date or id", async () => {
    await db.putPayment(pay1);

    const edited = await db.updatePayment(pay1.id, list.id, { amountInCents: 990 });

    expect(edited).toMatchObject({
      id: pay1.id,
      listId: list.id,
      memberId: pay1.memberId,
      paidAt: pay1.paidAt,
      amountInCents: 990,
    });
    expect(await db.pendingOutboxEntries()).toHaveLength(2);
  });

  it("takes two Payment edits in a row at face value instead of undoing the first", async () => {
    await db.putPayment(pay1);

    const first = db.updatePayment(pay1.id, list.id, { amountInCents: 500 });
    const second = db.updatePayment(pay1.id, list.id, { amountInCents: 990 });
    await Promise.all([first, second]);

    expect((await db.getPayment(pay1.id))?.amountInCents).toBe(990);
  });

  it("refuses to edit a Payment that is not in this List", async () => {
    await db.putPayment(pay1);

    await expect(db.updatePayment(pay1.id, "list-other", { amountInCents: 990 })).rejects.toThrow(
      `No Payment ${pay1.id} in List list-other`,
    );
    expect((await db.getPayment(pay1.id))?.amountInCents).toBe(pay1.amountInCents);
  });

  it("drains captured outbox entries through a transport and clears them", async () => {
    await db.putItem(item("item-1", "Milk"));
    const transport = vi.fn<() => Promise<boolean>>(async () => true);

    const drained = await db.drainOutbox(transport);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(drained).toHaveLength(1);
    expect(await db.pendingOutboxEntries()).toEqual([]);
  });

  it("leaves an entry pending when the transport fails so the next Sync retries it", async () => {
    await db.putItem(item("item-1", "Milk"));
    const transport = vi.fn<() => Promise<boolean>>(async () => {
      throw new Error("no connection");
    });

    await expect(db.drainOutbox(transport)).rejects.toThrow("no connection");

    expect(await db.pendingOutboxEntries()).toHaveLength(1);
    expect((await db.pendingOutboxEntries())[0]?.syncedAt).toBeNull();
  });

  it("sends one write when several queued writes act on the same Item", async () => {
    // Five taps queue five rows that all carry the same current state.
    for (let i = 0; i < 5; i += 1) {
      await db.putItem({ ...milk, checked: i % 2 === 0 });
    }
    const transport = vi.fn<(entry: OutboxEntry) => Promise<boolean>>(async () => true);

    const drained = await db.drainOutbox(transport);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(drained).toHaveLength(5);
    expect(await db.pendingOutboxEntries()).toEqual([]);
  });

  it("retries every queued write to one Item together when the send fails", async () => {
    await db.putItem(milk);
    await db.putItem({ ...milk, checked: true });
    const transport = vi.fn<() => Promise<boolean>>(async () => {
      throw new Error("no connection");
    });

    await expect(db.drainOutbox(transport)).rejects.toThrow("no connection");

    expect(transport).toHaveBeenCalledTimes(1);
    expect(await db.pendingOutboxEntries()).toHaveLength(2);
  });

  it("sends queued writes to different Items oldest first", async () => {
    await db.putItem(bread);
    await db.putItem(milk);
    const sent: string[] = [];
    const transport = vi.fn<(entry: OutboxEntry) => Promise<boolean>>(async (entry) => {
      sent.push(entry.targetId);
      return true;
    });

    await db.drainOutbox(transport);

    expect(sent).toEqual([bread.id, milk.id]);
  });

  it("keeps an update and a delete of the same Item as separate sends, in order", async () => {
    await db.putItem(milk);
    await db.deleteItem(milk.id, list.id);
    const sent: string[] = [];
    const transport = vi.fn<(entry: OutboxEntry) => Promise<boolean>>(async (entry) => {
      sent.push(entry.operation);
      return true;
    });

    await db.drainOutbox(transport);

    expect(sent).toEqual(["update", "delete"]);
  });

  it("drops a group the transport had nothing to send for, instead of stamping it as sent", async () => {
    await db.putItem(milk);
    const transport = vi.fn<(entry: OutboxEntry) => Promise<boolean>>(async () => false);

    const drained = await db.drainOutbox(transport);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(drained).toHaveLength(0);
    // Nothing reached the server, so the row must not claim that it did.
    expect(await db.outbox.toArray()).toEqual([]);
  });

  it("prunes synced outbox rows past the retention window, keeping pending and fresh synced rows", async () => {
    const ms = (n: number) => new Date(Date.now() - n).toISOString();
    const stale = ms(OUTBOX_RETENTION_MS + 60_000);
    const fresh = ms(60_000);
    await db.outbox.bulkAdd([
      {
        targetType: "item",
        targetId: "old-1",
        operation: "update",
        queuedAt: stale,
        syncedAt: stale,
      },
      {
        targetType: "item",
        targetId: "fresh-1",
        operation: "update",
        queuedAt: fresh,
        syncedAt: fresh,
      },
      {
        targetType: "item",
        targetId: "pending-1",
        operation: "update",
        queuedAt: fresh,
        syncedAt: null,
      },
    ]);

    await db.pruneSyncedOutbox();

    const remaining = await db.outbox.toArray();
    expect(remaining.map((entry) => entry.targetId).sort()).toEqual(["fresh-1", "pending-1"]);
  });

  it("does not resurrect an Item the local outbox still owes a delete for", async () => {
    await db.putItem(milk);
    await db.deleteItem(milk.id, list.id);

    // A pull in flight when the Item was removed must not undo the delete.
    await db.syncItem(milk);

    expect(await db.getItem(milk.id)).toBeUndefined();
    expect(await db.pendingOutboxEntries()).toHaveLength(2);
  });

  it("does not clobber a newer local edit with an older server copy of the same Item", async () => {
    const stale = "2026-09-01T00:00:00.000Z";
    const olderServerCopy: Item = { ...milk, name: "Milk", checked: false, updatedAt: stale };
    const newerLocalEdit: Item = {
      ...milk,
      checked: true,
      checkedAt: now(),
      updatedAt: "2026-09-02T00:00:00.000Z",
    };
    await db.putItem({ ...newerLocalEdit });

    // A pull issued before the tick must not overwrite the queued edit.
    await db.syncItem(olderServerCopy);

    expect(await db.getItem(milk.id)).toMatchObject({
      checked: true,
      updatedAt: newerLocalEdit.updatedAt,
    });
  });

  it("applies a server copy that is newer than the local Item", async () => {
    await db.putItem({ ...milk, updatedAt: "2026-09-01T00:00:00.000Z" });
    const newerServerCopy: Item = {
      ...milk,
      name: "Oat milk",
      updatedAt: "2026-09-02T00:00:00.000Z",
    };

    await db.syncItem(newerServerCopy);

    expect(await db.getItem(milk.id)).toMatchObject({ name: "Oat milk" });
  });

  it("applies a pulled Payment as its own row — a second Payment is never merged into it", async () => {
    const ms = (n: number) => new Date(Date.now() - n).toISOString();
    await db.putPayment({ ...pay1, updatedAt: ms(120_000) });
    const newerServerCopy: Payment = {
      ...pay1,
      amountInCents: 990,
      updatedAt: ms(60_000),
    };
    const otherPayment = payment("pay-2", "user-2", 700);

    await db.syncPayment(newerServerCopy);
    await db.syncPayment(otherPayment);

    const stored = await db.getPayments(list.id);
    expect(stored).toHaveLength(2);
    expect(stored.find((p) => p.id === pay1.id)).toMatchObject({ amountInCents: 990 });
    expect(stored.find((p) => p.id === otherPayment.id)).toMatchObject({ amountInCents: 700 });
  });

  it("does not resurrect a Payment the local outbox still owes a delete for", async () => {
    await db.putPayment(pay1);
    await db.deletePayment(pay1.id, list.id);

    // A pull that was in flight when the Payment was removed comes back with
    // the server's copy — it must not undo the local delete.
    await db.syncPayment(pay1);

    expect(await db.getPayments(list.id)).toHaveLength(0);
  });

  it("does not clobber a newer local edit with an older server copy of a Payment", async () => {
    const ms = (n: number) => new Date(Date.now() - n).toISOString();
    const newerLocalUpdatedAt = ms(60_000);
    await db.putPayment({ ...pay1, amountInCents: 990, updatedAt: newerLocalUpdatedAt });

    await db.syncPayment({ ...pay1, amountInCents: 1250, updatedAt: ms(120_000) });

    expect(await db.getPayments(list.id)).toHaveLength(1);
    expect((await db.getPayments(list.id))[0]).toMatchObject({
      amountInCents: 990,
      updatedAt: newerLocalUpdatedAt,
    });
  });

  it("queues a Payment delete with the List id so Sync can address the server", async () => {
    await db.putPayment(pay1);
    await db.deletePayment(pay1.id, list.id);

    const pending = await db.pendingOutboxEntries();
    expect(pending[1]).toMatchObject({
      targetType: "payment",
      targetId: pay1.id,
      listId: list.id,
      operation: "delete",
    });
  });
});

const legacyListId = "list-legacy";
const createdAt = [
  "2026-01-01T00:00:00.000Z",
  "2026-01-02T00:00:00.000Z",
  "2026-01-03T00:00:00.000Z",
];

function legacyItem(id: string, name: string, at: string, position?: number) {
  return { id, listId: legacyListId, name, checked: false, position, createdAt: at, updatedAt: at };
}

async function openV2Store(name: string, items: Array<Record<string, unknown>>) {
  const legacy = new Dexie(name);
  legacy.version(1).stores({
    lists: "id, ownerId",
    items: "id, listId, createdAt",
    payments: "id, listId, memberId, paidAt",
    memberships: "[listId+memberId], listId, memberId, joinedAt",
    outbox: "++id, syncedAt, targetType, targetId",
  });
  legacy.version(2).stores({ memberNames: "memberId" });
  await legacy.table("items").bulkAdd(items);
  legacy.close();
  const upgraded = new ShoppingDb(name);
  await upgraded.open();
  return upgraded;
}

describe("opening a Store whose Items predate quantities", () => {
  it("backfills missing quantities to 1 and keeps valid ones without queueing a write", async () => {
    dbNumber += 1;
    const upgraded = await openV2Store(`test-upgrade-${dbNumber}`, [
      legacyItem("item-a", "Apples", createdAt[0]!, 0),
      { ...legacyItem("item-b", "Bread", createdAt[1]!, 1), quantity: 2, checked: true },
      { ...legacyItem("item-c", "Cheese", createdAt[2]!, 2), quantity: 0 },
    ]);

    const items = await upgraded.getItems(legacyListId);
    expect(items.map((i) => [i.name, i.quantity, i.checked])).toEqual([
      ["Apples", 1, false],
      ["Bread", 2, true],
      ["Cheese", 1, false],
    ]);
    expect(items.map((i) => i.updatedAt)).toEqual(createdAt);
    expect(await upgraded.pendingOutboxEntries()).toEqual([]);
  });
});

describe("opening a Store whose Items predate positions", () => {
  it("backfills dense positions in the order the Items were shown", async () => {
    dbNumber += 1;
    const upgraded = await openV2Store(`test-upgrade-${dbNumber}`, [
      legacyItem("item-c", "Cheese", createdAt[2]!),
      legacyItem("item-a", "Apples", createdAt[0]!),
      legacyItem("item-b", "Bread", createdAt[1]!),
    ]);

    const items = await upgraded.getItems(legacyListId);
    expect(items.map((i) => [i.name, i.position])).toEqual([
      ["Apples", 0],
      ["Bread", 1],
      ["Cheese", 2],
    ]);
    expect(items.map((i) => i.updatedAt)).toEqual(createdAt);
    expect(await upgraded.pendingOutboxEntries()).toEqual([]);
  });

  it("heals a position a failed move left as NaN", async () => {
    dbNumber += 1;
    const upgraded = await openV2Store(`test-upgrade-${dbNumber}`, [
      legacyItem("item-a", "Apples", createdAt[0]!),
      legacyItem("item-b", "Bread", createdAt[1]!, NaN),
      legacyItem("item-c", "Cheese", createdAt[2]!, 0),
    ]);

    const items = await upgraded.getItems(legacyListId);
    expect(items.map((i) => [i.name, i.position])).toEqual([
      ["Apples", 0],
      ["Bread", 1],
      ["Cheese", 2],
    ]);
  });

  it("leaves a list whose Items already carry positions untouched", async () => {
    dbNumber += 1;
    const upgraded = await openV2Store(`test-upgrade-${dbNumber}`, [
      legacyItem("item-a", "Apples", createdAt[0]!, 0),
      legacyItem("item-b", "Bread", createdAt[1]!, 10),
    ]);

    const items = await upgraded.getItems(legacyListId);
    expect(items.map((i) => [i.name, i.position])).toEqual([
      ["Apples", 0],
      ["Bread", 10],
    ]);
  });

  it("moves an Item on a backfilled list and queues only that row", async () => {
    dbNumber += 1;
    const upgraded = await openV2Store(`test-upgrade-${dbNumber}`, [
      legacyItem("item-a", "Apples", createdAt[0]!),
      legacyItem("item-b", "Bread", createdAt[1]!),
      legacyItem("item-c", "Cheese", createdAt[2]!),
    ]);

    await upgraded.moveItem(legacyListId, "item-c", 0);

    const items = await upgraded.getItems(legacyListId);
    expect(items.map((i) => i.name)).toEqual(["Cheese", "Apples", "Bread"]);
    expect(items.every((i) => Number.isFinite(i.position))).toBe(true);
    expect(await upgraded.pendingOutboxEntries()).toMatchObject([
      { targetType: "item", targetId: "item-c", operation: "update" },
    ]);
  });
});
