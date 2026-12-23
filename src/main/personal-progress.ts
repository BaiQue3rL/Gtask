import type { DatabaseSync } from 'node:sqlite'
import type { GameId, PersonalSyncTarget, SyncStatus } from '../shared/contracts'

// The v8 checklist remains the active projection. These additive tables contain
// no catalog fields. Dropping an item also drops its per-account observations.
export const PERSONAL_PROGRESS_SQL = `
  CREATE TABLE IF NOT EXISTS personal_progress (
    item_id TEXT NOT NULL REFERENCES checklist_items(id) ON DELETE CASCADE,
    account_scope TEXT NOT NULL,
    period_key TEXT,
    snapshot_id TEXT NOT NULL REFERENCES personal_sync_snapshots(id) ON DELETE CASCADE,
    completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
    progress_percent REAL CHECK (progress_percent BETWEEN 0 AND 100),
    completed_at TEXT,
    PRIMARY KEY(item_id, account_scope)
  );
  CREATE INDEX IF NOT EXISTS personal_progress_snapshot ON personal_progress(snapshot_id);
  CREATE TABLE IF NOT EXISTS personal_attempts (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    target TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY(game_id, target)
  );
`

export function recordPersonalAttempt(db: DatabaseSync, game: GameId, target: PersonalSyncTarget,
  status: SyncStatus, at: string): void {
  db.prepare(`
    INSERT INTO personal_attempts (game_id, target, status, attempted_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(game_id, target) DO UPDATE SET status = excluded.status, attempted_at = excluded.attempted_at
  `).run(game, target, status, at)
}

// Import only evidence whose owner is known. An old manual override or an
// average calculated from child rows must never become a provider observation.
export function importActiveProgress(db: DatabaseSync): void {
  db.exec(`
    INSERT OR IGNORE INTO personal_progress
      (item_id, account_scope, period_key, snapshot_id, completed, progress_percent, completed_at)
    SELECT c.id, s.account_scope, c.period_key, s.id, c.completed, c.progress_percent, c.completed_at
    FROM checklist_items c JOIN personal_sync_snapshots s ON s.id = c.source_snapshot_id AND s.game_id = c.game_id
    WHERE c.source = 'public_schedule' AND c.manual_completion_locked = 0;
  `)
}

export function prepareObservationWriter(db: DatabaseSync) {
  const write = db.prepare(`
    INSERT INTO personal_progress
      (item_id, account_scope, period_key, snapshot_id, completed, progress_percent, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id, account_scope) DO UPDATE SET period_key = excluded.period_key,
      snapshot_id = excluded.snapshot_id, completed = excluded.completed,
      progress_percent = excluded.progress_percent, completed_at = excluded.completed_at
  `)
  return (itemId: string, scope: string, period: string | null, snapshot: string,
    completed: boolean, progress: number | null, completedAt: string | null) =>
    write.run(itemId, scope, period, snapshot, Number(completed), progress, completedAt)
}

const categories = { exploration: 'exploration', events: 'limited_event', cycles: 'endgame' } as const

// Run inside the successful sync transaction, before matching the incoming
// rows. A failed/partial request cannot switch the visible account. Restore
// all sections of this game, even those not returned by the current request.
export function activatePersonalAccount(db: DatabaseSync, game: GameId, scope: string, previousScope?: string): void {
  if (previousScope && previousScope !== scope) {
    // Legacy clients scoped Miyoushe evidence by account only. Adopt it once
    // when the provider confirms a single role. Never merge two known roles.
    db.prepare(`UPDATE OR IGNORE personal_progress SET account_scope = ? WHERE account_scope = ?
      AND item_id IN (SELECT id FROM checklist_items WHERE game_id = ?)`).run(scope, previousScope, game)
    db.prepare('UPDATE personal_sync_snapshots SET account_scope = ? WHERE game_id = ? AND account_scope = ?')
      .run(scope, game, previousScope)
    db.prepare('UPDATE sync_target_states SET active_account_scope = ? WHERE game_id = ? AND active_account_scope = ?')
      .run(scope, game, previousScope)
  }
  const changed = db.prepare(`
    SELECT target FROM sync_target_states
    WHERE game_id = ? AND target IN ('events', 'cycles', 'exploration')
      AND active_account_scope IS NOT NULL AND active_account_scope <> ?
    UNION
    SELECT DISTINCT s.target FROM checklist_items c JOIN personal_sync_snapshots s ON s.id = c.source_snapshot_id
    WHERE c.game_id = ? AND s.account_scope <> ? AND c.source = 'public_schedule'
  `).all(game, scope, game, scope) as Array<{ target: PersonalSyncTarget }>
  if (!changed.length) return
  const project = db.prepare(`
    UPDATE checklist_items AS c SET
      (completed, progress_percent, completed_at, source_snapshot_id, last_synced_at) = (
        SELECT COALESCE(p.completed, 0), p.progress_percent, p.completed_at, p.snapshot_id, s.activated_at
        FROM (SELECT 1) LEFT JOIN personal_progress p
          ON p.item_id = c.id AND p.account_scope = ? AND p.period_key IS c.period_key
        LEFT JOIN personal_sync_snapshots s ON s.id = p.snapshot_id
      )
    WHERE c.game_id = ? AND c.category = ? AND c.source = 'public_schedule'
      AND c.manual_completion_locked = 0
  `)
  const restore = db.prepare(`
    UPDATE sync_target_states SET active_account_scope = ?, active_snapshot_id = (
      SELECT id FROM personal_sync_snapshots WHERE game_id = ? AND target = ? AND account_scope = ?
      ORDER BY activated_at DESC, rowid DESC LIMIT 1
    ), last_success_at = NULL, last_attempt_at = NULL, status = 'idle'
    WHERE game_id = ? AND target = ?
  `)
  for (const { target } of changed) {
    project.run(scope, game, categories[target])
    db.prepare(`UPDATE checklist_items SET source_snapshot_id = NULL, last_synced_at = NULL
      WHERE game_id = ? AND category = ? AND source = 'public_schedule' AND manual_completion_locked = 1`)
      .run(game, categories[target])
    restore.run(scope, game, target, scope, game, target)
    db.prepare('DELETE FROM personal_attempts WHERE game_id = ? AND target = ?').run(game, target)
  }
}

export function restoreMapObservation(db: DatabaseSync, itemId: string): void {
  // An explicit uncheck of a reported 100% must remain actionable. Only
  // restore incomplete readings, and never attach evidence to a local zero.
  db.prepare(`
    UPDATE checklist_items AS c SET (progress_percent, source_snapshot_id) = (
      SELECT COALESCE(p.progress_percent, 0), p.snapshot_id
      FROM sync_target_states t LEFT JOIN personal_progress p ON p.item_id = c.id
        AND p.account_scope = t.active_account_scope AND p.period_key IS c.period_key
        AND p.completed = 0 AND p.progress_percent IS NOT NULL
      WHERE t.game_id = c.game_id AND t.target = 'exploration'
    ) WHERE c.id = ? AND c.source = 'public_schedule' AND c.category = 'exploration'
      AND EXISTS (SELECT 1 FROM sync_target_states WHERE game_id = c.game_id AND target = 'exploration')
  `).run(itemId)
}
