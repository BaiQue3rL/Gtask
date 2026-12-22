import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  getBundledMapCatalog,
  getBundledMapCatalogCounts,
  getBundledMapCatalogVerifiedAt
} from '../src/main/sync/map-catalog'
import { LEGACY_SEED_GAME_IDS } from '../src/main/sync/baseline-catalog'

describe('bundled map catalog', () => {
  it('uses exactly two levels and gives every second-level region one valid parent', () => {
    for (const gameId of LEGACY_SEED_GAME_IDS) {
      const catalog = getBundledMapCatalog(gameId)
      const regions = catalog.filter((item) => item.mapNodeKind === 'region')
      const subregions = catalog.filter((item) => item.mapNodeKind === 'subregion')
      const regionKeys = new Set(regions.map((item) => item.remoteKey))
      const semanticIdentities = new Set(catalog.map((item) =>
        `${item.mapNodeKind}:${item.parentRemoteKey ?? 'root'}:${item.title.normalize('NFKC')}`
      ))

      expect(regions.length).toBeGreaterThan(0)
      expect(catalog).toHaveLength(new Set(catalog.map((item) => item.remoteKey)).size)
      expect(catalog).toHaveLength(semanticIdentities.size)
      expect(regions.every((item) =>
        item.parentRemoteKey === null && item.parentTitle === null
      )).toBe(true)
      expect(subregions.every((item) =>
        typeof item.parentRemoteKey === 'string' &&
        regionKeys.has(item.parentRemoteKey) &&
        typeof item.parentTitle === 'string'
      )).toBe(true)
      expect(getBundledMapCatalogCounts(gameId)).toEqual({
        regions: regions.length,
        subregions: subregions.length
      })
    }
  })

  it('keeps stable machine identities between reads', () => {
    // 玄元境 is an instance without independent exploration progress.
    expect(getBundledMapCatalog('wuthering-waves').some((item) => item.title === '玄元境'))
      .toBe(false)
    for (const gameId of LEGACY_SEED_GAME_IDS) {
      expect(getBundledMapCatalog(gameId)).toEqual(getBundledMapCatalog(gameId))
      expect(Number.isNaN(Date.parse(getBundledMapCatalogVerifiedAt(gameId)))).toBe(false)
    }
  })

  it('keeps the reviewed first-level catalog and representative parent bindings', () => {
    const rootTitles = (gameId: (typeof LEGACY_SEED_GAME_IDS)[number]) =>
      getBundledMapCatalog(gameId)
        .filter((item) => item.mapNodeKind === 'region')
        .map((item) => item.title)

    expect(rootTitles('genshin')).toEqual([
      '至冬',
      '空之神殿',
      '挪德卡莱',
      '纳塔',
      '枫丹',
      '须弥',
      '稻妻',
      '璃月',
      '蒙德'
    ])
    expect(rootTitles('wuthering-waves')).toEqual([
      '瑝珑',
      '黑海岸',
      '黎那汐塔',
      '罗伊冰原'
    ])
    expect(rootTitles('zenless')).toEqual([
      '罗斯凯利法',
      '斯卡莫空洞',
      '卫非地',
      '莱姆尼安空洞',
      '雅努斯区',
      '外环地带'
    ])
    expect(rootTitles('star-rail')).toEqual([
      '空间站「黑塔」',
      '雅利洛-Ⅵ',
      '仙舟「罗浮」',
      '匹诺康尼',
      '翁法罗斯',
      '二相乐园',
      '星穹列车'
    ])

    const representativeChildren = getBundledMapCatalog('genshin').filter(
      (item) => ['沉玉谷', '层岩巨渊·地下矿区', '渊下宫'].includes(item.title)
    )
    expect(representativeChildren).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: '沉玉谷',
        parentTitle: '璃月',
        mapNodeKind: 'subregion'
      }),
      expect.objectContaining({
        title: '层岩巨渊·地下矿区',
        parentTitle: '璃月',
        mapNodeKind: 'subregion'
      }),
      expect.objectContaining({
        title: '渊下宫',
        parentTitle: '稻妻',
        mapNodeKind: 'subregion'
      })
    ]))

    expect(getBundledMapCatalog('genshin')).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: '古兽冰原',
        parentTitle: '至冬',
        mapNodeKind: 'subregion'
      })
    ]))

    const zenless = getBundledMapCatalog('zenless')
    expect(zenless).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: '[管制区]辉金研究所',
        parentTitle: '罗斯凯利法',
        mapNodeKind: 'subregion',
        parentRemoteKey: 'map-catalog:zenless:region:e27477172b3cccb95766'
      }),
      expect.objectContaining({
        title: '[管制区]隐礁中转站',
        parentTitle: '罗斯凯利法',
        mapNodeKind: 'subregion',
        parentRemoteKey: 'map-catalog:zenless:region:e27477172b3cccb95766'
      }),
      expect.objectContaining({ title: '[空洞]港口工厂旧址', parentTitle: '莱姆尼安空洞' }),
      expect.objectContaining({ title: '[空洞]辉岭石矿场', parentTitle: '莱姆尼安空洞' }),
      expect.objectContaining({ title: '厄匹斯港', parentTitle: '雅努斯区' })
    ]))
    // The new city is announced, but independent exploration progress is unverified.
    expect(zenless.some((item) => item.title === '维尔乌姆城区')).toBe(false)
  })

  it('corrects 虚海望 without changing its released stable key', () => {
    const item = getBundledMapCatalog('genshin').find((candidate) => candidate.title === '虚海望')
    const releasedDigest = createHash('sha256')
      .update('genshin\0subregion\0挪德卡莱\0虚海垒', 'utf8')
      .digest('hex')
      .slice(0, 20)

    expect(item).toMatchObject({
      remoteKey: `map-catalog:genshin:subregion:${releasedDigest}`,
      parentTitle: '挪德卡莱'
    })
    expect(getBundledMapCatalog('genshin').some((candidate) => candidate.title === '虚海垒'))
      .toBe(false)
  })
})
