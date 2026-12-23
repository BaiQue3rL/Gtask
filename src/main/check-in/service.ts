import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ACCOUNT_GAME_IDS, supportsGameAccount, type AccountGameId, type CheckInMode, type CheckInReport, type CheckInResult,
  type CheckInSettings, type CredentialProvider, type GameId
} from '../../shared/contracts'
import { writeFileAtomically } from '../atomic-file'
import type { CredentialPayload, CredentialVault } from '../credential-vault'
import { parseGameId } from '../validation'
import { CheckInCommandError } from './command'
import { CheckInError, kuroCheckIn, miyousheCheckIn, miyousheRoles, type GameCheckIn } from './platforms'

function parseSettings(value: unknown): CheckInSettings {
  const input = value as Partial<CheckInSettings> | null
  if (!input || !Array.isArray(input.gameIds) || typeof input.allowLocalTools !== 'boolean') {
    throw new Error('签到设置格式不正确')
  }
  const ids = input.gameIds.map(parseGameId)
  return { gameIds: ACCOUNT_GAME_IDS.filter(id => ids.includes(id)), allowLocalTools: input.allowLocalTools }
}

export function readCheckInSettings(directory: string): CheckInSettings {
  const path = join(directory, 'check-in.json')
  if (!existsSync(path)) return { gameIds: [...ACCOUNT_GAME_IDS], allowLocalTools: false }
  try {
    return parseSettings(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // Do not expand the selection or enable local access on a damaged file.
    return { gameIds: [], allowLocalTools: false }
  }
}

export function writeCheckInSettings(directory: string, input: unknown): CheckInSettings {
  const settings = parseSettings(input)
  writeFileAtomically(join(directory, 'check-in.json'), JSON.stringify(settings))
  return settings
}

type CheckInOutput = Omit<CheckInResult, 'gameId'>

async function perform(
  client: GameCheckIn,
  mode: CheckInMode,
  assertCurrent: () => void
): Promise<CheckInOutput> {
  assertCurrent()
  const signed = await client.status()
  assertCurrent()
  if (signed) return { status: 'already_signed' }
  if (mode !== 'check-in') return { status: 'not_signed' }

  // Never replay a write, including when a response was lost. Only an explicit
  // daily flag from a fresh read can confirm a new sign-in.
  try {
    await client.submit()
  } catch (error) {
    if (error instanceof CheckInError && !['unavailable', 'network_error'].includes(error.status)) throw error
  }
  assertCurrent()
  let verified = false
  try {
    verified = await client.status()
  } catch (error) {
    if (error instanceof CheckInError && ['verification_required', 'login_expired'].includes(error.status)) throw error
  }
  assertCurrent()
  return { status: verified ? 'signed' : 'unconfirmed' }
}

export class CheckInService {
  constructor(
    private readonly directory: string,
    private readonly vault: Pick<CredentialVault, 'read'>,
    private readonly fetcher: typeof fetch
  ) {}

  async run(mode: CheckInMode, source: 'manual' | 'local', gameId?: GameId): Promise<CheckInReport> {
    const settings = readCheckInSettings(this.directory)
    if (source === 'local' && !settings.allowLocalTools) throw new CheckInCommandError('请在设置的「游戏与同步」中开启「允许本机工具签到」')
    if (gameId && !supportsGameAccount(parseGameId(gameId))) throw new CheckInCommandError('该游戏暂不支持签到')
    const targets = (gameId ? [gameId] : settings.gameIds).filter(supportsGameAccount)
    if (!targets.length) throw new CheckInCommandError('请先在管理游戏中选择参与签到的游戏')

    // A private, empty SQLite file provides a crash-safe process lock. Never
    // hold a transaction on the checklist database while waiting for HTTP.
    const lock = new DatabaseSync(join(this.directory, 'check-in.lock'))
    try {
      try {
        lock.exec('BEGIN IMMEDIATE')
      } catch {
        throw new CheckInCommandError('正在处理另一项签到请求，请稍后查看')
      }
      const results = await this.checkGames(targets, mode, source)
      return { mode, results, checkedAt: new Date().toISOString() }
    } finally {
      lock.close()
    }
  }

  private async checkGames(targets: AccountGameId[], mode: CheckInMode, source: 'manual' | 'local') {
    const sessions = new Map<CredentialProvider, CredentialPayload | null>()
    const stopped = new Map<CredentialProvider, CheckInOutput>()
    const results: CheckInResult[] = []
    let roles: ReturnType<typeof miyousheRoles> | undefined
    const providerFor = (id: AccountGameId) => id === 'wuthering-waves' ? 'kuro-community' : 'miyoushe'
    const readSession = (provider: CredentialProvider) => {
      try {
        return this.vault.read(provider)
      } catch {
        // Failure to open a local vault is not evidence of remote expiry.
        throw new CheckInError('credential_unavailable')
      }
    }
    const enabled = (id: GameId) => {
      const settings = readCheckInSettings(this.directory)
      return settings.gameIds.includes(id) && (source === 'manual' || settings.allowLocalTools)
    }
    for (const gameId of targets) {
      const provider = providerFor(gameId)
      if (!enabled(gameId) || sessions.has(provider) || stopped.has(provider)) continue
      try {
        sessions.set(provider, readSession(provider))
      } catch {
        stopped.set(provider, { status: 'credential_unavailable' })
      }
    }

    for (const gameId of targets) {
      const provider = providerFor(gameId)
      try {
        if (!enabled(gameId)) throw new CheckInError('disabled')
        const blocked = stopped.get(provider)
        if (blocked) {
          results.push({ gameId, ...blocked })
          continue
        }
        const session = sessions.get(provider)
        if (!session) throw new CheckInError('not_logged_in')
        const assertCurrent = () => {
          if (!enabled(gameId)) throw new CheckInError('disabled')
          const current = readSession(provider)
          if (current?.kind !== session.kind || current.value !== session.value) throw new CheckInError('account_changed')
        }
        assertCurrent()
        const client = gameId === 'wuthering-waves'
          ? await kuroCheckIn(session, this.fetcher)
          : miyousheCheckIn(gameId, await (roles ??= miyousheRoles(session, this.fetcher)), session, this.fetcher)
        results.push({ gameId, ...await perform(client, mode, assertCurrent) })
      } catch (error) {
        const output: CheckInOutput = error instanceof CheckInError
          ? { status: error.status, ...(error.code !== undefined && { code: error.code }) }
          : { status: 'unavailable' }
        if (['verification_required', 'login_expired', 'credential_unavailable', 'account_changed'].includes(output.status)) {
          stopped.set(provider, output)
        }
        results.push({ gameId, ...output })
      }
    }
    return results
  }
}
