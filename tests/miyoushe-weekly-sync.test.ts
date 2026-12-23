import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database'
import { parseRemoteCatalogFeed } from '../src/main/remote-catalog-update'
import { CredentialBackedAdapter } from '../src/main/sync/credential-backed-adapter'
import { MiyousheStarRailClient, MiyousheZenlessClient } from '../src/main/sync/miyoushe-chronicle-client'
import { SyncOrchestrator } from '../src/main/sync/orchestrator'
import { StarRailPersonalAdapter } from '../src/main/sync/star-rail-personal-adapter'
import { ZenlessPersonalAdapter } from '../src/main/sync/zenless-personal-adapter'

const catalog = parseRemoteCatalogFeed(JSON.parse(readFileSync('updates/v4/catalog.json', 'utf8')))
const reset = Date.parse('2026-12-28T04:00:00+08:00')
const roles = [
  { game_biz: 'hkrpg_cn', game_uid: '100001', region: 'prod_gf_cn' },
  { game_biz: 'nap_cn', game_uid: '200002', region: 'prod_gf_cn' }
]
const cycle = { schedule_id: 7, begin_time: '2026-12-10T04:00:00+08:00', end_time: '2027-01-15T04:00:00+08:00' }
const cases = [
  {
    game: 'star-rail', mode: 'weekly-points', endpoint: '/game_record/app/hkrpg/api/note',
    query: { role_id: '100001', server: 'prod_gf_cn' },
    counter: (value: unknown) => ({ period_score: value, period_max_score: 14000, current_rogue_score: 1000,
      grid_fight_weekly_cur: 5000, rogue_tourn_weekly_cur: 100, current_train_score: 500 })
  },
  {
    game: 'zenless', mode: 'labyrinth-commissions', endpoint: '/event/game_record_zzz/api/zzz/zenkov_abstract_info',
    query: { uid: '200002', region: 'prod_gf_cn' },
    counter: (value: unknown) => ({ abyss_unlock: true, abyss_duty: { cur_duty: value, max_duty: 4 },
      season_data: { season_quest: { cur_quest: 6 } }, collect_total_value: '5000', refresh_time: 300 })
  }
] as const

describe.each(cases)('$game weekly sync', ({ game, mode, endpoint, query, counter }) => {
  let db: AppDatabase
  let orchestrator: SyncOrchestrator
  let data: unknown
  let fail: boolean
  let crossReset: boolean
  const success = (data: unknown) => Response.json({ retcode: 0, data })
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/getUserGameRolesByCookie')) return success({ list: roles })
    if (url.pathname === endpoint) {
      if (crossReset) {
        vi.setSystemTime(reset)
        db.maintainChecklistTimeState()
        crossReset = false
      }
      return fail ? Response.json({ retcode: 10001 }) : success(data)
    }
    if (url.pathname.endsWith('/challenge_peak')) return success({ challenge_peak_records: [] })
    if (url.pathname.includes('/hkrpg/api/challenge')) return success({ ...cycle, all_floor_detail: [] })
    if (url.pathname.endsWith('/hadal_info_v2')) return success({ ...cycle, brief: { score: 0 } })
    if (url.pathname.endsWith('/hadal_mem_detail_v2')) {
      return success({ ...cycle, id: 8, start_time: cycle.begin_time, has_data: false, list: [] })
    }
    throw new Error('Unexpected request ' + url.pathname)
  })
  const weekly = () => db.listChecklistItems(game).find(item => item.modeKey === mode)!
  const sync = async () => {
    const result = await orchestrator.syncPersonalOnly(game, 'cycles')
    expect(result.status, result.message).toBe('success')
    return weekly()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T18:00:00+08:00'))
    db = new AppDatabase(':memory:')
    db.applyRemoteCatalogFeed(catalog)
    data = counter('1')
    fail = false
    crossReset = false
    fetcher.mockClear()
    const credential = { kind: 'cookie' as const, value: 'account_id_v2=123' }
    const adapter = new CredentialBackedAdapter('miyoushe', { read: () => credential }, () =>
      game === 'star-rail'
        ? new StarRailPersonalAdapter(new MiyousheStarRailClient(credential.value, fetcher))
        : new ZenlessPersonalAdapter(new MiyousheZenlessClient(credential.value, fetcher)))
    orchestrator = new SyncOrchestrator(db, { publicSchedule: {}, personalData: { [game]: adapter } })
  })
  afterEach(() => { db.close(); vi.useRealTimers() })

  it('绑定对应角色，部分参与即完成，未知保留，明确为零才清除自动进度', async () => {
    const original = weekly()
    expect(original.completed).toBe(false)
    expect(await sync()).toMatchObject({ completed: true, manualCompletionLocked: false, id: original.id,
      startsAt: original.startsAt, endsAt: original.endsAt, periodKey: original.periodKey })
    const urls = fetcher.mock.calls.map(([input]) => new URL(String(input)))
    const requests = urls.filter(url => url.pathname === endpoint)
    expect(requests).toHaveLength(1)
    expect(Object.fromEntries(requests[0].searchParams)).toEqual(query)
    expect(urls.filter(url => url.pathname.endsWith('/getUserGameRolesByCookie'))).toHaveLength(1)
    data = counter(undefined)
    expect((await sync()).completed).toBe(true)
    data = counter(-1)
    expect((await sync()).completed).toBe(true)
    data = counter('1/4')
    expect((await sync()).completed).toBe(true)
    data = counter('0')
    expect((await sync()).completed).toBe(false)
    data = counter(undefined)
    expect((await sync()).completed).toBe(false)
    if (game === 'zenless') {
      data = { abyss_unlock: false, abyss_duty: { cur_duty: 4 } }
      expect((await sync()).completed).toBe(false)
    }
  })

  it('手动勾选受保护，换周拒绝旧请求，下一次同步接受新记录', async () => {
    db.setChecklistCompletion(weekly().id, true)
    data = counter(0)
    expect(await sync()).toMatchObject({ completed: true, manualCompletionLocked: true })
    data = counter(1)
    vi.setSystemTime(reset - 1)
    crossReset = true
    expect(await sync()).toMatchObject({ completed: false, manualCompletionLocked: false })
    expect((await sync()).completed).toBe(true)
  })

  it('周常接口失败时保留上次完整记录', async () => {
    expect((await sync()).completed).toBe(true)
    fail = true
    expect((await orchestrator.syncPersonalOnly(game, 'cycles')).status).toBe('error')
    expect(weekly().completed).toBe(true)
  })
})
