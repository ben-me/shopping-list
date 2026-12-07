import "fake-indexeddb/auto";

import { jsonResponse } from "./support/app";

import type { Item, List } from "@shopping-list/api/domain";
import { createList, deleteList, syncFromServer, syncOutbox } from "../lists";
import { ShoppingDb } from "../store";

let dbNumber = 0;

function stubFetch(makeResponse: () => Response) {
  const fetchImpl = vi.fn<typeof fetch>(async () => makeResponse());
  vi.stubGlobal("fetch", fetchImpl);
  return fetchImpl;
}

let db: ShoppingDb;

beforeEach(() => {
  dbNumber += 1;
  db = new ShoppingDb(`lists-test-${dbNumber}`);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createList", () => {
  it("creates a List locally first, queues it for Sync, and pushes it to the server", async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ list: {} }, 201));
    const list = await createList(db, "user-1", "Household");

    expect(list).toMatchObject({ ownerId: "user-1", name: "Household" });
    expect(await db.getLists()).toEqual([list]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);

    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      targetType: "list",
      targetId: list.id,
      operation: "create",
      syncedAt: expect.any(String),
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/lists",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ id: list.id, name: "Household" }),
      }),
    );
  });

  it("retries a create whose first response was lost without duplicating the List", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    const list = await createList(db, "user-1", "Household");
    expect(await db.pendingOutboxEntries()).toHaveLength(1);

    const sent: string[] = [];
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        sent.push(`${init?.method ?? "GET"} ${String(input)}`);
        attempt += 1;
        if (attempt === 1) {
          throw new TypeError("connection lost");
        }
        return jsonResponse({ list: { ...list, updatedAt: "server" } });
      }),
    );

    await expect(syncOutbox(db)).rejects.toThrow("connection lost");
    expect(await db.pendingOutboxEntries()).toHaveLength(1);

    await syncOutbox(db);

    expect(sent).toEqual(["POST /api/lists", "POST /api/lists"]);
    expect(await db.getList(list.id)).toEqual({ ...list, updatedAt: "server" });
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("keeps the List locallyand leaves it pending when the server is unreachable", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    const list = await createList(db, "user-1", "Milk run");

    expect(await db.getLists()).toEqual([list]);
    const pending = await db.pendingOutboxEntries();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ targetType: "list", targetId: list.id, syncedAt: null });
  });

  it("rejects a blank name before touching the Store or the network", async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ list: {} }, 201));

    await expect(createList(db, "user-1", "   ")).rejects.toThrow("Give the list a name");

    expect(await db.getLists()).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("syncOutbox", () => {
  it("pushes pending Lists to the server and marks them synced", async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ list: {} }));
    const list = await createList(db, "user-1", "Household");
    await db.outbox.clear();

    expect(await db.pendingOutboxEntries()).toHaveLength(0);
    await syncOutbox(db);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await db.putList({ ...list, name: "Renamed" });
    await syncOutbox(db);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/lists",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ id: list.id, name: "Renamed" }),
      }),
    );
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("sends a queued List update through PUT, never POST", async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ list: {} }));
    const list: List = {
      id: "list-1",
      ownerId: "user-1",
      name: "Household",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    await db.syncList(list);
    // No local List edit queues one yet, so seed the entry the drain contract owns.
    await db.outbox.add({
      targetType: "list",
      targetId: list.id,
      operation: "update",
      queuedAt: new Date().toISOString(),
      syncedAt: null,
    });

    await syncOutbox(db);

    // An update must never fall back to creating: that is how a delayed write
    // would resurrect a List another device has already deleted.
    expect(fetchImpl).toHaveBeenCalledWith(
      `/api/lists/${list.id}`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ name: "Household" }),
      }),
    );
  });

  it("keeps one send at a time and picks up what was queued during it", async () => {
    const sent: string[] = [];
    let concurrent = 0;
    let mostConcurrent = 0;
    let releaseFirst: () => void = () => {};
    const firstInFlight = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      concurrent += 1;
      mostConcurrent = Math.max(mostConcurrent, concurrent);
      sent.push(url);
      if (sent.length === 1) {
        await firstInFlight;
      }
      concurrent -= 1;
      return jsonResponse({ list: { ...list } });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const list: List = {
      id: "list-1",
      ownerId: "user-1",
      name: "Household",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.putList(list);

    const first = syncOutbox(db);
    while (sent.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    // Queued mid-send: a second send here would race the first to the server.
    await db.putList({ ...list, name: "Renamed" });
    const second = syncOutbox(db);
    releaseFirst();
    await Promise.all([first, second]);

    expect(mostConcurrent).toBe(1);
    expect(sent).toEqual(["/api/lists", "/api/lists"]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("sends the delete when the Item a queued write describes is gone locally", async () => {
    const milk: Item = {
      id: "item-1",
      listId: "list-1",
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        sent.push(`${init?.method ?? "GET"} ${String(input)}`);
        return jsonResponse({ ok: true });
      }),
    );

    // Edited offline, then removed before the connection came back: the update
    // has nothing left to describe, the delete is the write that matters.
    await db.putItem(milk);
    await db.outbox.clear();
    await db.setItemChecked(milk.id, milk.listId, true);
    await db.deleteItem(milk.id, milk.listId);

    await syncOutbox(db);

    expect(sent).toEqual([`DELETE /api/lists/${milk.listId}/items/${milk.id}`]);
    // Only the delete survives: the update was never sent, so it must not be
    // left claiming that it was.
    expect((await db.outbox.toArray()).map((entry) => entry.operation)).toEqual(["delete"]);
  });
});

describe("deleteList", () => {
  const list: List = {
    id: "list-1",
    ownerId: "user-1",
    name: "Household",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  };
  const milk: Item = {
    id: "item-1",
    listId: list.id,
    name: "Milk",
    quantity: 1,
    checked: false,
    position: 0,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  };

  it("removes the List straight away and keeps the delete queued while offline", async () => {
    const fetchImpl = stubFetch(() => new Response(null, { status: 503 }));
    await db.syncList(list);
    await db.syncItem(milk);

    await deleteList(db, list.id);

    expect(await db.getLists()).toEqual([]);
    expect(await db.getItems(list.id)).toEqual([]);
    expect(await db.pendingOutboxEntries()).toMatchObject([
      { targetType: "list", targetId: list.id, operation: "delete", syncedAt: null },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(
      `/api/lists/${list.id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("retries a failed delete on the next Sync and clears it once the server answers", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    await db.syncList(list);
    await deleteList(db, list.id);
    expect(await db.pendingOutboxEntries()).toHaveLength(1);

    const sent = stubFetch(() => jsonResponse({ ok: true }));
    await syncOutbox(db);

    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith(
      `/api/lists/${list.id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("sends no stale create or update after a List and its Items were made then deleted offline", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    const created = await createList(db, "user-1", "Household");
    await db.putItem({ ...milk, listId: created.id });
    await db.deleteList(created.id);

    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        sent.push(`${init?.method ?? "GET"} ${String(input)}`);
        return jsonResponse({ ok: true });
      }),
    );
    await syncOutbox(db);

    // The create and the Item write went with the List; replaying either could
    // recreate what the delete removes, and the DELETE is idempotent anyway.
    expect(sent).toEqual([`DELETE /api/lists/${created.id}`]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("cannot be resurrected by a pull that still lists it while the delete is pending", async () => {
    stubFetch(() => new Response(null, { status: 503 }));
    await db.syncList(list);
    await deleteList(db, list.id);

    stubFetch(() => jsonResponse({ lists: [list] }));
    await syncFromServer(db);

    expect(await db.getLists()).toEqual([]);
    expect(await db.pendingOutboxEntries()).toHaveLength(1);
  });
});

describe("syncFromServer", () => {
  it("pulls the user's Lists from the server into the local Store", async () => {
    const serverList: List = {
      id: "list-server-1",
      ownerId: "user-1",
      name: "From server",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    stubFetch(() => jsonResponse({ lists: [serverList] }));
    await syncFromServer(db);

    expect(await db.getLists()).toEqual([serverList]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("adopts the server's authoritative List after an outbox push", async () => {
    const list: List = {
      id: "list-1",
      ownerId: "user-1",
      name: "Household",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    const serverList: List = {
      ...list,
      name: "Renamed on server",
      updatedAt: "2026-09-02T00:00:00.000Z",
    };
    await db.putList(list);
    stubFetch(() => jsonResponse({ list: serverList }));
    await syncOutbox(db);

    expect(await db.getList(list.id)).toEqual(serverList);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("drops local Lists the server no longer returns, with everything that belongs to them", async () => {
    const serverList: List = {
      id: "list-server-1",
      ownerId: "user-1",
      name: "Mine",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    const staleList: List = {
      id: "list-stale",
      ownerId: "user-1",
      name: "Leftover",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    await db.syncList(serverList);
    await db.syncList(staleList);
    await db.putItem({
      id: "item-stale",
      listId: staleList.id,
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    }); // queued write for the stale List

    stubFetch(() => jsonResponse({ lists: [serverList] }));
    await syncFromServer(db);

    expect(await db.getLists()).toEqual([serverList]);
    expect(await db.getItems(staleList.id)).toEqual([]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });
});
