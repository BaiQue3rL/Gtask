import { remoteCheckCooldownRemaining } from './remote-check-cooldown'

const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1_000
const RETRY_INTERVAL_MS = 15 * 60 * 1_000
const STARTUP_DELAY_MS = 750

export interface CatalogCheckTiming {
  lastAutomaticCheckAt: string | null
  lastAutomaticCheckFailed?: boolean
}

/** One timer for desktop catalog checks. Never queue missed ticks after sleep. */
export class RemoteCatalogScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private enabled = false
  private running = false

  constructor(
    private readonly timing: () => CatalogCheckTiming,
    private readonly check: () => Promise<unknown>,
    private readonly record: (timing: CatalogCheckTiming) => void,
    private readonly reportError: (error: unknown) => void
  ) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    this.schedule()
  }

  schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.enabled || this.running) return
    const { lastAutomaticCheckAt, lastAutomaticCheckFailed } = this.timing()
    const remaining = remoteCheckCooldownRemaining(
      lastAutomaticCheckAt, new Date(), lastAutomaticCheckFailed ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS
    )
    this.timer = setTimeout(() => void this.run(), Math.max(STARTUP_DELAY_MS, remaining))
  }

  private async run(): Promise<void> {
    this.timer = null
    this.running = true
    let failed = false
    try {
      await this.check()
    } catch (error) {
      failed = true
      this.reportError(error)
    } finally {
      this.record({ lastAutomaticCheckAt: new Date().toISOString(), lastAutomaticCheckFailed: failed })
      this.running = false
      this.schedule()
    }
  }
}
