import { expect, test } from "@playwright/test";
import { createList, openMembers, provisionUser, signInAsUser } from "./support";

/* The Owner's permanent deletion (#95): confirmed on the Members screen, the
   List leaves for everyone, and a reload cannot bring it back. */
test("the Owner deletes a List and it stays gone after a reload", async ({ page, request }) => {
  const owner = await provisionUser(request, "Erin");
  await signInAsUser(page, owner.email);
  await createList(page, "Old shop");

  await openMembers(page);
  await page.getByRole("button", { name: "Delete this list" }).click();
  await expect(page.getByText("Permanently delete Old shop for everyone?")).toBeVisible();

  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" && response.url().includes("/api/lists/"),
  );
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await deleted;

  await expect(page.getByRole("heading", { name: "Shopping Lists" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Old shop" })).toHaveCount(0);

  // Persistence: the delete reached the server, so a reload stays empty.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Shopping Lists" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Old shop" })).toHaveCount(0);
});
