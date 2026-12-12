import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { AppDatabase } from '../src/main/database'

const context = { outputLocale: 'zh-CN', userTimeZone: 'Asia/Shanghai' }
const now = new Date('2026-12-12T04:00:00Z')
const later = new Date('2026-12-12T04:30:00Z')
const parent = { category: 'exploration', title: '父区', mapNodeKind: 'region', remoteKey: 'test:region' } as const
const child = { category: 'exploration', title: '子区', mapNodeKind: 'subregion', remoteKey: 'test:leaf',
  parentTitle: parent.title, parentRemoteKey: parent.remoteKey } as const
const event = { category: 'limited_event' as const, title: '测试活动', remoteKey: 'test:event', activityTags: ['combat'],
  startsAt: '2026-12-11T00:00:00Z', endsAt: '2026-12-21T00:00:00Z', sourceUrl: 'https://example.com/test' }
let db: AppDatabase
const item = () => db.listChecklistItems('genshin').find(row => row.remoteKey === child.remoteKey)!
const sync = (account: string, percent?: number) =>
  db.replacePersonalSnapshot('genshin', 'exploration', 'test:' + account.repeat(64),
    percent === undefined ? [] : [parent, child].map(row => ({ ...row,
      progressPercent: row === parent ? 52 : percent,
      sourceIdentity: { provider: 'test', endpoint: 'map', externalId: row.remoteKey }
    })), 'test', now)

describe('personal observations and public transactions', () => {
  beforeEach(() => {
    db = new AppDatabase(':memory:', { seedBundledBaselines: false })
    db.mergeSyncedItems('genshin', 'public_schedule', [parent, child], now.toISOString())
    db.registerAiScheduleAgent('reviewer', '测试', now)
  })
  afterEach(() => db.close())

  it('restores per-account observations and ignores omissions within the same account', () => {
    sync('a', 100)
    sync('a')
    expect(item().reportedProgressPercent).toBe(100)
    sync('b')
    expect(item()).toMatchObject({ completed: false, progressPercent: null, reportedProgressPercent: null })
    sync('b', 67)
    db.setChecklistCompletion(item().id, true)
    sync('b', 68)
    expect(item().completed).toBe(true)
    db.setChecklistCompletion(item().id, false)
    expect(item()).toMatchObject({ completed: false, progressPercent: 68, reportedProgressPercent: 68 })
    sync('a')
    expect(item()).toMatchObject({ completed: true, reportedProgressPercent: 100 })
    sync('b')
    expect(item().reportedProgressPercent).toBe(68)
  })

  it('keeps the personal timestamp and regional evidence during a public audit', () => {
    sync('a', 100)
    const audit = db.startAiScheduleJob('reviewer', 'genshin', 'exploration', context, later)
    db.applyAiScheduleJob(audit.jobId, 'reviewer', [], [], later, [], [], [], undefined, undefined, ['exploration'])
    expect(db.listChecklistItems('genshin').find(row => row.remoteKey === parent.remoteKey)?.reportedProgressPercent).toBe(52)
    expect(db.getSyncTargetStates('genshin', true).find(row => row.target === 'exploration'))
      .toMatchObject({ lastSuccessAt: now.toISOString(), status: 'success' })
    const sql = (db as unknown as { database: DatabaseSync }).database
    expect(sql.prepare("SELECT last_success_at FROM sync_target_states WHERE game_id = 'genshin' AND target = 'exploration'").get())
      .toMatchObject({ last_success_at: now.toISOString() })
  })

  it('rolls back a failed account switch and safely migrates a sole role', () => {
    sync('a', 67)
    expect(() => sync('b', 101)).toThrow(/进度/)
    expect(item().reportedProgressPercent).toBe(67)
    db.replacePersonalSnapshot('genshin', 'exploration', 'test:' + 'b'.repeat(64), [], 'test', later,
      context, true, [], 'test:' + 'a'.repeat(64))
    expect(item().reportedProgressPercent).toBe(67)
    sync('a')
    expect(item().reportedProgressPercent).toBeNull()
    sync('b')
    expect(item().reportedProgressPercent).toBe(67)
  })

  it('rejects cross-section matches by either item id or remote key', () => {
    const audit = db.startAiScheduleJob('reviewer', 'genshin', 'events', context, later)
    for (const invalid of [{ ...event, matchItemId: item().id }, { ...event, remoteKey: child.remoteKey }]) {
      expect(() => db.applyAiScheduleJob(audit.jobId, 'reviewer', [invalid], [], later)).toThrow(/版块/)
    }
    expect(item().category).toBe('exploration')
  })

  it('rolls back the entire public batch if saving the receipt fails, then retries cleanly', () => {
    const audit = db.startAiScheduleJob('reviewer', 'genshin', 'events', context, later)
    const sql = (db as unknown as { database: DatabaseSync }).database
    sql.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE OF status ON ai_schedule_jobs
      WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`)
    const apply = () => db.applyAiScheduleJob(audit.jobId, 'reviewer', [event], [], later)
    expect(apply).toThrow('fixture failure')
    expect(db.listChecklistItems('genshin', { category: 'limited_event' })).toHaveLength(0)
    expect(db.getAiScheduleJobSummary(audit.jobId)?.status).toBe('claimed')
    sql.exec('DROP TRIGGER fail_receipt')
    expect(apply().merge.added).toBe(1)
    expect(db.getSyncTargetStates('genshin', true).find(row => row.target === 'events')?.lastSuccessAt).toBeNull()
  })
})
