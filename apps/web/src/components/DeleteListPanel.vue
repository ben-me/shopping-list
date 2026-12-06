<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

/* The Owner's dangerous corner of the Members screen. The screen owns the
   command and the navigation; this owns the wording and the confirmation. */
defineProps<{
  /** Named in the confirmation, so the Owner knows exactly what goes. */
  listName: string;
  /** The delete is running: no second submit, and no cancel mid-flight. */
  deleting: boolean;
}>();

const emit = defineEmits<{ delete: [] }>();

const confirming = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);
const cancelButton = ref<HTMLButtonElement | null>(null);

/* Opening removes the trigger, so focus would fall back to the page. Move it to
   the safe action instead, and return it to the trigger when cancelled. */
watch(confirming, async (open) => {
  await nextTick();
  (open ? cancelButton : trigger).value?.focus();
});
</script>

<template>
  <section>
    <h2>Delete list</h2>
    <form v-if="confirming" name="delete-list" @submit.prevent="emit('delete')">
      <p role="alert">
        Permanently delete <strong>{{ listName }}</strong> for everyone? Its Items, Payments,
        Invitations and Member access are deleted too, and cannot be recovered.
      </p>
      <button type="submit" name="confirm-delete-list" :disabled="deleting">
        Delete permanently
      </button>
      <button
        ref="cancelButton"
        type="button"
        name="cancel-delete-list"
        :disabled="deleting"
        @click="confirming = false"
      >
        Cancel
      </button>
    </form>
    <p v-else>
      <button ref="trigger" type="button" name="delete-list" @click="confirming = true">
        Delete this list
      </button>
    </p>
  </section>
</template>

<style scoped>
/* The trigger reads as a quiet danger; the confirmation is the loud one. */
p button[name="delete-list"] {
  padding-inline: 0;
  background-color: transparent;
  color: var(--color-owes);
}

form button[name="confirm-delete-list"] {
  background-color: var(--color-owes);
  color: var(--color-paper);
}
</style>
