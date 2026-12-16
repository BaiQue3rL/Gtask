import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import catalogHistory from './fixtures/catalog-publication-history.json'
import { AppDatabase } from '../src/main/database'
import { getBundledMapCatalog } from '../src/main/sync/map-catalog'
import { buildMapTreeRows, filterIncompleteMapTreeRows, isChecklistRowComplete } from '../src/renderer/src/map-tree'
import {
  RemoteCatalogUpdateService,
  createDefaultRemoteCatalogProviders,
  parseRemoteCatalogFeed,
  readRemoteCatalogUpdateState,
  writeRemoteCatalogUpdateState,
  type RemoteCatalogFeed
} from '../src/main/remote-catalog-update'

const reference = new Date('2026-08-11T12:30:00.000Z')
const startsAt = '2026-08-11T12:00:00.000Z'
const endsAt = '2026-08-18T12:00:00.000Z'
const sourceUrl = 'https://github.com/BaiQue3rL/Gtask/blob/main/updates/catalog.json'

let database: AppDatabase | null = null
const temporaryDirectories: string[] = []

afterEach(() => {
  vi.useRealTimers()
  database?.close()
  database = null
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function event(remoteKey = 'hot-test:genshin:events') {
  return {
    remoteKey,
    category: 'limited_event' as const,
    title: '测试',
    startsAt,
    endsAt,
    activityTags: ['combat'],
    scheduleKind: 'fixed_window' as const,
    timeZone: 'Asia/Shanghai',
    sourceUrl
  }
}

function feed(
  revision: string,
  publishedAt: string,
  games: RemoteCatalogFeed['games'] = [{
    gameId: 'genshin',
    upserts: [event()],
    archives: []
  }]
): RemoteCatalogFeed {
  return parseRemoteCatalogFeed({
    schemaVersion: 1,
    revision,
    publishedAt,
    games
  })
}

describe('remote catalog update', () => {
  it('rejects a reused key from another section without transferring its check or committing a partial feed', () => {
    database = new AppDatabase(':memory:', { seedBundledBaselines: false })
    database.applyRemoteCatalogFeed(feed('original', startsAt), reference)
    const original = database.listChecklistItems('genshin')[0]
    database.setChecklistCompletion(original.id, true)
    const replacement = feed('replaced', reference.toISOString(), [{
      gameId: 'genshin', archives: [], upserts: [event('additional'), {
        category: 'endgame', title: '新增挑战', remoteKey: event().remoteKey,
        modeKey: 'different', periodKey: 'different:1', startsAt, endsAt, sourceUrl
      }]
    }])
    expect(() => database!.applyRemoteCatalogFeed(replacement, reference)).toThrow(/其他版块/)
    expect(database.listChecklistItems('genshin')).toMatchObject([
      { id: original.id, category: 'limited_event', completed: true }
    ])
    expect(database.getRemoteCatalogReceipt()?.revision).toBe('original')
  })

  it('uses the same cycle identity and weekday range as the local database', () => {
    const cycle = { category: 'endgame' as const, title: '深境螺旋', remoteKey: 'endgame:spiral-abyss',
      modeKey: 'spiral-abyss', periodKey: 'abyss:1', startsAt, endsAt, sourceUrl }
    const parse = (resetWeekday: number, modeKey = cycle.modeKey) => feed('test', startsAt, [{
      gameId: 'genshin', archives: [], upserts: [{ ...cycle, modeKey, resetWeekday }]
    }])
    expect(() => parse(7)).not.toThrow()
    expect(() => parse(0)).toThrow()
    expect(() => parse(1, 'wrong-mode')).toThrow(/稳定/)
  })

  it('applies the compatible Genshin 7.1 events without duplicating locally maintained rows or resetting progress', () => {
    const checkedIn = parseRemoteCatalogFeed(catalogHistory)
    const events = checkedIn.games.find((game) => game.gameId === 'genshin')!.upserts
      .filter((item) => item.category === 'limited_event' && item.remoteKey.startsWith('event:7.1:'))
    expect(events.map((item) => item.remoteKey)).toEqual([
      'event:7.1:moonchase-festival', 'event:7.1:forging-realm', 'event:7.1:anniversary-login'
    ])
    database = new AppDatabase(':memory:', { seedBundledBaselines: false })
    const reference = new Date('2026-09-24T15:00:00Z')
    database.mergeSyncedItems('genshin', 'public_schedule', events, '2026-09-24T14:13:00Z')
    const before = database.listChecklistItems('genshin')
    database.setChecklistCompletion(before[0].id, true)
    const custom = database.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '保留的手动事项' })
    const genshinFeed = { ...checkedIn, games: checkedIn.games.filter((game) => game.gameId === 'genshin') }
    database.applyRemoteCatalogFeed(genshinFeed, reference)
    database.applyRemoteCatalogFeed(genshinFeed, reference)
    for (const item of before) {
      expect(database.getChecklistItem(item.id)).toMatchObject({ remoteKey: item.remoteKey, startsAt: item.startsAt, endsAt: item.endsAt })
    }
    expect(database.getChecklistItem(before[0].id)?.completed).toBe(true)
    expect(database.getChecklistItem(custom.id)).toMatchObject({ source: 'manual', title: custom.title })
    expect(database.listChecklistItems('genshin').filter((item) => item.remoteKey?.startsWith('event:7.1:'))).toHaveLength(3)
  })

  it.each(['genshin', 'star-rail', 'zenless', 'wuthering-waves'] as const)(
    'consumes a growing current catalog for %s without resetting existing progress', (gameId) => {
      const checkedIn = parseRemoteCatalogFeed(JSON.parse(
        readFileSync(join(process.cwd(), 'updates', 'catalog.json'), 'utf8')
      ))
      // Catalog contents and schedules change through data-only maintenance.
      // Keep historical scenarios in catalogHistory; exercise the live feed through its consumer.
      for (const game of checkedIn.games) {
        const expectedArchives = [
          `hot-update-test:${game.gameId}:events:v1`,
          `hot-update-test:${game.gameId}:cycles:v1`,
          `hot-update-test:${game.gameId}:exploration:v1`
        ]
        if (game.gameId === 'genshin') {
          expectedArchives.push(
            'endgame:spiral-abyss:2026-08-16',
            'endgame:imaginarium-theater:2026-09-01'
          )
        }
        expect(game.archives).toEqual(expect.arrayContaining(expectedArchives))
      }

      const reference = new Date(checkedIn.publishedAt)
      vi.useFakeTimers()
      vi.setSystemTime(reference)
      database = new AppDatabase(':memory:')
      database.applyRemoteCatalogFeed(checkedIn, reference)
      const existing = database.listChecklistItems(gameId, { category: 'exploration' })
        .find((item) => item.mapNodeKind === 'subregion')!
      expect(existing).toBeDefined()
      database.setChecklistCompletion(existing.id, true)
      const custom = database.createChecklistItem({ gameId, category: 'custom', title: '保留的手动事项' })
      const addedEvent = {
        ...event(`event:catalog-growth:${gameId}`),
        startsAt: reference.toISOString(),
        endsAt: new Date(reference.getTime() + 7 * 86_400_000).toISOString()
      }
      const expanded = parseRemoteCatalogFeed({
        ...checkedIn,
        revision: 'fixture.catalog-growth',
        games: checkedIn.games.map((game) => game.gameId === gameId
          ? { ...game, upserts: [...game.upserts, addedEvent] } : game)
      })
      database.applyRemoteCatalogFeed(expanded, reference)
      const added = database.listChecklistItems(gameId).find((item) => item.remoteKey === addedEvent.remoteKey)!
      expect(added).toMatchObject({ title: addedEvent.title, source: 'public_schedule', completed: false })
      database.setChecklistCompletion(added.id, true)
      database.applyRemoteCatalogFeed(expanded, reference)
      expect(database.listChecklistItems(gameId).filter((item) => item.remoteKey === addedEvent.remoteKey))
        .toHaveLength(1)
      expect(database.getChecklistItem(added.id)).toMatchObject({ completed: true, manualCompletionLocked: true })
      expect(database.getChecklistItem(existing.id)).toMatchObject({
        remoteKey: existing.remoteKey, completed: true, manualCompletionLocked: true
      })
      expect(database.getChecklistItem(custom.id)).toMatchObject({ source: 'manual', title: custom.title })
    })

  it('applies the verified Zenless additions to an older catalog without replacing existing identities or completion', () => {
    const checkedIn = parseRemoteCatalogFeed(catalogHistory)
    const zenless = checkedIn.games.find((game) => game.gameId === 'zenless')!
    const newMaps = ['[管制区]辉金研究所', '[管制区]隐礁中转站']
    const newEvents = zenless.upserts.filter((item) => item.remoteKey.startsWith('event:3.2:'))
    expect(newEvents).toHaveLength(11)
    expect(zenless.upserts.filter((item) => item.category === 'exploration')).toHaveLength(2)
    // Keep the earlier anchor corrections; do not publish ordinary new period rows.
    expect(zenless.upserts.filter((item) => item.category === 'endgame').map((item) => item.startsAt))
      .toEqual(['2026-09-04T04:00:00+08:00', '2026-08-28T04:00:00+08:00'])

    database = new AppDatabase(':memory:', { seedBundledBaselines: false })
    database.mergeSyncedItems('zenless', 'public_schedule', getBundledMapCatalog('zenless')
      .filter((item) => !newMaps.includes(item.title)))
    const correctedEvent = newEvents.find((item) => item.remoteKey === 'event:3.2:pinball-knight')!
    database.mergeSyncedItems('zenless', 'public_schedule', [{
      ...correctedEvent, endsAt: '2026-10-19T03:59:00+08:00'
    }], '2026-09-14T13:00:00Z')
    const oldEvent = database.listChecklistItems('zenless').find((item) => item.remoteKey === correctedEvent.remoteKey)!
    database.setChecklistCompletion(oldEvent.id, true)
    const oldMap = database.listChecklistItems('zenless').find((item) => item.title === '[管制区]算枢局')!
    database.setChecklistCompletion(oldMap.id, true)
    const custom = database.createChecklistItem({ gameId: 'zenless', category: 'custom', title: '保留的自定义项目' })
    const reference = new Date('2026-09-14T14:05:00.000Z')
    database.applyRemoteCatalogFeed({ ...checkedIn, games: [zenless] }, reference)
    const added = database.listChecklistItems('zenless').filter((item) => newMaps.includes(item.title))
    expect(added).toHaveLength(2)
    for (const item of added) {
      const seed = getBundledMapCatalog('zenless').find((candidate) => candidate.title === item.title)!
      expect(item).toMatchObject({
        remoteKey: seed.remoteKey, parentRemoteKey: seed.parentRemoteKey,
        mapNodeKind: 'subregion', parentTitle: '罗斯凯利法', source: 'public_schedule'
      })
    }
    expect(database.listChecklistItems('zenless').filter((item) => item.remoteKey?.startsWith('event:3.2:')))
      .toHaveLength(11)
    database.applyRemoteCatalogFeed({ ...checkedIn, games: [zenless] }, reference)
    expect(database.listChecklistItems('zenless').filter((item) => newMaps.includes(item.title)).map((item) => item.id))
      .toEqual(added.map((item) => item.id))
    expect(database.getChecklistItem(oldMap.id)).toMatchObject({
      remoteKey: oldMap.remoteKey, completed: true, manualCompletionLocked: true
    })
    expect(database.getChecklistItem(oldEvent.id)).toMatchObject({
      remoteKey: oldEvent.remoteKey, endsAt: correctedEvent.endsAt,
      completed: true, manualCompletionLocked: true
    })
    expect(database.getChecklistItem(custom.id)).toMatchObject({ category: 'custom', source: 'manual' })
  })

  it('applies the published Wuthering Waves map addition while preserving old leaves and reopening their completed parent', () => {
    const checkedIn = parseRemoteCatalogFeed(catalogHistory)
    const wutheringWaves = checkedIn.games.find((game) => game.gameId === 'wuthering-waves')!
    const parentKey = 'map-catalog:wuthering-waves:region:46d939ba62197e5a32ca'
    const newMapKey = 'map-catalog:wuthering-waves:subregion:1aa2be50a8f6bec9153b'
    const reference = new Date('2026-09-30T12:00:00Z')
    database = new AppDatabase(':memory:', { seedBundledBaselines: false })
    database.mergeSyncedItems('wuthering-waves', 'public_schedule', getBundledMapCatalog('wuthering-waves')
      .filter((item) => item.remoteKey !== newMapKey), '2026-09-29T12:00:00Z')
    const maps = () => database!.listChecklistItems('wuthering-waves', { category: 'exploration' })
    const rows = () => buildMapTreeRows(maps(), new Set(), maps(), reference.getTime())
    const parent = maps().find((item) => item.remoteKey === parentKey)!
    const oldChildren = maps().filter((item) => item.parentRemoteKey === parentKey)
    expect(oldChildren.length).toBeGreaterThan(0)
    for (const child of oldChildren) database.setChecklistCompletion(child.id, true)
    const before = maps()
    const beforeParent = rows().find((row) => row.item.id === parent.id)!
    expect(beforeParent.mapSummary).toEqual({ completed: oldChildren.length, total: oldChildren.length, unknown: 0 })
    expect(isChecklistRowComplete(beforeParent)).toBe(true)
    const custom = database.createChecklistItem({
      gameId: 'wuthering-waves', category: 'custom', title: '保留的鸣潮自定义事项'
    })
    database.setChecklistCompletion(custom.id, true)
    const customBefore = database.getChecklistItem(custom.id)
    const published = { ...checkedIn, games: [wutheringWaves] }

    database.applyRemoteCatalogFeed(published, reference)
    const added = maps().filter((item) => item.remoteKey === newMapKey)
    expect(added).toHaveLength(1)
    expect(maps()).toHaveLength(before.length + 1)
    expect(added[0]).toMatchObject({
      title: '梦枢天罗', source: 'public_schedule', mapNodeKind: 'subregion',
      parentRemoteKey: parentKey, parentTitle: '瑝珑', completed: false, manualCompletionLocked: false
    })
    for (const item of before) {
      expect(database.getChecklistItem(item.id)).toMatchObject({
        remoteKey: item.remoteKey, title: item.title,
        mapNodeKind: item.mapNodeKind, parentRemoteKey: item.parentRemoteKey,
        ...(item.id === parent.id ? {} : {
          completed: item.completed, progressPercent: item.progressPercent,
          manualCompletionLocked: item.manualCompletionLocked, completedAt: item.completedAt
        })
      })
    }
    expect(database.getChecklistItem(parent.id).completed).toBe(false)
    const reopenedParent = rows().find((row) => row.item.id === parent.id)!
    expect(reopenedParent.mapSummary).toEqual({
      completed: oldChildren.length, total: oldChildren.length + 1, unknown: 1
    })
    expect(isChecklistRowComplete(reopenedParent)).toBe(false)
    expect(filterIncompleteMapTreeRows(rows()).filter((row) =>
      row.item.id === parent.id || row.item.id === added[0].id
    ).map((row) => ({ id: row.item.id, depth: row.depth }))).toEqual([
      { id: parent.id, depth: 0 }, { id: added[0].id, depth: 1 }
    ])
    expect(database.getChecklistItem(custom.id)).toEqual(customBefore)

    const after = maps()
    expect(database.applyRemoteCatalogFeed(published, reference)).toMatchObject({
      added: 0, updated: 0, archived: 0, expiredRemoved: 0
    })
    expect(maps()).toEqual(after)
    expect(database.getChecklistItem(custom.id)).toEqual(customBefore)
  })

  it('rejects period-scoped keys and duplicate rows for a known recurring mode', () => {
    const cycle = {
      remoteKey: 'endgame:spiral-abyss:2026-08-16',
      category: 'endgame' as const,
      title: '深境螺旋',
      startsAt: '2026-08-16T04:00:00+08:00',
      endsAt: '2026-09-16T04:00:00+08:00',
      modeKey: 'spiral-abyss',
      periodKey: 'genshin:spiral-abyss:2026-08-16',
      scheduleKind: 'remote_schedule' as const,
      timeZone: 'Asia/Shanghai',
      sourceUrl
    }

    expect(() => parseRemoteCatalogFeed({
      schemaVersion: 1,
      revision: 'invalid-period-scoped-cycle-key',
      publishedAt: '2026-08-13T23:02:31+08:00',
      games: [{ gameId: 'genshin', upserts: [cycle], archives: [] }]
    })).toThrow(/必须使用稳定键/)

    expect(() => database = new AppDatabase(':memory:')).not.toThrow()
    expect(() => database!.mergeSyncedItems(
      'genshin',
      'public_schedule',
      [cycle],
      '2026-08-13T15:02:31.000Z'
    )).toThrow(/不能按期次新建卡片/)
  })

  it('removes only the explicitly retracted public cards', () => {
    const checkedIn = parseRemoteCatalogFeed(catalogHistory)
    const retraction = parseRemoteCatalogFeed({
      schemaVersion: 1,
      revision: 'hot-update-test-retraction-only',
      publishedAt: checkedIn.publishedAt,
      games: checkedIn.games.map((game) => ({
        gameId: game.gameId,
        upserts: [],
        archives: game.archives
      }))
    })
    const initial = parseRemoteCatalogFeed({
      schemaVersion: 1,
      revision: '2026-08-11.hot-update-test.1',
      publishedAt: '2026-08-11T20:35:00+08:00',
      games: retraction.games.map((game) => ({
        gameId: game.gameId,
        upserts: game.archives.map((remoteKey) => {
          const common = {
            remoteKey,
            title: '测试',
            startsAt: '2026-08-11T00:00:00+08:00',
            endsAt: '2026-08-18T21:00:00+08:00',
            timeZone: 'Asia/Shanghai',
            sourceUrl
          }
          if (remoteKey.includes(':events:')) {
            return {
              ...common,
              category: 'limited_event',
              activityTags: ['combat'],
              scheduleKind: 'fixed_window'
            }
          }
          if (remoteKey.includes(':cycles:')) {
            return {
              ...common,
              category: 'endgame',
              modeKey: 'hot-update-test',
              periodKey: 'hot-update-test:2026-08-11',
              scheduleKind: 'fixed_window'
            }
          }
          return {
            ...common,
            category: 'exploration',
            mapNodeKind: 'region'
          }
        }),
        archives: []
      }))
    })

    database = new AppDatabase(':memory:')
    const custom = database.createChecklistItem({
      gameId: 'genshin',
      category: 'custom',
      title: '保留的自定义项目'
    })
    database.applyRemoteCatalogFeed(initial, reference)
    expect(retraction.games.flatMap((game) => database!.listChecklistItems(game.gameId)
      .filter((item) => item.remoteKey?.startsWith('hot-update-test:')))).toHaveLength(12)

    expect(database.applyRemoteCatalogFeed(retraction, new Date('2026-08-11T13:00:00.000Z')))
      .toMatchObject({ added: 0, updated: 0, archived: 14 })
    expect(retraction.games.flatMap((game) => database!.listChecklistItems(game.gameId)
      .filter((item) => item.remoteKey?.startsWith('hot-update-test:')))).toEqual([])
    expect(database.getChecklistItem(custom.id)).toMatchObject({
      title: '保留的自定义项目',
      source: 'manual'
    })
  })

  it('rejects personal state and custom items at the transport boundary', () => {
    expect(() => parseRemoteCatalogFeed({
      schemaVersion: 1,
      revision: 'invalid-personal-state',
      publishedAt: reference.toISOString(),
      games: [{
        gameId: 'genshin',
        upserts: [{ ...event(), completed: true }],
        archives: []
      }]
    })).toThrow()

    expect(() => parseRemoteCatalogFeed({
      schemaVersion: 1,
      revision: 'invalid-custom-item',
      publishedAt: reference.toISOString(),
      games: [{
        gameId: 'genshin',
        upserts: [{
          remoteKey: 'hot-test:genshin:custom',
          category: 'custom',
          title: '测试',
          sourceUrl
        }],
        archives: []
      }]
    })).toThrow()
  })

  it('uses authoritative GitHub on mirror divergence and refuses to regress local state', async () => {
    const giteeFeed = feed('gitee-divergent', '2026-08-11T12:10:00.000Z')
    const githubFeed = feed('github-current', '2026-08-11T12:00:00.000Z')
    const fetcher = vi.fn(async (input: string | Request) => Response.json(
        input.toString().includes('gitee.com') ? giteeFeed : githubFeed
    ))
    const service = new RemoteCatalogUpdateService(
      createDefaultRemoteCatalogProviders({ fetcher })
    )

    await expect(service.check(undefined, reference)).resolves.toMatchObject({
      providerId: 'github',
      feed: { revision: 'github-current' }
    })
    await expect(service.check({
      revision: 'future-local',
      publishedAt: '2026-08-11T12:15:00.000Z',
      providerId: 'github',
      lastAutomaticCheckAt: null,
      lastSuccessfulManualCheckAt: null
    }, reference)).resolves.toBeNull()
  })

  it('does not reapply an already installed revision', async () => {
    const current = feed('current', '2026-08-11T12:00:00.000Z')
    const service = new RemoteCatalogUpdateService([{
      id: 'current',
      configured: true,
      load: async () => current
    }])

    await expect(service.check({
      revision: 'current',
      publishedAt: '2026-08-11T12:00:00.000Z',
      providerId: 'current',
      lastAutomaticCheckAt: null,
      lastSuccessfulManualCheckAt: null
    }, reference)).resolves.toBeNull()
  })

  it('reports a failed check when every configured source is unavailable', async () => {
    const service = new RemoteCatalogUpdateService([{
      id: 'offline',
      configured: true,
      load: async () => { throw new Error('offline') }
    }])

    await expect(service.check(undefined, reference)).rejects.toThrow(
      '暂时连不上活动和任务更新服务'
    )
  })

  it('persists only normalized non-secret update metadata', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gtask-remote-catalog-state-'))
    temporaryDirectories.push(directory)
    const filePath = join(directory, 'nested', 'state.json')
    const written = writeRemoteCatalogUpdateState(filePath, {
      revision: ' test-1 ',
      publishedAt: '2026-08-11T20:00:00+08:00',
      providerId: ' github ',
      lastAutomaticCheckAt: '2026-08-11T19:30:00+08:00',
      lastSuccessfulManualCheckAt: '2026-08-11T19:00:00+08:00'
    })

    expect(written).toEqual({
      revision: 'test-1',
      publishedAt: '2026-08-11T12:00:00.000Z',
      providerId: 'github',
      lastAutomaticCheckAt: '2026-08-11T11:30:00.000Z',
      lastSuccessfulManualCheckAt: '2026-08-11T11:00:00.000Z'
    })
    expect(readRemoteCatalogUpdateState(filePath)).toEqual(written)
    writeRemoteCatalogUpdateState(filePath, { ...written, lastAutomaticCheckFailed: true })
    expect(readRemoteCatalogUpdateState(filePath)).toEqual({ ...written, lastAutomaticCheckFailed: true })
    writeRemoteCatalogUpdateState(filePath, { ...written, lastAutomaticCheckFailed: false })
    expect(readRemoteCatalogUpdateState(filePath)).toEqual(written)
  })

  it('reuses the user-selected repository policy without adding hidden fallbacks', () => {
    expect(createDefaultRemoteCatalogProviders({ source: 'gitee' }).map(({ id }) => id))
      .toEqual(['override', 'gitee'])
    expect(createDefaultRemoteCatalogProviders({ source: 'github' }).map(({ id }) => id))
      .toEqual(['override', 'github'])
    expect(createDefaultRemoteCatalogProviders({ source: 'auto' }).map(({ id }) => id))
      .toEqual(['override', 'gitee', 'github'])
  })

  it('preserves user completion when a remote system card is updated', () => {
    database = new AppDatabase(':memory:')
    database.applyRemoteCatalogFeed(feed('test-1', reference.toISOString()), reference)
    const created = database.listChecklistItems('genshin').find(
      (item) => item.remoteKey === 'hot-test:genshin:events'
    )
    expect(created).toBeDefined()
    database.setChecklistCompletion(created!.id, true)

    const renamed = feed('test-2', '2026-08-11T12:40:00.000Z', [{
      gameId: 'genshin',
      upserts: [{ ...event(), title: '测试（更新）' }],
      archives: []
    }])
    database.applyRemoteCatalogFeed(renamed, reference)

    expect(database.getChecklistItem(created!.id)).toMatchObject({
      title: '测试（更新）',
      completed: true,
      manualCompletionLocked: true,
      source: 'public_schedule'
    })
  })

  it('rolls back every game when one remote map hierarchy is invalid', () => {
    database = new AppDatabase(':memory:')
    const invalid = feed('invalid-map-parent', reference.toISOString(), [
      {
        gameId: 'genshin',
        upserts: [event('hot-test:rollback:event')],
        archives: []
      },
      {
        gameId: 'star-rail',
        upserts: [{
          remoteKey: 'hot-test:rollback:subregion',
          category: 'exploration',
          title: '测试',
          mapNodeKind: 'subregion',
          parentRemoteKey: 'hot-test:missing-parent',
          startsAt,
          endsAt,
          timeZone: 'Asia/Shanghai',
          sourceUrl
        }],
        archives: []
      }
    ])

    expect(() => database!.applyRemoteCatalogFeed(invalid, reference)).toThrow()
    expect(database.listChecklistItems('genshin').some(
      (item) => item.remoteKey === 'hot-test:rollback:event'
    )).toBe(false)
    expect(database.listChecklistItems('star-rail').some(
      (item) => item.remoteKey === 'hot-test:rollback:subregion'
    )).toBe(false)
  })
})
