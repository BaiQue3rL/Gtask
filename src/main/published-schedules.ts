import { z } from 'zod'
import type { ChecklistItem, GameId } from '../shared/contracts'
import { findCycleMode, predictCycleWindow, type CycleModeDefinition, type CycleVersionWindow } from './sync/cycle-catalog'

export const publicTimestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value), '时间必须带时区')
export const availabilitySchema = z.object({
  fullyOpenAt: z.union([z.literal('phased'), z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
  participation: z.enum(['daily', 'multi_day']).optional()
}).strict().refine(value => value.fullyOpenAt || value.participation, '需提供分阶段开放或参与限制')

/** Date-only announcements refer to a China server calendar day, never a guessed reset hour. */
export function validateItemTiming(item: {
  category: string
  startsAt?: string | null
  endsAt?: string | null
  availability?: z.infer<typeof availabilitySchema>
  weeklyRewards?: true
}): string | null {
  if (item.weeklyRewards !== undefined && (item.category !== 'endgame' || item.weeklyRewards !== true)) {
    return '周奖励标识仅适用于周期挑战'
  }
  if (!item.availability) return null
  if (item.category !== 'limited_event') return '开放进度仅适用于限时活动'
  const at = availabilitySchema.parse(item.availability).fullyOpenAt
  if (!at || at === 'phased') return null
  const byDay = at.length === 10
  const open = Date.parse(byDay ? at + 'T00:00:00+08:00' : at)
  if ((item.startsAt && open + (byDay ? 86_400_000 : 0) <= Date.parse(item.startsAt)) ||
      (item.endsAt && open >= Date.parse(item.endsAt))) return '全部开放时间须在活动期间内'
  return null
}

const https = z.string().url().refine((value) => new URL(value).protocol === 'https:')
const key = z.string().trim().min(1).max(160)
const intervalPolicy = z.object({ kind: z.literal('interval'), anchorStartsAt: publicTimestamp,
  cadenceDays: z.number().positive().max(366), durationDays: z.number().positive().max(366) }).strict()
const monthlyPolicy = z.object({ kind: z.literal('monthly'), startDay: z.number().int().min(1).max(28),
  hour: z.number().int().min(0).max(23), timeZoneOffsetHours: z.number().min(-12).max(14) }).strict()
export const cyclePolicySchema = z.discriminatedUnion('kind', [intervalPolicy, monthlyPolicy,
  z.object({ kind: z.literal('version-relative'), startDayOffset: z.number().int().min(0).max(60),
    hour: z.number().int().min(0).max(23), timeZoneOffsetHours: z.number().min(-12).max(14),
    fallback: intervalPolicy }).strict()
]).superRefine((policy, context) => {
  const interval = policy.kind === 'interval' ? policy : policy.kind === 'version-relative' ? policy.fallback : null
  if (interval && interval.durationDays > interval.cadenceDays) context.addIssue({ code: 'custom', message: '开放时长不能大于开启间隔' })
})

export const deadlineReviewSchema = z.object({
  eligibility: z.literal('confirmed_limited'), openState: z.literal('confirmed_open'),
  limitedSourceUrl: https, openSourceUrl: https,
  checkedSources: z.array(https).min(1).max(20),
  checkedAt: publicTimestamp, reviewAt: publicTimestamp,
  missingReason: z.string().trim().min(1).max(500)
}).strict().superRefine((review, context) => {
  if (Date.parse(review.reviewAt) <= Date.parse(review.checkedAt)) context.addIssue({ code: 'custom', message: '复核节点必须晚于本次核查' })
})
export type DeadlineReview = z.infer<typeof deadlineReviewSchema>

const common = { key, sourceUrl: https }
export const publishedScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('cycle_rule'), remoteKey: key, modeKey: key,
    title: z.string().trim().min(1).max(120), effectiveFrom: publicTimestamp, policy: cyclePolicySchema }).strict(),
  z.object({ ...common, kind: z.literal('cycle_window'), remoteKey: key, modeKey: key,
    periodKey: key, nominalStartsAt: publicTimestamp, startsAt: publicTimestamp, endsAt: publicTimestamp }).strict(),
  z.object({ ...common, kind: z.literal('version_window'), periodKey: key,
    nominalStartsAt: publicTimestamp, startsAt: publicTimestamp, endsAt: publicTimestamp,
    timeZone: z.string().min(1).max(100), confidence: z.number().min(0).max(1) }).strict(),
  z.object({ ...common, kind: z.literal('version_rule'), effectiveFrom: publicTimestamp,
    cadenceDays: z.number().positive().max(366) }).strict()
]).superRefine((record, context) => {
  if ('startsAt' in record && Date.parse(record.startsAt) >= Date.parse(record.endsAt)) {
    context.addIssue({ code: 'custom', message: '开始必须早于结束' })
  }
})
export type PublishedSchedule = z.infer<typeof publishedScheduleSchema>
export const scheduleArchiveSchema = z.object({ kind: z.enum(['cycle_rule', 'cycle_window', 'version_window', 'version_rule']), key }).strict()

/** Apply only published definitions. Personal observations cannot call this path. */
export function resolvePublishedCycle(
  gameId: GameId,
  item: Pick<ChecklistItem, 'modeKey' | 'remoteKey' | 'title' | 'startsAt' | 'endsAt' | 'periodKey'>,
  records: PublishedSchedule[],
  reference: Date,
  versionWindow?: CycleVersionWindow | null
): { definition: Pick<CycleModeDefinition, 'title' | 'remoteKey' | 'modeKey'>; startsAt: string; endsAt: string; periodKey: string; sourceUrl: string | null; calibration: boolean } | null {
  const now = reference.getTime()
  const rules = records.filter((record): record is Extract<PublishedSchedule, { kind: 'cycle_rule' }> =>
    record.kind === 'cycle_rule' && record.remoteKey === item.remoteKey
  ).sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom))
  let rule = rules.find((record) => Date.parse(record.effectiveFrom) <= now)
  let definition: CycleModeDefinition | null = rule ? { gameId, modeKey: rule.modeKey, remoteKey: rule.remoteKey,
    title: rule.title, aliases: [], prediction: rule.policy } : findCycleMode(gameId, { ...item, remoteKey: item.remoteKey ?? '' })
  const exceptions = records.filter((record): record is Extract<PublishedSchedule, { kind: 'cycle_window' }> =>
    record.kind === 'cycle_window' && record.remoteKey === item.remoteKey
  )
  // A launch schedule can publish an exceptional second period before the recurring cadence is known.
  const identity = definition ?? (item.remoteKey && item.modeKey
    ? { title: item.title, remoteKey: item.remoteKey, modeKey: item.modeKey } : null)
  if (!identity) return null
  // An exception for the current identity can correct its boundary without a reset.
  const start = Date.parse(item.startsAt ?? '')
  const oldEnd = Date.parse(item.endsAt ?? '')
  const currentException = exceptions.find((record) =>
    record.periodKey === item.periodKey || Date.parse(record.nominalStartsAt) === start)
  if (currentException && Date.parse(currentException.endsAt) > now) {
    return { ...currentException, definition: identity, calibration: true }
  }
  // A later nominal period can open before the previous predicted end.
  // Its actual published start is the reset boundary, even for an explicit old key.
  const active = exceptions.find(record => Date.parse(record.startsAt) <= now && Date.parse(record.endsAt) > now)
  if (active && Date.parse(active.nominalStartsAt) >= oldEnd) {
    return { ...active, definition: identity, calibration: false }
  }
  if (!definition) return null
  // Historical seeds can predict a still-open but obsolete interval before
  // the bundled publication is read. Only re-evaluate machine predictions.
  const unexpired = !currentException && oldEnd > now
  if (unexpired && (!rule || !item.periodKey?.startsWith(`predicted:${gameId}:${definition.modeKey}:`))) return null
  let window = predictCycleWindow(definition, reference, undefined, versionWindow)
  if (!window || Date.parse(window.endsAt) <= now) return null
  // A shortened exception replaces the entire nominal slot. Advance from
  // the original rule's end or the same slot would reopen in the gap.
  let appliedThrough = now
  for (let remaining = exceptions.length + rules.length; remaining > 0; remaining--) {
    const nominal = Date.parse(window.startsAt)
    const skipped = !active && exceptions.some(record =>
      Date.parse(record.nominalStartsAt) === nominal && Date.parse(record.endsAt) <= now)
    const boundary = skipped ? Date.parse(window.endsAt) : nominal
    const nextRule = rules.find(record => Date.parse(record.effectiveFrom) > appliedThrough && Date.parse(record.effectiveFrom) <= boundary)
    if (!nextRule && !skipped) break
    const cursor = nextRule ? Date.parse(nextRule.effectiveFrom) : boundary
    if (nextRule) {
      rule = nextRule
      definition = { gameId, modeKey: rule.modeKey, remoteKey: rule.remoteKey, title: rule.title, aliases: [], prediction: rule.policy }
    }
    appliedThrough = cursor
    window = predictCycleWindow(definition, new Date(cursor), undefined, versionWindow)
    if (!window || Date.parse(window.endsAt) <= cursor) return null
  }
  const nominal = Date.parse(window.startsAt)
  const exception = active ?? exceptions.find(record => Date.parse(record.endsAt) > now && Date.parse(record.nominalStartsAt) === nominal)
  const resolved = exception ?? { ...window, periodKey: `predicted:${gameId}:${definition.modeKey}:${window.startsAt}`, sourceUrl: rule?.sourceUrl ?? null }
  // A clock rollback must not rewind a later period. A changed anchor
  // within the same live interval corrects the dates without clearing it.
  if (unexpired && Date.parse(resolved.endsAt) <= start) return null
  const calibration = unexpired && Date.parse(resolved.startsAt) < oldEnd
  return { ...resolved, definition, calibration }
}

export const PUBLIC_TIME_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS public_time_records (
    game_id TEXT NOT NULL REFERENCES games(id), kind TEXT NOT NULL, record_key TEXT NOT NULL,
    payload_json TEXT NOT NULL, verified_at TEXT NOT NULL, retired INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(game_id, kind, record_key)
  );
`
