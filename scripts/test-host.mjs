// Host verification for dsh-graph-view: build a temporary Markdown vault, check the
// scanner/parser against every link and tag variant, then mount the real routes on a
// throwaway HTTP server and exercise them with fetch.
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  GraphError,
  clearCache,
  normalizeLineEndings,
  normalizeTag,
  parseBodyTags,
  parseFrontmatterTags,
  parseLinks,
  readNote,
  scanVault,
  splitFrontmatter,
  stripFencedBlocks,
  stripInlineCode,
} from '../lib/graph.js'
import { ROUTE_PREFIX, obsidianConfigPath, registerRoutes } from '../lib/routes.js'
import { SettingsStore, normalizeSettings, settingsPath, validateSettingsPatch } from '../lib/settings.js'

export async function main({ quiet = false } = {}) {
  let failures = 0
  let passes = 0
  const check = (label, condition, detail = '') => {
    if (condition) passes += 1
    else failures += 1
    if (!quiet) console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
  }
  const errorOf = async (action, code) => {
    try {
      await action()
      return null
    } catch (error) {
      return error
    }
  }

  /* ---------------- fixture vault ---------------- */
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-gv-'))
  const root = join(workspace, 'vault')
  const outside = join(workspace, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  mkdirSync(join(root, 'sub'))
  mkdirSync(join(root, 'a'))
  mkdirSync(join(root, 'b'))
  mkdirSync(join(root, 'other'))
  mkdirSync(join(root, '.obsidian'))
  mkdirSync(join(root, '.trash'))
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(join(root, '.hidden-dir'))
  // A separate vault so CRLF notes never change the counts of the main fixture.
  const crlfRoot = join(workspace, 'crlf-vault')
  mkdirSync(crlfRoot)

  const indexLines = [
    '---',
    'title: Index',
    'tags: [start, hub]',
    'aliases:',
    '  - home',
    '---',
    '',
    '# Index',
    '',
    'Body links: [[alpha]] and an alias [[Beta Note|the beta]].',
    'Heading link: [[gamma#Section One]] and path [[a/dup]].',
    'Folder form: [[sub/delta]].',
    '',
    'An embed: ![[picture.png]]',
    'A note embed: ![[delta]]',
    'A missing note: [[missing-note]]',
    'An ambiguous basename: [[dup]]',
    'An escaped table alias: [[Beta Note\\|escaped beta]]',
    '',
    '```js',
    "const fenced = '[[fenced-link]]'",
    '```',
    '',
    'Inline `[[inline-link]]` must be ignored.',
    '',
    '#hubtag #nested/inner',
    '',
    '# NotATag heading',
    'heading body text',
    '',
  ]
  writeFileSync(join(root, 'index.md'), indexLines.join('\n'), 'utf8')
  writeFileSync(join(root, 'alpha.md'), [
    '---',
    'tags:',
    '  - first',
    '  - "second"',
    '---',
    '',
    'Back to [[Beta Note]] and again [[Beta Note]].',
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(root, 'Beta Note.md'), 'See [[alpha]] and [[index]].\n', 'utf8')
  writeFileSync(join(root, 'gamma.md'), 'See [[alpha]].\n', 'utf8')
  writeFileSync(join(root, 'sub', 'delta.md'), 'Delta links nowhere.\n', 'utf8')
  writeFileSync(join(root, 'a', 'dup.md'), 'first duplicate\n', 'utf8')
  writeFileSync(join(root, 'b', 'dup.md'), 'second duplicate\n', 'utf8')
  writeFileSync(join(root, 'other', 'plain.txt'), 'not markdown\n', 'utf8')
  writeFileSync(join(root, 'large.md'), 'x'.repeat(301 * 1024), 'utf8')
  writeFileSync(join(root, '.obsidian', 'app.md'), '[[hidden-obsidian]]\n', 'utf8')
  writeFileSync(join(root, '.trash', 'old.md'), '[[hidden-trash]]\n', 'utf8')
  writeFileSync(join(root, 'node_modules', 'pkg', 'readme.md'), '[[hidden-node]]\n', 'utf8')
  writeFileSync(join(root, '.hidden-dir', 'hidden.md'), '[[hidden-dir-note]]\n', 'utf8')
  writeFileSync(join(outside, 'outside.md'), 'outside\n', 'utf8')

  /* ---------------- parser units ---------------- */
  check('stripInlineCode removes a code span', stripInlineCode('a `[[x]]` b') === 'a   b', JSON.stringify(stripInlineCode('a `[[x]]` b')))
  check('stripInlineCode handles multi-backtick runs', stripInlineCode('``a `b` c`` d') === ' d' || !stripInlineCode('``a `b` c`` d').includes('`'), JSON.stringify(stripInlineCode('``a `b` c`` d')))
  const fenced = stripFencedBlocks(['before', '```js', '[[inside]]', '```', 'after'].join('\n'))
  check('stripFencedBlocks blanks fence bodies', fenced.split('\n').length === 5 && !fenced.includes('[[inside]]') && fenced.includes('after'), JSON.stringify(fenced))

  const inlineFront = splitFrontmatter('---\ntags: [a]\n---\nbody\n')
  check('splitFrontmatter separates frontmatter', inlineFront.frontmatter === 'tags: [a]' && inlineFront.body === 'body\n', JSON.stringify(inlineFront))
  check('splitFrontmatter leaves plain notes alone', splitFrontmatter('# Title\n') .frontmatter === null)

  const inlineTags = parseFrontmatterTags('tags: [start, "hub", 42]')
  check('frontmatter inline tag list parsed', JSON.stringify(inlineTags) === JSON.stringify(['start', 'hub']), JSON.stringify(inlineTags))
  const blockTags = parseFrontmatterTags('tags:\n  - first\n  - "second"\nother: 1')
  check('frontmatter block tag list parsed', JSON.stringify(blockTags) === JSON.stringify(['first', 'second']), JSON.stringify(blockTags))
  check('frontmatter scalar tag list parsed', JSON.stringify(parseFrontmatterTags('tags: alpha beta')) === JSON.stringify(['alpha', 'beta']))

  const bodyTags = parseBodyTags('# Heading with #notatag\n\nreal #yes and `#no` and [x](#anchor)\n')
  check('body tags skip headings and code', JSON.stringify(bodyTags) === JSON.stringify(['yes']), JSON.stringify(bodyTags))
  check('normalizeTag trims, strips hashes and quotes', normalizeTag('##"deep/tag"') === 'deep/tag', normalizeTag('##"deep/tag"'))
  check('normalizeTag rejects numeric tags', normalizeTag('#2026') === '')

  const parsed = parseLinks('[[a]] [[b|alias]] [[c#head]] ![[d.md]] [[e|]]')
  check('parseLinks reads every wikilink variant', parsed.length === 5, JSON.stringify(parsed))
  check('parseLinks marks embeds', parsed[3]?.kind === 'embed' && parsed[3]?.target === 'd.md', JSON.stringify(parsed[3]))
  check('parseLinks strips aliases and headings', parsed[1]?.target === 'b' && parsed[2]?.target === 'c', JSON.stringify([parsed[1], parsed[2]]))
  const escapedAlias = parseLinks('[[a\\|alias]]')
  check('parseLinks treats \\| as an alias separator', escapedAlias.length === 1 && escapedAlias[0].target === 'a', JSON.stringify(escapedAlias))
  const codeLinks = parseLinks('```\n[[fenced]]\n```\n`[[inline]]`\n[[real]]\n')
  check('parseLinks ignores fenced and inline code', codeLinks.length === 1 && codeLinks[0].target === 'real', JSON.stringify(codeLinks))

  /* ---------------- CRLF notes (D2) ---------------- */
  writeFileSync(join(crlfRoot, 'crlf.md'), [
    '---',
    'tags: [crlf, 换行]',
    '---',
    '# 标题不是标签 #不是标签',
    '',
    '正文 #crlftag 与 [[目标]]',
    '',
  ].join('\r\n'), 'utf8')
  writeFileSync(join(crlfRoot, '目标.md'), '目标\n', 'utf8')
  check('normalizeLineEndings folds CRLF and lone CR', normalizeLineEndings('a\r\nb\rc\n') === 'a\nb\nc\n', JSON.stringify(normalizeLineEndings('a\r\nb\rc\n')))
  check('parseFrontmatterTags accepts a CRLF string', JSON.stringify(parseFrontmatterTags('tags: [a, b]\r')) === JSON.stringify(['a', 'b']))
  const crlfGraph = await scanVault(crlfRoot, { refresh: true })
  const crlfNode = crlfGraph.nodes.find((node) => node.id === 'crlf.md')
  check('CRLF frontmatter tags survive the scan', JSON.stringify(crlfNode?.tags) === JSON.stringify(['crlf', 'crlftag', '换行']), JSON.stringify(crlfNode?.tags))
  check('CRLF body tags and headings stay separate', crlfNode?.tags.includes('crlftag') === true && crlfNode?.tags.includes('不是标签') === false, JSON.stringify(crlfNode?.tags))
  check('CRLF links still resolve', crlfGraph.links.some((link) => link.source === 'crlf.md' && link.target === '目标.md'))
  const crlfRead = await readNote(crlfRoot, 'crlf.md')
  check('readNote returns the original CRLF bytes', crlfRead.text.includes('\r\n') && crlfRead.text.includes('#crlftag'))

  /* ---------------- scanVault ---------------- */
  clearCache()
  const graph = await scanVault(root)
  const ids = graph.nodes.map((node) => node.id)
  check('graph reports the resolved root', graph.root === resolve(root), graph.root)
  check('scan finds every markdown note', graph.nodes.length === 8, String(graph.nodes.length))
  check('scan returns the exact note ids', JSON.stringify(ids) === JSON.stringify([
    'Beta Note.md', 'a/dup.md', 'alpha.md', 'b/dup.md', 'gamma.md', 'index.md', 'large.md', 'sub/delta.md',
  ]), JSON.stringify(ids))
  check('scan skips obsidian/trash/node_modules/hidden and non-markdown', !ids.some((id) => /obsidian|trash|node_modules|hidden|plain/.test(id)), ids.join(','))
  check('scan is not truncated for a small vault', graph.truncated === false)

  const indexNode = graph.nodes.find((node) => node.id === 'index.md')
  const alphaNode = graph.nodes.find((node) => node.id === 'alpha.md')
  check('frontmatter tags on the index note', JSON.stringify(indexNode?.tags) === JSON.stringify(['hub', 'hubtag', 'nested/inner', 'start']), JSON.stringify(indexNode?.tags))
  check('block frontmatter tags on alpha', JSON.stringify(alphaNode?.tags) === JSON.stringify(['first', 'second']), JSON.stringify(alphaNode?.tags))
  check('stats count distinct tags', graph.stats.tags === 6, String(graph.stats.tags))
  check('stats count notes, links and files', graph.stats.notes === 8 && graph.stats.files === 8 && graph.stats.links === graph.links.length, JSON.stringify(graph.stats))
  check('degree counts out and in links', indexNode?.out === 6 && indexNode?.in === 1 && indexNode?.degree === 7, JSON.stringify({ out: indexNode?.out, in: indexNode?.in, degree: indexNode?.degree }))
  check('incoming links are counted', alphaNode?.in === 3 && alphaNode?.out === 1, JSON.stringify({ out: alphaNode?.out, in: alphaNode?.in }))

  const hasLink = (source, target, kind) => graph.links.some((link) => link.source === source && link.target === target && link.kind === kind)
  check('plain wikilink resolved', hasLink('index.md', 'alpha.md', 'link'))
  check('alias wikilink resolved to the note', hasLink('index.md', 'Beta Note.md', 'link'))
  check('heading wikilink resolved', hasLink('index.md', 'gamma.md', 'link'))
  check('folder path wikilink resolved', hasLink('index.md', 'a/dup.md', 'link'))
  check('unique basename wikilink resolved', hasLink('Beta Note.md', 'index.md', 'link'))
  check('embed of a note keeps kind=embed', hasLink('index.md', 'sub/delta.md', 'embed'))
  check('duplicate links deduplicated', graph.links.filter((link) => link.source === 'alpha.md' && link.target === 'Beta Note.md').length === 1)
  check('no self links', graph.links.every((link) => link.source !== link.target))
  check('no links from ignored code', !graph.links.some((link) => /fenced|inline/.test(link.target)))
  check('escaped table aliases resolve cleanly', !graph.unresolved.some((entry) => entry.target.includes('|')) && hasLink('index.md', 'Beta Note.md', 'link'))

  const unresolvedTargets = graph.unresolved.map((entry) => entry.target)
  check('missing target is unresolved', unresolvedTargets.includes('missing-note'), unresolvedTargets.join(','))
  check('attachment target is unresolved', unresolvedTargets.includes('picture.png'), unresolvedTargets.join(','))
  check('ambiguous basename is unresolved', unresolvedTargets.includes('dup'), unresolvedTargets.join(','))
  const pictureEntry = graph.unresolved.find((entry) => entry.target === 'picture.png')
  check('unresolved keeps the embed kind', pictureEntry?.kind === 'embed', JSON.stringify(pictureEntry))

  const sortedIds = [...ids].sort()
  check('nodes are stable-sorted by id', JSON.stringify(ids) === JSON.stringify(sortedIds))
  const linkKeys = graph.links.map((link) => `${link.source}\u0000${link.target}\u0000${link.kind}`)
  const sortedLinkKeys = [...linkKeys].sort()
  check('links are stable-sorted', JSON.stringify(linkKeys) === JSON.stringify(sortedLinkKeys))
  const unresolvedKeys = graph.unresolved.map((entry) => `${entry.source}\u0000${entry.target}`)
  check('unresolved are stable-sorted', JSON.stringify(unresolvedKeys) === JSON.stringify([...unresolvedKeys].sort()))

  /* ---------------- limits and cache ---------------- */
  const limited = await scanVault(root, { maxFiles: 3 })
  check('maxFiles truncates the scan', limited.truncated === true && limited.nodes.length === 3 && limited.stats.files === 3, JSON.stringify({ truncated: limited.truncated, notes: limited.nodes.length }))
  const byteLimited = await scanVault(root, { maxBytes: 600 })
  check('maxBytes truncates the scan', byteLimited.truncated === true && byteLimited.nodes.length < 8, JSON.stringify({ truncated: byteLimited.truncated, notes: byteLimited.nodes.length }))

  clearCache()
  const firstScan = await scanVault(root)
  const secondScan = await scanVault(root)
  check('scan results are cached', firstScan === secondScan)
  const refreshed = await scanVault(root, { refresh: true })
  check('refresh bypasses the cache', refreshed !== firstScan && refreshed.stats.notes === firstScan.stats.notes)
  clearCache()
  check('clearCache drops cached results', (await scanVault(root)) !== firstScan)

  const relativeRootError = await errorOf(() => scanVault('vault'))
  check('scan rejects a relative root', relativeRootError instanceof GraphError && relativeRootError.status === 400 && relativeRootError.code === 'invalid-root', relativeRootError?.code)
  const missingRootError = await errorOf(() => scanVault(join(workspace, 'nope')))
  check('scan rejects a missing root', missingRootError instanceof GraphError && missingRootError.status === 400)

  /* ---------------- readNote ---------------- */
  const note = await readNote(root, 'index.md')
  check('readNote returns the note text', note.path === 'index.md' && note.title === 'index' && note.text.includes('tags: [start, hub]'), note.title)
  const spaced = await readNote(root, 'Beta Note.md')
  check('readNote accepts spaces in the path', spaced.title === 'Beta Note', spaced.title)
  const absolute = await readNote(root, join(root, 'alpha.md'))
  check('readNote accepts an absolute path inside the vault', absolute.path === 'alpha.md', absolute.path)
  const traversal = await errorOf(() => readNote(root, '../outside/outside.md'))
  check('readNote rejects traversal', traversal instanceof GraphError && traversal.status === 403 && traversal.code === 'outside-root', traversal?.code)
  const escape = await errorOf(() => readNote(root, join(outside, 'outside.md')))
  check('readNote rejects a real path outside the vault', escape instanceof GraphError && escape.status === 403, escape?.code)
  const nonMarkdown = await errorOf(() => readNote(root, 'other/plain.txt'))
  check('readNote rejects non-markdown', nonMarkdown instanceof GraphError && nonMarkdown.status === 400 && nonMarkdown.code === 'not-markdown', nonMarkdown?.code)
  const missing = await errorOf(() => readNote(root, 'missing.md'))
  check('readNote reports a missing note', missing instanceof GraphError && missing.status === 404, missing?.code)
  const huge = await errorOf(() => readNote(root, 'large.md'))
  check('readNote refuses notes over 300 KB', huge instanceof GraphError && huge.status === 413, huge?.code)
  const badRoot = await errorOf(() => readNote(join(workspace, 'nope'), 'index.md'))
  check('readNote rejects an invalid root', badRoot instanceof GraphError && badRoot.status === 400)

  /* ---------------- settings ---------------- */
  check('settings path lives under plugin-data', settingsPath().includes(join('plugin-data', 'dsh-graph-view', 'settings.json')), settingsPath())
  const store = new SettingsStore(join(workspace, 'settings.json'))
  const defaults = await store.read()
  check('settings defaults are complete', defaults.vaultRoot === '' && defaults.showUnresolved === true && defaults.showOrphans === true && defaults.showArrows === false && defaults.showAttachments === false, JSON.stringify(defaults))
  await store.merge({ vaultRoot: root, showUnresolved: false })
  const roundTrip = await new SettingsStore(join(workspace, 'settings.json')).read()
  check('settings round-trip through disk', roundTrip.vaultRoot === root && roundTrip.showUnresolved === false, JSON.stringify(roundTrip))
  const coerced = await store.write({ vaultRoot: '  ' + root + '  ', showUnresolved: 'yes', showArrows: 1 })
  check('settings normalize types', coerced.vaultRoot === root && coerced.showUnresolved === true && coerced.showArrows === false, JSON.stringify(coerced))
  check('settings hide attachments by default', normalizeSettings({}).showAttachments === false && normalizeSettings({ showAttachments: true }).showAttachments === true)
  const badPatch = validateSettingsPatch({ showUnresolved: 'yes', showArrows: 1, vaultRoot: 42, unknown: 'ignored' })
  check('validateSettingsPatch reports every bad field', badPatch.errors.length === 3 && Object.keys(badPatch.patch).length === 0, JSON.stringify(badPatch))
  const goodPatch = validateSettingsPatch({ showAttachments: true, unknown: 'ignored' })
  check('validateSettingsPatch ignores unknown fields', goodPatch.errors.length === 0 && JSON.stringify(goodPatch.patch) === JSON.stringify({ showAttachments: true }), JSON.stringify(goodPatch))

  /* ---------------- routes ---------------- */
  process.env.DSH_HOME = join(workspace, 'dsh-home')
  const routes = new Map()
  let origin = ''
  let originOverride = null
  const ctx = {
    logger: { warn: () => {} },
    webServer: {
      register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
      getOrigin: () => (originOverride === null ? origin : originOverride),
    },
  }
  const dispose = registerRoutes(ctx)
  const expectedPaths = ['/info', '/graph', '/note', '/vaults', '/settings'].map((suffix) => `${ROUTE_PREFIX}${suffix}`)
  check('routes registered under the plugin prefix', routes.size === 5 && expectedPaths.every((path) => routes.has(path)), `${routes.size}: ${[...routes.keys()].join(',')}`)

  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
    if (route === undefined) { res.statusCode = 404; res.end('no route'); return }
    void route.handler(req, res)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${server.address().port}`
  const request = async (suffix, options) => {
    const response = await fetch(`${origin}${ROUTE_PREFIX}${suffix}`, options)
    let payload = null
    try { payload = await response.json() } catch { payload = null }
    return { status: response.status, payload, headers: response.headers }
  }
  const rootQuery = encodeURIComponent(root)

  const info = await request('/info')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  check('/info reports identity and limits', info.status === 200 && info.payload?.name === 'dsh-graph-view' && info.payload?.version === manifest.version, JSON.stringify(info.payload))
  check('/info exposes the route prefix and limits', info.payload?.routePrefix === ROUTE_PREFIX && info.payload?.limits?.maxFiles === 4000 && info.payload?.limits?.maxNoteBytes === 307200, JSON.stringify(info.payload?.limits))
  const infoPost = await request('/info', { method: 'POST' })
  check('/info rejects POST', infoPost.status === 405 && infoPost.headers.get('allow') === 'GET')

  const served = await request(`/graph?root=${rootQuery}`)
  check('/graph serves the scanned vault', served.status === 200 && served.payload?.nodes?.length === 8 && served.payload?.stats?.notes === 8, JSON.stringify(served.payload?.stats))
  const noRoot = await request('/graph')
  check('/graph requires an absolute root', noRoot.status === 400 && noRoot.payload?.error === 'invalid-root', JSON.stringify(noRoot.payload))
  const relativeGraph = await request('/graph?root=vault')
  check('/graph rejects a relative root', relativeGraph.status === 400 && relativeGraph.payload?.error === 'invalid-root')
  const missingGraph = await request(`/graph?root=${encodeURIComponent(join(workspace, 'nope'))}`)
  check('/graph rejects a missing root', missingGraph.status === 400)

  const servedNote = await request(`/note?root=${rootQuery}&path=index.md`)
  check('/note returns note content', servedNote.status === 200 && servedNote.payload?.text?.includes('Body links'), servedNote.payload?.title)
  const noteTraversal = await request(`/note?root=${rootQuery}&path=${encodeURIComponent('../outside/outside.md')}`)
  check('/note rejects traversal', noteTraversal.status === 403 && noteTraversal.payload?.error === 'outside-root', JSON.stringify(noteTraversal.payload))
  const noteNonMd = await request(`/note?root=${rootQuery}&path=other%2Fplain.txt`)
  check('/note rejects non-markdown', noteNonMd.status === 400 && noteNonMd.payload?.error === 'not-markdown')
  const noteMissing = await request(`/note?root=${rootQuery}&path=missing.md`)
  check('/note reports a missing file', noteMissing.status === 404)

  const emptyAppData = join(workspace, 'appdata-empty')
  mkdirSync(emptyAppData, { recursive: true })
  process.env.APPDATA = emptyAppData
  check('missing obsidian config resolves to null', obsidianConfigPath() === null)
  const emptyVaults = await request('/vaults')
  check('/vaults without Obsidian config is an empty list', emptyVaults.status === 200 && Array.isArray(emptyVaults.payload?.vaults) && emptyVaults.payload.vaults.length === 0 && emptyVaults.payload.configPath === null, JSON.stringify(emptyVaults.payload))

  const appData = join(workspace, 'appdata')
  mkdirSync(join(appData, 'obsidian'), { recursive: true })
  const vaultsFile = join(appData, 'obsidian', 'obsidian.json')
  writeFileSync(vaultsFile, JSON.stringify({ vaults: {
    a: { path: root, open: true },
    b: { path: join(workspace, 'gone'), open: false },
  } }), 'utf8')
  process.env.APPDATA = appData
  const vaultsPayload = (await request('/vaults')).payload
  check('/vaults lists existing registered vaults', vaultsPayload?.vaults?.length === 1 && vaultsPayload.vaults[0].path === root && vaultsPayload.vaults[0].name === basename(root), JSON.stringify(vaultsPayload))
  check('/vaults keeps the open flag', vaultsPayload?.vaults?.[0]?.open === true)
  writeFileSync(vaultsFile, '{ not json', 'utf8')
  const brokenVaults = (await request('/vaults')).payload
  check('/vaults survives a malformed registry', brokenVaults?.vaults?.length === 0, JSON.stringify(brokenVaults))

  const initialSettings = await request('/settings')
  check('/settings returns defaults with a workspace fallback', initialSettings.status === 200 && initialSettings.payload?.vaultRoot === '' && initialSettings.payload?.showAttachments === false && typeof initialSettings.payload?.defaultRoot === 'string' && initialSettings.payload.defaultRoot.length > 0, JSON.stringify(initialSettings.payload))
  const savedSettings = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ vaultRoot: root, showUnresolved: false, showArrows: true }),
  })
  check('/settings POST persists the root', savedSettings.status === 200 && savedSettings.payload?.vaultRoot === root && savedSettings.payload?.resolvedRoot === resolve(root) && savedSettings.payload?.vaultRootValid === true && savedSettings.payload?.showAttachments === false, JSON.stringify(savedSettings.payload))
  const reloadedSettings = await request('/settings')
  check('/settings GET reflects the saved values', reloadedSettings.payload?.vaultRoot === root && reloadedSettings.payload?.showUnresolved === false && reloadedSettings.payload?.showArrows === true, JSON.stringify(reloadedSettings.payload))
  const badTypes = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ showUnresolved: 'nope', showArrows: 0 }),
  })
  check('/settings POST rejects invalid field types with 400', badTypes.status === 400 && badTypes.payload?.error === 'invalid-settings' && /showUnresolved/.test(badTypes.payload?.message ?? '') && /showArrows/.test(badTypes.payload?.message ?? ''), JSON.stringify(badTypes.payload))
  const afterBadTypes = await request('/settings')
  check('/settings POST keeps the stored values after a 400', afterBadTypes.payload?.showUnresolved === false && afterBadTypes.payload?.showArrows === true, JSON.stringify(afterBadTypes.payload))
  const nonStringRoot = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ vaultRoot: 42 }),
  })
  check('/settings POST rejects a non-string root with 400', nonStringRoot.status === 400 && /vaultRoot/.test(nonStringRoot.payload?.message ?? ''), JSON.stringify(nonStringRoot.payload))
  const unknownField = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ showAttachments: true, nope: 'ignored' }),
  })
  check('/settings POST ignores unknown fields', unknownField.status === 200 && unknownField.payload?.showAttachments === true && !('nope' in (unknownField.payload ?? {})), JSON.stringify(unknownField.payload))
  const onDisk = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  check('/settings writes the accepted patch to the profile', onDisk.vaultRoot === root && onDisk.showArrows === true && onDisk.showAttachments === true, JSON.stringify(onDisk))
  const noOrigin = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vaultRoot: 'x' }),
  })
  check('/settings POST without Origin is rejected with 403', noOrigin.status === 403 && noOrigin.payload?.error === 'origin-rejected', JSON.stringify(noOrigin.payload))
  const nullOrigin = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'null' },
    body: JSON.stringify({ vaultRoot: 'x' }),
  })
  check('/settings POST rejects a "null" Origin with 403', nullOrigin.status === 403 && nullOrigin.payload?.error === 'origin-rejected', JSON.stringify(nullOrigin.payload))
  const crossOrigin = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://evil.test' },
    body: JSON.stringify({ vaultRoot: 'x' }),
  })
  check('/settings rejects cross-origin writes', crossOrigin.status === 403 && crossOrigin.payload?.error === 'origin-rejected', JSON.stringify(crossOrigin.payload))
  const readableFromAnywhere = await request('/settings', { headers: { origin: 'http://evil.test' } })
  check('/settings GET stays readable cross-origin', readableFromAnywhere.status === 200, String(readableFromAnywhere.status))
  // DSH Desktop draws `dsh-app://app` and proxies API calls itself, deleting Origin;
  // the Host session cookie plus the renderer Fetch metadata is that trusted transport.
  const desktopForward = await request('/settings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: 'dsh-auth-test=secret',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      referer: 'dsh-app://app/',
    },
    body: JSON.stringify({ showAttachments: true }),
  })
  check('/settings POST admits the DSH Desktop forward (no Origin, auth cookie + Fetch metadata)', desktopForward.status === 200 && desktopForward.payload?.showAttachments === true, JSON.stringify(desktopForward.payload))
  const desktopMarker = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'dsh-auth-test=secret', 'x-dsh-graph-view-csrf': '1' },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST admits the desktop forward via the plugin CSRF marker', desktopMarker.status === 200 && desktopMarker.payload?.showAttachments === false, JSON.stringify(desktopMarker.payload))
  const cookieOnly = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'dsh-auth-test=secret', 'sec-fetch-mode': 'cors' },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST rejects a bare auth cookie without the plugin marker', cookieOnly.status === 403 && cookieOnly.payload?.error === 'origin-rejected', JSON.stringify(cookieOnly.payload))
  const markerWithoutCookie = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-graph-view-csrf': '1' },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST rejects the CSRF marker without an auth cookie', markerWithoutCookie.status === 403, JSON.stringify(markerWithoutCookie.payload))
  const metadataOnly = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST rejects Fetch metadata without the auth cookie', metadataOnly.status === 403, JSON.stringify(metadataOnly.payload))
  const crossOriginCookie = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://evil.test', cookie: 'dsh-auth-test=secret', 'x-dsh-graph-view-csrf': '1' },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST still rejects a cross-origin request that carries the cookie', crossOriginCookie.status === 403, JSON.stringify(crossOriginCookie.payload))
  const expectedOrigin = origin
  originOverride = ''
  const hostFallback = await request('/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: expectedOrigin },
    body: JSON.stringify({ showAttachments: false }),
  })
  check('/settings POST falls back to the request Host when the server origin is unknown', hostFallback.status === 200 && hostFallback.payload?.showAttachments === false, JSON.stringify(hostFallback.payload))
  originOverride = null

  dispose()
  check('disposer removes every route', routes.size === 0, String(routes.size))
  await new Promise((done) => server.close(done))

  /* ---------------- cleanup ---------------- */
  clearCache()
  rmSync(workspace, { recursive: true, force: true })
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
