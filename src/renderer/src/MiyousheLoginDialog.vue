<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { MiyousheQrLoginState } from '../../shared/contracts'
import DialogCloseButton from './DialogCloseButton.vue'
import ModalLayer from './ModalLayer.vue'
import { userError } from './user-error'

const emit = defineEmits<{ close: [confirmed: boolean] }>()
const session = ref<MiyousheQrLoginState | null>(null)
const error = ref('')
let timer: number | undefined
let closed = false

function cancel(id: string): void {
  void window.gtask.cancelMiyousheQrLogin(id).catch(() => {})
}

async function start(): Promise<void> {
  session.value = null
  error.value = ''
  try {
    const created = await window.gtask.startMiyousheQrLogin()
    if (closed) return cancel(created.sessionId)
    session.value = created
    timer = window.setTimeout(poll, 1000)
  } catch (reason) {
    error.value = userError(reason, '二维码获取失败，请重新获取')
  }
}

async function poll(): Promise<void> {
  const id = session.value?.sessionId
  if (!id || closed) return
  try {
    const next = await window.gtask.pollMiyousheQrLogin(id)
    if (closed) return
    session.value = next
    if (next.status !== 'confirmed' && next.status !== 'expired') timer = window.setTimeout(poll, 1000)
  } catch (reason) {
    if (closed) return
    session.value = null
    cancel(id)
    error.value = userError(reason, '无法确认扫码状态，请重新获取二维码')
  }
}

function close(): void {
  emit('close', session.value?.status === 'confirmed')
}

onMounted(start)
onBeforeUnmount(() => {
  closed = true
  window.clearTimeout(timer)
  if (session.value && !['confirmed', 'expired'].includes(session.value.status)) cancel(session.value.sessionId)
})
</script>

<template>
  <ModalLayer aria-label="米游社扫码登录" @dismiss="close">
    <section class="editor-modal login-modal">
      <div class="modal-header">
        <h2>米游社扫码登录</h2>
        <DialogCloseButton aria-label="关闭米游社登录" @click="close" />
      </div>
      <p v-if="error" class="login-error" role="alert">{{ error }}</p>
      <div v-else-if="session" class="qr-login-content" role="status">
        <img v-if="session.qrCodeDataUrl" :src="session.qrCodeDataUrl" alt="米游社登录二维码" width="280" height="280">
        <div v-else-if="session.status === 'confirmed' || session.status === 'expired'"
          class="qr-login-result" :class="session.status" aria-hidden="true">
          {{ session.status === 'confirmed' ? '✓' : '!' }}
        </div>
        <strong>{{ session.message }}</strong>
      </div>
      <p v-else role="status">正在获取二维码…</p>
      <div class="login-actions">
        <button v-if="session?.status === 'confirmed'" class="primary-button" type="button" @click="close">完成</button>
        <button v-else class="secondary-button" type="button" @click="close">取消</button>
        <button v-if="error || session?.status === 'expired'" class="primary-button" type="button" @click="start">
          重新获取二维码
        </button>
      </div>
    </section>
  </ModalLayer>
</template>
