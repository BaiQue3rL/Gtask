import { reactive } from 'vue'
import type { GameId, PersonalSyncTarget, SyncProgressUpdate, SyncResult } from '../../shared/contracts'
import { applyPersonalProgressUpdate, personalProgressKey } from './personal-sync-progress'
import { credentialProviderForSyncResult } from './sync-credential-notice'

type RequestResult = 'success' | 'error' | 'cancelled' | 'verification_required'

// The IPC promise owns the busy state. A progress event can arrive late, or
// represent an intermediate verification challenge that is later resolved.
export function createPersonalRequests() {
  const active = reactive(new Set<string>())
  const errors = reactive(new Map<string, string>())
  const progress = reactive<{ current: Record<string, SyncProgressUpdate> }>({ current: {} })

  function update(event: SyncProgressUpdate): void {
    if (event.source !== 'personal_data' || event.target === 'all' || event.target === 'tasks') return
    if (!active.has(personalProgressKey(event.gameId, event.target))) return
    progress.current = applyPersonalProgressUpdate(progress.current, event)
  }

  async function run(gameId: GameId, target: PersonalSyncTarget,
    request: () => Promise<SyncResult | null>): Promise<RequestResult> {
    const key = personalProgressKey(gameId, target)
    if (active.has(key)) return 'cancelled'
    active.add(key)
    errors.delete(key)
    try {
      const result = await request()
      if (!result || result.status === 'cancelled') return 'cancelled'
      if (credentialProviderForSyncResult(result)) return 'verification_required'
      if (result.status === 'error') {
        errors.set(key, result.message || '未能读取进度，请稍后重试')
        return 'error'
      }
      return 'success'
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: (Error: )?/, '') : ''
      errors.set(key, message || '同步失败，请稍后重试')
      return 'error'
    } finally {
      active.delete(key)
      delete progress.current[key]
    }
  }

  return {
    update, run,
    busy: (game: GameId, target: PersonalSyncTarget) => active.has(personalProgressKey(game, target)),
    error: (game: GameId, target: PersonalSyncTarget) => errors.get(personalProgressKey(game, target)),
    label: (game: GameId, target: PersonalSyncTarget) =>
      progress.current[personalProgressKey(game, target)]?.status === 'verification_required' ? '等待验证' : '同步中…'
  }
}
