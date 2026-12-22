import { afterEach, describe, expect, it, vi } from 'vitest'
import { StarRailPersonalAdapter } from '../src/main/sync/star-rail-personal-adapter'
import {
  extractStarRailEventProgressCandidates,
  parseStarRailPersonalData
} from '../src/main/sync/star-rail-personal-parser'

afterEach(() => vi.useRealTimers())

const season = (scheduleId: number, name: string) => ({
  schedule_id: scheduleId,
  name_mi18n: name,
  status: 'STATUS_CURRENT',
  begin_time: { year: 2026, month: 7, day: 20, hour: 4, minute: 0, second: 0 },
  end_time: { year: 2026, month: 8, day: 3, hour: 3, minute: 59, second: 59 }
})

const manualFloor = (starNum: number) => ({
  star_num: starNum,
  is_fast: false,
  node_1: { challenge_time: { year: 2026, month: 7, day: 21, hour: 20 } },
  node_2: { challenge_time: null }
})

const payload = {
  memoryOfChaos: {
    star_num: 33,
    extra_star_num: 0,
    max_floor: '12',
    has_data: true,
    all_floor_detail: [manualFloor(2)],
    groups: [season(101, '混沌回忆')]
  },
  pureFiction: {
    star_num: 9,
    max_floor: '03',
    has_data: true,
    all_floor_detail: [manualFloor(1)],
    groups: [season(102, '虚构叙事')]
  },
  apocalypticShadow: {
    star_num: 12,
    max_floor: '04',
    has_data: true,
    all_floor_detail: [manualFloor(1)],
    groups: [season(103, '末日幻影')]
  },
  anomalyArbitration: {
    challenge_peak_records: [{
      group: {
        group_id: 104,
        name_mi18n: '异相仲裁',
        status: 'STATUS_CURRENT',
        begin_time: { year: 2026, month: 7, day: 1, hour: 4, minute: 0, second: 0 },
        end_time: { year: 2026, month: 8, day: 1, hour: 3, minute: 59, second: 59 }
      },
      has_challenge_record: true,
      boss_record: { has_challenge_record: true },
      mob_records: [
        { has_challenge_record: true },
        { has_challenge_record: true },
        { has_challenge_record: true }
      ],
      boss_stars: 3,
      mob_stars: 9
    }]
  },
  eventCalendar: {
    act_list: [{
      id: 5001,
      name: '折纸小鸟对对碰',
      time_info: {
        start_ts: 1784505600,
        end_ts: 1787183999
      },
      act_status: 'OtherActStatusUnFinish',
      current_progress: 3,
      total_progress: 5,
      all_finished: false
    }]
  }
}

describe('Star Rail personal parsing', () => {
  it('maps all four endgame modes without requiring full stars for completion', () => {
    const items = parseStarRailPersonalData(payload)

    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        modeKey: 'memory-of-chaos',
        periodKey: 'star-rail:memory-of-chaos:101',
        completed: true,
        startsAt: '2026-07-19T20:00:00.000Z'
      }),
      expect.objectContaining({ modeKey: 'pure-fiction', completed: true }),
      expect.objectContaining({ modeKey: 'apocalyptic-shadow', completed: true }),
      expect.objectContaining({ modeKey: 'anomaly-arbitration', completed: true })
    ]))
    expect(items.filter((item) => item.category === 'endgame')
      .every((item) => !Object.hasOwn(item, 'progressPercent'))).toBe(true)
  })

  it('只把活动必要字段脱敏后送入 Codex 核验候选', () => {
    const candidates = extractStarRailEventProgressCandidates({
      uid: '不应读取',
      act_list: [{
        id: 6011,
        name: '反贪「砖」家',
        time_info: { start_ts: 1783905600, end_ts: 1787673540 },
        all_finished: true,
        act_status: 'OtherActStatusFinish',
        current_progress: 10,
        total_progress: 10
      }]
    })

    expect(candidates).toEqual([expect.objectContaining({
      target: 'events',
      kind: 'personal-event-progress',
      payload: expect.objectContaining({
        officialEventId: '6011',
        title: '反贪「砖」家',
        normalizedStartAt: '2026-07-13T01:20:00.000Z',
        normalizedEndAt: '2026-08-25T15:59:00.000Z',
        completionEvidence: {
          status: 'complete',
          rule: 'miyoushe-star-rail-event-calendar:all_finished',
          field: 'all_finished'
        }
      })
    })])
    expect(JSON.stringify(candidates)).not.toContain('不应读取')
    expect(JSON.stringify(candidates)).not.toContain('uid')
  })

  it('只要本期手动关卡有记录就完成，不要求最后一层或满星', () => {
    const items = parseStarRailPersonalData({
      pureFiction: {
        star_num: 12,
        max_floor: '',
        has_data: true,
        all_floor_detail: [manualFloor(1)],
        groups: [season(202, '虚构叙事')]
      }
    })

    expect(items[0]).toMatchObject({
      modeKey: 'pure-fiction',
      completed: true
    })
    expect(items[0]).not.toHaveProperty('progressPercent')
  })

  it('快速解锁层的星数不算手动记录，后续手动关卡才算', () => {
    const fastOnly = parseStarRailPersonalData({
      memoryOfChaos: {
        star_num: 18,
        max_floor: '06',
        has_data: true,
        all_floor_detail: [{
          star_num: 3,
          is_fast: true,
          node_1: { challenge_time: { year: 2026, month: 7, day: 20 } },
          node_2: { challenge_time: { year: 2026, month: 7, day: 20 } }
        }],
        groups: [season(205, '混沌回忆')]
      }
    })
    expect(fastOnly[0]).toMatchObject({ completed: false })

    const withManualFloor = parseStarRailPersonalData({
      memoryOfChaos: {
        star_num: 18,
        max_floor: '07',
        has_data: true,
        all_floor_detail: [
          { ...manualFloor(3), is_fast: true },
          manualFloor(0)
        ],
        groups: [season(206, '混沌回忆')]
      }
    })
    expect(withManualFloor[0]).toMatchObject({ completed: true })
  })

  it('only marks a challenge incomplete when the current period has no record', () => {
    const items = parseStarRailPersonalData({
      pureFiction: {
        star_num: 0,
        max_floor: '',
        has_data: false,
        all_floor_detail: [{
          star_num: 0,
          is_fast: false,
          node_1: { challenge_time: null },
          node_2: { challenge_time: null }
        }],
        groups: [season(203, '虚构叙事')]
      },
      anomalyArbitration: {
        challenge_peak_records: [{
          group: {
            ...season(204, '异相仲裁'),
            group_id: 204
          },
          has_challenge_record: false,
          boss_record: { has_challenge_record: false },
          mob_records: [{ has_challenge_record: false }],
          boss_stars: 0,
          mob_stars: 0
        }]
      }
    })

    expect(items).toEqual([
      expect.objectContaining({ modeKey: 'pure-fiction', completed: false }),
      expect.objectContaining({ modeKey: 'anomaly-arbitration', completed: false })
    ])
  })

  it('the adapter requests each source sequentially and rejects other games', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-19T12:00:00.000Z'))
    const order: string[] = []
    const client = {
      getMemoryOfChaos: async () => { order.push('memory'); return payload.memoryOfChaos },
      getPureFiction: async () => { order.push('fiction'); return payload.pureFiction },
      getApocalypticShadow: async () => { order.push('shadow'); return payload.apocalypticShadow },
      getAnomalyArbitration: async () => { order.push('arbitration'); return payload.anomalyArbitration },
      getWeeklyPoints: async () => { order.push('weekly'); return { period_score: 1 } },
      getEventCalendar: async () => { order.push('events'); return payload.eventCalendar }
    }
    const adapter = new StarRailPersonalAdapter(client)
    const progress: Array<{ message: string; current?: number | null; total?: number | null }> = []

    const result = await adapter.sync('star-rail', 'all', (update) => progress.push(update))
    expect(order).toEqual(['memory', 'fiction', 'shadow', 'arbitration', 'weekly', 'events'])
    expect(progress.at(-1)).toMatchObject({
      message: '正在读取星铁活动进度',
      current: 6,
      total: 6
    })
    expect(result.items).toHaveLength(6)
    expect(result.items).toContainEqual(expect.objectContaining({ modeKey: 'weekly-points', completed: true }))
    expect(result.snapshotCompleteness).toBe('complete')
    order.length = 0
    const eventsOnly = await adapter.sync('star-rail', 'events')
    expect(order).toEqual(['events'])
    expect(eventsOnly.items).toHaveLength(1)
    expect(eventsOnly.items[0]).toMatchObject({ category: 'limited_event' })
    expect(eventsOnly.message).toBe('星铁活动进度已读取')
    order.length = 0
    const exploration = await adapter.sync('star-rail', 'exploration')
    expect(order).toEqual([])
    expect(exploration.items).toEqual([])
    await expect(adapter.sync('genshin')).rejects.toThrow('不能用于其他游戏')
  })

  it('周期接口部分失败时仍返回已取得的数据', async () => {
    const adapter = new StarRailPersonalAdapter({
      getMemoryOfChaos: async () => payload.memoryOfChaos,
      getPureFiction: async () => { throw new Error('虚构风控') },
      getApocalypticShadow: async () => { throw new Error('末日风控') },
      getAnomalyArbitration: async () => { throw new Error('仲裁风控') },
      getWeeklyPoints: async () => ({ period_score: 0 }),
      getEventCalendar: async () => payload.eventCalendar
    })
    const progress: Array<{ message: string }> = []
    const partial = await adapter.sync('star-rail', 'cycles', (update) => progress.push(update))
    expect(partial.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'endgame', modeKey: 'memory-of-chaos' })
    ]))
    expect(partial.snapshotCompleteness).toBe('partial')
    expect(partial.message).toContain('部分成功 2/5')
    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: '虚构叙事战绩读取失败，继续下一项' }),
      expect.objectContaining({ message: '末日幻影战绩读取失败，继续下一项' }),
      expect.objectContaining({ message: '异相仲裁战绩读取失败，继续下一项' })
    ]))
  })
})
