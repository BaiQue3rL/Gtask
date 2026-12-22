// Run after pnpm build. Supply --playwright-module when Playwright is bundled elsewhere.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const moduleIndex = process.argv.indexOf('--playwright-module')
const { _electron } = require(moduleIndex < 0 ? 'playwright' : process.argv[moduleIndex + 1])
const executableIndex = process.argv.indexOf('--executable')
const executablePath = resolve(executableIndex < 0 ? 'node_modules/electron/dist/electron.exe' : process.argv[executableIndex + 1])
const entryIndex = process.argv.indexOf('--app')
const entry = resolve(entryIndex < 0 ? '.' : process.argv[entryIndex + 1])
const root = mkdtempSync(join(tmpdir(), 'gtask-ui-audit-'))
const userData = join(root, 'user-data')
const documents = join(root, 'documents')
mkdirSync(userData, { recursive: true })
mkdirSync(documents, { recursive: true })
writeFileSync(join(userData, 'software-update.json'), JSON.stringify({
  autoCheckEnabled: false, updateSource: 'gitee'
}))
const env = { ...process.env, USERPROFILE: root, HOME: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
  GTASK_AUDIT_DOCUMENTS: documents, GTASK_AUDIT_USER_DATA: userData, GTASK_DEVELOPMENT_DOCUMENTS_PATH: documents,
  GTASK_CATALOG_FEED_URL: 'https://127.0.0.1:9/catalog.json',
  GTASK_CATALOG_MIRROR_FEED_URL: 'https://127.0.0.1:9/catalog.json',
  GTASK_UPDATE_FEED_URL: 'https://127.0.0.1:9/latest.json',
  GTASK_UPDATE_MIRROR_FEED_URL: 'https://127.0.0.1:9/latest.json' }
delete env.ELECTRON_RUN_AS_NODE
let app
const pageErrors = []
const checks = []
const launches = []
async function launch() {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const timings = {}
  launches.push(timings)
  app = await _electron.launch({ executablePath,
    args: [entry, `--user-data-dir=${userData}`, `--gtask-development-documents-path=${documents}`,
      ...(process.env.GTASK_AUDIT_SCALE ? [`--force-device-scale-factor=${process.env.GTASK_AUDIT_SCALE}`] : [])], env })
  const paths = await app.evaluate(({ app, session }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] },
      (_details, callback) => callback({ cancel: true }))
    return { userData: app.getPath('userData'), documents: app.getPath('documents') }
  })
  assert.equal(paths.userData, userData)
  assert.equal(paths.documents, documents)
  const page = await app.firstWindow()
  timings.windowMs = elapsed()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await Promise.all([
    page.waitForFunction(() => Boolean(window.gtask)).then(async () => {
      timings.bridgeMs = elapsed()
      timings.games = await page.evaluate(async () => (await window.gtask.listGames()).length)
      timings.listMs = elapsed()
    }),
    page.locator('.game-button').nth(4).waitFor().then(() => { timings.renderMs = elapsed() })
  ])
  return page
}

async function inspectField(field, name, value) {
  if (!process.argv.includes('--visual')) return
  const capture = (phase) => field.locator('..').screenshot({
    path: join(root, `${name}-${phase}.png`), animations: 'disabled', caret: 'initial'
  })
  await field.blur()
  await capture('empty')
  await field.focus()
  await capture('focus')
  await field.fill(value)
  await capture('typed')
  await field.clear()
  await capture('cleared')
  await field.press('Tab')
  await capture('blurred')
}

// Exercise the installed Chromium transport. Plain fetch mocks miss preflights
// and replacement of the explicit login by cookies from the role response.
async function checkRewardTransport(page) {
  const cookie = 'cookie_token_v2=isolated-test'
  const calls = []
  const roles = ['hk4e_cn', 'hkrpg_cn', 'nap_cn'].map((game_biz, index) =>
    ({ game_biz, game_uid: String(1000 + index), region: 'cn_test' }))
  const signed = new Set(['hkrpg', 'zzz'])
  let expired = false
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    const game = path.split('/').at(-2)
    calls.push([request.method, path, request.headers.cookie === cookie])
    response.setHeader('Set-Cookie', 'server_session=fixture; Path=/')
    response.setHeader('Content-Type', 'application/json')
    if (path.startsWith('/binding/')) response.end(JSON.stringify({ retcode: 0, data: { list: roles } }))
    else if (expired) response.end(JSON.stringify({ retcode: -100 }))
    else if (path.endsWith('/sign') && request.method === 'POST') {
      signed.add(game)
      response.end(JSON.stringify({ retcode: 0, data: { success: 0 } }))
    } else response.end(JSON.stringify({ retcode: 0, data: { is_sign: signed.has(game) } }))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const file = join(userData, 'credentials', 'miyoushe.bin')
  try {
    const encrypted = await app.evaluate(({ session, safeStorage }, { base, cookie }) => {
      const partition = session.fromPartition('game-check-in', { cache: false })
      partition.webRequest.onBeforeRequest((details, next) => next({ cancel: !details.url.startsWith(base) }))
      const fetch = partition.fetch.bind(partition)
      Object.defineProperty(partition, 'fetch', { value: (input, init) =>
        fetch(base + new URL(input).pathname.slice(1), init) })
      return safeStorage.encryptString(JSON.stringify({ kind: 'cookie', value: cookie })).toString('base64')
    }, { base: `http://127.0.0.1:${server.address().port}/`, cookie })
    mkdirSync(join(userData, 'credentials'), { recursive: true })
    writeFileSync(file, Buffer.from(encrypted, 'base64'), { flag: 'wx' })
    try {
      const report = await page.evaluate(() => window.gtask.checkIn())
      assert.deepEqual(report.results.map(item => item.status), ['signed', 'already_signed', 'already_signed', 'not_logged_in'])
      assert.deepEqual(calls.map(([method]) => method), ['GET', 'GET', 'POST', 'GET', 'GET', 'GET'])
      assert.equal(calls[2][1], '/event/luna/hk4e/sign')
      assert.ok(calls.every(([, , correctCookie]) => correctCookie))
      expired = true
      await page.getByRole('button', { name: '一键签到', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '游戏签到' })
      await dialog.getByText('请前往账号设置，每个平台登录一次即可').waitFor()
      assert.equal(await dialog.getByText('登录已失效，请重新登录', { exact: true }).count(), 3)
      assert.equal(calls.length, 8)
      await page.screenshot({ path: join(root, 'check-in-expired.png') })
      await dialog.getByRole('button', { name: '完成' }).click()
      checks.push('Chromium loopback: role cookies, query, submit, confirm, shared login failure')
    } finally {
      unlinkSync(file)
    }
  } finally {
    server.close()
  }
}

async function checkGameRewards(page, resize) {
  const button = name => page.getByRole('button', { name, exact: true })
  const permission = page.getByRole('checkbox', { name: '允许本机工具签到' })
  const zenless = page.getByRole('checkbox', { name: '参与签到 绝区零' })
  const result = page.getByRole('dialog', { name: '游戏签到' })
  await button('一键签到').click()
  await result.getByText('请先登录', { exact: true }).first().waitFor()
  assert.equal(await result.locator('.check-in-row').count(), 4)
  await button('账号设置').click()
  await page.getByRole('heading', { name: '登录信息' }).waitFor()
  await button('游戏与同步').click()
  assert.equal(await permission.isChecked(), false)
  await page.locator('.game-preference-row').filter({ hasText: '白银之城' }).getByText('手动记录').waitFor()
  assert.equal(await page.getByRole('checkbox', { name: /参与签到 白银之城|自动同步 白银之城/ }).count(), 0)
  for (const width of [530, 620, 721, 736]) {
    await resize(width, 860)
    assert.equal(await page.locator('.game-preference-table').evaluate(el => el.scrollWidth - el.clientWidth), 0)
    if (width === 530) await page.screenshot({ path: join(root, 'check-in-settings-narrow.png') })
  }
  await permission.locator('..').click()
  await page.waitForFunction(async () => (await window.gtask.getCheckInSettings()).allowLocalTools)
  await zenless.locator('..').click()
  await page.waitForFunction(async () => !(await window.gtask.getCheckInSettings()).gameIds.includes('zenless'))
  await button('关闭设置').click()
  await button('一键签到').click()
  await result.locator('.check-in-row').first().waitFor()
  assert.equal(await result.locator('.check-in-row').count(), 3)
  await page.keyboard.press('Escape')
  await result.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement.title), '一键签到')
  await page.getByTitle('设置', { exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[aria-label="允许本机工具签到"]').checked)
  assert.equal(await zenless.isChecked(), false)
  await permission.locator('..').click()
  await page.waitForFunction(async () => !(await window.gtask.getCheckInSettings()).allowLocalTools)
  await zenless.locator('..').click()
  await page.waitForFunction(async () => (await window.gtask.getCheckInSettings()).gameIds.length === 4)
  await button('关闭设置').click()
  await checkRewardTransport(page)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('check-in:run')
    ipcMain.handle('check-in:run', () => new Promise(resolve => {
      globalThis.finishTestCheckIn = () => resolve({
        mode: 'check-in', checkedAt: new Date().toISOString(), results: [
          { gameId: 'genshin', status: 'signed' }, { gameId: 'star-rail', status: 'already_signed' },
          { gameId: 'zenless', status: 'verification_required' }, { gameId: 'wuthering-waves', status: 'unconfirmed' }
        ]
      })
    }))
  })
  await button('一键签到').click()
  await button('后台继续').click()
  await app.evaluate(() => globalThis.finishTestCheckIn())
  await button('查看签到结果').click()
  await result.getByText('今日已签到 2 / 4 款游戏').waitFor()
  assert.equal(await result.locator('.success').count(), 2)
  await page.screenshot({ path: join(root, 'check-in-results.png') })
  await resize(530, 780)
  await page.screenshot({ path: join(root, 'check-in-results-narrow.png') })
  await button('完成').click()
  checks.push('game rewards, disabled local access, selection, focus, background and mixed results')
}

async function checkLoginRecovery(page) {
  // Replace only this isolated process's provider calls. No SMS, account or
  // network service is used, even when exercising a successful login.
  await app.evaluate(({ ipcMain }) => {
    const mock = (channel, handler) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, handler)
    }
    const calls = []
    let stored = false, qr = 0
    mock('credentials:list-status', () => [{ provider: 'kuro-community', stored, updatedAt: new Date().toISOString() }])
    mock('kuro-login:send-sms', () => ({ sessionId: 'test', message: '验证码已发送，请查看短信' }))
    mock('kuro-login:complete', (_, sessionId, code) => {
      if (code !== '123456') throw new Error('短信验证码错误，请重新输入')
      return { sessionId, roles: [{ roleName: '漂泊者', serverName: '测试服', serverId: 'test', roleId: '123' }] }
    })
    mock('kuro-login:cancel', () => true)
    mock('kuro-login:store', () => { stored = true })
    mock('sync:run-personal', (_, gameId, target) => {
      calls.push([gameId, target])
      return { status: 'success', sources: [] }
    })
    mock('miyoushe-login:start', () => ({ sessionId: String(++qr), status: 'waiting_scan', message: '请使用米游社 App 扫描二维码' }))
    mock('miyoushe-login:poll', () => { throw new Error('米游社登录请求超时，请稍后重试') })
    mock('miyoushe-login:cancel', () => true)
    globalThis.auditLogin = { calls, get qr() { return qr } }
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const login = page.getByRole('dialog', { name: '登录库街区' })
  const sync = page.locator('[data-panel-section="cycles"] .section-sync-button')
  await page.getByTitle('鸣潮', { exact: true }).click()
  await sync.click()
  await button('登录').click()
  await login.waitFor()
  await page.keyboard.press('Escape')
  await login.waitFor({ state: 'hidden' })
  await page.getByTitle('设置', { exact: true }).click()
  await button('账号与数据').click()
  await button('手机登录').click()
  await inspectField(login.getByLabel('手机号'), 'phone', '13800138000')
  await login.getByLabel('手机号').fill('13800138000')
  await button('获取短信验证码').click()
  const code = login.getByLabel('短信验证码')
  await inspectField(code, 'code', '123456')
  await code.fill('000000')
  await button('登录').click()
  await login.getByText('短信验证码错误，请重新输入', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'sms-retry.png'), animations: 'disabled' })
  await button('返回手机号').click()
  assert.equal(await login.getByLabel('手机号').inputValue(), '13800138000')
  await button('获取短信验证码').click()
  assert.equal(await code.inputValue(), '')
  await code.fill('123456')
  await code.press('Enter')
  await button('确认角色').waitFor()
  await page.screenshot({ path: join(root, 'role.png'), animations: 'disabled' })
  await button('确认角色').click()
  await login.waitFor({ state: 'hidden' })
  assert.deepEqual(await app.evaluate(() => globalThis.auditLogin.calls), [])
  await button('清除凭据').click()
  const confirmation = page.getByRole('alertdialog', { name: '清除登录信息' })
  await confirmation.waitFor()
  await page.screenshot({ path: join(root, 'clear-confirm.png'), animations: 'disabled' })
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await button('关闭设置').click()
  await sync.click()
  await page.waitForFunction(() => !document.querySelector('[data-panel-section="cycles"] .section-sync-button:disabled'))
  assert.deepEqual(await app.evaluate(() => globalThis.auditLogin.calls), [['wuthering-waves', 'cycles']])
  await page.getByTitle('原神', { exact: true }).click()
  await sync.click()
  await button('登录').click()
  await button('重新获取二维码').waitFor()
  await page.screenshot({ path: join(root, 'qr-retry.png'), animations: 'disabled' })
  await button('重新获取二维码').click()
  await page.getByText('请使用米游社 App 扫描二维码', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.auditLogin.qr), 2)
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  checks.push('cancelled sync stays cancelled after settings login, SMS correction and QR retry')
}

try {
  let page = await launch()
  const games = await page.evaluate(() => window.gtask.listGames())
  assert.ok(games.some(game => game.id === 'silver-palace'))
  for (const game of games) {
    await page.locator('.game-button').filter({ hasText: game.name }).click()
    const { titles, weeklyCount } = await page.evaluate(async (gameId) => {
      const items = await window.gtask.listChecklistItems(gameId)
      return { titles: items.map(item => item.title), weeklyCount: items.filter(item => item.weeklyRewards).length }
    }, game.id)
    await page.waitForFunction((allowed) => {
      const titles = [...document.querySelectorAll('.checklist-row .item-title')].map((item) => item.textContent)
      return titles.length > 0 && titles.every((title) => allowed.includes(title))
    }, titles)
    if (game.id === 'silver-palace') {
      assert.equal(await page.locator('.section-sync-button').count(), 0)
      await page.getByText('每周', { exact: true }).first().waitFor()
      await page.screenshot({ path: join(root, 'silver-palace.png') })
    } else await page.locator('.page-version-remaining').waitFor({ state: 'visible' })
    const weekly = page.getByTitle(/本周有参与记录即算完成/)
    assert.deepEqual(await weekly.allInnerTexts(), Array(weeklyCount).fill('每周'))
    if (game.id === 'wuthering-waves') await page.screenshot({ path: join(root, 'waves.png') })
  }
  checks.push('five-game navigation, catalog rendering and visible version countdown at narrow width')
  await page.getByTitle('崩坏：星穹铁道', { exact: true }).click()
  await page.getByRole('heading', { name: '崩坏：星穹铁道' }).waitFor()
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  for (const width of [530, 615, 620, 621, 626, 688, 689, 720, 736, 900]) {
    await resize(width, 780)
    const layout = await page.evaluate(() => {
      const h = document.querySelector('h1'), workspace = document.querySelector('.workspace')
      return { lines: Math.round(h.offsetHeight / parseFloat(getComputedStyle(h).lineHeight)),
        overflow: workspace.scrollWidth - workspace.clientWidth, width: innerWidth }
    })
    assert.equal(layout.lines, 1, JSON.stringify(layout))
    assert.equal(layout.overflow, 0, JSON.stringify(layout))
    if ([530, 626, 689, 736].includes(width)) await page.screenshot({ path: join(root, `layout-${width}.png`) })
  }
  await resize(736, 920)
  checks.push('responsive layout with Chinese title on both sides of sidebar breakpoint')
  async function checkModalFocus(name) {
    const modal = page.getByRole('dialog', { name })
    await modal.waitFor()
    const centered = await modal.locator('.modal-header .close-button').evaluate(button => {
      const center = element => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return [x + width / 2, y + height / 2]
      }
      const [x, y] = center(button)
      const [iconX, iconY] = center(button.querySelector('svg path'))
      const title = button.closest('.modal-header').firstElementChild
      return Math.abs(iconX - x) < 0.5 && Math.abs(iconY - y) < 0.5 &&
        Math.abs(center(title)[1] - y) < 0.5
    })
    assert.ok(centered, `${name}: misaligned close icon or heading`)
    for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      assert.ok(await modal.evaluate(node => node.contains(document.activeElement)), `${name}: ${key} escaped`)
    }
  }
  await page.getByTitle('设置', { exact: true }).click()
  await checkModalFocus('设置')
  await page.getByRole('button', { name: '关闭设置', exact: true }).hover()
  await page.screenshot({ path: join(root, 'settings.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement.title), '设置')
  await page.keyboard.press('Control+n')
  const longTitle = '在下次版本更新前，把地图中还没有探索的区域、剩余的隐藏解谜与支线任务一起整理好。'.repeat(2)
  await inspectField(page.getByLabel('事项名称'), 'title', longTitle)
  await page.getByLabel('事项名称').fill(longTitle)
  await checkModalFocus('事项编辑器')
  await page.screenshot({ path: join(root, 'editor.png') })
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  checks.push('modal focus, keyboard navigation and long title editor')
  await page.locator('.section-sync-button').first().click()
  await checkModalFocus('需要登录')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  assert.ok(await page.locator('.section-sync-button').first().isEnabled())
  const firstTimed = page.locator('.checklist-row:has(.item-timing)').first()
  const taskTitle = await firstTimed.locator('.item-title').innerText()
  await firstTimed.locator('.check-button').click()
  const done = page.locator('.checklist-row.completed').filter({ hasText: taskTitle })
  await done.waitFor()
  assert.equal(await done.locator('.item-timing').evaluate(node => getComputedStyle(node).color), 'rgb(143, 163, 188)')
  await done.locator('.check-button').click()
  await done.waitFor({ state: 'hidden' })
  checks.push('login cancellation frees the request and completed deadlines lose urgency')
  await page.locator('.game-button').first().click()
  await page.getByRole('button', { name: /新增自定义/ }).click()
  const title = '审计自定义事项'
  await page.getByLabel('事项名称').fill(title)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const row = page.locator('.checklist-row').filter({ hasText: title })
  await row.waitFor()
  await row.getByRole('button', { name: '标为完成', exact: true }).click()
  await row.getByRole('button', { name: '标为未完成', exact: true }).waitFor()
  await page.getByRole('checkbox', { name: '只看未完成' }).locator('..').click()
  await row.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: /新增自定义/ }).waitFor()
  assert.equal(await page.getByRole('button', { name: '删除已完成' }).count(), 0)
  await page.getByRole('checkbox', { name: '只看未完成' }).locator('..').click()
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click()
  await row.waitFor({ state: 'hidden' })
  await page.getByTitle('回收站', { exact: true }).click()
  await page.locator('.recycle-row').filter({ hasText: title }).getByRole('button', { name: '恢复', exact: true }).click()
  await page.getByRole('button', { name: '关闭回收站' }).click()
  await row.getByRole('button', { name: '标为未完成', exact: true }).waitFor()
  checks.push('create, completion, filter, archive, recycle restore')
  const mapPanel = page.locator('[data-panel-section="exploration"]')
  const beforeExpand = await mapPanel.locator('.checklist-row').count()
  await mapPanel.getByRole('button', { name: '展开子区域', exact: true }).first().click()
  assert.ok(await mapPanel.locator('.checklist-row').count() > beforeExpand)
  await page.screenshot({ path: join(root, 'map.png'), animations: 'disabled' })
  await mapPanel.getByRole('button', { name: '收起子区域', exact: true }).first().click()
  await page.waitForFunction((count) => document.querySelectorAll('[data-panel-section="exploration"] .checklist-row').length === count, beforeExpand)
  checks.push('map hierarchy collapse and expand')
  await page.getByTitle('设置', { exact: true }).click()
  await page.getByRole('checkbox', { name: '提前显示未开始的活动与周期挑战', exact: true }).locator('..').click()
  assert.equal(await page.getByRole('checkbox', { name: '提前显示未开始的活动与周期挑战', exact: true }).isChecked(), true)
  assert.equal(await page.evaluate(() => localStorage.getItem('gtask.show-upcoming-baseline-items.v1')), 'true')
  for (const name of ['外观', '账号与数据', '软件更新', '游戏与同步']) {
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name, exact: true }).click()
    await page.locator('.settings-page').waitFor()
  }
  await page.getByRole('button', { name: '账号与数据', exact: true }).click()
  const before = await page.evaluate(async () => (await window.gtask.listBackups()).length)
  await page.getByRole('button', { name: '立即备份', exact: true }).click()
  await page.waitForFunction(async (count) => (await window.gtask.listBackups()).length > count, before)
  await page.getByRole('button', { name: '立即备份', exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'backups.png') })
  await page.getByRole('button', { name: '关闭设置' }).click()
  checks.push('settings tabs, visibility preference, real backup creation')
  await page.screenshot({ path: join(root, 'main.png'), fullPage: true })
  await app.close()
  app = undefined
  page = await launch()
  await page.locator('.game-button').first().click()
  await page.locator('.checklist-row').filter({ hasText: title }).getByRole('button', { name: '标为未完成', exact: true }).waitFor()
  await page.getByTitle('设置', { exact: true }).click()
  assert.equal(await page.getByRole('checkbox', { name: '提前显示未开始的活动与周期挑战', exact: true }).isChecked(), true)
  checks.push('restart retains completion and preferences')
  await page.getByRole('button', { name: '关闭设置' }).click()
  // Publish a synthetic public exception only into this script's own database.
  const chunk = readdirSync(resolve('out/main/chunks')).find((file) => file.startsWith('database-') && file.endsWith('.js'))
  assert.ok(chunk)
  const { AppDatabase } = require(resolve('out/main/chunks', chunk))
  const testDatabasePath = join(documents, 'Gtask/data/gtask.sqlite')
  assert.ok(testDatabasePath.startsWith(root))
  const database = new AppDatabase(testDatabasePath, { seedBundledBaselines: false })
  try {
    const now = new Date().toISOString()
    const sourceUrl = 'https://example.com/ui-audit-only'
    database.applyRemoteCatalogFeed({ schemaVersion: 2, revision: 'ui-audit.deadline', publishedAt: now,
      games: [{ gameId: 'genshin', archives: [], upserts: [{ category: 'limited_event', remoteKey: 'event:ui-audit-deadline',
        title: '审计限时例外', activityTags: ['combat'], sourceUrl,
        deadlineReview: { eligibility: 'confirmed_limited', openState: 'confirmed_open', limitedSourceUrl: sourceUrl,
          openSourceUrl: sourceUrl, checkedSources: [sourceUrl], checkedAt: now,
          reviewAt: new Date(Date.now() + 86400000).toISOString(), missingReason: '隔离测试的缺时间样本' } }] }] })
    for (const game of games) {
      database.mergeSyncedItems(game.id, 'public_schedule',
        ['limited_event', 'endgame', 'exploration'].flatMap((category) => (category === 'exploration' ? [false] : [false, true]).map((future) => ({
          remoteKey: `ui-audit:${category}:${future}`,
          category,
          title: `显示测试-${game.id}-${category}-${future ? '未来' : '已开启'}`,
          startsAt: new Date(Date.now() + (future ? 86400000 : -86400000)).toISOString(),
          endsAt: new Date(Date.now() + 7 * 86400000).toISOString(),
          scheduleKind: 'fixed_window',
          ...(category === 'endgame' ? { modeKey: `ui-audit-${future}`, periodKey: `ui-audit-${future}` } : {}),
          ...(category === 'limited_event' ? { activityTags: ['combat'], availability: {
            fullyOpenAt: new Date(Date.now() + 3 * 86400000).toISOString(), participation: 'daily'
          } } : {}),
          ...(category === 'exploration' ? { mapNodeKind: 'region' } : {})
        }))))
      database.createChecklistItem({ gameId: game.id, category: 'custom', title: `显示测试-${game.id}-自定义`,
        startsAt: new Date(Date.now() + 86400000).toISOString() })
    }
  } finally { database.close() }
  await page.reload()
  await page.locator('.checklist-row').filter({ hasText: '审计限时例外' }).getByText('截止时间待确认', { exact: true }).waitFor()
  const staged = page.locator('.checklist-row').filter({ hasText: '显示测试-genshin-limited_event-已开启' })
  await staged.getByText('需每日参与').waitFor()
  await staged.getByText(/天.*后关卡全开/).waitFor()
  assert.match(await staged.locator('.deadline').innerText(), /剩余/)
  checks.push('independent final-stage time, daily participation and expiry')
  checks.push('published v2 missing deadline renders without a fabricated countdown')
  await page.screenshot({ path: join(root, 'deadline-exception.png'), fullPage: true })
  const fixtureState = () => page.evaluate(async () => {
    const games = await window.gtask.listGames()
    return Promise.all(games.map(async (game) => (await window.gtask.listChecklistItems(game.id))
      .filter((item) => item.title.startsWith('显示测试-'))))
  })
  const beforeVisibility = await fixtureState()
  async function assertVisibility(enabled) {
    for (const game of games) {
      await page.locator('.game-button').filter({ hasText: game.name }).click()
      await page.waitForFunction(({ enabled, gameId }) => {
        const titles = [...document.querySelectorAll('.checklist-row .item-title')].map((item) => item.textContent)
        return ['limited_event', 'endgame'].every((category) =>
          titles.includes(`显示测试-${gameId}-${category}-未来`) === enabled &&
          titles.includes(`显示测试-${gameId}-${category}-已开启`)) &&
          titles.includes(`显示测试-${gameId}-exploration-已开启`) && titles.includes(`显示测试-${gameId}-自定义`)
      }, { enabled, gameId: game.id })
    }
  }
  for (const enabled of [false, true, false]) {
    await page.getByTitle('设置', { exact: true }).click()
    await page.getByRole('button', { name: '游戏与同步', exact: true }).click()
    const preference = page.getByRole('checkbox', { name: '提前显示未开始的活动与周期挑战', exact: true })
    await preference.locator('..').click()
    assert.equal(await preference.isChecked(), enabled)
    await page.getByRole('button', { name: '关闭设置' }).click()
    await assertVisibility(enabled)
  }
  assert.deepEqual(await fixtureState(), beforeVisibility)
  checks.push('All games support future events/cycles follow off-on-off; open events/cycles/maps and custom rows stay; stored data unchanged')
  await app.close()
  app = undefined
  page = await launch()
  assert.equal(await page.evaluate(() => localStorage.getItem('gtask.show-upcoming-baseline-items.v1')), 'false')
  await assertVisibility(false)
  checks.push('restart retains disabled upcoming preference and hides future cycles in all games')
  await page.getByTitle('原神', { exact: true }).click()
  const custom = '显示测试-genshin-自定义'
  const readCustom = () => page.evaluate(async () => (await window.gtask.listChecklistItems('genshin'))
    .find(item => item.title.startsWith('显示测试-genshin-自定义')))
  const original = await readCustom()
  await page.locator('.checklist-row').filter({ hasText: custom }).getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByLabel('事项名称').fill(custom + '改名')
  await page.keyboard.press('Enter')
  await page.getByText(custom + '改名', { exact: true }).waitFor()
  assert.equal((await readCustom()).startsAt, original.startsAt)
  checks.push('editing a custom title preserves the original schedule')
  await resize(530, 780)
  await checkGameRewards(page, resize)
  await checkLoginRecovery(page)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('games:list-version-summaries')
    let start
    ipcMain.handle('games:list-version-summaries', () => {
      start ??= Date.now() + 1500
      return [Date.now() < start
        ? { gameId: 'genshin', endsAt: null, nextStartsAt: new Date(start).toISOString() }
        : { gameId: 'genshin', endsAt: new Date(start + 86400000).toISOString() }]
    })
  })
  await page.reload()
  await page.getByRole('heading', { name: '原神', exact: true }).waitFor()
  const countdown = page.locator('.page-version-remaining')
  await countdown.waitFor({ state: 'hidden' })
  await countdown.waitFor({ state: 'visible' })
  checks.push('version countdown resumes automatically when maintenance ends')
  assert.deepEqual(pageErrors, [])
  const result = { ok: true, root, checks, pageErrors, launches }
  writeFileSync(join(root, 'result.json'), JSON.stringify(result, null, 2))
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
} catch (error) {
  try { await (await app?.firstWindow())?.screenshot({ path: join(root, 'failure.png'), fullPage: true }) } catch {}
  process.stderr.write(`${JSON.stringify({ ok: false, root, checks, pageErrors, launches, error: String(error) }, null, 2)}\n`)
  process.exitCode = 1
} finally { await app?.close() }
