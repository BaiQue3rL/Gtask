import type { CheckInStatus } from '../../shared/contracts'
import { MIYOUSHE_WEB_DEVICE_PROFILE } from '../auth/miyoushe-device-profile'
import { KURO_IOS_USER_AGENT, resolveKuroIosDevCode } from '../auth/kuro-community-device'
import type { CredentialPayload } from '../credential-vault'
import { decodeKuroCommunityCredential } from '../sync/kuro-community-credential'
import {
  ACCOUNT_ROLES_URL,
  generateBbsDynamicSecret,
  generateCnDynamicSecret
} from '../sync/miyoushe-chronicle-client'

export class CheckInError extends Error {
  constructor(readonly status: CheckInStatus, readonly code?: number) {
    super(status)
  }
}

export interface GameCheckIn {
  status(): Promise<boolean>
  submit(): Promise<void>
}

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CheckInError('unavailable')
  return value as Fields
}

// A web Origin triggers a CORS preflight in Electron. Use desktop requests
// with only the explicit vault credentials. Otherwise Chromium can replace
// the Cookie header with cookies set by the preceding role lookup.
async function request(fetcher: typeof fetch, url: string, headers: Record<string, string>, body?: string) {
  let response: Response
  try {
    response = await fetcher(url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(9_000),
      headers: { ...headers, 'cache-control': 'no-cache' },
      body
    })
  } catch {
    // Never propagate transport errors containing URLs or account details.
    throw new CheckInError('network_error')
  }
  if (response.status === 401) throw new CheckInError('login_expired')
  if ([403, 429].includes(response.status) || response.headers.get('x-rpc-aigis')) {
    throw new CheckInError('verification_required')
  }
  if (!response.ok) throw new CheckInError('unavailable')
  return fields(await response.json())
}

const MI_GAMES = {
  genshin: { biz: 'hk4e_cn', key: 'hk4e', act: 'e202311201442471' },
  'star-rail': { biz: 'hkrpg_cn', key: 'hkrpg', act: 'e202304121516551' },
  zenless: { biz: 'nap_cn', key: 'zzz', act: 'e202406242138391' }
} as const

function miyousheData(envelope: Fields, submitting = false): Fields {
  const code = envelope.retcode
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) throw new CheckInError('unavailable')
  if ([-100, -111, 10001, 10010].includes(code)) throw new CheckInError('login_expired', code)
  if ([1034, -999, 10035, 5003, 10041].includes(code)) throw new CheckInError('verification_required', code)
  if (submitting && code === -5003) throw new CheckInError('already_signed', code)
  if (code !== 0) throw new CheckInError('rejected', code)
  const data = fields(envelope.data)
  if (data.success === 1 || data.gt || data.challenge || data.is_risk === true) {
    throw new CheckInError('verification_required')
  }
  return data
}

export async function miyousheRoles(credential: CredentialPayload, fetcher: typeof fetch) {
  if (credential.kind !== 'cookie' || !credential.value) throw new CheckInError('credential_unavailable')
  const envelope = await request(fetcher, ACCOUNT_ROLES_URL, {
    cookie: credential.value, ds: generateCnDynamicSecret({}),
    'x-rpc-app_version': '2.11.1', 'x-rpc-client_type': '5'
  })
  const list = miyousheData(envelope).list
  if (!Array.isArray(list)) throw new CheckInError('unavailable')
  return list.map(fields)
}

export function miyousheCheckIn(
  gameId: keyof typeof MI_GAMES,
  roles: Fields[],
  credential: CredentialPayload,
  fetcher: typeof fetch
): GameCheckIn {
  const game = MI_GAMES[gameId]
  const matches = roles.filter(role => role.game_biz === game.biz)
  if (!matches.length) throw new CheckInError('no_role')
  // Reading the first role is not sufficient authority to act on it.
  if (matches.length !== 1) throw new CheckInError('multiple_roles')
  const { game_uid: uid, region } = matches[0]
  if (typeof uid !== 'string' || !uid.trim() || typeof region !== 'string' || !region.trim()) {
    throw new CheckInError('unavailable')
  }
  const host = gameId === 'zenless' ? 'act-nap-api.mihoyo.com' : 'api-takumi.mihoyo.com'
  const base = 'https://' + host + '/event/luna/' + game.key
  const params = { act_id: game.act, region, uid, lang: 'zh-cn' }
  const headers = () => ({
    ...MIYOUSHE_WEB_DEVICE_PROFILE,
    cookie: credential.value,
    ds: generateBbsDynamicSecret('d9200c846b10886e8c874fc33c8f308b'),
    'x-rpc-app_version': '2.109.0',
    'x-rpc-client_type': '5',
    'x-rpc-signgame': game.key,
    'content-type': 'application/json'
  })
  return {
    async status() {
      const data = miyousheData(await request(fetcher, base + '/info?' + new URLSearchParams(params), headers()))
      if (typeof data.is_sign !== 'boolean') throw new CheckInError('unavailable')
      if (!data.is_sign && data.first_bind === true) throw new CheckInError('first_bind')
      return data.is_sign
    },
    async submit() {
      miyousheData(await request(fetcher, base + '/sign', headers(), JSON.stringify(params)), true)
    }
  }
}

function kuroUserId(token: string): string {
  // The stored session already includes the community ID. This is a request
  // parameter only. The server authenticates the full token on every call.
  try {
    const payload = fields(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')))
    const id = payload.userId
    if ((typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d*$/.test(String(id))) return String(id)
  } catch { /* No usable session ID. Do not start a new login. */ }
  throw new CheckInError('credential_unavailable')
}

export async function kuroCheckIn(credential: CredentialPayload, fetcher: typeof fetch): Promise<GameCheckIn> {
  let saved
  try {
    saved = decodeKuroCommunityCredential(credential)
  } catch {
    throw new CheckInError('credential_unavailable')
  }
  const { roleId, serverId, token, did } = saved
  const params = { gameId: '3', serverId, roleId, userId: kuroUserId(token) }
  const headers = {
    token, did, source: 'ios', version: '3.1.3',
    'user-agent': KURO_IOS_USER_AGENT,
    devCode: await resolveKuroIosDevCode(fetcher),
    'content-type': 'application/x-www-form-urlencoded; charset=utf-8'
  }
  let month: string | undefined
  async function call(path: 'initSignInV2' | 'v2', body: Record<string, string>) {
    const envelope = await request(fetcher, 'https://api.kurobbs.com/encourage/signIn/' + path,
      headers, new URLSearchParams(body).toString())
    const code = envelope.code
    if (typeof code !== 'number' || !Number.isSafeInteger(code)) throw new CheckInError('unavailable')
    if (code === 220) throw new CheckInError('login_expired', code)
    if (code === 270) throw new CheckInError('verification_required', code)
    if (path === 'v2' && code === 1511) throw new CheckInError('already_signed', code)
    if (code !== 200 || envelope.success === false) throw new CheckInError('rejected', code)
    return typeof envelope.data === 'string' && path === 'initSignInV2'
      ? JSON.parse(envelope.data) as unknown : envelope.data
  }
  return {
    async status() {
      const data = fields(await call('initSignInV2', params))
      if (typeof data.isSigIn !== 'boolean') throw new CheckInError('unavailable')
      // This spelling and the two-digit activity month are used by the game sign-in page.
      month = typeof data.eventStartTimes === 'string'
        ? /^\d{4}-(0[1-9]|1[0-2])-/.exec(data.eventStartTimes)?.[1] : undefined
      return data.isSigIn
    },
    async submit() {
      if (!month) throw new CheckInError('missing_month')
      await call('v2', { ...params, reqMonth: month })
    }
  }
}
