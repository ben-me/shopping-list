import type { Miniflare } from "miniflare";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../index";
import type { Db } from "../db";
import { createInvitation } from "../invitations/queries";
import { createItem } from "../items/queries";
import { createMembership } from "../members/queries";
import { createPayment } from "../payments/queries";
import * as schema from "../schema";
import {
  createList as createListViaApi,
  getUserId as getUserIdViaApi,
  signUp as signUpViaApi,
  startTestApp,
  updateList as updateListViaApi,
} from "../test-support";
import type { AuthEnv } from "../auth";
import type { List } from "../domain";
import type { ApiErrorEnvelope } from "../errors";

describe("lists endpoints", () => {
  let mf: Miniflare;
  let env: AuthEnv;
  let app: ReturnType<typeof createApp>;
  let db: Db;

  function signUp() {
    return signUpViaApi(app, env, "listuser");
  }

  function getUserId(cookie: string) {
    return getUserIdViaApi(app, env, cookie);
  }

  function createList(cookie: string, listId: string, name: string) {
    return createListViaApi(app, env, cookie, listId, name);
  }

  function updateList(cookie: string, listId: string, name: string) {
    return updateListViaApi(app, env, cookie, listId, name);
  }

  function deleteList(cookie: string, listId: string) {
    return app.request(`/api/lists/${listId}`, { method: "DELETE", headers: { cookie } }, env);
  }

  async function countRows(listId: string) {
    return {
      lists: (await db.select().from(schema.lists).where(eq(schema.lists.id, listId))).length,
      memberships: (
        await db.select().from(schema.memberships).where(eq(schema.memberships.listId, listId))
      ).length,
      invitations: (
        await db.select().from(schema.invitations).where(eq(schema.invitations.listId, listId))
      ).length,
      items: (await db.select().from(schema.items).where(eq(schema.items.listId, listId))).length,
      payments: (await db.select().from(schema.payments).where(eq(schema.payments.listId, listId)))
        .length,
    };
  }

  async function seedListRows(listId: string, ownerId: string, memberId: string) {
    const suffix = crypto.randomUUID();
    await createMembership(db, { listId, memberId });
    await createInvitation(db, {
      listId,
      email: `invitee-${suffix}@example.com`,
      invitedById: ownerId,
      token: `token-${suffix}`,
    });
    await createItem(db, { listId, name: "Milk" });
    await createPayment(db, {
      listId,
      memberId: ownerId,
      amountInCents: 500,
      paidAt: "2026-01-01",
    });
  }

  beforeAll(async () => {
    ({ mf, env, app, db } = await startTestApp("local-d1-lists-db"));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it("rejects lists requests without a valid session", async () => {
    const res = await app.request("/api/lists", {}, env);
    expect(res.status).toBe(401);

    const post = await app.request("/api/lists", { method: "POST" }, env);
    expect(post.status).toBe(401);

    const put = await app.request("/api/lists/any", { method: "PUT" }, env);
    expect(put.status).toBe(401);

    const del = await app.request("/api/lists/any", { method: "DELETE" }, env);
    expect(del.status).toBe(401);
  });

  it("creates a List owned by the caller, and a retry returns that same List", async () => {
    const { cookie } = await signUp();
    const ownerId = await getUserId(cookie);
    const listId = "list-" + crypto.randomUUID();

    const res = await createList(cookie, listId, "Household");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { list: List };
    expect(body.list).toMatchObject({ id: listId, ownerId, name: "Household" });
    expect(body.list.createdAt).toBeTruthy();
    expect(body.list.updatedAt).toBeTruthy();

    // The first response was lost: the client retries with the same body.
    const retry = await createList(cookie, listId, "Household");
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { list: List }).list).toEqual(body.list);

    const index = await app.request("/api/lists", { headers: { cookie } }, env);
    const { lists } = (await index.json()) as { lists: List[] };
    expect(lists.filter((list) => list.id === listId)).toHaveLength(1);
  });

  it("refuses to hand another user's List back to a create retry", async () => {
    const owner = await signUp();
    const outsider = await signUp();
    const listId = "list-" + crypto.randomUUID();
    await createList(owner.cookie, listId, "Household");

    const res = await createList(outsider.cookie, listId, "Hijacked");
    const body = (await res.json()) as ApiErrorEnvelope;

    expect(res.status).toBe(403);
    expect(body).toEqual({
      error: { status: 403, code: "forbidden", message: "This list belongs to another user" },
    });
    const owned = await app.request(
      `/api/lists/${listId}`,
      { headers: { cookie: owner.cookie } },
      env,
    );
    expect(((await owned.json()) as { list: List }).list).toMatchObject({
      ownerId: await getUserId(owner.cookie),
      name: "Household",
    });
  });

  it("updates a List the caller is a Member of and rejects an outsider", async () => {
    const owner = await signUp();
    const ownerId = await getUserId(owner.cookie);
    const outsider = await signUp();
    const listId = "list-" + crypto.randomUUID();
    await createList(owner.cookie, listId, "Before");

    const outsiderRes = await updateList(outsider.cookie, listId, "Hijacked");
    const outsiderBody = (await outsiderRes.json()) as ApiErrorEnvelope;
    expect(outsiderRes.status).toBe(403);
    expect(outsiderBody).toEqual({
      error: {
        status: 403,
        code: "forbidden",
        message: "You are not a member of this list",
      },
    });

    const member = await signUp();
    await createMembership(db, { listId, memberId: await getUserId(member.cookie) });
    const memberRes = await updateList(member.cookie, listId, "By a member");
    expect(memberRes.status).toBe(200);
    expect(((await memberRes.json()) as { list: List }).list).toMatchObject({
      id: listId,
      ownerId,
      name: "By a member",
    });

    const res = await updateList(owner.cookie, listId, "After");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { list: List };
    expect(body.list).toMatchObject({ id: listId, ownerId, name: "After" });
  });

  it("rejects a create with a blank id", async () => {
    const { cookie } = await signUp();

    const res = await createList(cookie, "   ", "Household");
    const body = (await res.json()) as ApiErrorEnvelope;

    expect(res.status).toBe(400);
    expect(body.error).toMatchObject({ code: "bad_request", message: "List id is required" });
  });

  it("returns 404 for a missing List without creating one", async () => {
    const { cookie } = await signUp();
    const listId = "list-" + crypto.randomUUID();

    const res = await updateList(cookie, listId, "Never created");
    const body = (await res.json()) as ApiErrorEnvelope;

    expect(res.status).toBe(404);
    expect(body).toEqual({
      error: { status: 404, code: "not_found", message: "List not found" },
    });
    const read = await app.request(`/api/lists/${listId}`, { headers: { cookie } }, env);
    expect(read.status).toBe(404);
    const index = await app.request("/api/lists", { headers: { cookie } }, env);
    expect((await index.json()) as { lists: List[] }).toEqual({ lists: [] });
  });

  it("rejects an empty or whitespace-only List name", async () => {
    const { cookie } = await signUp();

    const res = await createList(cookie, "list-emptyname", "   ");
    const body = (await res.json()) as ApiErrorEnvelope;

    expect(res.status).toBe(400);
    expect(body).toEqual({
      error: { status: 400, code: "bad_request", message: "List name is required" },
    });
  });

  it("lets the Owner delete a List, cascading its rows and leaving other Lists alone", async () => {
    const owner = await signUp();
    const ownerId = await getUserId(owner.cookie);
    const member = await signUp();
    const memberId = await getUserId(member.cookie);
    const listId = "list-" + crypto.randomUUID();
    const keeperId = "list-" + crypto.randomUUID();
    await createList(owner.cookie, listId, "Household");
    await createList(owner.cookie, keeperId, "Keeper");
    await seedListRows(listId, ownerId, memberId);
    await seedListRows(keeperId, ownerId, memberId);

    const res = await deleteList(owner.cookie, listId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(await countRows(listId)).toEqual({
      lists: 0,
      memberships: 0,
      invitations: 0,
      items: 0,
      payments: 0,
    });
    expect(await countRows(keeperId)).toEqual({
      lists: 1,
      memberships: 1,
      invitations: 1,
      items: 1,
      payments: 1,
    });

    for (const cookie of [owner.cookie, member.cookie]) {
      const index = await app.request("/api/lists", { headers: { cookie } }, env);
      const { lists } = (await index.json()) as { lists: List[] };
      expect(lists.map((list) => list.id)).toContain(keeperId);
      expect(lists.map((list) => list.id)).not.toContain(listId);

      const read = await app.request(`/api/lists/${listId}`, { headers: { cookie } }, env);
      expect(read.status).toBe(404);
    }
  });

  it("refuses a delete from a Member or an outsider without changing the List", async () => {
    const owner = await signUp();
    const member = await signUp();
    const outsider = await signUp();
    const listId = "list-" + crypto.randomUUID();
    await createList(owner.cookie, listId, "Household");
    await createMembership(db, { listId, memberId: await getUserId(member.cookie) });
    const before = await countRows(listId);

    for (const cookie of [member.cookie, outsider.cookie]) {
      const res = await deleteList(cookie, listId);
      const body = (await res.json()) as ApiErrorEnvelope;
      expect(res.status).toBe(403);
      expect(body).toEqual({
        error: {
          status: 403,
          code: "forbidden",
          message: "Only the Owner can delete this list",
        },
      });
    }

    expect(await countRows(listId)).toEqual(before);
    const read = await app.request(
      `/api/lists/${listId}`,
      { headers: { cookie: owner.cookie } },
      env,
    );
    expect(read.status).toBe(200);
    expect(((await read.json()) as { list: List }).list.name).toBe("Household");
  });

  it("treats repeated and unknown deletes as successful no-ops", async () => {
    const { cookie } = await signUp();
    const listId = "list-" + crypto.randomUUID();
    await createList(cookie, listId, "Household");

    const first = await deleteList(cookie, listId);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const retry = await deleteList(cookie, listId);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true });

    const unknownId = "list-" + crypto.randomUUID();
    const unknown = await deleteList(cookie, unknownId);
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ ok: true });
    expect(await countRows(unknownId)).toEqual({
      lists: 0,
      memberships: 0,
      invitations: 0,
      items: 0,
      payments: 0,
    });

    const index = await app.request("/api/lists", { headers: { cookie } }, env);
    const { lists } = (await index.json()) as { lists: List[] };
    expect(lists.map((list) => list.id)).not.toContain(listId);
    expect(lists.map((list) => list.id)).not.toContain(unknownId);
  });

  it("lists the Lists the user owns or has joined", async () => {
    const alice = await signUp();
    const bob = await signUp();
    const aliceId = await getUserId(alice.cookie);
    const bobId = await getUserId(bob.cookie);

    await createList(alice.cookie, "list-alice", "Household");
    const bobsListId = "list-bob";
    await createList(bob.cookie, bobsListId, "Bobs shop");
    await createMembership(db, { listId: bobsListId, memberId: aliceId });

    const aliceRes = await app.request("/api/lists", { headers: { cookie: alice.cookie } }, env);
    const aliceBody = (await aliceRes.json()) as { lists: List[] };
    expect(aliceBody.lists.map((l) => l.name).sort()).toEqual(["Bobs shop", "Household"]);

    const bobRes = await app.request("/api/lists", { headers: { cookie: bob.cookie } }, env);
    const bobBody = (await bobRes.json()) as { lists: List[] };
    expect(bobBody.lists.map((l) => l.name).sort()).toEqual(["Bobs shop"]);
    expect(bobBody.lists[0]?.ownerId).toBe(bobId);
  });
});
