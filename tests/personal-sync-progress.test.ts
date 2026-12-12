import { describe, expect, it } from 'vitest'
import type { SyncProgressUpdate } from '../src/shared/contracts'
import { applyPersonalProgressUpdate } from '../src/renderer/src/personal-sync-progress'
import { createPersonalRequests } from '../src/renderer/src/personal-requests'

const progress: SyncProgressUpdate = {
  gameId: 'wuthering-waves',
  target: 'cycles',
  source: 'personal_data',
  phase: 'writing',
  status: 'running',
  message: '正在写入',
  current: 1,
  total: 1,
  updatedAt: '2026-08-01T13:00:00.000Z'
}

describe('personal sync progress lifecycle', () => {
  it('releases the original game on verification, ignores late events and lets the user retry', async () => {
    const requests = createPersonalRequests()
    const game = 'star-rail', target = 'cycles'
    const verification = { ...progress, gameId: game, target, status: 'verification_required' } as const
    const first = requests.run(game, target, async () => {
      requests.update(verification)
      expect(requests.label(game, target)).toBe('等待验证')
      expect(requests.busy('genshin', target)).toBe(false)
      return { gameId: game, requestedScope: 'personal_data', requestedTarget: target,
        status: 'error', startedAt: progress.updatedAt, finishedAt: progress.updatedAt, message: '',
        sources: [{ source: 'personal_data', status: 'verification_required', message: '', added: 0, updated: 0, preserved: 0 }] }
    })
    expect(requests.busy(game, target)).toBe(true)
    expect(await first).toBe('verification_required')
    requests.update(verification)
    expect(requests.busy(game, target)).toBe(false)
    expect(await requests.run(game, target, async () => { throw new Error('暂时无法同步') })).toBe('error')
    expect(requests.error(game, target)).toBe('暂时无法同步')
    expect(await requests.run(game, target, async () => null)).toBe('cancelled')
    expect(requests.error(game, target)).toBeUndefined()
  })

  it('removes a stale card when a terminal update arrives', () => {
    const running = applyPersonalProgressUpdate({}, progress)
    expect(running['wuthering-waves:cycles']).toEqual(progress)

    const completed = applyPersonalProgressUpdate(running, {
      ...progress,
      status: 'completed',
      phase: 'completed'
    })
    expect(completed).toEqual({})
  })
})
