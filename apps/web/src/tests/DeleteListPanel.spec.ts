import "fake-indexeddb/auto";

vi.mock(
  "../auth-client",
  async () => await import("./mocks/auth-client").then((m) => m.makeAuthClientMock()),
);

import { flushPromises, mount } from "@vue/test-utils";
import type { List } from "@shopping-list/api/domain";
import DeleteListPanel from "../components/DeleteListPanel.vue";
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

function mountPanel() {
  return mount(DeleteListPanel, { props: { listName: list.name, deleting: false } });
}

async function mountDelete() {
  const { wrapper, router } = await mountApp(`/list/${list.id}/members`);
  await vi.waitFor(() => expect(wrapper.find('button[name="delete-list"]').exists()).toBe(true));
  return { wrapper, router };
}

beforeEach(async () => {
  await resetStore([list]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DeleteListPanel", () => {
  it("names the List and asks for the delete only once confirmed", async () => {
    const panel = mountPanel();
    await panel.find('button[name="delete-list"]').trigger("click");

    expect(panel.find('[role="alert"]').text()).toContain(
      "Permanently delete Household for everyone?",
    );
    expect(panel.text()).toContain("Items, Payments, Invitations and Member access");

    // Cancelling closes the confirmation and asks for no delete.
    await panel.find('button[name="cancel-delete-list"]').trigger("click");
    expect(panel.find('form[name="delete-list"]').exists()).toBe(false);
    expect(panel.emitted("delete")).toBeUndefined();

    await panel.find('button[name="delete-list"]').trigger("click");
    await panel.find('form[name="delete-list"]').trigger("submit");
    expect(panel.emitted("delete")).toHaveLength(1);
  });

  it("moves focus into the confirmation and back to the trigger when cancelled", async () => {
    const panel = mountPanel();
    document.body.append(panel.element);
    await panel.find('button[name="delete-list"]').trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(panel.find('button[name="cancel-delete-list"]').element);

    await panel.find('button[name="cancel-delete-list"]').trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(panel.find('button[name="delete-list"]').element);
    panel.unmount();
  });
});

describe("MembersView deletion", () => {
  it("hides Delete from a joined Member", async () => {
    await db.lists.put({ ...list, ownerId: "user-2" });
    await db.syncMembership({ listId: list.id, memberId: user.id, joinedAt: list.createdAt });
    stubApi({}, { user, fallback: serverDown });
    const { wrapper } = await mountApp(`/list/${list.id}/members`);
    await vi.waitFor(() => expect(wrapper.find('button[name="leave-list"]').exists()).toBe(true));
    expect(wrapper.find('button[name="delete-list"]').exists()).toBe(false);
  });

  it("deletes offline, leaves the delete queued and lands on the Lists screen", async () => {
    await db.syncMembership({ listId: list.id, memberId: user.id, joinedAt: list.createdAt });
    stubApi({}, { user, fallback: serverDown });
    const { wrapper, router } = await mountDelete();
    await wrapper.find('button[name="delete-list"]').trigger("click");
    await wrapper.find('form[name="delete-list"]').trigger("submit");
    await flushPromises();
    await settle();

    expect(await db.getList(list.id)).toBeUndefined();
    expect(await db.pendingOutboxEntries()).toMatchObject([
      { targetType: "list", targetId: list.id, operation: "delete", syncedAt: null },
    ]);
    expect(router.currentRoute.value.name).toBe("lists");
  });

  it("disables both actions while the delete runs and shows a local failure", async () => {
    await db.syncMembership({ listId: list.id, memberId: user.id, joinedAt: list.createdAt });
    stubApi({}, { user, fallback: serverDown });
    const { wrapper, router } = await mountDelete();
    let failDelete!: (error: Error) => void;
    vi.spyOn(db, "deleteList").mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        failDelete = reject;
      }),
    );

    await wrapper.find('button[name="delete-list"]').trigger("click");
    await wrapper.find('form[name="delete-list"]').trigger("submit");
    expect(wrapper.find('button[name="confirm-delete-list"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('button[name="cancel-delete-list"]').attributes("disabled")).toBeDefined();

    failDelete(new Error("The local Store is full"));
    await settle();

    expect(wrapper.text()).toContain("The local Store is full");
    expect(router.currentRoute.value.name).toBe("list-members");
    expect(await db.getList(list.id)).toBeDefined();
  });
});
