import type { ChecklistItem } from '../../shared/contracts'

const DAY = 86_400_000
const SERVER_OFFSET = 8 * 3_600_000
const serverDay = (ms: number) => Math.floor((ms + SERVER_OFFSET) / DAY)

export function formatDuration(diff: number): string {
  const days = Math.floor(diff / DAY)
  const hours = Math.floor(diff % DAY / 3_600_000)
  const minutes = Math.floor(diff % 3_600_000 / 60_000)
  return days > 0 ? `${days} 天 ${hours} 小时` : hours > 0 ? `${hours} 小时 ${minutes} 分钟`
    : minutes > 0 ? `${minutes} 分钟` : '不足 1 分钟'
}

type Activity = Pick<ChecklistItem, 'availability' | 'category' | 'startsAt' | 'endsAt'>

export function activityTiming(item: Activity, now: number) {
  const { availability, startsAt, endsAt } = item
  if (!availability || item.category !== 'limited_event' || (endsAt && Date.parse(endsAt) <= now)) return null
  const { participation, fullyOpenAt: at } = availability
  const warning = participation === 'daily' ? '需每日参与' : participation === 'multi_day' ? '需分多日参与' : ''
  const result = { warning, text: '', title: '', opened: false }
  if (!at) return result
  if (at === 'phased') return { ...result, text: '分阶段开放', title: '全部开放时间待确认' }

  const upcoming = startsAt && Date.parse(startsAt) > now
  const byDay = at.length === 10
  const open = Date.parse(byDay ? at + 'T00:00:00+08:00' : at)
  const days = serverDay(open) - serverDay(now)
  const opened = byDay ? days < 0 : open <= now
  const title = byDay ? `全部开放日 ${at}（国服，具体时间待确认）`
    : `全部开放 ${new Date(open).toLocaleString('zh-CN', { hour12: false })}`
  const label = warning ? '关卡全开' : '全部开放'
  let text: string
  if (opened) text = warning ? '关卡已全开' : '已全部开放'
  else if (upcoming) text = new Date(open).toLocaleDateString('zh-CN', {
    month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai'
  }) + label
  else if (byDay) text = (days === 0 ? '今日' : `${days} 天后`) + label
  else text = formatDuration(open - now) + '后' + label
  return { warning, text, title, opened }
}
