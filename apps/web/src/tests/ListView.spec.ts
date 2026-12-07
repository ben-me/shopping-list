import "fake-indexeddb/auto";

vi.mock(
  "../auth-client",
  async () => await import("./mocks/auth-client").then((m) => m.makeAuthClientMock()),
);

import { flushPromises } from "@vue/test-utils";
import type { Item, List } from "@shopping-list/api/domain";
import { db } from "../db";
import type { SessionUser } from "../session";
import { mountApp, resetStore, serverDown, settle, stubApi } from "./support/app";

const user: SessionUser = { id: "user-1", name: "Test User", email: "[EMAIL]" };

const list: List = {
  id: "list-1",
  ownerId: user.id,
  name: "Household",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

/** The screen runs entirely off the local Store, so the server is out of reach. */
function stubOfflineServer() {
  stubApi({}, { user, fallback: serverDown });
}

async function mountList() {
  const { wrapper } = await mountApp(`/list/${list.id}`);
  return wrapper;
}

beforeEach(async () => {
  await resetStore([list]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ListView", () => {
  it("renders the List's Items from the local Store", async () => {
    await db.putItem({
      id: "item-1",
      listId: list.id,
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await settle();

    expect(wrapper.text()).toContain("Household");
    expect(wrapper.find("label span:last-child").text()).toContain("Milk");
  });

  it("names both quantity buttons after the Item and disables minus at one", async () => {
    await db.putItem({
      id: "item-1",
      listId: list.id,
      name: "Milk",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await settle();

    expect(wrapper.find(".quantity span").text()).toBe("1");
    const decrease = wrapper.find('button[aria-label="Decrease quantity of Milk"]');
    const increase = wrapper.find('button[aria-label="Increase quantity of Milk"]');
    expect((decrease.element as HTMLButtonElement).disabled).toBe(true);
    expect((increase.element as HTMLButtonElement).disabled).toBe(false);
  });

  it("rejects a duplicate submission with a quiet hint and clears stale errors and the hint", async () => {
    stubOfflineServer();
    const existing: Item = {
      id: "item-bread",
      listId: list.id,
      name: "Bread",
      quantity: 2,
      checked: true,
      checkedAt: new Date().toISOString(),
      position: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.syncItem(existing);

    const wrapper = await mountList();
    await flushPromises();
    await settle();

    const input = wrapper.find('input[name="item"]');
    await input.setValue("   ");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find("p.error").text()).toBe("Give the item a name");

    await input.setValue("  bread  ");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();

    expect(wrapper.find("p.hint").text()).toBe("Bread is already on this list");
    expect(wrapper.find("p.error").exists()).toBe(false);
    expect((input.element as HTMLInputElement).value).toBe("  bread  ");
    expect(await db.getItems(list.id)).toEqual([existing]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);

    await input.setValue("bread rolls");
    await flushPromises();
    expect(wrapper.find("p.hint").exists()).toBe(false);
  });

  it("ignores a duplicate read that finishes after the input or List changed", async () => {
    stubOfflineServer();
    const existing: Item = {
      id: "item-bread",
      listId: list.id,
      name: "Bread",
      quantity: 1,
      checked: false,
      position: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.syncItem(existing);

    const { wrapper, router } = await mountApp(`/list/${list.id}`);
    await flushPromises();
    await settle();

    const input = wrapper.find('input[name="item"]');
    const getItems = vi.spyOn(db, "getItems");
    let resolveRead!: (items: Item[]) => void;
    const deferRead = () => {
      getItems.mockImplementationOnce(
        () => new Promise<Item[]>((resolve) => (resolveRead = resolve)),
      );
    };

    // A stale duplicate result must not leave a hint after the input moved on.
    await input.setValue("bread");
    deferRead();
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await input.setValue("Milk");
    await flushPromises();
    resolveRead([existing]);
    await flushPromises();
    await settle();

    expect(wrapper.find("p.hint").exists()).toBe(false);
    expect(await db.getItems(list.id)).toEqual([existing]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);

    // The add uses the submitted snapshot, not whatever is typed when the read lands.
    await input.setValue("Milk");
    deferRead();
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await input.setValue("bread");
    await flushPromises();
    resolveRead([existing]);
    await flushPromises();
    await settle();

    expect(wrapper.find("p.hint").exists()).toBe(false);
    expect(await db.getItems(list.id)).toEqual([existing]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);

    // Checking one List must not leave its hint after a route to another List.
    const otherList: List = { ...list, id: "list-2", name: "Other" };
    await db.syncList(otherList);
    await router.push(`/list/${otherList.id}`);
    await flushPromises();
    await settle();
    await wrapper.find('input[name="item"]').setValue("bread");
    deferRead();
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await router.push(`/list/${list.id}`);
    await flushPromises();
    resolveRead([existing]);
    await flushPromises();
    await settle();

    expect(wrapper.find("p.hint").exists()).toBe(false);
    expect(await db.getItems(list.id)).toEqual([existing]);
    expect(await db.getItems(otherList.id)).toEqual([]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);

    // A read for one List must not add to whichever List the route now shows.
    await router.push(`/list/${otherList.id}`);
    await flushPromises();
    await settle();
    await wrapper.find('input[name="item"]').setValue("bread");
    deferRead();
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await router.push(`/list/${list.id}`);
    await flushPromises();
    resolveRead([]);
    await flushPromises();
    await settle();

    expect(wrapper.find("p.hint").exists()).toBe(false);
    expect(await db.getItems(list.id)).toEqual([existing]);
    expect(await db.getItems(otherList.id)).toEqual([]);
    expect(await db.pendingOutboxEntries()).toHaveLength(0);
  });

  it("adds an Item and it appears immediately, even when the server is unreachable", async () => {
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await wrapper.find('input[name="item"]').setValue("Bread");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();
    await settle();

    const names = wrapper.findAll("label span:last-child").map((n) => n.text());
    expect(names).toContain("Bread");
    expect((await db.getItems(list.id)).map((i) => i.name)).toEqual(["Bread"]);
    expect(await db.pendingOutboxEntries()).toHaveLength(1);
  });

  it("ticks an Item off and the tick is still there after a reload", async () => {
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await wrapper.find('input[name="item"]').setValue("Milk");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();

    await wrapper.find('input[type="checkbox"]').setValue();
    await flushPromises();
    await settle();

    // Simulate a reload: a fresh mount reads the same local Store.
    const remounted = await mountList();
    await flushPromises();
    await settle();

    expect((remounted.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    const stored = (await db.getItems(list.id))[0];
    expect(stored).toBeDefined();
    expect(stored).toMatchObject({ name: "Milk", checked: true });
    expect(stored?.checkedAt).toBeTruthy();
  });

  it("un-ticks a ticked Item back to unchecked", async () => {
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await wrapper.find('input[name="item"]').setValue("Milk");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();

    const checkbox = () => wrapper.find('input[type="checkbox"]');
    await checkbox().setValue();
    await flushPromises();
    await settle();
    await checkbox().setValue(false);
    await flushPromises();
    await settle();

    expect((checkbox().element as HTMLInputElement).checked).toBe(false);
    const stored = (await db.getItems(list.id))[0];
    expect(stored).toBeDefined();
    expect(stored?.checked).toBe(false);
    expect(stored?.checkedAt).toBeUndefined();
  });

  it("puts the tick back when the local write fails", async () => {
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await wrapper.find('input[name="item"]').setValue("Milk");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "setItemChecked").mockRejectedValue(new Error("storage is full"));

    const checkbox = () => wrapper.find('input[type="checkbox"]');
    await checkbox().setValue();
    await flushPromises();
    await settle();

    expect((checkbox().element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.find("li").classes()).not.toContain("done");
  });

  it("removes an Item from the List", async () => {
    stubOfflineServer();

    const wrapper = await mountList();
    await flushPromises();
    await wrapper.find('input[name="item"]').setValue("Milk");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    await settle();

    await wrapper.find('button[aria-label="Remove Milk"]').trigger("click");
    await flushPromises();
    await settle();

    expect(wrapper.findAll("label span:last-child")).toHaveLength(0);
    expect(await db.getItems(list.id)).toHaveLength(0);
  });
});
