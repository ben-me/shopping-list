# Shopping List

A household PWA for sharing shopping Lists and recording Payments. Use this vocabulary in code, issues, and UI.

## Language

- **List** — A shared collection of Items, owned by exactly one user. Avoid “workspace” or “grocery list”.
- **Item** — One thing to buy. It can be checked off, unchecked, reordered, or removed independently of Payments. Avoid “product” or “entry”.
- **Quantity** — How many of an Item to buy: a positive integer, defaulting to `1`. It is not a price.
- **Checking Off (Tick)** — Marking an Item as bought; it records no money.
- **Owner** — The List creator. Only the Owner manages Invitations and Members or permanently deletes the List. Avoid “admin” in this context.
- **Member** — The Owner or an invited user who joined the List. Members have equal Item rights and manage their own Payments.
- **Invitation** — An in-app offer for an existing user to join a List. It is not Membership and sends no email or other notification.
- **Payment** — A Member's dated, free-standing amount paid for a List, stored as its own row and never attached to an Item. Avoid “expense”, “transaction”, or “balance entry”.
- **Currency** — EUR only, stored as integer cents. There is no conversion or per-List setting.
- **Admin** — The first, bootstrapped account, which provisions later accounts. Admin grants no special List rights. Avoid “superuser” or “root”.
- **Split** — The rule dividing total Payments across current Members. Equal Split is the only rule.
- **Remaining Members** — The current Members after a departure. A departed Member's Payments stay in the List total; only current Members receive a share.
- **Owed** — A Member's assigned share minus their contributed total. Positive means they owe the group; negative means the group owes them. It is one group net, not pairwise debt. Avoid “Balance” for this figure.
- **Sync** — Uploading queued local writes and pulling server state. It runs on reconnect, when the app becomes visible, and at intervals while visible and online.
- **Offline Mode** — Using the last-synced Dexie data without network access. Supported local writes wait in the outbox for the next Sync.
- **Duplicate** — Two independent records for the same intended thing. The web add flow rejects a submission whose trimmed name matches any Item in that List case-insensitively, but this is a submission guard, not a uniqueness constraint. Sync does not merge or dedupe independent offline or simultaneous adds; this is not a conflict.
