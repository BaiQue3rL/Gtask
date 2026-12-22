import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { AppDatabase } from '../src/main/database'
import { legacyCatalog } from '../src/main/catalog-compiler'
import { parseRemoteCatalogFeed } from '../src/main/remote-catalog-update'
import { getPersonalSyncTargets } from '../src/main/sync/personal-sync-capabilities'
import { SUPPORTED_GAME_IDS } from '../src/shared/contracts'

const catalog = parseRemoteCatalogFeed(JSON.parse(readFileSync('updates/v4/catalog.json', 'utf8')))
const sourceUrl = 'https://example.com/fixtures'
const staged = { category: 'limited_event', remoteKey: 'event:test-stages', title: '测试活动', activityTags: ['combat'],
  startsAt: '2026-12-18T10:00:00+08:00', endsAt: '2026-12-28T04:00:00+08:00', sourceUrl }
const at = (instant: string) => vi.setSystemTime(new Date(instant))
let db: AppDatabase

beforeEach(() => {
  vi.useFakeTimers()
  at('2026-12-22T20:00:00+08:00')
  db = new AppDatabase(':memory:')
  db.applyRemoteCatalogFeed(catalog)
})
afterEach(() => { db.close(); vi.useRealTimers() })

describe('published weekly challenges and Silver Palace', () => {
  it('ships a strict legacy projection and one stable weekly track per qualifying game', () => {
    const legacy = legacyCatalog(catalog)
    expect(legacy).toEqual(JSON.parse(readFileSync('updates/catalog.json', 'utf8')))
    expect(legacy.games).toHaveLength(4)
    expect(JSON.stringify(legacy.games)).not.toMatch(/weeklyRewards|availability|silver-palace/)
    const rows = SUPPORTED_GAME_IDS.flatMap(id => db.listChecklistItems(id).filter(item => item.weeklyRewards))
    expect(rows.map(row => row.gameId)).toEqual(['star-rail', 'zenless', 'wuthering-waves', 'silver-palace'])
    for (const row of rows) db.setChecklistCompletion(row.id, true)
    at('2026-12-28T03:59:59+08:00')
    db.maintainChecklistTimeState()
    for (const row of rows) expect(db.getChecklistItem(row.id).completed).toBe(true)
    at('2026-12-28T04:00:00+08:00')
    db.maintainChecklistTimeState()
    for (const row of rows) {
      expect(db.getChecklistItem(row.id)).toMatchObject({ completed: false, manualCompletionLocked: false,
        weeklyRewards: true, remoteKey: row.remoteKey, modeKey: row.modeKey })
      expect(Date.parse(db.getChecklistItem(row.id).endsAt!)).toBe(Date.parse('2027-01-04T04:00:00+08:00'))
    }
    db.setChecklistCompletion(rows[0].id, true)
    db.applyRemoteCatalogFeed({ ...catalog, revision: 'replay', publishedAt: new Date().toISOString() })
    expect(db.getChecklistItem(rows[0].id).completed).toBe(true)
    at('2027-02-03T04:00:00+08:00')
    db.maintainChecklistTimeState()
    expect(db.getChecklistItem(rows[0].id).completed).toBe(false)
  })

  it('keeps weekly checks manual even for a unique same-name personal match', () => {
    const row = db.listChecklistItems('star-rail').find(item => item.weeklyRewards)!
    const result = db.replacePersonalSnapshot('star-rail', 'cycles', 'miyoushe:' + 'a'.repeat(64),
      [{ category: 'endgame', title: row.title, remoteKey: row.remoteKey!, modeKey: row.modeKey,
        startsAt: row.startsAt, endsAt: row.endsAt, completed: true,
        sourceIdentity: { provider: 'miyoushe', externalId: 'battle', endpoint: 'test' } }], 'test')
    expect(result.progress.unmatched).toBe(1)
    expect(db.getChecklistItem(row.id).completed).toBe(false)
  })

  it('respects the exceptional launch period and stops at unconfirmed boundaries', () => {
    const id = 'silver-palace'
    expect(getPersonalSyncTargets(id)).toEqual([])
    expect(db.getSyncTargetStates(id).find(target => target.target === 'exploration')).toMatchObject({
      catalogCoverage: 'complete', catalogSource: 'public_schedule'
    })
    expect(db.getSyncSettings(id).autoSyncEnabled).toBe(false)
    expect(() => db.updateSyncSettings(id, { autoSyncEnabled: true })).toThrow(/不支持/)
    expect(() => db.replacePersonalSnapshot(id, 'cycles', 'example:' + 'a'.repeat(64), [], 'test')).toThrow(/不支持/)
    const rows = db.listChecklistItems(id)
    const regions = rows.filter(item => item.mapNodeKind === 'region')
    expect(regions.map(parent => rows.filter(item => item.parentRemoteKey === parent.remoteKey).length).sort()).toEqual([2, 4, 6])
    expect(rows.find(item => item.category === 'limited_event')?.availability).toEqual({ participation: 'multi_day' })
    const storm = rows.find(item => item.modeKey === 'brainstorm')!
    db.setChecklistCompletion(storm.id, true)
    at('2027-01-11T04:00:00+08:00')
    db.maintainChecklistTimeState()
    expect(db.getChecklistItem(storm.id)).toMatchObject({ completed: false, endsAt: '2027-01-25T06:00:00+08:00' })
    at('2027-01-25T06:00:00+08:00')
    db.maintainChecklistTimeState()
    expect(db.listGameVersionSummaries().find(game => game.gameId === id)?.endsAt).toBeNull()
    expect(db.getChecklistItem(storm.id).periodKey).toBe('brainstorm:3000')
  })

  it('retains checked state on availability changes, legacy replays and corrections', () => {
    // Keep fixture dates independent of the latest production revision.
    db.close()
    db = new AppDatabase(':memory:', { seedBundledBaselines: false })
    const update = (schemaVersion: number, data: unknown, hour: number) => db.applyRemoteCatalogFeed(parseRemoteCatalogFeed({
      schemaVersion, revision: 'new-' + hour, publishedAt: '2026-12-22T' + hour + ':00:00Z',
      games: [{ gameId: 'genshin', upserts: [data] }]
    }))
    update(4, { ...staged, availability: { fullyOpenAt: '2026-12-22' } }, 14)
    const row = db.listChecklistItems('genshin')[0]
    expect(row.availability?.fullyOpenAt).toBe('2026-12-22')
    db.setChecklistCompletion(row.id, true)
    expect(update(4, { ...staged, availability: { participation: 'daily' } }, 15).updated).toBe(1)
    update(3, staged, 16)
    expect(db.getChecklistItem(row.id)).toMatchObject({ completed: true, availability: { participation: 'daily' } })
    update(4, staged, 17)
    expect(db.getChecklistItem(row.id).availability).toBeUndefined()
    expect(db.getChecklistItem(row.id).completed).toBe(true)
  })
})
