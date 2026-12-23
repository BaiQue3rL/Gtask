import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ACCOUNT_GAME_IDS, type CredentialProvider } from '../src/shared/contracts'
import { CheckInService, readCheckInSettings, writeCheckInSettings } from '../src/main/check-in/service'
import { CHECK_IN_SWITCH, executeCheckInSwitch } from '../src/main/check-in/command'
import { encodeKuroCommunityCredential } from '../src/main/sync/kuro-community-credential'
import type { CredentialPayload } from '../src/main/credential-vault'

const platforms = ['hk4e', 'hkrpg', 'zzz']
const roles = ['hk4e_cn', 'hkrpg_cn', 'nap_cn'].map((game_biz, i) => ({
  game_biz, game_uid: '90234567' + i, region: 'cn_test' + i
}))
const token = 'test.' + Buffer.from('{"userId":12345678}').toString('base64url') + '.test'
const kuro = encodeKuroCommunityCredential({
  token, did: 'test-device', roleId: '98765', serverId: 'test-server', bat: 'not-for-check-in'
})
const cookie = 'cookie_token_v2=test-session'
const all = { gameIds: [...ACCOUNT_GAME_IDS], allowLocalTools: true }
const mi = (data: unknown, retcode = 0) => Response.json({ retcode, data })
const ku = (data: unknown, code = 200) => Response.json({ code, success: code === 200, data })
let directory: string
let credentials: Partial<Record<CredentialProvider, CredentialPayload>>
const vault = { read: vi.fn((p: CredentialProvider) => credentials[p] ?? null) }

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'gtask-daily-test-'))
  credentials = { miyoushe: { kind: 'cookie', value: cookie }, 'kuro-community': kuro }
  vault.read.mockClear()
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function fixture(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const requests: URL[] = []
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    requests.push(url)
    if (url.hostname === 'event.kurobbs.com') return new Response('192.0.2.1')
    return handler(url, init)
  }
  return { requests, service: new CheckInService(directory, vault, fetcher) }
}

describe('game item check-in', () => {
  it('excludes manual-only games before requesting any account credentials', async () => {
    const { service, requests } = fixture(() => { throw new Error('unexpected network request') })
    expect(writeCheckInSettings(directory, { ...all, gameIds: [...all.gameIds, 'silver-palace'] })).toEqual(all)
    await expect(service.run('check-in', 'manual', 'silver-palace')).rejects.toThrow(/暂不支持签到/)
    expect(vault.read).not.toHaveBeenCalled()
    expect(requests).toEqual([])
  })

  it('denies unattended reads and writes before vault access by default, after damage and after revocation', async () => {
    const { service, requests } = fixture(() => mi({}))
    expect(readCheckInSettings(directory)).toEqual({ ...all, allowLocalTools: false })
    await expect(service.run('status', 'local')).rejects.toThrow('允许本机工具签到')
    await expect(service.run('check-in', 'local')).rejects.toThrow('允许本机工具签到')
    writeFileSync(join(directory, 'check-in.json'), '{"allowLocalTools":true,')
    expect(readCheckInSettings(directory)).toEqual({ gameIds: [], allowLocalTools: false })
    await expect(service.run('check-in', 'local')).rejects.toThrow('允许本机工具签到')
    await expect(service.run('check-in', 'manual')).rejects.toThrow('参与签到')
    expect(() => writeCheckInSettings(directory, { ...all, gameIds: ['unknown'] })).toThrow()
    expect(() => writeCheckInSettings(directory, { ...all, allowLocalTools: 'true' })).toThrow()
    writeCheckInSettings(directory, { gameIds: ['genshin', 'genshin'], allowLocalTools: true })
    expect(readCheckInSettings(directory).gameIds).toEqual(['genshin'])
    expect((await service.run('check-in', 'local', 'zenless')).results[0].status).toBe('disabled')
    writeCheckInSettings(directory, { ...all, allowLocalTools: false })
    await expect(service.run('check-in', 'local')).rejects.toThrow()
    expect(requests).toHaveLength(0)
    expect(vault.read).not.toHaveBeenCalled()
  })

  it('queries without submitting and skips games already signed via the same two providers', async () => {
    writeCheckInSettings(directory, all)
    let already = false
    const { requests, service } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.endsWith('/info')) return mi({ is_sign: already })
      if (url.pathname.endsWith('/initSignInV2')) return ku({ isSigIn: already })
      throw new Error('unexpected operation')
    })
    const status = await service.run('status', 'local')
    expect(status.results.map(r => r.status)).toEqual(Array(4).fill('not_signed'))
    already = true
    const report = await service.run('check-in', 'manual')
    expect(report.results.map(r => r.status)).toEqual(Array(4).fill('already_signed'))
    expect(requests.filter(url => url.pathname.startsWith('/binding/'))).toHaveLength(2)
    expect(requests.some(url => /\/(sign|v2)$/.test(url.pathname))).toBe(false)
  })

  it('checks the exact CN roles, signs once, and confirms each item against a fresh read', async () => {
    const writes: { url: URL; headers: Headers; body: string }[] = []
    const calls: { url: URL; init: RequestInit }[] = []
    const { service, requests } = fixture((url, init) => {
      calls.push({ url, init })
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      const isKuro = url.hostname === 'api.kurobbs.com'
      const didSign = writes.some(w => w.url.pathname.split('/').at(-2) === url.pathname.split('/').at(-2))
      if (url.pathname.endsWith('/info')) return mi({ is_sign: didSign })
      if (url.pathname.endsWith('/initSignInV2')) return ku({ isSigIn: didSign, eventStartTimes: '2026-01-01 00:00:00' })
      writes.push({ url, headers: new Headers(init.headers), body: String(init.body) })
      return isKuro ? ku({}) : mi({ success: 0 })
    })
    const report = await service.run('check-in', 'manual')
    expect(report.results.map(r => r.status)).toEqual(Array(4).fill('signed'))
    expect(requests).toHaveLength(14)
    expect(writes).toHaveLength(4)
    // The Electron cookie jar can replace an explicit Cookie after a response
    // sets cookies. A web Origin would also make Chromium preflight these calls.
    for (const { url, init } of calls) {
      const headers = new Headers(init.headers)
      expect(init.credentials).toBe('omit')
      expect(headers.has('origin')).toBe(false)
      expect(headers.has('referer')).toBe(false)
      if (url.hostname.endsWith('.mihoyo.com')) expect(headers.get('cookie')).toBe(cookie)
      else expect(headers.get('token')).toBe(token)
    }
    for (const [index, key] of platforms.entries()) {
      const { url, headers, body } = writes[index]
      expect(url.hostname).toBe(index === 2 ? 'act-nap-api.mihoyo.com' : 'api-takumi.mihoyo.com')
      expect(url.pathname).toBe('/event/luna/' + key + '/sign')
      expect(headers.get('cookie')).toBe(cookie)
      expect(headers.get('x-rpc-signgame')).toBe(key)
      expect(JSON.parse(body)).toMatchObject({ uid: roles[index].game_uid, region: roles[index].region,
        act_id: ['e202311201442471', 'e202304121516551', 'e202406242138391'][index] })
    }
    const ww = writes[3]
    expect(ww.url.href).toBe('https://api.kurobbs.com/encourage/signIn/v2')
    expect(ww.headers.get('token')).toBe(token)
    expect(ww.headers.has('b-at')).toBe(false)
    expect(Object.fromEntries(new URLSearchParams(ww.body))).toEqual({
      gameId: '3', serverId: 'test-server', roleId: '98765', userId: '12345678', reqMonth: '01'
    })
    expect(JSON.stringify(report)).not.toMatch(/test-session|test-device|98765|12345678|90234567/)
  })

  it('stops only the challenged provider, including a challenge inside a success response', async () => {
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.endsWith('/info')) return mi({ is_sign: false })
      if (url.pathname.endsWith('/sign')) return mi({ success: 1, challenge: 'hidden' })
      return ku({ isSigIn: true })
    })
    const report = await service.run('check-in', 'manual')
    expect(report.results.map(r => r.status)).toEqual([
      'verification_required', 'verification_required', 'verification_required', 'already_signed'
    ])
    expect(requests.filter(url => url.pathname.endsWith('/info'))).toHaveLength(1)
    expect(JSON.stringify(report)).not.toContain('hidden')
  })

  it('never acts on missing, ambiguous, first-bind, or malformed role data', async () => {
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: [roles[0], roles[0], roles[2]] })
      if (url.pathname.endsWith('/info')) return mi({ first_bind: true, is_sign: false })
      return ku({ isSignIn: false })
    })
    expect((await service.run('check-in', 'manual')).results.map(r => r.status)).toEqual([
      'multiple_roles', 'no_role', 'first_bind', 'unavailable'
    ])
    expect(requests.some(url => /\/(sign|v2)$/.test(url.pathname))).toBe(false)
  })

  it('guards malformed flags and handles missing and expired sessions with no login attempts', async () => {
    delete credentials['kuro-community']
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.includes('/hk4e/')) return mi({ is_sign: 0 })
      return mi(null, -100)
    })
    expect((await service.run('check-in', 'manual')).results.map(r => r.status)).toEqual([
      'unavailable', 'login_expired', 'login_expired', 'not_logged_in'
    ])
    expect(requests).toHaveLength(3)
  })

  it('separates a successful role lookup from an expired reward session and stops the affected provider', async () => {
    writeCheckInSettings(directory, all)
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.endsWith('/info')) return mi(null, -100)
      return ku(null, 220)
    })
    const { results } = await service.run('status', 'local')
    expect(results.map(item => item.status)).toEqual(Array(4).fill('login_expired'))
    expect(results.map(item => item.code)).toEqual([-100, -100, -100, 220])
    expect(requests.map(url => url.pathname)).toEqual([
      '/binding/api/getUserGameRolesByCookie', '/event/luna/hk4e/info',
      '/event/ip', '/encourage/signIn/initSignInV2'
    ])
  })

  it('reports transport failure separately from expired login and invalid platform data', async () => {
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.includes('/hk4e/')) throw new Error('net::ERR_FAILED ' + cookie)
      if (url.pathname.includes('/hkrpg/')) return mi({})
      if (url.pathname.endsWith('/info')) return mi({ is_sign: true })
      return ku(null, 220)
    })
    const { results } = await service.run('check-in', 'manual')
    expect(results.map(item => item.status)).toEqual([
      'network_error', 'unavailable', 'already_signed', 'login_expired'
    ])
    expect(JSON.stringify(results)).not.toContain(cookie)
    expect(requests.some(url => /\/(sign|v2)$/.test(url.pathname))).toBe(false)
  })

  it('does not mistake local decryption errors or incomplete credentials for expired logins', async () => {
    vault.read.mockImplementationOnce(() => { throw new Error('protected data unavailable') })
    credentials['kuro-community'] = { kind: 'token', value: 'broken' }
    const { service, requests } = fixture(() => mi({}))
    const report = await service.run('check-in', 'manual')
    expect(report.results.map(item => item.status)).toEqual(Array(4).fill('credential_unavailable'))
    expect(vault.read.mock.calls.filter(([provider]) => provider === 'miyoushe')).toHaveLength(1)
    expect(requests).toHaveLength(0)
  })

  it.each([220, 270, 501])('isolates Kuro response code %i without exposing remote messages', async code => {
    const { service } = fixture(() => Response.json({ code, msg: 'do not forward' }))
    const report = await service.run('check-in', 'manual', 'wuthering-waves')
    expect(report.results[0].status).toBe(code === 220 ? 'login_expired' : code === 270 ? 'verification_required' : 'rejected')
    expect(JSON.stringify(report)).not.toContain('do not forward')
  })

  it('uses the game month only when the platform supplies it and never submits a guessed date', async () => {
    const { service, requests } = fixture(() => ku(JSON.stringify({ isSigIn: false })))
    const report = await service.run('check-in', 'manual', 'wuthering-waves')
    expect(report.results[0].status).toBe('missing_month')
    expect(requests.map(url => url.pathname)).toEqual(['/event/ip', '/encourage/signIn/initSignInV2'])
  })

  it('confirms a lost response with readback and never initiates a second write', async () => {
    let submitted = false
    const { service, requests } = fixture(url => {
      if (url.pathname.endsWith('/initSignInV2')) {
        return ku(JSON.stringify({ isSigIn: submitted, eventStartTimes: '2026-12-01' }))
      }
      submitted = true
      throw new Error('timeout')
    })
    expect((await service.run('check-in', 'manual', 'wuthering-waves')).results[0].status).toBe('signed')
    expect(requests.filter(url => url.pathname.endsWith('/v2'))).toHaveLength(1)
  })

  it.each(['lost', 'refused', 'duplicate', 'unchanged'])('does not replay a submission on %s', async outcome => {
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (url.pathname.endsWith('/info')) return mi({ is_sign: false })
      if (outcome === 'lost') throw new Error('failed https://secret?token=' + cookie)
      if (outcome === 'refused') return mi(null, -200)
      if (outcome === 'duplicate') return mi(null, -5003)
      return mi({ success: 0 })
    })
    const report = await service.run('check-in', 'manual', 'star-rail')
    expect(requests.filter(url => url.pathname.endsWith('/sign'))).toHaveLength(1)
    expect(JSON.stringify(report)).not.toContain('secret')
    expect(report.results[0].status).toBe(
      outcome === 'duplicate' ? 'already_signed' : outcome === 'refused' ? 'rejected' : 'unconfirmed'
    )
  })

  it.each(['logout', 'disable', 'revoke'])('rejects competing calls and checks permissions again on %s', async change => {
    writeCheckInSettings(directory, all)
    const { service, requests } = fixture(url => {
      if (url.pathname.startsWith('/binding/')) return mi({ list: roles })
      if (change === 'logout') delete credentials.miyoushe
      else writeCheckInSettings(directory, { gameIds: change === 'disable' ? [] : all.gameIds, allowLocalTools: change !== 'revoke' })
      return mi({ is_sign: false })
    })
    const running = service.run('check-in', 'local', 'genshin')
    const another = new CheckInService(directory, vault, fetch)
    await expect(another.run('check-in', 'manual', 'genshin')).rejects.toThrow('另一项签到请求')
    expect((await running).results[0].status).toBe(change === 'logout' ? 'account_changed' : 'disabled')
    expect(requests).toHaveLength(2)
  })

  it('rejects unexpected command arguments and does not expose internal errors', async () => {
    const run = vi.fn(async () => { throw new Error(cookie) })
    for (const invalid of ['login', 'status,fake', 'check-in,genshin,extra', 'check-in,']) {
      expect(await executeCheckInSwitch(CHECK_IN_SWITCH + invalid, run)).toContain('无法执行')
    }
    expect(run).not.toHaveBeenCalled()
    const reply = await executeCheckInSwitch(CHECK_IN_SWITCH + 'status,genshin', run)
    expect(run).toHaveBeenCalledWith('status', 'genshin')
    expect(reply).not.toContain(cookie)
  })
})
