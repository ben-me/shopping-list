# 0003 - Invitations are in-app; accounts are provisioned; no outbound email

This is a private household app with no email provider or public account creation after bootstrap.

Owners invite **existing users** by account email. Delivery is in-app only: the invitee accepts or declines after signing in. Accepting creates Membership; declining and revoking both set `revoked`. Statuses remain `pending | accepted | revoked`. The unused `token` column is retained for a possible future join-link flow. No email, push, digest, or SMS is sent.

The first sign-up while the user table is empty creates the **Admin**. Better-auth then disables sign-up, and only the Admin can provision users through its server-side admin route, preserving better-auth's password hashing. Provisioned accounts count as verified. The Admin has no special rights inside a List.

This avoids maintaining outbound messaging, public sign-up, and a second password-hashing implementation.
