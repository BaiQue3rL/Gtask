import {
  type NormalizedSyncItem,
  type PersonalProgressCandidate
} from './types'
import { hasChallengeRecordEvidence } from './challenge-record-evidence'
import { finiteNumber } from './numbers'

export interface WutheringWavesPersonalPayload {
  exploration?: unknown
  tower?: unknown
  slash?: unknown
  matrix?: unknown
  weeklyJourney?: unknown
  weeklyRequestedAt?: number
}

export function parseWutheringWavesPersonalData(
  input: WutheringWavesPersonalPayload
): NormalizedSyncItem[] {
  const items: NormalizedSyncItem[] = []
  if (input.exploration !== undefined) items.push(...parseWutheringWavesExploration(input.exploration))
  if (input.tower !== undefined) items.push(parseWutheringWavesTower(input.tower))
  if (input.slash !== undefined) items.push(parseWutheringWavesSlash(input.slash))
  if (input.matrix !== undefined) items.push(parseWutheringWavesMatrix(input.matrix))
  if (input.weeklyJourney !== undefined) {
    items.push(parseWutheringWavesWeeklyJourney(input.weeklyJourney, input.weeklyRequestedAt))
  }
  if (items.length === 0) throw new Error('鸣潮个人数据没有可识别的探索或周期挑战')
  return items
}

export function parseWutheringWavesExploration(value: unknown): NormalizedSyncItem[] {
  const root = requiredRecord(value, '地图探索')
  const groups = Array.isArray(root.exploreList) ? root.exploreList.filter(isRecord) : []
  const items: NormalizedSyncItem[] = []
  for (const group of groups) {
    const country = requiredRecord(group.country, '地图大区域')
    const countryId = requiredIdentifier(country.countryId, '地图大区域 id')
    const countryName = requiredString(country.countryName, '地图大区域名称')
    const countryProgress = percentage(group.countryProgress, `${countryName}探索度`)
    items.push({
      remoteKey: `exploration:country:${countryId}`,
      category: 'exploration',
      title: countryName,
      completed: countryProgress === 100,
      progressPercent: countryProgress,
      parentTitle: null,
      mapNodeKind: 'region',
      parentRemoteKey: null,
      modeKey: `exploration-country-${countryId}`
    })
    for (const area of recordArray(group.areaInfoList)) {
      const areaId = requiredIdentifier(area.areaId, '二级地图区域 id')
      const areaName = requiredString(area.areaName, '二级地图区域名称')
      const areaProgress = percentage(area.areaProgress, `${areaName}探索度`)
      items.push({
        remoteKey: `exploration:area:${areaId}`,
        category: 'exploration',
        title: areaName,
        completed: areaProgress === 100,
        progressPercent: areaProgress,
        parentTitle: countryName,
        mapNodeKind: 'subregion',
        parentRemoteKey: `exploration:country:${countryId}`,
        modeKey: `exploration-area-${areaId}`
      })
    }
  }
  return items
}

export function extractWutheringWavesExplorationProgressCandidates(
  value: unknown
): PersonalProgressCandidate[] {
  const root = requiredRecord(value, '地图探索')
  const groups = Array.isArray(root.exploreList) ? root.exploreList.filter(isRecord) : []
  const drafts: PersonalProgressCandidate[] = []
  for (const group of groups) {
    const country = requiredRecord(group.country, '地图大区域')
    const countryId = requiredIdentifier(country.countryId, '地图大区域 id')
    const countryName = requiredString(country.countryName, '地图大区域名称')
    drafts.push({
      target: 'exploration',
      kind: 'personal-map-progress',
      payload: {
        provider: 'kuro-community',
        officialId: countryId,
        officialTitle: countryName,
        observedProgress: percentage(group.countryProgress, `${countryName}探索度`),
        observedNodeKind: 'region',
        observedParentId: null,
        observedParentTitle: null
      }
    })
    for (const area of recordArray(group.areaInfoList)) {
      const areaId = requiredIdentifier(area.areaId, '二级地图区域 id')
      const areaName = requiredString(area.areaName, '二级地图区域名称')
      drafts.push({
        target: 'exploration',
        kind: 'personal-map-progress',
        payload: {
          provider: 'kuro-community',
          officialId: `area:${areaId}`,
          officialTitle: areaName,
          observedProgress: percentage(area.areaProgress, `${areaName}探索度`),
          observedNodeKind: 'subregion',
          observedParentId: countryId,
          observedParentTitle: countryName
        }
      })
    }
  }
  return drafts
}

export function parseWutheringWavesTower(value: unknown): NormalizedSyncItem {
  const root = requiredRecord(value, '逆境深塔')
  const difficulties = recordArray(root.difficultyList).filter(isRecurringTowerDifficulty)
  const manualFloors = difficulties.flatMap((difficulty) => {
    const areas = recordArray(difficulty.towerAreaList)
    return areas.flatMap((area) => {
      const isCentralArea = isCentralTowerArea(area)
      return recordArray(area.floorList).filter((floor) => (
        isCentralArea || (finiteNumber(floor.floor) ?? 0) >= 4
      ))
    })
  })
  const completed = hasChallengeRecordEvidence({
    explicitFlags: manualFloors.map((floor) => floor.hasRecord),
    positiveValues: manualFloors.flatMap((floor) => [floor.star, floor.score]),
    knownEmpty: isRecordArray(root.difficultyList) && root.difficultyList.every((difficulty) =>
      Boolean(normalizedTitle(difficulty.difficultyName ?? difficulty.name)) &&
      isRecordArray(difficulty.towerAreaList) && difficulty.towerAreaList.every((area) =>
        isRecordArray(area.floorList))) && manualFloors.length === 0
  })
  return endgameItem(
    'tower-of-adversity',
    '逆境深塔',
    completed
  )
}

export function parseWutheringWavesSlash(value: unknown): NormalizedSyncItem {
  const root = requiredRecord(value, '冥歌海墟')
  const difficulties = recordArray(root.difficultyList)
  const challenges = difficulties
    .flatMap((difficulty) => recordArray(difficulty.challengeList))
    .filter((challenge) => {
      const challengeId = finiteNumber(
        challenge.challengeId ?? challenge.challenge_id ?? challenge.id
      )
      return challengeId !== null && challengeId >= 9 && challengeId <= 12
    })
  const halves = challenges.flatMap((challenge) => recordArray(challenge.halfList))
  const completed = hasChallengeRecordEvidence({
    explicitFlags: [
      ...challenges.map((challenge) => challenge.hasRecord),
      ...halves.map((half) => half.hasRecord)
    ],
    positiveValues: [
      ...challenges.map((challenge) => challenge.score),
      ...halves.map((half) => half.score)
    ],
    knownEmpty: isRecordArray(root.difficultyList) && difficulties.every((difficulty) =>
      isRecordArray(difficulty.challengeList)) && challenges.length === 0
  })
  return endgameItem(
    'whimpering-wastes',
    '冥歌海墟',
    completed
  )
}

export function parseWutheringWavesMatrix(value: unknown): NormalizedSyncItem {
  const root = requiredRecord(value, '终焉矩阵')
  const modes = recordArray(root.modeDetails)
  const completed = hasChallengeRecordEvidence({
    explicitFlags: [root.hasRecord, ...modes.map((mode) => mode.hasRecord)],
    // `passBoss` is the quick-pass/result flag. It does not prove that the
    // player manually entered a challenge, so it must never count here.
    positiveValues: modes.map((mode) => mode.score),
    knownEmpty: isRecordArray(root.modeDetails) && modes.length === 0
  })
  return endgameItem(
    'endstate-matrix',
    '终焉矩阵',
    completed
  )
}

function widgetInteger(value: unknown): number | undefined {
  if (typeof value === 'string' && !/^\d+$/u.test(value.trim())) return undefined
  const number = finiteNumber(value)
  return number !== null && Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

export function parseWutheringWavesWeeklyJourney(
  value: unknown,
  requestedAt = Date.now()
): NormalizedSyncItem {
  const widget = requiredRecord(value, '周度游历')
  // weeklyData counts boss rewards. weeklyRougeData is the older single-mode counter.
  const points = isRecord(widget.weeklyFrameData) ? widgetInteger(widget.weeklyFrameData.cur) : undefined
  const completed = hasChallengeRecordEvidence({ positiveValues: [points] })
  // Only the widget documents serverTime as epoch seconds. Use the earlier of the role
  // refresh and the widget observation, so a request that crosses reset cannot carry over.
  let observedAt = requestedAt
  if (widget.serverTime != null) {
    const seconds = widgetInteger(widget.serverTime)
    if (!seconds || seconds >= 1e10) return endgameItem('weekly-journey', '周度游历', undefined)
    observedAt = Math.min(requestedAt, seconds * 1000)
  }
  return {
    ...endgameItem('weekly-journey', '周度游历', completed),
    cycleObservedAt: new Date(observedAt).toISOString()
  }
}

function endgameItem(
  modeKey: string,
  title: string,
  completed: boolean | undefined
): NormalizedSyncItem {
  return {
    remoteKey: `endgame:${modeKey}`,
    category: 'endgame',
    title,
    completed,
    modeKey
  }
}

function percentage(value: unknown, field: string): number {
  const number = finiteNumber(value)
  if (number === null) throw new Error(`鸣潮个人数据缺少${field}`)
  return Math.round(Math.min(100, Math.max(0, number)) * 100) / 100
}

function recordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function isRecurringTowerDifficulty(difficulty: Record<string, unknown>): boolean {
  const name = normalizedTitle(difficulty.difficultyName ?? difficulty.name)
  return name.includes('深境区') || /hazard\s*zone|deep\s*zone/iu.test(name)
}

function isCentralTowerArea(area: Record<string, unknown>): boolean {
  const name = normalizedTitle(area.areaName ?? area.name)
  return name.includes('深境之塔') || /hazard\s*tower|deep\s*tower/iu.test(name)
}

function isRecordArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isRecord)
}

function normalizedTitle(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, '') : ''
}

function requiredRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`鸣潮个人数据缺少${field}`)
  return value
}

function requiredIdentifier(value: unknown, field: string): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || !String(value).trim()) {
    throw new Error(`鸣潮个人数据缺少${field}`)
  }
  return String(value)
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`鸣潮个人数据缺少${field}`)
  return value.trim()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
