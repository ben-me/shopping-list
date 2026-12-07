import "fake-indexeddb/auto";

vi.mock(
  "../auth-client",
  async () => await import("./mocks/auth-client").then((m) => m.makeAuthClientMock()),
);

import type { Item, List } from "@shopping-list/api/domain";
import { db } from "../db";
import { addItem, removeItem, syncItemsFromServer } from "../items";
import { syncOutbox } from "../lists";
import { resetStore, serverDown, stubApi } from "./support/app";

const list: List = {
  id: "list-1",
  ownerId: "user-1",
  name: "Household",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

beforeEach(async () => {
  await resetStore([list]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Items on a List", () => {
  it("adds an Item offline: it appears immediately and is queued for Sync", async () => {
    stubApi({});

    const item = await addItem(db, list.id, "  Milk  ");

    expect(item).toMatchObject({
      listId: list.id,
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
    });
    expect((await db.getItems(list.id)).map((i) => i.name)).toEqual(["Milk"]);
    expect(await db.pendingOutboxEntries()).toHaveLength(1);
  });

  it("prepends each new Item, so the newest leads the List", async () => {
    stubApi({});

    await addItem(db, list.id, "Milk");
    await addItem(db, list.id, "Bread");
    await addItem(db, list.id, "Eggs");

    const items = await db.getItems(list.id);
    expect(items.map((i) => [i.name, i.position])).toEqual([
      ["Eggs", -2],
      ["Bread", -1],
      ["Milk", 0],
    ]);
  });

  it("prepends without renumbering a manually reordered List", async () => {
    stubApi({});
    const milk = await addItem(db, list.id, "Milk");
    await addItem(db, list.id, "Bread");
    await addItem(db, list.id, "Eggs");
    await db.moveItem(list.id, milk.id, 0);
    const reordered = await db.getItems(list.id);
    expect(reordered.map((i) => i.name)).toEqual(["Milk", "Eggs", "Bread"]);

    await addItem(db, list.id, "Butter");

    const items = await db.getItems(list.id);
    expect(items.map((i) => i.name)).toEqual(["Butter", "Milk", "Eggs", "Bread"]);
    expect(items.slice(1)).toEqual(reordered);
  });

  it("rejects adding a blank Item name", async () => {
    await expect(addItem(db, list.id, "   ")).rejects.toThrow("Give the item a name");
    expect(await db.getItems(list.id)).toHaveLength(0);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("removes an Item offline and queues the delete for Sync", async () => {
    stubApi({});
    const item = await addItem(db, list.id, "Milk");

    await removeItem(db, item);

    expect(await db.getItems(list.id)).toHaveLength(0);
    const pending = await db.pendingOutboxEntries();
    expect(pending.map((e) => e.operation)).toEqual(["update", "delete"]);
    expect(pending[1]).toMatchObject({ targetType: "item", targetId: item.id, listId: list.id });
  });

  it("keeps an entry pending when the server is unreachable so Sync retries later", async () => {
    stubApi({}, { fallback: serverDown });
    await addItem(db, list.id, "Milk");

    await expect(syncOutbox(db)).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
    });

    expect(await db.pendingOutboxEntries()).toHaveLength(1);
  });

  it("pulls the server's Items for a List into the Store without queueing anything", async () => {
    const serverItem: Item = {
      id: "item-server",
      listId: list.id,
      name: "Bread",
      quantity: 3,
      checked: true,
      checkedAt: "2026-02-01T10:00:00.000Z",
      position: 0,
      createdAt: "2026-02-01T09:00:00.000Z",
      updatedAt: "2026-02-01T10:00:00.000Z",
    };
    stubApi({ [`GET /api/lists/${list.id}/items`]: { items: [serverItem] } });

    await syncItemsFromServer(db, list.id);

    expect(await db.getItems(list.id)).toEqual([serverItem]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("drops an Item the server no longer lists while keeping a pending local add", async () => {
    const gone: Item = {
      id: "item-gone",
      listId: list.id,
      name: "Bread",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: "2026-02-01T09:00:00.000Z",
      updatedAt: "2026-02-01T09:00:00.000Z",
    };
    await db.syncItem(gone);
    const otherList: Item = { ...gone, id: "item-other", listId: "list-other" };
    await db.syncItem(otherList);
    const pending = await addItem(db, list.id, "Milk");
    const queued = await db.pendingOutboxEntries();
    stubApi({ [`GET /api/lists/${list.id}/items`]: { items: [] } });

    await syncItemsFromServer(db, list.id);

    expect(await db.getItems(list.id)).toEqual([pending]);
    expect(await db.getItems("list-other")).toEqual([otherList]);
    expect(await db.pendingOutboxEntries()).toEqual(queued);
  });

  it("keeps an Item pushed while an older Item-list response is in flight", async () => {
    const pushed = await addItem(db, list.id, "Milk");
    let release!: () => void;
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    stubApi({
      [`GET /api/lists/${list.id}/items`]: async () => {
        started();
        await response;
        return { items: [] };
      },
      [`PUT /api/lists/${list.id}/items/*`]: (init) => {
        const body = JSON.parse(String(init?.body));
        return {
          item: {
            ...body,
            id: pushed.id,
            listId: list.id,
            createdAt: pushed.createdAt,
            updatedAt: new Date().toISOString(),
          },
        };
      },
    });

    const pull = syncItemsFromServer(db, list.id);
    await requested;
    await syncOutbox(db);
    release();
    await pull;

    expect((await db.getItems(list.id)).map((item) => item.id)).toEqual([pushed.id]);
    expect((await db.outbox.toArray()).filter((entry) => entry.operation === "delete")).toEqual([]);

    // With no write in flight, a later pull reconciles it normally.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await syncItemsFromServer(db, list.id);
    expect(await db.getItems(list.id)).toEqual([]);
  });

  it("keeps a synced Item when the Item-list body is malformed", async () => {
    const synced = await addItem(db, list.id, "Milk");
    await db.drainOutbox(async () => true);
    stubApi({ [`GET /api/lists/${list.id}/items`]: { items: "not-an-array" } });

    await syncItemsFromServer(db, list.id);

    expect(await db.getItems(list.id)).toEqual([synced]);
  });

  it("shows a pulled List in position order, so the newest Item still leads after Sync", async () => {
    const milk: Item = {
      id: "item-milk",
      listId: list.id,
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: "2026-02-01T09:00:00.000Z",
      updatedAt: "2026-02-01T09:00:00.000Z",
    };
    const bread: Item = {
      id: "item-bread",
      listId: list.id,
      name: "Bread",
      quantity: 1,
      checked: false,
      position: -1,
      createdAt: "2026-02-01T10:00:00.000Z",
      updatedAt: "2026-02-01T10:00:00.000Z",
    };
    // Delivered out of display order: the Store's position sort decides, not arrival.
    stubApi({ [`GET /api/lists/${list.id}/items`]: { items: [milk, bread] } });

    await syncItemsFromServer(db, list.id);

    expect((await db.getItems(list.id)).map((i) => i.name)).toEqual(["Bread", "Milk"]);
  });
});
