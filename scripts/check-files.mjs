// Repository hygiene: no UTF-8 BOMs, valid JSON, a complete manifest and a loadable
// client entry. A BOM in package.json makes the DSH loader fail with "Unexpected token".
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SKIP = new Set(['node_modules', '.git'])
const TEXT = /\.(json|js|mjs|yml|yaml|md|svg|txt)$/i
const REQUIRED = [
  'index.js',
  'client.js',
  'icon.svg',
  'cordis.patch.yml',
  'README.md',
  'LICENSE',
  'lib/graph.js',
  'lib/routes.js',
  'lib/settings.js',
  'scripts/check-files.mjs',
  'scripts/test-host.mjs',
  'scripts/test-client.mjs',
  'scripts/verify.mjs',
  'docs/rea/obsidian-graph.md',
]

export async function main({ quiet = false } = {}) {
  const ROOT = process.argv[2] && !process.argv[2].endsWith('.mjs') && !process.argv[2].endsWith('.js')
    ? process.argv[2]
    : fileURLToPath(new URL('..', import.meta.url))
  let failures = 0
  let passes = 0
  const check = (label, condition, detail = '') => {
    if (condition) passes += 1
    else failures += 1
    if (!quiet) console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
  }

  const files = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (TEXT.test(entry.name)) files.push(path)
    }
  }
  walk(ROOT)

  const withBom = files.filter((path) => {
    const buffer = readFileSync(path)
    return buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
  })
  check('no UTF-8 BOM in text files', withBom.length === 0, withBom.map((path) => relative(ROOT, path)).join(', '))

  const jsonFiles = files.filter((path) => path.endsWith('.json'))
  const badJson = []
  for (const path of jsonFiles) {
    try {
      JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    } catch (error) {
      badJson.push(`${relative(ROOT, path)}: ${error.message}`)
    }
  }
  check('every JSON file parses', badJson.length === 0, badJson.join('; '))

  const missing = REQUIRED.filter((path) => !existsSync(join(ROOT, path)))
  check('every required repository file exists', missing.length === 0, missing.join(', '))

  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
  check('manifest name is dsh-graph-view', manifest.name === 'dsh-graph-view', String(manifest.name))
  check('manifest version is semver', /^\d+\.\d+\.\d+$/.test(manifest.version), String(manifest.version))
  check('manifest is an ES module', manifest.type === 'module', String(manifest.type))
  check('manifest declares the bundle patch', manifest?.dsh?.bundle?.patch === './cordis.patch.yml', String(manifest?.dsh?.bundle?.patch))
  check('manifest declares the web client half', manifest?.dsh?.client?.platform === 'web' && manifest?.dsh?.client?.immediately === true)
  const inject = manifest?.dsh?.client?.inject
  check('client injects the sidebar and locale packages',
    Array.isArray(inject) && inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right') && inject.includes('@deepseek-ai/dsh-client-locale'),
    JSON.stringify(inject))
  check('manifest requires Node 20+', typeof manifest?.engines?.node === 'string' && manifest.engines.node.includes('20'), String(manifest?.engines?.node))
  check('manifest license is MIT', manifest.license === 'MIT', String(manifest.license))

  const exports = manifest.exports ?? {}
  check('exports expose the host, client, icon and manifest',
    exports['.'] === './index.js' && exports['./client'] === './client.js' && exports['./icon'] === './icon.svg' && exports['./package.json'] === './package.json',
    JSON.stringify(exports))
  const filesList = Array.isArray(manifest.files) ? manifest.files : []
  const requiredInFiles = ['index.js', 'client.js', 'icon.svg', 'cordis.patch.yml', 'README.md', 'LICENSE', 'lib/graph.js', 'lib/routes.js', 'lib/settings.js']
  check('files list ships every runtime entry', requiredInFiles.every((path) => filesList.includes(path)), filesList.join(','))
  check('files list excludes tests and docs', !filesList.some((path) => path.startsWith('scripts/') || path.startsWith('docs/')), filesList.join(','))

  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  check('patch inserts the plugin row', patch.includes('- insert:') && patch.includes('id: dsh-graph-view') && patch.includes("name: 'dsh-graph-view'"))

  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  check('client registers a module loader entry', client.includes('__ModuleLoader__') && client.includes("id: 'dsh-graph-view'"))
  const requires = [...client.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((match) => match[2])
  check('client only requires react', requires.length > 0 && requires.every((name) => name === 'react'), requires.join(','))
  check('client registers the right-sidebar tab type', client.includes('sidebarRightTabs.register') && client.includes("KIND = 'graph-view'") && client.includes('kind: KIND') && client.includes('keepMounted: true'))
  check('client registers both keyed slots', client.includes("slots.inject('sidebar.right.pane.tab'") && client.includes("slots.inject('sidebar.right.pane.tab.title'"))
  check('client exports the test surface', client.includes('__test:'))
  check('client has no build step imports', !/\bfrom\s+['"]\.\//.test(client) && !/\bimport\s+/.test(client))

  const routes = readFileSync(join(ROOT, 'lib/routes.js'), 'utf8')
  check('host routes live under the plugin prefix', routes.includes("ROUTE_PREFIX = '/plugins/dsh-graph-view'"))
  const hostIndex = readFileSync(join(ROOT, 'index.js'), 'utf8')
  check('host entry name matches the plugin', hostIndex.includes("export const name = 'dsh-graph-view'") && hostIndex.includes("inject = ['webServer']"))

  const settings = readFileSync(join(ROOT, 'lib/settings.js'), 'utf8')
  check('settings persist under plugin-data/dsh-graph-view', settings.includes("plugin-data") && settings.includes("'dsh-graph-view'"))

  const license = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
  check('LICENSE is MIT', license.includes('MIT License') && license.includes('WITHOUT WARRANTY'))

  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  check('README documents install and limits', readme.length > 800 && readme.includes('install_bundle') && readme.includes('已知限制'), String(readme.length))

  const alignment = readFileSync(join(ROOT, 'docs/rea/obsidian-graph.md'), 'utf8')
  check('REA alignment report is shipped', alignment.includes('1.15.1') && alignment.includes('sim.js') && alignment.includes('getSize') && alignment.length > 4000, String(alignment.length))

  if (!quiet) console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}  (${passes} passed)`)
  return { pass: passes, fail: failures }
}

const direct = (() => {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry === '') return false
  try {
    return pathToFileURL(entry).href === import.meta.url
  } catch {
    return false
  }
})()

if (direct) {
  const result = await main()
  process.exitCode = result.fail === 0 ? 0 : 1
}
