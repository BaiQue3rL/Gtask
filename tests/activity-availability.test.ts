import { describe, it, expect } from 'vitest'
import { activityTiming } from '../src/renderer/src/activity-availability'
import { parseRemoteCatalogFeed } from '../src/main/remote-catalog-update'
import type { ActivityAvailability } from '../src/shared/contracts'

const event = { category: 'limited_event' as const, startsAt: '2026-12-14T10:00:00+08:00',
  endsAt: '2026-12-28T04:00:00+08:00', title: '分段活动', remoteKey: 'event:staged',
  sourceUrl: 'https://example.com/event', activityTags: ['combat'] }
const timing = (availability: ActivityAvailability, time: string) =>
  activityTiming({ ...event, availability }, Date.parse(time))
const feed = (availability: ActivityAvailability, schemaVersion = 4) =>
  parseRemoteCatalogFeed({ schemaVersion, revision: 'availability', publishedAt: event.startsAt,
    games: [{ gameId: 'genshin', upserts: [{ ...event, availability }] }] })

describe('activity availability', () => {
  it('keeps date precision and uses China calendar boundaries without inventing an hour', () => {
    const day = { fullyOpenAt: '2026-12-22' }
    expect(timing(day, '2026-12-15T00:00Z')?.text).toBe('7 天后全部开放')
    expect(timing(day, '2026-12-21T15:59Z')?.text).toBe('1 天后全部开放')
    expect(timing(day, '2026-12-21T16:00Z')?.text).toBe('今日全部开放')
    expect(timing(day, '2026-12-22T16:00Z')?.text).toBe('已全部开放')
    expect(timing(day, '2026-12-13T16:00Z')?.text).toBe('12月22日全部开放')
  })

  it('reports exact unlocks independently of daily obligations, without guessing from tags', () => {
    const gates = { fullyOpenAt: '2026-12-21T04:00:00+08:00', participation: 'daily' as const }
    expect(timing(gates, '2026-12-20T19:59:30Z')).toMatchObject({ text: '不足 1 分钟后关卡全开', warning: '需每日参与' })
    expect(timing(gates, '2026-12-20T20:00Z')).toMatchObject({ text: '关卡已全开', warning: '需每日参与' })
    expect(timing(gates, event.endsAt)).toBeNull()
    expect(timing({ participation: 'multi_day' }, event.startsAt)).toMatchObject({ text: '', warning: '需分多日参与' })
    expect(timing({ fullyOpenAt: 'phased' }, event.startsAt)?.text).toBe('分阶段开放')
    expect(activityTiming(event, Date.parse(event.startsAt))).toBeNull()
  })

  it('rejects invalid or out-of-window time claims and pre-v4 extensions', () => {
    for (const fullyOpenAt of ['2026-12-13', '2026-12-32', event.endsAt, '2026-12-16T04:00', 'soon']) {
      expect(() => feed({ fullyOpenAt })).toThrow()
    }
    expect(() => feed({})).toThrow()
    expect(() => feed({ participation: 'daily' }, 3)).toThrow()
    expect(() => feed({ fullyOpenAt: '2026-12-20' })).not.toThrow()
  })
})
