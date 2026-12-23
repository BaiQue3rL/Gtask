import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteCatalogScheduler, type CatalogCheckTiming } from '../src/main/remote-catalog-scheduler'

const minute = 60_000
const start = Date.parse('2026-12-16T10:00:00Z')

function fixture(initial: CatalogCheckTiming = { lastAutomaticCheckAt: null }) {
  let timing = initial
  const check = vi.fn(async () => {})
  const report = vi.fn()
  const create = () => new RemoteCatalogScheduler(
    () => timing, check, (next) => { timing = next }, report
  )
  return { create, scheduler: create(), check, report, timing: () => timing }
}

describe('desktop catalog scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('checks at startup and every two hours without another window load', async () => {
    const { scheduler, check } = fixture()
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(749)
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(120 * minute - 1)
    expect(check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1 + 120 * minute)
    expect(check).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('honors a previous check from the old cache and catches up once after sleep', async () => {
    const { scheduler, check } = fixture({ lastAutomaticCheckAt: new Date(start - 90 * minute).toISOString() })
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(30 * minute - 1)
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledOnce()
    vi.setSystemTime(start + 12 * 60 * minute)
    scheduler.schedule()
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(check).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('retries failures after 15 minutes across restart and returns to two hours on success', async () => {
    const { scheduler, check, report, timing, create } = fixture()
    check.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('still offline'))
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(750 + 5 * minute)
    expect(timing().lastAutomaticCheckFailed).toBe(true)
    scheduler.setEnabled(false)
    create().setEnabled(true)
    await vi.advanceTimersByTimeAsync(10 * minute - 1)
    expect(check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1 + 15 * minute)
    expect(check).toHaveBeenCalledTimes(3)
    expect(report).toHaveBeenCalledTimes(2)
    expect(timing().lastAutomaticCheckFailed).toBe(false)
    await vi.advanceTimersByTimeAsync(120 * minute - 1)
    expect(check).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(4)
  })

  it('does not overlap a slow check or rearm it after disabling during the request', async () => {
    const { scheduler, check } = fixture()
    let finish!: () => void
    check.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(750)
    scheduler.schedule()
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(180 * minute)
    expect(check).toHaveBeenCalledOnce()
    scheduler.setEnabled(false)
    finish()
    await vi.advanceTimersByTimeAsync(180 * minute)
    expect(vi.getTimerCount()).toBe(0)
    scheduler.setEnabled(true)
    await vi.advanceTimersByTimeAsync(750)
    expect(check).toHaveBeenCalledTimes(2)
    scheduler.setEnabled(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
