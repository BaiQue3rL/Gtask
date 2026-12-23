import type { GameId } from '../../shared/contracts'
import type { CodexVersionWindow, NormalizedSyncItem } from './types'

export const LEGACY_SEED_GAME_IDS = ['genshin', 'star-rail', 'zenless', 'wuthering-waves'] as const
export type LegacySeedGameId = (typeof LEGACY_SEED_GAME_IDS)[number]

export const BUNDLED_BASELINE_VERIFIED_AT = '2026-08-27T20:30:00+08:00'

// These are per-game fallback cadences, not claims about a fixed official
// schedule. Exact verified windows always take priority; the cadence is only
// used after a stored window expires before the next calibration arrives.
const DEFAULT_VERSION_CADENCE_DAYS: Partial<Record<GameId, number>> = {
  genshin: 42,
  'star-rail': 42,
  zenless: 42,
  'wuthering-waves': 42
}

const VERSION_WINDOWS: Record<LegacySeedGameId, CodexVersionWindow> = {
  genshin: {
    periodKey: 'genshin-version-7.0-2026',
    startsAt: '2026-08-12T11:00:00+08:00',
    endsAt: '2026-09-23T05:59:00+08:00',
    timeZone: 'Asia/Shanghai',
    sourceUrl: 'https://ys.mihoyo.com/main/news/detail/165682',
    confidence: 0.82
  },
  'star-rail': {
    periodKey: 'version-4.4',
    startsAt: '2026-07-15T06:00:00+08:00',
    endsAt: '2026-08-26T06:00:00+08:00',
    timeZone: 'Asia/Shanghai',
    sourceUrl: 'https://sr.mihoyo.com/news?nav=news&type=activity',
    confidence: 1
  },
  zenless: {
    periodKey: '3.1',
    startsAt: '2026-07-29T11:00:00+08:00',
    endsAt: '2026-09-09T06:00:00+08:00',
    timeZone: 'Asia/Shanghai',
    sourceUrl: 'https://zzz.mihoyo.com/news/165374',
    confidence: 0.96
  },
  'wuthering-waves': {
    periodKey: 'wuthering-waves:version:3.6',
    startsAt: '2026-08-20T11:00:00+08:00',
    endsAt: '2026-09-30T04:00:00+08:00',
    timeZone: 'Asia/Shanghai',
    sourceUrl: 'https://www.taptap.cn/moment/836917677271287865?group_id=330015',
    confidence: 0.82
  }
}

type ActivitySeed = Omit<NormalizedSyncItem, 'category'>

const GENSHIN_70_ACTIVITY_DIGEST = 'https://ys.mihoyo.com/main/news/detail/165630'
const GENSHIN_70_SPROUT_EVENT = 'https://ys.mihoyo.com/main/news/detail/165629'
const GENSHIN_70_FORGE_REALM = 'https://ys.mihoyo.com/main/news/detail/165634'
const GENSHIN_SEASONAL_TRAINING = 'https://ys.mihoyo.com/main/news/detail/165613'
const GENSHIN_70_WEB_EVENT = 'https://ys.mihoyo.com/main/news/detail/165696'
const STAR_RAIL_NEWS = 'https://sr.mihoyo.com/news?nav=news&type=activity'
const ZENLESS_NEWS = 'https://zenless.hoyoverse.com/zh-cn/news'
const ZENLESS_RETURN_TO_RIDU = 'https://zzz.mihoyo.com/news/165267?category=278'
const ZENLESS_32_UPDATE = 'https://zenless.hoyoverse.com/m/zh-cn/news/166000'
const WUTHERING_WAVES_36 = 'https://www.taptap.cn/moment/839214754839921356?group_id=330015'

const ACTIVITIES: Record<LegacySeedGameId, readonly ActivitySeed[]> = {
  genshin: [
    { remoteKey: 'event:7.0:seasonal-training', title: '砺行修远', activityTags: ['quest', 'material-reward'], startsAt: '2026-08-10T04:00:00+08:00', endsAt: '2026-11-02T03:59:59+08:00', sourceUrl: GENSHIN_SEASONAL_TRAINING },
    { remoteKey: 'event:7.0:sprout-mutual-aid-snowfield', title: '新芽相助·初探雪原', activityTags: ['exploration', 'photography', 'collection'], startsAt: '2026-08-12T11:00:00+08:00', endsAt: '2026-08-24T03:59:59+08:00', sourceUrl: GENSHIN_70_SPROUT_EVENT },
    { remoteKey: 'event:7.0:forge-realm-strategic-battle', title: '铸境研炼·奕思巧战', activityTags: ['card', 'challenge'], startsAt: '2026-08-12T11:00:00+08:00', endsAt: '2026-09-23T05:59:00+08:00', sourceUrl: GENSHIN_70_FORGE_REALM },
    { remoteKey: 'event:7.0:frontier-challenger-championship', title: '险境征者争锋大赛', activityTags: ['racing', 'shooting', 'combat', 'challenge'], startsAt: '2026-08-28T10:00:00+08:00', endsAt: '2026-09-14T03:59:59+08:00', sourceUrl: GENSHIN_70_ACTIVITY_DIGEST },
    { remoteKey: 'web-event:7.0:snezhnaya-travel-handbook', title: '至冬漫游手册', activityTags: ['web-event', 'quest'], startsAt: '2026-08-12T14:00:00+08:00', endsAt: '2026-08-25T23:59:59+08:00', sourceUrl: GENSHIN_70_WEB_EVENT }
  ],
  'star-rail': [
    { remoteKey: 'event:4.4:anti-corruption', title: '反贪「砖」家', activityTags: ['puzzle', 'challenge', 'co-op'], startsAt: '2026-07-15T11:00:00+08:00', endsAt: '2026-08-26T03:59:59+08:00', sourceUrl: STAR_RAIL_NEWS },
    { remoteKey: 'event:4.4:gift-of-odyssey', title: '巡星之礼', activityTags: ['sign-in'], startsAt: '2026-07-15T11:00:00+08:00', endsAt: '2026-08-25T03:59:59+08:00', sourceUrl: STAR_RAIL_NEWS },
    { remoteKey: 'event:4.4:fate-contract', title: '命运契约•再启', activityTags: ['sign-in'], startsAt: '2026-07-24T12:00:00+08:00', endsAt: '2026-11-11T06:59:59+08:00', sourceUrl: STAR_RAIL_NEWS },
    { remoteKey: 'event:4.4:holy-grail-war', title: '命运/银河铁道之夜', activityTags: ['card', 'tactics', 'story'], startsAt: '2026-07-24T12:00:00+08:00', endsAt: '2026-08-26T03:59:59+08:00', sourceUrl: STAR_RAIL_NEWS },
    { remoteKey: 'event:4.4:planar-fissure', title: '位面分裂', activityTags: ['combat', 'double-reward'], startsAt: '2026-07-27T04:00:00+08:00', endsAt: '2026-08-10T03:59:59+08:00', sourceUrl: STAR_RAIL_NEWS },
    { remoteKey: 'event:4.4:garden-of-plenty', title: '花藏繁生', activityTags: ['combat', 'double-reward', 'material-reward'], startsAt: '2026-08-14T04:00:00+08:00', endsAt: '2026-08-24T03:59:59+08:00', sourceUrl: STAR_RAIL_NEWS }
  ],
  zenless: [
    // 3.2 entries with explicit server-time windows. See the September audit
    // for maintenance-relative starts that still need exact-time evidence.
    { remoteKey: 'event:3.2:pinball-knight', title: '「弹球勇者」哐哐当！', activityTags: ['combat', 'challenge'], startsAt: '2026-09-10T10:00:00+08:00', endsAt: '2026-10-19T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:shadow-chase-showdown', title: '虚境逐影争锋', activityTags: ['combat', 'challenge'], startsAt: '2026-09-16T10:00:00+08:00', endsAt: '2026-10-05T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:surprise-screening-plan', title: '惊喜放映企划', activityTags: ['sign-in'], startsAt: '2026-09-23T10:00:00+08:00', endsAt: '2026-10-20T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:regional-patrol-bounty', title: '先遣赏金-区域巡防', activityTags: ['combat', 'double-reward'], startsAt: '2026-09-23T04:00:00+08:00', endsAt: '2026-09-28T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:orbie-parent-diary', title: '锵锵！球仔成长日记', activityTags: ['management'], startsAt: '2026-09-30T10:00:00+08:00', endsAt: '2026-10-19T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:boopons-from-above', title: '「嗯呢」从天降', activityTags: ['sign-in'], startsAt: '2026-09-30T10:00:00+08:00', endsAt: '2026-10-20T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:hobbling-crow-chronicles', title: '跛脚乌鸦奇探录', activityTags: ['puzzle', 'quest'], startsAt: '2026-10-03T10:00:00+08:00', endsAt: '2026-10-19T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.2:combat-simulation-bounty', title: '数据悬赏-实战模拟', activityTags: ['combat', 'double-reward'], startsAt: '2026-10-14T04:00:00+08:00', endsAt: '2026-10-19T03:59:00+08:00', sourceUrl: ZENLESS_32_UPDATE },
    { remoteKey: 'event:3.1:summer-waves', title: '恰浪花逐夏而至', activityTags: ['management', 'collection', 'story'], startsAt: '2026-07-29T11:00:00+08:00', endsAt: '2026-09-07T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:phaethon-yearbook', title: '法厄同年度大揭秘', activityTags: ['story'], startsAt: '2026-07-29T11:00:00+08:00', endsAt: '2026-09-09T05:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:marcel-anniversary', title: '玛瑟尔周年馈礼', activityTags: ['sign-in'], startsAt: '2026-07-29T11:00:00+08:00', endsAt: '2026-09-09T05:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:hunting-game', title: '潜能预演·狩猎游戏', activityTags: ['combat', 'challenge'], startsAt: '2026-07-29T11:00:00+08:00', endsAt: '2026-09-09T05:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:cloud-gift', title: '云端赠礼', activityTags: ['sign-in'], startsAt: '2026-07-29T11:00:00+08:00', endsAt: '2026-09-08T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:return-to-ridu', title: '回归丽都：羽落重逢', activityTags: ['web-event'], startsAt: '2026-07-17T20:30:00+08:00', endsAt: '2026-09-09T05:59:59+08:00', sourceUrl: ZENLESS_RETURN_TO_RIDU },
    { remoteKey: 'event:3.1:focus-duel', title: '咔嚓！焦点对决！', activityTags: ['photography', 'combat'], startsAt: '2026-08-07T10:00:00+08:00', endsAt: '2026-08-24T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:deep-patrol-triple', title: '深度巡防-三倍赏金', activityTags: ['combat', 'double-reward', 'material-reward'], startsAt: '2026-08-12T04:00:00+08:00', endsAt: '2026-08-17T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:bangboo-delivery', title: '「嗯呢」大派送！', activityTags: ['sign-in'], startsAt: '2026-08-19T10:00:00+08:00', endsAt: '2026-09-08T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:crispy-meal-plan', title: '咔滋酥脆出餐计划', activityTags: ['management', 'simulation'], startsAt: '2026-08-19T10:00:00+08:00', endsAt: '2026-09-07T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:most-wanted-holiday', title: '极危通缉与悠游假期', activityTags: ['photography', 'exploration'], startsAt: '2026-08-24T10:00:00+08:00', endsAt: '2026-09-07T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:trainee-courier', title: '叮咚！见习邮差派件中', activityTags: ['quest'], startsAt: '2026-08-28T10:00:00+08:00', endsAt: '2026-09-14T03:59:59+08:00', sourceUrl: ZENLESS_NEWS },
    { remoteKey: 'event:3.1:combat-training-triple', title: '实战特训-三倍悬赏', activityTags: ['combat', 'double-reward', 'material-reward'], startsAt: '2026-09-02T04:00:00+08:00', endsAt: '2026-09-07T03:59:59+08:00', sourceUrl: ZENLESS_NEWS }
  ],
  'wuthering-waves': [
    { remoteKey: 'ww:event:3.6:qunsheng-gongzhen-moniyu', title: '群声共振模拟域', activityTags: ['combat', 'challenge'], startsAt: '2026-08-22T10:00:00+08:00', endsAt: '2026-09-29T11:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 },
    { remoteKey: 'ww:event:3.6:dier-suola-guiying-mizong', title: '第二索拉・诡影迷踪', activityTags: ['quest', 'collection'], startsAt: '2026-08-27T04:00:00+08:00', endsAt: '2026-09-14T03:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 },
    { remoteKey: 'ww:event:3.6:qingxian-ji-liunian', title: '清弦纪流年', activityTags: ['rhythm', 'story'], startsAt: '2026-09-03T04:00:00+08:00', endsAt: '2026-09-21T03:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 },
    { remoteKey: 'ww:event:3.6:ruomeng-rengyou-huisheng', title: '若梦仍有回声', activityTags: ['combat', 'challenge', 'co-op'], startsAt: '2026-09-10T10:00:00+08:00', endsAt: '2026-09-29T03:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 },
    { remoteKey: 'ww:event:3.6:chaoxi-miwen-wuyinge', title: '潮汐觅闻', activityTags: ['quest', 'exploration', 'collection', 'combat'], startsAt: '2026-09-17T04:00:00+08:00', endsAt: '2026-09-29T03:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 },
    { remoteKey: 'ww:event:3.6:yanyun-zengli', title: '烟云赠礼', activityTags: ['sign-in'], startsAt: '2026-08-20T11:00:00+08:00', endsAt: '2026-09-29T03:59:59+08:00', sourceUrl: WUTHERING_WAVES_36 }
  ]
}

export function getBundledVersionWindow(gameId: LegacySeedGameId): CodexVersionWindow {
  return { ...VERSION_WINDOWS[gameId] }
}

export function getDefaultVersionCadenceDays(gameId: GameId): number | null {
  return DEFAULT_VERSION_CADENCE_DAYS[gameId] ?? null
}

export function getBundledActivityCatalog(gameId: LegacySeedGameId): NormalizedSyncItem[] {
  return ACTIVITIES[gameId].map((item) => ({
    ...item,
    category: 'limited_event' as const,
    completed: false,
    scheduleKind: 'fixed_window' as const
  }))
}
