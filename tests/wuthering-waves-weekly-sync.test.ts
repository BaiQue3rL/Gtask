import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseRemoteCatalogFeed } from '../src/main/remote-catalog-update'
import { AppDatabase } from '../src/main/database'
import { CredentialBackedAdapter } from '../src/main/sync/credential-backed-adapter'
import { KuroCommunityClient } from '../src/main/sync/kuro-community-client'
import { encodeKuroCommunityCredential } from '../src/main/sync/kuro-community-credential'
import { SyncOrchestrator } from '../src/main/sync/orchestrator'
import { WutheringWavesPersonalAdapter } from '../src/main/sync/wuthering-waves-personal-adapter'

const catalog = parseRemoteCatalogFeed(JSON.parse(readFileSync('updates/v4/catalog.json', 'utf8')))
const game = 'wuthering-waves'
const role = { roleId: '123456789', serverId: 'server-cn', token: 'test-token', did: 'test-device', bat: 'test-bat' }
const widget = { gameId: 3, roleId: Number(role.roleId), serverId: role.serverId, weeklyFrameData: { cur: 1, total: 6000 } }
const reset = Date.parse('2026-12-28T04:00:00+08:00')
let db: AppDatabase
let data: Record<string, unknown>
let orchestrator: SyncOrchestrator
const fetcher = vi.fn<typeof fetch>(async (url) => {
  const path = new URL(String(url)).pathname
  if (path === '/gamer/widget/game3/refresh') return Response.json({ code: 200, data: JSON.stringify(data) })
  if (path.endsWith('/refreshData')) return Response.json({ code: 200, data: {} })
  if (path.endsWith('/exploreIndex')) return Response.json({ code: 200, data: { exploreList: [] } })
  if (path.endsWith('/newTowerDetail')) return Response.json({ code: 200, data: { modeDetails: [] } })
  if (path.endsWith('/towerDataDetail') || path.endsWith('/slashDetail')) {
    return Response.json({ code: 200, data: { difficultyList: [] } })
  }
  throw new Error('Unexpected request ' + path)
})
const weekly = () => db.listChecklistItems(game).find(item => item.weeklyRewards)!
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
  data = { ...widget, serverTime: Math.floor(Date.now() / 1000) }
  fetcher.mockClear()
  const adapter = new CredentialBackedAdapter('kuro-community', { read: () => encodeKuroCommunityCredential(role) },
    () => new WutheringWavesPersonalAdapter(new KuroCommunityClient(role, fetcher, undefined, undefined, async () => 'test')))
  orchestrator = new SyncOrchestrator(db, { publicSchedule: {}, personalData: { [game]: adapter } })
})
afterEach(() => { db.close(); vi.useRealTimers() })

describe('鸣潮周度游历同步', () => {
  it('按当前角色读取游历值，参与即完成，未知保留，明确零值才清除自动完成', async () => {
    const original = weekly()
    expect(original.completed).toBe(false)
    expect(await sync()).toMatchObject({ id: original.id, completed: true, manualCompletionLocked: false,
      startsAt: original.startsAt, endsAt: original.endsAt, periodKey: original.periodKey })
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/refreshData'))).toHaveLength(1)
    const [, request] = fetcher.mock.calls.find(([url]) => String(url).endsWith('/gamer/widget/game3/refresh'))!
    expect(Object.fromEntries(new URLSearchParams(String(request?.body)))).toEqual({
      roleId: role.roleId, serverId: role.serverId, gameId: '3', type: '2', sizeType: '1'
    })
    const headers = new Headers(request?.headers)
    expect(headers.get('token')).toBe(role.token)
    expect(headers.get('did')).toBe(role.did)
    expect(headers.has('b-at')).toBe(false)
    data.weeklyFrameData = { total: 6000 }
    expect((await sync()).completed).toBe(true)
    data.weeklyFrameData = { cur: '0' }
    expect((await sync()).completed).toBe(false)
  })

  it('保留已手动勾选的本周清单，换周时拒绝上周缓存，接受新周记录', async () => {
    db.setChecklistCompletion(weekly().id, true)
    data.weeklyFrameData = { cur: 0 }
    expect(await sync()).toMatchObject({ completed: true, manualCompletionLocked: true })
    vi.setSystemTime(reset)
    db.maintainChecklistTimeState()
    data = { ...widget, serverTime: reset / 1000 - 1 }
    expect(await sync()).toMatchObject({ completed: false, manualCompletionLocked: false })
    data.serverTime = reset / 1000
    expect((await sync()).completed).toBe(true)
  })

  it('角色刷新跨过周一四点时，等下一次完整同步再接收新周进度', async () => {
    vi.setSystemTime(reset - 1)
    fetcher.mockImplementationOnce(async () => {
      vi.setSystemTime(reset)
      db.maintainChecklistTimeState()
      return Response.json({ code: 200, data: true })
    })
    data = { ...widget, serverTime: reset / 1000 }
    expect((await sync()).completed).toBe(false)
    expect((await sync()).completed).toBe(true)
  })

  it('接口部分失败时保留上次完整快照', async () => {
    expect((await sync()).completed).toBe(true)
    data.weeklyFrameData = { cur: 0 }
    fetcher.mockResolvedValueOnce(Response.json({ code: 200, data: true }))
      .mockResolvedValueOnce(Response.json({ code: 400 }))
    const result = await orchestrator.syncPersonalOnly(game, 'cycles')
    expect(result.status).toBe('error')
    expect(result.message).toContain('部分进度')
    expect(weekly().completed).toBe(true)
  })

  it.each([{ roleId: 'another' }, { serverId: 'other' }, { gameId: 2 }, { roleId: undefined },
    { weeklyFrameData: undefined, weeklyData: { cur: 3 }, weeklyRougeData: { cur: 6000 } }])(
    '不使用其他角色、游戏或周本数据 %o', async (other) => {
      data = { ...widget, ...other }
      expect((await sync()).completed).toBe(false)
    }
  )

  it('单独同步地图时不请求周度游历', async () => {
    const result = await orchestrator.syncPersonalOnly(game, 'exploration')
    expect(result.status, result.message).toBe('success')
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').at(-1)))
      .toEqual(['refreshData', 'exploreIndex'])
  })
})
