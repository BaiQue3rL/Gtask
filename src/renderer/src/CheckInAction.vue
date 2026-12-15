<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import {
  CHECK_IN_MESSAGES, type CheckInReport, type GameId, type GameSummary
} from '../../shared/contracts'
import ModalLayer from './ModalLayer.vue'
import { personalCredentialProvider } from './sync-credential-notice'
import { userError } from './user-error'

defineProps<{ games: GameSummary[]; icons: Record<GameId, string> }>()
const emit = defineEmits<{ settings: [section: 'games' | 'account-data'] }>()
const open = ref(false)
const busy = ref(false)
const unseen = ref(false)
const error = ref('')
const report = shallowRef<CheckInReport>()
const results = computed(() => report.value?.results ?? [])
const signed = computed(() => results.value.filter(item =>
  item.status === 'signed' || item.status === 'already_signed'))
const needsLogin = computed(() => results.value.some(item =>
  item.status === 'not_logged_in' || item.status === 'login_expired'))
const label = computed(() => busy.value ? '签到中…' : unseen.value ? '查看签到结果' : '一键签到')

async function run(): Promise<void> {
  open.value = true
  if (busy.value || unseen.value) {
    unseen.value = false
    return
  }
  busy.value = true
  error.value = ''
  report.value = undefined
  try {
    report.value = await window.gtask.checkIn()
  } catch (reason) {
    error.value = userError(reason, '无法执行签到，请稍后重试')
  } finally {
    busy.value = false
    unseen.value = !open.value
  }
}

function settings(): void {
  open.value = false
  emit('settings', needsLogin.value ? 'account-data' : 'games')
}
</script>

<template>
  <button type="button" :title="label" :aria-label="label" :disabled="!games.length" @click="run">
    <span class="sidebar-action-label">
      <svg class="sidebar-action-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M7 3v4m10-4v4M3 10h18m-13 5 2.6 2.5L16 12.8" />
      </svg>
      <span>{{ label }}</span>
    </span>
    <span v-if="busy || unseen" class="check-in-dot" aria-hidden="true"></span>
  </button>
  <Teleport to="body">
    <ModalLayer v-if="open" aria-labelledby="check-in-title" @dismiss="open = false">
      <section class="prompt-modal check-in-dialog">
        <div class="modal-header">
          <div>
            <h2 id="check-in-title">游戏签到</h2>
            <p class="summary" role="status">
              <template v-if="busy">正在核对今日状态并领取游戏奖励…</template>
              <template v-else-if="error">{{ error }}</template>
              <template v-else-if="!signed.length && needsLogin">请前往账号设置，每个平台登录一次即可</template>
              <template v-else-if="!signed.length">今日签到状态待确认</template>
              <template v-else>今日已签到 {{ signed.length }} / {{ results.length }} 款游戏</template>
            </p>
          </div>
          <button class="close-button" type="button" aria-label="关闭签到结果" @click="open = false">×</button>
        </div>
        <div v-if="results.length" class="check-in-list">
          <div v-for="item in results" :key="item.gameId" class="check-in-row">
            <img class="game-icon" :src="icons[item.gameId]" alt="">
            <div>
              <strong>{{ games.find(game => game.id === item.gameId)?.name }}</strong>
              <small>{{ personalCredentialProvider(item.gameId) === 'miyoushe' ? '米游社' : '库街区' }}</small>
            </div>
            <span :class="{ success: signed.includes(item) }">{{ CHECK_IN_MESSAGES[item.status] }}</span>
          </div>
        </div>
        <div class="prompt-actions">
          <button v-if="!busy" class="secondary-button" type="button" @click="settings">
            {{ needsLogin ? '账号设置' : '签到设置' }}
          </button>
          <button class="primary-button" type="button" @click="open = false">{{ busy ? '后台继续' : '完成' }}</button>
        </div>
      </section>
    </ModalLayer>
  </Teleport>
</template>

<style scoped>
.check-in-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--color-info); }
.check-in-dialog { max-height: calc(100vh - 48px); overflow-y: auto; }
.summary { margin: 6px 0 0; color: var(--color-neutral-foreground-3); font-size: 13px; }
.check-in-list {
  overflow: hidden;
  border: 1px solid var(--color-neutral-stroke-subtle);
  border-radius: var(--radius-medium);
  background: var(--color-neutral-background-2);
}
.check-in-row {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) minmax(0, max-content);
  align-items: center;
  gap: 10px;
  padding: 12px;
  font-size: 13px;
}
.check-in-row + .check-in-row { border-top: 1px solid var(--color-neutral-stroke-subtle); }
.check-in-row small { display: block; margin-top: 2px; color: var(--color-neutral-foreground-4); }
.check-in-row > span { max-width: 180px; color: var(--color-warning); text-align: right; }
.check-in-row > .success { color: var(--color-success); }
@media (max-width: 490px) {
  .check-in-row { grid-template-columns: 30px minmax(0, 1fr); gap: 4px 10px; }
  .check-in-row > span { grid-column: 2; max-width: none; text-align: left; }
  .check-in-row small { display: inline; margin-left: 8px; }
}
@media (max-width: 800px) {
  .check-in-dot { position: absolute; top: 5px; right: 9px; }
}
</style>
