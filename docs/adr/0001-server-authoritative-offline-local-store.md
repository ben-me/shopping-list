# 0001 - Server-authoritative, offline-capable local store

The app must converge across phones while remaining usable without wifi.

The server (hono + Cloudflare D1) is authoritative. Dexie holds each device's working copy and outbox; the UI reads locally, and supported writes are accepted offline. Sync drains pending writes before pulling server state. It runs on reconnect, on becoming visible, and periodically while visible and online; hidden apps do not poll.

Client-generated ids make offline creates and retries idempotent. Pending local deletes act as tombstones during pulls. The API accepts partial Item and Payment updates, but the current outbox serializes the record's current fields, so independent offline field edits are not guaranteed to merge.

Independent records are never merged or deduped. The web add flow compares a submission's trimmed name with every Item already in that List, checked or unchecked, ignoring case; a match writes nothing and shows a quiet hint instead. That is a submission guard, not a uniqueness constraint: older or simultaneous independent offline adds can still persist two Items, and Payments always remain separate rows. There is no conflict-resolution UI.

This keeps one authoritative store and avoids device-authoritative divergence.
