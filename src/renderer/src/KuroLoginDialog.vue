<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import type { KuroCommunityRole } from '../../shared/contracts'
import DialogCloseButton from './DialogCloseButton.vue'
import ModalLayer from './ModalLayer.vue'
import { kuroRoleKey } from './kuro-role-key'
import { userError } from './user-error'

const emit = defineEmits<{ close: [confirmed: boolean] }>()
const phase = ref<'phone' | 'code' | 'role'>('phone')
const phone = ref('')
const code = ref('')
const roles = ref<KuroCommunityRole[]>([])
const selection = ref('')
const role = computed(() => roles.value.find(candidate => kuroRoleKey(candidate) === selection.value))
const busy = ref(false)
const message = ref('')
const error = ref('')
const field = ref<HTMLInputElement | HTMLSelectElement>()
const ready = computed(() => {
  if (busy.value) return false
  if (phase.value === 'phone') return /^1\d{10}$/.test(phone.value.trim())
  if (phase.value === 'code') return /^\d{6}$/.test(code.value.trim())
  return Boolean(role.value)
})
const labels = {
  phone: { action: '获取短信验证码', pending: '等待验证…', failure: '验证码发送失败，请稍后重试' },
  code: { action: '登录', pending: '登录中…', failure: '登录失败，请稍后重试' },
  role: { action: '确认角色', pending: '验证中…', failure: '角色验证失败，请稍后重试' }
}
let sessionId = ''

function cancelSession(): void {
  if (sessionId) void window.gtask.cancelKuroCommunityLogin(sessionId).catch(() => {})
  sessionId = ''
}
onBeforeUnmount(cancelSession)

function dismiss(): void {
  if (!busy.value) emit('close', false)
}

function back(): void {
  cancelSession()
  code.value = ''
  roles.value = []
  selection.value = ''
  error.value = ''
  message.value = ''
  phase.value = 'phone'
  void nextTick(() => field.value?.focus())
}

async function submit(): Promise<void> {
  if (!ready.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (phase.value === 'phone') {
      message.value = '请在弹窗中完成滑块验证'
      const state = await window.gtask.sendKuroCommunitySms(phone.value)
      sessionId = state.sessionId
      phase.value = 'code'
      message.value = state.message
    } else if (phase.value === 'code') {
      const result = await window.gtask.completeKuroCommunityLogin(sessionId, code.value)
      roles.value = result.roles
      selection.value = result.roles.length === 1 ? kuroRoleKey(result.roles[0]) : ''
      phase.value = 'role'
      code.value = ''
    } else if (role.value) {
      await window.gtask.storeKuroCommunityLogin(sessionId, role.value.roleId, role.value.serverId)
      sessionId = ''
      emit('close', true)
      return
    }
  } catch (reason) {
    message.value = ''
    error.value = userError(reason, labels[phase.value].failure)
  } finally {
    busy.value = false
  }
  await nextTick()
  field.value?.focus()
  if (error.value && field.value instanceof HTMLInputElement) field.value.select()
}
</script>

<template>
  <ModalLayer aria-label="登录库街区" @dismiss="dismiss">
    <form class="editor-modal kuro-credential-modal" @submit.prevent="submit">
      <div class="modal-header">
        <h2>登录库街区</h2>
        <DialogCloseButton aria-label="关闭库街区登录" :disabled="busy" @click="dismiss" />
      </div>
      <div class="kuro-credential-form">
        <label v-if="phase === 'phone'">
          手机号
          <input ref="field" v-model="phone" type="tel" inputmode="numeric" maxlength="11" autocomplete="tel"
            spellcheck="false" placeholder="库街区绑定的手机号" autofocus :disabled="busy" @input="error = ''">
        </label>
        <label v-else-if="phase === 'code'">
          短信验证码
          <input ref="field" v-model="code" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code"
            spellcheck="false" placeholder="6 位验证码" :disabled="busy" @input="error = ''">
        </label>
        <label v-else>
          选择角色
          <select ref="field" v-model="selection" :disabled="busy" @change="error = ''">
            <option value="" disabled>请选择角色</option>
            <option v-for="candidate in roles" :key="kuroRoleKey(candidate)" :value="kuroRoleKey(candidate)">
              {{ candidate.roleName }} · {{ candidate.serverName || candidate.serverId }} · {{ candidate.roleId }}
            </option>
          </select>
        </label>
        <p v-if="error" class="login-error" role="alert">{{ error }}</p>
        <p v-else-if="message" class="credential-import-message" role="status">{{ message }}</p>
      </div>
      <div class="login-actions">
        <button v-if="phase !== 'phone'" class="secondary-button login-back" type="button" :disabled="busy" @click="back">返回手机号</button>
        <button class="secondary-button" type="button" :disabled="busy" @click="dismiss">取消</button>
        <button class="primary-button" type="submit" :disabled="!ready">{{ busy ? labels[phase].pending : labels[phase].action }}</button>
      </div>
    </form>
  </ModalLayer>
</template>
