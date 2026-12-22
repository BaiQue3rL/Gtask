import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { validateCatalogPublication } from './catalog-validation'
import { compileCatalogDelta, legacyCatalog } from './catalog-compiler'
import { writeFileAtomically } from './atomic-file'

const current = resolve('updates/v4/catalog.json')
const legacy = resolve('updates/catalog.json')
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path: string, data: unknown) => writeFileAtomically(path, JSON.stringify(data, null, 2) + '\n')

try {
  const args = process.argv.slice(2)
  const usage = '用法：pnpm catalog:check [--input 文件] [--inventory]，或 --base 当前清单 --delta 核验差异 --output 生成清单'
  if (args.includes('--delta')) {
    if (args.length !== 6 || new Set(args.filter((_, index) => index % 2 === 0)).size !== 3 ||
      !['--base', '--delta', '--output'].every((key) => args.indexOf(key) >= 0 && args.indexOf(key) % 2 === 0)) throw new Error(usage)
    const pathOf = (key: string) => resolve(args[args.indexOf(key) + 1])
    const base = pathOf('--base')
    const result = compileCatalogDelta(read(base === legacy ? current : base), read(pathOf('--delta')))
    const output = pathOf('--output')
    if (output === current || output === legacy) {
      const compatibility = legacyCatalog(result.feed)
      validateCatalogPublication(compatibility)
      write(current, result.feed)
      write(legacy, compatibility)
    } else write(output, result.feed)
    process.stdout.write(`${JSON.stringify({ ok: true, output, changed: result.changed, ...result.validation }, null, 2)}\n`)
  } else {
    const inventory = args.includes('--inventory')
    const options = args.filter((value) => value !== '--inventory')
    if (options.length !== 0 && (options.length !== 2 || options[0] !== '--input')) throw new Error(usage)
    const input = options.length ? resolve(options[1]) : current
    const feed = read(input)
    const result = validateCatalogPublication(feed, { inventory })
    if (input === current) {
      const compatibility = read(legacy)
      validateCatalogPublication(compatibility)
      if (JSON.stringify(legacyCatalog(feed)) !== JSON.stringify(compatibility)) {
        throw new Error('兼容清单与主清单不一致，请使用 --delta 重新编译')
      }
    }
    process.stdout.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`)
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : '清单检查失败' })}\n`)
  process.exitCode = 1
}
