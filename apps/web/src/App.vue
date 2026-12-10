<script setup lang="ts">
import { onMounted, onUnmounted } from "vue";
import { online, onSyncPass, runSyncPass } from "./connectivity";
import { useKeyboardInset } from "./composables/useKeyboardInset";
import { db } from "./db";
import { session } from "./session";
import { refreshPendingInvitationCount } from "./pending-invitations";

useKeyboardInset();

// Global passes only: the badge is app-wide state the List screens never render.
let stopInviteCountRefresh: (() => void) | null = null;

onMounted(() => {
  if (session.user) {
    runSyncPass(db, "global");
  }
  stopInviteCountRefresh = onSyncPass((_db, reads) => refreshPendingInvitationCount(reads), {
    globalOnly: true,
  });
});

onUnmounted(() => {
  stopInviteCountRefresh?.();
  stopInviteCountRefresh = null;
});
</script>

<template>
  <p v-if="!online" role="status">Offline — your changes will sync when you reconnect</p>
  <RouterView />
</template>

<style scoped>
p {
  flex: none;
  padding: var(--space-2) var(--space-4);
  background-color: var(--color-ink);
  color: var(--color-paper);
  font-size: var(--fs-small);
  font-weight: 600;
  text-align: center;
}
</style>
