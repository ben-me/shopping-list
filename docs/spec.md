# Product spec

## Purpose

A private household PWA for collecting what to buy and tracking who paid. It works from local data without a connection; the shared server is authoritative. This document describes the current MVP, not planned GitHub issues.

## Accounts and membership

- The first sign-up while the user table is empty creates the **Admin**. Sign-up then closes server-side; the Admin provisions other accounts through better-auth's admin route.
- An Owner invites an existing user by email. Invitations appear in-app and can be accepted, declined, or revoked; declining uses `revoked`. There are no outbound notifications or join links.
- The Owner is also a Member. Members have equal Item rights, can manage their own Payments, and can leave a joined List. Only the Owner can remove other Members or delete the List.
- Membership and Invitation changes are online-only. Removing a Member keeps their Payments and divides the Split across the remaining Members.

## Lists and Items

- Members create Lists and add, check, uncheck, reorder, and remove Items. Checking an Item never creates or changes a Payment.
- Every Item has a positive integer `quantity`, defaulting to `1`; it survives Sync, and each row's `+`/`−` controls change it.
- New Items appear at the top. Each has a numeric `position`; prepending uses a value below the first Item, and dragging writes a position between its new neighbours without renumbering the List.
- The Owner can permanently delete a List online or offline. Deletion cascades to its Memberships, Invitations, Items, and Payments, with no recovery.

## Payments and Owed

- A Payment is a positive EUR amount and date, stored in integer cents and attached to a List and Member, never an Item.
- Members add, edit, and delete only their own Payments. Each Payment remains an independent row during Sync.
- Total paid is the sum of all Payments, including those from departed Members. The equal Split divides that total across current Members.
- In cents, the base share is `floor(total / memberCount)`; leftover cents are assigned one each in Member display order, Owner first. `Owed = assigned share − contributed total`.
- Positive Owed is red (the Member owes), negative is green (the group owes), and zero is settled. This is one pooled net, not pairwise settlement. A lone Member sees only total paid.

## Offline and Sync

- Dexie holds the working copy and outbox; the UI reads locally. List creation/deletion and Item/Payment changes work offline. The service worker caches the app shell for offline startup.
- Sync drains the outbox before pulling server rows. It runs after reconnect, when the app becomes visible, and at a short foreground interval (a few seconds) while visible and online, so changes made on another device appear promptly. Hidden or offline apps do not poll.
- Conditional requests use ETags; unchanged reads return `304` without a body. Member names are cached locally for offline display.
- List and Membership pulls replace stale local sets. Item pulls upsert returned rows and, after a complete response, drop local Items the List no longer returns without queueing deletes; rows with queued or just-acknowledged local writes survive. Pending deletes and newer local edits are protected, and Payment pulls currently only upsert.
- The web add flow rejects an Item submission whose trimmed name matches any Item already in that List case-insensitively: it writes nothing and shows a quiet hint instead. This is a submission guard only, not a uniqueness constraint; independent offline or simultaneous adds are never merged or deduped. The API accepts partial Item/Payment updates, although the current outbox sends the record's current fields. There is no conflict UI.

## Architecture

- **Web:** Vue 3, Vite, vue-router, Dexie, and a PWA service worker in `apps/web`.
- **API:** hono and better-auth on a Cloudflare Worker, with Drizzle over Cloudflare D1 (sqlite), in `apps/api`.
- **Deployment:** Alchemy builds one same-origin Worker for the SPA and API. Local development uses Vite plus a local workerd/D1 simulator with stage-isolated data.
- Server tables cover better-auth users/sessions plus Lists, Memberships, Invitations, Items, and Payments. Owed is computed, not stored. Lists have no `splitRule` field.

## Delivery and verification

Keep implementation PRs small: at most 300 changed lines including tests and docs; split larger slices first. Add only focused unit tests for new logic or API contracts, and keep relevant unit tests, type-checking, and linting green.

Do not add or update Playwright/e2e tests for new feature slices, and do not require an e2e run. Use **agent-browser** for visual inspection and manual browser flows when supplied.

## Out of scope

Per-Item prices, multiple currencies or money pots per List, settlement flows, product scanning, recipes or nutrition, recurring Lists or templates, extra permission tiers, public sign-up after bootstrap, outbound notifications, and conflict-resolution UI.
