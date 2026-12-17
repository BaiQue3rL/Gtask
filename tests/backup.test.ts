import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDailyBackup,
  createManualBackup,
  createPreMigrationBackup,
  listBackups,
  pruneDailyBackups,
  restoreBackup
} from '../src/main/backup'
import { AppDatabase, CURRENT_SCHEMA_VERSION } from '../src/main/database'
import { DatabaseSync } from 'node:sqlite'

let database: AppDatabase | null = null
let temporaryDirectory: string | null = null

afterEach(() => {
  database?.close()
  database = null
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true })
  temporaryDirectory = null
})

describe('createDailyBackup', () => {
  it('opens the original database after an interrupted legacy restore instead of creating an empty file', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-interrupted-'))
    const path = join(temporaryDirectory, 'tasks.sqlite')
    const original = new AppDatabase(path)
    const item = original.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '保留事项' })
    original.close()
    renameSync(path, path + '.restore.rollback')
    await createPreMigrationBackup(path, temporaryDirectory, CURRENT_SCHEMA_VERSION)
    database = new AppDatabase(path)
    expect(database.getChecklistItem(item.id).title).toBe('保留事项')
  })

  it('每天只创建一份可重新打开的 SQLite 一致性备份', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-backup-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)
    database.createChecklistItem({
      gameId: 'genshin',
      category: 'custom',
      title: '备份中的事项'
    })

    const reference = new Date('2026-07-20T08:00:00+08:00')
    const backupPath = await createDailyBackup(database, backupDirectory, reference)
    expect(backupPath).not.toBeNull()
    expect(existsSync(backupPath!)).toBe(true)
    expect(await createDailyBackup(database, backupDirectory, reference)).toBeNull()

    const restored = new AppDatabase(backupPath!)
    try {
      expect(restored.listChecklistItems('genshin').some((item) => item.title === '备份中的事项')).toBe(true)
    } finally {
      restored.close()
    }
  })

  it('仅在数据库版本落后时创建迁移前备份', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-pre-migration-backup-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)

    expect(
      await createPreMigrationBackup(databasePath, backupDirectory, CURRENT_SCHEMA_VERSION)
    ).toBeNull()
    const backupPath = await createPreMigrationBackup(
      databasePath,
      backupDirectory,
      CURRENT_SCHEMA_VERSION + 1,
      new Date('2026-07-20T09:00:00+08:00')
    )
    expect(backupPath).not.toBeNull()
    expect(existsSync(backupPath!)).toBe(true)
  })

  it('可以立即创建手动备份并按时间列出备份类型', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-manual-backup-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)
    await createDailyBackup(database, backupDirectory, new Date('2026-07-20T08:00:00+08:00'))
    await createManualBackup(database, backupDirectory, new Date('2026-07-20T09:30:00+08:00'))

    expect(listBackups(backupDirectory).map((backup) => backup.kind)).toEqual(['manual', 'daily'])
    expect(listBackups(backupDirectory)[0].sizeBytes).toBeGreaterThan(0)
  })

  it('只清理超出保留数量的每日备份，不删除手动或安全备份', () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-backup-retention-test-'))
    const backupDirectory = join(temporaryDirectory, 'backups')
    mkdirSync(backupDirectory)

    for (const day of ['17', '18', '19', '20']) {
      writeFileSync(join(backupDirectory, `gtask-2026-07-${day}.sqlite`), day)
    }
    const protectedNames = [
      'gtask-manual-20260720-090000-000.sqlite',
      'gtask-before-restore-20260720-091000-000.sqlite',
      'gtask-before-v7-20260720-092000.sqlite'
    ]
    for (const fileName of protectedNames) writeFileSync(join(backupDirectory, fileName), fileName)

    expect(pruneDailyBackups(backupDirectory, 2)).toEqual([
      'gtask-2026-07-18.sqlite',
      'gtask-2026-07-17.sqlite'
    ])
    expect(listBackups(backupDirectory).map((backup) => backup.fileName)).toEqual(
      expect.arrayContaining([
        'gtask-2026-07-20.sqlite',
        'gtask-2026-07-19.sqlite',
        ...protectedNames
      ])
    )
    expect(() => pruneDailyBackups(backupDirectory, 0)).toThrow('大于零的整数')
  })

  it('恢复已知备份前保留当前数据库的安全副本', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-restore-backup-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)
    database.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '备份时存在' })
    const backupPath = await createManualBackup(
      database,
      backupDirectory,
      new Date('2026-07-20T10:20:00+08:00')
    )
    database.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '备份后新增' })

    await restoreBackup(
      database,
      databasePath,
      backupDirectory,
      basename(backupPath),
      new Date('2026-07-20T10:30:00+08:00')
    )
    database = new AppDatabase(databasePath)

    const titles = database.listChecklistItems('genshin').map((item) => item.title)
    expect(titles).toContain('备份时存在')
    expect(titles).not.toContain('备份后新增')
    expect(listBackups(backupDirectory).map((backup) => backup.kind)).toContain('pre_restore')
    expect(existsSync(`${backupPath}-wal`)).toBe(false)
    expect(existsSync(`${backupPath}-shm`)).toBe(false)
    expect(existsSync(`${databasePath}.restore.tmp-wal`)).toBe(false)
    expect(existsSync(`${databasePath}.restore.tmp-shm`)).toBe(false)
  })

  it('拒绝恢复备份目录之外的路径', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-restore-path-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)

    await expect(
      restoreBackup(database, databasePath, backupDirectory, '..\\source.sqlite')
    ).rejects.toThrow('备份文件名不合法')
    expect(database.listGames()).toHaveLength(4)
  })

  it('恢复时包含备份库中已提交但尚未写回主文件的事项', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-restore-wal-'))
    const path = join(temporaryDirectory, 'source.sqlite')
    const directory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(path)
    const file = await createManualBackup(database, directory)
    const source = new AppDatabase(file)
    try {
      const item = source.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '尚未写回的事项' })
      expect(existsSync(file + '-wal')).toBe(true)
      await restoreBackup(database, path, directory, basename(file))
      database = new AppDatabase(path)
      expect(database.getChecklistItem(item.id).title).toBe(item.title)
      expect(source.getChecklistItem(item.id).title).toBe(item.title)
    } finally { source.close() }
  })

  it('备份含失效的外键时保留当前连接与清单', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-restore-references-'))
    const path = join(temporaryDirectory, 'source.sqlite')
    const directory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(path)
    const item = database.createChecklistItem({ gameId: 'genshin', category: 'custom', title: '保留清单' })
    const file = await createManualBackup(database, directory)
    const source = new DatabaseSync(file)
    try {
      source.exec('PRAGMA foreign_keys = OFF')
      source.prepare("UPDATE checklist_items SET game_id = 'missing' WHERE id = ?").run(item.id)
    } finally { source.close() }
    await expect(restoreBackup(database, path, directory, basename(file))).rejects.toThrow(/其他备份/)
    expect(database.getChecklistItem(item.id).title).toBe(item.title)
    expect(listBackups(directory)).toHaveLength(1)
    expect(existsSync(path + '.restore.tmp')).toBe(false)
  })

  it('替换当前数据库前拒绝来自未来版本的备份', async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'gtask-restore-version-test-'))
    const databasePath = join(temporaryDirectory, 'source.sqlite')
    const backupDirectory = join(temporaryDirectory, 'backups')
    database = new AppDatabase(databasePath)
    const backupPath = await createManualBackup(database, backupDirectory)
    const future = new DatabaseSync(backupPath)
    future.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run(CURRENT_SCHEMA_VERSION + 1)
    future.close()

    await expect(
      restoreBackup(database, databasePath, backupDirectory, basename(backupPath))
    ).rejects.toThrow('来自更高版本')
    expect(database.listGames()).toHaveLength(4)
    expect(listBackups(backupDirectory).map((backup) => backup.kind)).not.toContain('pre_restore')
  })
})
