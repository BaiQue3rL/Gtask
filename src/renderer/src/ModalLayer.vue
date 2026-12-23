<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import DialogCloseButton from './DialogCloseButton.vue'

const error = defineModel<string>('error', { default: '' })
defineEmits<{ dismiss: [] }>()
const layer = ref<HTMLDialogElement>()

onMounted(() => {
  error.value = ''
  layer.value?.showModal()
})
onBeforeUnmount(() => {
  layer.value?.close()
  error.value = ''
})

// showModal makes the rest of the application inert and restores focus on
// close. Keep keyboard traversal inside the top dialog, including nested prompts.
function wrapFocus(event: KeyboardEvent): void {
  const controls = Array.from(layer.value!.querySelectorAll<HTMLElement>(
    'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]'
  )).filter(control => control.tabIndex >= 0 && control.getClientRects().length)
  const first = controls[0]
  const last = controls.at(-1)
  if (!first || !last) {
    event.preventDefault()
    return
  }
  if (document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  }
}
</script>

<template>
  <dialog ref="layer" class="modal-backdrop" @cancel.prevent="$emit('dismiss')" @click.self="$emit('dismiss')" @keydown.tab="wrapFocus">
    <slot />
    <div v-if="error" class="dialog-error" role="alert">
      <span>{{ error }}</span>
      <DialogCloseButton aria-label="关闭提示" @click="error = ''" />
    </div>
  </dialog>
</template>
