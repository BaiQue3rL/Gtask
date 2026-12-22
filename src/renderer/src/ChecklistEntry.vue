<script setup lang="ts">
import { computed } from 'vue'
import type { ChecklistItem, ChecklistSection } from '../../shared/contracts'
import { activityTiming, formatDuration } from './activity-availability'
import { checklistDeadlineTone } from './checklist-deadline'
import { isChecklistRowComplete, type ChecklistTreeRow } from './map-tree'

const props = defineProps<{ row: ChecklistTreeRow; section: ChecklistSection; collapsed: boolean; now: number }>()
const emit = defineEmits<{
  toggle: [item: ChecklistItem, completed: boolean]
  branch: [item: ChecklistItem]
  edit: [item: ChecklistItem]
}>()
const item = computed(() => props.row.item)
const complete = computed(() => isChecklistRowComplete(props.row))
const isMap = computed(() => props.section === 'exploration')
const isBranch = computed(() => isMap.value && props.row.hasChildren)
const actionable = computed(() => props.section === 'custom' || isBranch.value)
const branchAction = computed(() => props.collapsed ? '展开子区域' : '收起子区域')
const progressDescription = computed(() => {
  const summary = props.row.mapSummary
  if (!summary) return ''
  const unknown = summary.unknown ? `，${summary.unknown} 项进度待确认` : ''
  const official = item.value.reportedProgressPercent
  return `已完成 ${summary.completed} 个，共收录并开放 ${summary.total} 个区域${unknown}` +
    (official != null ? `，官方总探索度 ${official}%` : '')
})
const availability = computed(() => complete.value ? null : activityTiming(item.value, props.now))
const weeklyHint = computed(() => item.value.gameId === 'wuthering-waves' && item.value.modeKey === 'weekly-journey'
  ? '本周游历值大于 0 即可同步为已完成，也可手动勾选。换周自动重置。'
  : '本周参与后手动勾选，换周自动重置。')
const timing = computed(() => {
  const { startsAt, endsAt, category } = item.value
  const upcoming = startsAt && Date.parse(startsAt) > props.now
  const value = upcoming ? startsAt : endsAt
  if (!value) return category === 'limited_event' ? { text: '截止时间待确认', tone: '', title: '' } : null
  const diff = Date.parse(value) - props.now
  const duration = formatDuration(diff)
  return {
    text: diff <= 0 ? '已到期' : `${upcoming ? '距离开始' : '剩余'} ${duration}`,
    tone: complete.value ? '' : upcoming ? 'upcoming' : diff <= 0 ? 'expired' : checklistDeadlineTone(value, props.now),
    title: `${upcoming ? '开始' : '截止'} ${new Date(value).toLocaleString('zh-CN', { hour12: false })}`
  }
})

function activate(): void {
  if (isBranch.value) emit('branch', item.value)
  else if (props.section === 'custom') emit('edit', item.value)
}
</script>

<template>
  <div
    class="checklist-row"
    :class="{ completed: complete, 'map-tree-row': isMap, 'map-summary-row': Boolean(row.mapSummary), 'has-item-menu': section === 'custom' }"
    :style="isMap ? { '--tree-depth': row.depth } : undefined"
  >
    <button v-if="!row.mapSummary" class="check-button" type="button"
      :aria-label="complete ? '标为未完成' : '标为完成'" :aria-description="item.title"
      @click="emit('toggle', item, complete)">
      <svg v-if="complete" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
    </button>
    <component :is="actionable ? 'button' : 'div'" class="item-main" :type="actionable ? 'button' : undefined"
      :title="isBranch ? branchAction : undefined" :aria-expanded="isBranch ? !collapsed : undefined"
      :aria-label="isBranch ? branchAction : undefined"
      :aria-description="isBranch ? item.title + '，' + progressDescription : undefined"
      v-on="actionable ? { click: activate } : {}">
      <span v-if="row.mapSummary" class="map-tree-toggle" aria-hidden="true">
        <svg v-if="isBranch" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5"/></svg>
      </span>
      <span class="item-identity">
        <span class="item-title">{{ item.title }}</span>
        <span v-if="item.weeklyRewards" class="activity-tag" :title="weeklyHint">每周</span>
        <span v-if="availability?.warning" class="activity-tag participation-warning"
          title="无法在最后一天一次完成，建议尽早参与">{{ availability.warning }}</span>
        <span v-if="item.activityTags.length" class="activity-tags">
          <span v-for="tag in item.activityTags" :key="tag" class="activity-tag">{{ tag }}</span>
        </span>
      </span>
      <span v-if="row.mapSummary" class="item-map-summary" :title="progressDescription" :aria-label="progressDescription">{{ row.mapSummary.completed }}/{{ row.mapSummary.total }}</span>
      <span v-else-if="isMap && row.displayProgressPercent !== null" class="item-progress">{{ row.displayProgressPercent }}%</span>
      <span v-else-if="isMap && !complete" class="item-map-reference">进度待确认</span>
      <span v-else-if="timing" class="item-timing">
        <span class="deadline" :class="timing.tone" :title="timing.title">{{ timing.text }}</span>
        <span v-if="availability?.text" class="open-timing" :class="{ opened: availability.opened }"
          :title="availability.title">{{ availability.text }}</span>
      </span>
    </component>
    <button v-if="section === 'custom'" class="more-button" type="button" aria-label="编辑" :aria-description="item.title"
      @click="emit('edit', item)">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m3 14 10-10a2.12 2.12 0 0 1 3 3L6 17l-4 1 1-4ZM12 5l3 3"/></svg>
    </button>
  </div>
</template>
