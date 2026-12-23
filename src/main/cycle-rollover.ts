import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { GameId } from '../shared/contracts'
import type { CycleVersionWindow } from './sync/cycle-catalog'
import { resolvePublishedCycle, type PublishedSchedule } from './published-schedules'

interface CycleRow {
  id: string
  gameId: GameId
  modeKey: string
  remoteKey: string
  title: string
  completed: number
  manualCompletionLocked: number
  startsAt: string | null
  endsAt: string
  periodKey: string | null
  completedAt: string | null
}
interface GameSchedule {
  records: PublishedSchedule[]
  window: CycleVersionWindow | null
}

/** Caller holds the write transaction and has already advanced version windows. */
export function rollPublishedCycles(db: DatabaseSync, reference: Date, read: (game: GameId) => GameSchedule): number {
  const now = reference.toISOString()
  const rows = db.prepare(`
    SELECT id, game_id AS gameId, title, completed, mode_key AS modeKey, remote_key AS remoteKey,
      starts_at AS startsAt, ends_at AS endsAt, period_key AS periodKey,
      manual_completion_locked AS manualCompletionLocked, completed_at AS completedAt
    FROM checklist_items
    WHERE category = 'endgame' AND archived = 0 AND source = 'public_schedule'
      AND mode_key IS NOT NULL AND remote_key IS NOT NULL AND ends_at IS NOT NULL
  `).all() as unknown as CycleRow[]
  const schedules = new Map<GameId, GameSchedule>()
  let changes = 0
  for (const row of rows) {
    let schedule = schedules.get(row.gameId)
    if (!schedule) {
      schedule = read(row.gameId)
      schedules.set(row.gameId, schedule)
    }
    const next = resolvePublishedCycle(row.gameId, row, schedule.records, reference, schedule.window)
    if (!next) continue
    const sameKey = next.periodKey === row.periodKey
    const newStart = Date.parse(next.startsAt)
    if (sameKey && newStart === Date.parse(row.startsAt ?? '') && Date.parse(next.endsAt) === Date.parse(row.endsAt)) continue

    // A late rule can move the next reset before the old predicted end.
    // A check recorded before that reset belongs in history. Explicit
    // corrections for the same published period keep their completion.
    const crossedReset = next.periodKey.startsWith('predicted:') && !sameKey &&
      newStart > Date.parse(row.startsAt ?? '') && newStart <= reference.getTime()
    const oldCheck = crossedReset && row.completedAt && Date.parse(row.completedAt) < newStart
    if (sameKey || (next.calibration && !oldCheck)) {
      if (crossedReset) {
        db.prepare(`DELETE FROM personal_progress WHERE item_id = ? AND completed_at IS NOT NULL
          AND julianday(completed_at) < julianday(?)`).run(row.id, next.startsAt)
      }
      db.prepare('UPDATE personal_progress SET period_key = ? WHERE item_id = ? AND period_key IS ?')
        .run(next.periodKey, row.id, row.periodKey)
      db.prepare(`UPDATE checklist_items SET starts_at = ?, ends_at = ?, period_key = ?, source_url = ?,
        updated_at = ? WHERE id = ?`).run(next.startsAt, next.endsAt, next.periodKey, next.sourceUrl, now, row.id)
    } else {
      db.prepare(`INSERT INTO cycle_period_history(
        id, game_id, item_id, source, remote_key, mode_key, title, completed, manual_completion_locked,
        starts_at, ends_at, period_key, completed_at, archived_at
      ) VALUES (?, ?, ?, 'public_schedule', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), row.gameId, row.id, row.remoteKey, row.modeKey, row.title, row.completed,
          row.manualCompletionLocked, row.startsAt, row.endsAt, row.periodKey, row.completedAt, now)
      db.prepare('DELETE FROM source_bindings WHERE item_id = ?').run(row.id)
      db.prepare('DELETE FROM personal_progress WHERE item_id = ?').run(row.id)
      db.prepare(`UPDATE checklist_items SET title = ?, completed = 0, progress_percent = NULL,
        starts_at = ?, ends_at = ?, reset_rule = NULL, period_key = ?, schedule_kind = 'remote_schedule',
        mode_key = ?, remote_key = ?, source_url = ?, manual_completion_locked = 0, completed_at = NULL,
        last_synced_at = NULL, source_snapshot_id = NULL, updated_at = ? WHERE id = ?`)
        .run(next.definition.title, next.startsAt, next.endsAt, next.periodKey, next.definition.modeKey,
          next.definition.remoteKey, next.sourceUrl, now, row.id)
    }
    changes++
  }
  return changes
}
