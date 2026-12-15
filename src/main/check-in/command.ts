import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { CheckInMode, CheckInReport, GameId } from '../../shared/contracts'
import { parseGameId } from '../validation'

export const CHECK_IN_SWITCH = '--gtask-game-check-in='
const RESULT_PREFIX = 'GTASK_CHECK_IN_RESULT='
const execute = promisify(execFile)

export type CheckInCommand = (mode: CheckInMode, gameId?: GameId) => Promise<CheckInReport>

export class CheckInCommandError extends Error {}

export async function executeCheckInSwitch(argument: string, run: CheckInCommand): Promise<string> {
  try {
    const [mode, target, ...extra] = argument.slice(CHECK_IN_SWITCH.length).split(',')
    if ((mode !== 'status' && mode !== 'check-in') || extra.length) throw new Error()
    const report = await run(mode, target === undefined ? undefined : parseGameId(target))
    return RESULT_PREFIX + JSON.stringify({ report })
  } catch (error) {
    return RESULT_PREFIX + JSON.stringify({
      error: error instanceof CheckInCommandError ? error.message : '无法执行签到请求'
    })
  }
}

// The stdio server runs as Node. Only the installed desktop application can
// open its credential vault. No credential, account identifier or URL in argv.
export function desktopCheckIn(executable: string): CheckInCommand {
  return async (mode, gameId) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const argument = CHECK_IN_SWITCH + mode + (gameId ? ',' + parseGameId(gameId) : '')
    try {
      const { stdout } = await execute(executable, [argument], {
        env, windowsHide: true, timeout: 140_000, maxBuffer: 64 * 1024, encoding: 'utf8'
      })
      const line = stdout.split(/\r?\n/).find(value => value.startsWith(RESULT_PREFIX))
      if (!line) throw new Error()
      const data = JSON.parse(line.slice(RESULT_PREFIX.length))
      if (data.error) throw new CheckInCommandError(data.error)
      if (data.report?.mode !== mode || !Array.isArray(data.report.results)) throw new Error()
      return data.report
    } catch (error) {
      if (error instanceof CheckInCommandError) throw error
      throw new CheckInCommandError('未收到客户端回执，请先查询今日状态，勿重复提交')
    }
  }
}
