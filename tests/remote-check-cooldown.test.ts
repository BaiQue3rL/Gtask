import { describe, expect, it } from 'vitest'
import {
  AUTOMATIC_SOFTWARE_CHECK_COOLDOWN_MS,
  MANUAL_REMOTE_CATALOG_COOLDOWN_MS,
  automaticSoftwareCheckDelay,
  remoteCheckCooldownRemaining
} from '../src/main/remote-check-cooldown'

describe('automatic remote check cooldown', () => {
  const reference = new Date('2026-08-11T12:00:00.000Z')

  it('uses the normal startup delay when no valid attempt was persisted', () => {
    expect(automaticSoftwareCheckDelay(null, reference, 2_000)).toBe(2_000)
    expect(automaticSoftwareCheckDelay('invalid', reference, 2_000)).toBe(2_000)
  })

  it('keeps automatic software checks quiet across restarts for twenty-four hours', () => {
    expect(automaticSoftwareCheckDelay('2026-08-11T10:00:00.000Z', reference, 2_000))
      .toBe(22 * 60 * 60 * 1_000)
  })

  it('runs normally after the cooldown and tolerates a backwards system clock', () => {
    expect(automaticSoftwareCheckDelay(
      new Date(reference.getTime() - AUTOMATIC_SOFTWARE_CHECK_COOLDOWN_MS).toISOString(),
      reference,
      2_000
    )).toBe(2_000)
    expect(automaticSoftwareCheckDelay('2026-08-12T12:00:00.000Z', reference, 2_000)).toBe(2_000)
  })

  it('keeps a successful manual catalog check quiet for ten minutes', () => {
    expect(remoteCheckCooldownRemaining(
      '2026-08-11T11:50:00.001Z',
      reference,
      MANUAL_REMOTE_CATALOG_COOLDOWN_MS
    )).toBe(1)
    expect(remoteCheckCooldownRemaining(
      '2026-08-11T11:50:00.000Z',
      reference,
      MANUAL_REMOTE_CATALOG_COOLDOWN_MS
    )).toBe(0)
  })
})
