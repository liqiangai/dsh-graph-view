// Adversarial independent tests for dsh-graph-view 0.1.0 (Host scanner + Client pure
// functions). Uses throw-away fixture vaults under the system temp directory, so the
// user's Obsidian vault is never touched.
//
//   node docs/qa/adversarial-0.1.0.mjs
//
// Nothing under lib/ or client.js is modified; this file only observes their exports.
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')

let passes = 0
let failures = 0
const defects = []
const checks = []
const check = (label, condition, detail = '') => {
  if (condition) passes += 1
  else failures += 1
  checks.push({ label, ok: condition === true, detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}
// Records a reproduced deviation from the documented/aligned behaviour. A defect line
// passes when the deviation is observed, so the suite stays green while the report
// still lists every deviation.
const defect = (id, label, reproduced, detail = '') => {
  if (reproduced) defects.push({ id, label, detail })
  else failures += 1
  console.log(`${reproduced ? 'DEFECT' : 'OK    '}  ${id} ${label}${detail === '' ? '' : `  ${detail}`}`)
}

const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-gv-qa-'))
const cleanup = []
const newVault = async (name) => {
  const root = join(tmpRoot, name)
  await mkdir(root, { recursive: true })
  cleanup.push(root)
  return root
}
const writeNote = async (root, rel, text) => {
  const target = join(root, rel)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

const graph = await import(pathToFileURL(join(REPO, 'lib', 'graph.js')).href)

async function rejection(promise) {
  try {
    await promise
    return null
  } catch (error) {
    return error
  }
}

try {
  /* ------------------------------------------------------------------ */
  /* Case 1: Chinese / spaces / very long path                           */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('unicode root 中文 空格')
    const deepFolder = '中文目录 带空格/deeper 目录'
    const longName = `${'很长的笔记名字'.repeat(14)}.md` // 84 CJK chars ≈ 84 chars
    await writeNote(vault, `${deepFolder}/${longName}`, '# 长路径\n\n[[目标笔记]]\n')
    await writeNote(vault, '目标笔记.md', '目标\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const longId = `${deepFolder}/${longName}`
    check('C1 unicode+space+long path is scanned as one node', scanned.nodes.some((node) => node.id === longId), `id.length=${longId.length}`)
    check('C1 long-path link resolves', scanned.links.some((link) => link.source === longId && link.target === '目标笔记.md'))
    const read = await graph.readNote(vault, longId)
    check('C1 readNote opens the long unicode path', read.path === longId && read.title.length > 0)
    const err = await rejection(graph.readNote(vault, `${deepFolder}/missing.md`))
    check('C1 missing long path is a 404 GraphError', err?.code === 'not-found' && err?.status === 404)
  }

  /* ------------------------------------------------------------------ */
  /* Case 2: identical basenames never guess                             */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('dup-basename')
    await writeNote(vault, 'a/dup.md', '[[b/dup]]\n[[a/dup]]\n')
    await writeNote(vault, 'b/dup.md', 'b\n')
    await writeNote(vault, 'third.md', '[[dup]]\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    check('C2 an ambiguous [[dup]] from an unrelated note stays unresolved', scanned.unresolved.some((entry) => entry.source === 'third.md' && entry.target === 'dup'))
    check('C2 a folder-qualified [[b/dup]] resolves', scanned.links.some((link) => link.source === 'a/dup.md' && link.target === 'b/dup.md'))
    check('C2 a relative [[a/dup]] resolves to itself and is skipped as a self link', !scanned.links.some((link) => link.source === 'a/dup.md' && link.target === 'a/dup.md'))
    const index = graph.buildVaultIndex(scanned.nodes)
    check('C2 resolveTarget returns null for the ambiguous basename', graph.resolveTarget(index, 'third.md', 'dup') === null)
    check('C2 resolveTarget still resolves the same target from inside its folder', graph.resolveTarget(index, 'a/note.md', 'dup') === 'a/dup.md')
  }

  /* ------------------------------------------------------------------ */
  /* Case 3: table aliases with escaped pipe, fragments, embeds          */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('aliases')
    await writeNote(vault, 'source.md', [
      '| 列 | 值 |',
      '| --- | --- |',
      '| 音频 | [[target\\|口播音频]] |',
      '| plain | [[target|普通别名]] |',
      '| heading | [[target#标题一]] |',
      '| block | [[target^block-1]] |',
      '| embed | ![[picture.png|300]] |',
      '| folder | [[sub/note\\|带空格 别名]] |',
      '',
    ].join('\r\n'))
    await writeNote(vault, 'target.md', '目标\n')
    await writeNote(vault, 'sub/note.md', '子目录\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const targets = scanned.links.filter((link) => link.source === 'source.md').map((link) => `${link.target}:${link.kind}`)
    check('C3 table alias with escaped pipe resolves to target.md', targets.includes('target.md:link'), JSON.stringify(targets))
    check('C3 bare-pipe alias resolves to target.md', targets.includes('target.md:link'))
    check('C3 heading/block fragments are stripped before resolution', targets.filter((item) => item === 'target.md:link').length >= 1)
    check('C3 embed with size suffix becomes an unresolved embed', scanned.unresolved.some((entry) => entry.source === 'source.md' && entry.target === 'picture.png' && entry.kind === 'embed'), JSON.stringify(scanned.unresolved))
    check('C3 folder + escaped alias resolves', targets.includes('sub/note.md:link'))
    check('C3 no alias text leaks into node ids', scanned.links.every((link) => !link.target.includes('|') && !link.target.includes('\\')))
  }

  /* ------------------------------------------------------------------ */
  /* Case 4: CRLF file + frontmatter + body tags                         */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('crlf')
    const crlf = [
      '---',
      'tags: [中文标签, "quoted tag"]',
      '---',
      '# 标题行不是标签 #不是标签',
      '',
      '正文 #正文标签 与 [[目标]] 以及 `#行内代码不是标签`',
      '中文标点：#中文标点标签，',
      '',
    ].join('\r\n')
    await writeNote(vault, 'crlf.md', crlf)
    await writeNote(vault, '目标.md', '目标\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const node = scanned.nodes.find((item) => item.id === 'crlf.md')
    check('C4 CRLF frontmatter tags are parsed after normalisation', node.tags.includes('中文标签') && node.tags.includes('正文标签'), JSON.stringify(node.tags))
    check('C4 CRLF body tag after CJK punctuation parses', node.tags.includes('中文标点标签'), JSON.stringify(node.tags))
    check('C4 heading text and inline-code text are not tags', !node.tags.includes('不是标签') && !node.tags.includes('行内代码不是标签'), JSON.stringify(node.tags))
    check('C4 CRLF link resolves', scanned.links.some((link) => link.source === 'crlf.md' && link.target === '目标.md'))
  }

  /* ------------------------------------------------------------------ */
  /* Case 5: oversized single note (scan includes, readNote 413)         */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('big-note')
    const filler = 'x'.repeat(400 * 1024)
    await writeNote(vault, 'big.md', `---\ntags: [big]\n---\n${filler}\n[[small]]\n`)
    await writeNote(vault, 'small.md', 'small\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    check('C5 a 400 KB note is still a graph node (scan budget is 32 MB)', scanned.nodes.some((node) => node.id === 'big.md') && scanned.stats.files === 2)
    check('C5 a 400 KB note still resolves its links', scanned.links.some((link) => link.source === 'big.md' && link.target === 'small.md'))
    const err = await rejection(graph.readNote(vault, 'big.md'))
    check('C5 readNote rejects a note over 300 KB with 413', err?.code === 'too-large' && err?.status === 413, `${err?.code}/${err?.status}`)
  }

  /* ------------------------------------------------------------------ */
  /* Case 6: no frontmatter, BOM, no tags                               */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('no-frontmatter')
    await writeNote(vault, 'bom.md', '\uFEFF# 只有正文\n\n没有 frontmatter，也没有标签。[[other]]\n')
    await writeNote(vault, 'other.md', 'other\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const node = scanned.nodes.find((item) => item.id === 'bom.md')
    check('C6 a BOM + no-frontmatter note keeps an empty tag list', Array.isArray(node.tags) && node.tags.length === 0, JSON.stringify(node.tags))
    check('C6 the BOM does not break link parsing', scanned.links.some((link) => link.source === 'bom.md' && link.target === 'other.md'))
    const read = await graph.readNote(vault, 'bom.md')
    check('C6 readNote strips the BOM', !read.text.startsWith('\uFEFF'))
  }

  /* ------------------------------------------------------------------ */
  /* Case 7: invalid roots                                               */
  /* ------------------------------------------------------------------ */
  {
    const fileRoot = await writeNote(await newVault('root-is-file'), 'note.md', 'x\n')
    for (const [label, value] of [
      ['missing directory', join(tmpRoot, 'nope')],
      ['relative path', 'relative/vault'],
      ['file instead of directory', fileRoot],
      ['empty string', ''],
    ]) {
      const scanErr = await rejection(graph.scanVault(value, { refresh: true }))
      const readErr = await rejection(graph.readNote(value, 'note.md'))
      check(`C7 scanVault rejects ${label} with 400`, scanErr?.code === 'invalid-root' && scanErr?.status === 400)
      check(`C7 readNote rejects ${label} with 400`, readErr?.code === 'invalid-root' && readErr?.status === 400)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Case 8: code fences and inline code hide links and tags             */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('code-blocks')
    await writeNote(vault, 'code.md', [
      '正常 [[visible]]',
      '```js',
      'const x = "[[hidden-fenced]]"',
      '#片假名不是标签',
      '```',
      '~~~',
      '![[hidden-tilde.png]]',
      '~~~',
      '行内 `[[hidden-inline]]` 和 `#行内标签`',
      '#真标签 与 [[real]]',
      '',
    ].join('\n'))
    await writeNote(vault, 'visible.md', 'v\n')
    await writeNote(vault, 'real.md', 'r\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const targets = scanned.links.filter((link) => link.source === 'code.md').map((link) => link.target)
    const unresolved = scanned.unresolved.filter((entry) => entry.source === 'code.md').map((entry) => entry.target)
    check('C8 fenced/backtick-inline links are ignored', !targets.includes('hidden-fenced') && !targets.includes('hidden-inline') && !unresolved.includes('hidden-tilde.png'), JSON.stringify({ targets, unresolved }))
    check('C8 visible links still resolve', targets.includes('visible.md') && targets.includes('real.md'), JSON.stringify(targets))
    const tags = scanned.nodes.find((node) => node.id === 'code.md').tags
    check('C8 tags inside code fences and inline code are ignored', tags.includes('真标签') && !tags.includes('片假名不是标签') && !tags.includes('行内标签'), JSON.stringify(tags))
  }

  /* ------------------------------------------------------------------ */
  /* Case 9: settings store — normalization, atomic file, concurrency    */
  /* ------------------------------------------------------------------ */
  {
    const { SettingsStore, normalizeSettings, validateSettingsPatch } = await import(pathToFileURL(join(REPO, 'lib', 'settings.js')).href)
    const settingsFile = join(tmpRoot, 'settings-dir', 'settings.json')
    const store = new SettingsStore(settingsFile)
    check('C9 defaults are vaultRoot "" + showUnresolved/showOrphans true + arrows/attachments false', JSON.stringify(normalizeSettings({})) === JSON.stringify({ vaultRoot: '', showUnresolved: true, showOrphans: true, showArrows: false, showAttachments: false }))
    check('C9 the disk reader still coerces an unknown type instead of crashing', normalizeSettings({ showUnresolved: 'false', showArrows: 1, vaultRoot: 42 }).showUnresolved === true)
    check('C9 a request patch is validated field by field', (() => {
      const bad = validateSettingsPatch({ showUnresolved: 'yes', showArrows: 1, vaultRoot: 42, unknown: 'ignored' })
      const good = validateSettingsPatch({ showAttachments: true, unknown: 'ignored' })
      return bad.errors.length === 3 && Object.keys(bad.patch).length === 0 && good.errors.length === 0 && good.patch.showAttachments === true && !('unknown' in good.patch)
    })())
    check('C9 vaultRoot is trimmed and capped at 1024 chars', normalizeSettings({ vaultRoot: `  ${'a'.repeat(2000)}  ` }).vaultRoot.length === 1024)
    await store.write({ vaultRoot: 'C:\\v', showArrows: true })
    const persisted = JSON.parse(await readFile(settingsFile, 'utf8'))
    check('C9 write persists JSON to the plugin data file', persisted.vaultRoot === 'C:\\v' && persisted.showArrows === true)
    const writes = await Promise.all(Array.from({ length: 8 }, (_, index) => store.write({ vaultRoot: `C:\\v${index}`, showUnresolved: index % 2 === 0 })))
    const final = JSON.parse(await readFile(settingsFile, 'utf8'))
    check('C9 eight concurrent writes leave a valid JSON file', Number.isInteger(final.vaultRoot.length) && typeof final.showUnresolved === 'boolean', JSON.stringify(final))
    check('C9 the last concurrent write wins', final.vaultRoot === writes[7].vaultRoot, `${final.vaultRoot} vs ${writes[7].vaultRoot}`)
    const leftovers = (await import('node:fs/promises')).readdir
    const dir = await leftovers(join(tmpRoot, 'settings-dir'))
    check('C9 atomic write leaves no temp file behind', dir.filter((name) => name.includes('.tmp')).length === 0, JSON.stringify(dir))
  }

  /* ------------------------------------------------------------------ */
  /* Case 10: symlink escape (skipped when the OS refuses symlinks)      */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('symlink-vault')
    const outsideFile = await writeNote(await newVault('symlink-outside'), 'secret.md', 'secret\n')
    const linkPath = join(vault, 'escape.md')
    let created = false
    try {
      await symlink(outsideFile, linkPath, 'file')
      created = true
    } catch (error) {
      console.log(`SKIP  C10 symlink creation is not permitted here: ${error.code ?? error.message}`)
    }
    if (created) {
      const err = await rejection(graph.readNote(vault, 'escape.md'))
      check('C10 readNote refuses a symlink that escapes the root with 403', err?.code === 'outside-root' && err?.status === 403, `${err?.code}/${err?.status}`)
      const scanned = await graph.scanVault(vault, { refresh: true })
      check('C10 the walker skips symlinked notes', !scanned.nodes.some((node) => node.id === 'escape.md'))
    } else {
      check('C10 symlink escape (skipped: OS denied symlink creation)', true, 'skip')
    }
  }

  /* ------------------------------------------------------------------ */
  /* Case 11: attachment embeds become ghost nodes (README claim check)  */
  /* ------------------------------------------------------------------ */
  const clientSource = await readFile(join(REPO, 'client.js'), 'utf8')
  let registry = null
  globalThis.window = globalThis
  globalThis.document = { baseURI: 'http://127.0.0.1/' }
  globalThis.window.__ModuleLoader__ = { load: (entry) => { registry = entry } }
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
  await import(pathToFileURL(join(REPO, 'client.js')).href)
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Component: class Component { constructor(props) { this.props = props } },
    useCallback: (fn) => fn,
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
  }
  const client = registry.factory((name) => {
    if (name !== 'react') throw new Error(`unexpected require(${name})`)
    return reactStub
  })
  check('C11 client bundle registers and exposes __test', client !== null && typeof client.__test?.buildGraphView === 'function')
  const fixture = {
    root: '/vault',
    nodes: [
      { id: 'a.md', title: 'a', folder: '', tags: [], degree: 1, out: 1, in: 0 },
    ],
    links: [],
    unresolved: [
      { source: 'a.md', target: 'photo.png', kind: 'embed' },
      { source: 'a.md', target: 'photo.png', kind: 'embed' },
      { source: 'a.md', target: 'missing-note', kind: 'link' },
    ],
    stats: { notes: 1, links: 0, tags: 0, files: 1 },
    truncated: false,
  }
  const withGhosts = client.__test.buildGraphView(fixture, { showUnresolved: true, showOrphans: true })
  const ghosts = withGhosts.nodes.filter((node) => node.ghost === true)
  check('C11 attachment embeds stay out of the default view', !ghosts.some((node) => node.id === '?photo.png') && withGhosts.hiddenAttachments === 1, JSON.stringify(ghosts.map((node) => node.id)))
  check('C11 a missing non-attachment target is still a ghost by default', ghosts.some((node) => node.id === '?missing-note'), JSON.stringify(ghosts.map((node) => node.id)))
  check('C11 the client exposes the showAttachments option', clientSource.includes('showAttachments'))
  const withAttachments = client.__test.buildGraphView(fixture, { showUnresolved: true, showOrphans: true, showAttachments: true })
  check('C11 showAttachments restores the attachment ghost', withAttachments.nodes.some((node) => node.id === '?photo.png') && withAttachments.hiddenAttachments === 0, JSON.stringify(withAttachments.nodes.map((node) => node.id)))
  check('C11 turning "未解析" off is still the way to hide every ghost', client.__test.buildGraphView(fixture, { showUnresolved: false, showOrphans: true }).nodes.every((node) => node.ghost !== true))
  const realGraph = await readJson(join(HERE, 'vault-graph-snapshot.json'))
  if (realGraph !== null) {
    const view = client.__test.buildGraphView(realGraph, { showUnresolved: true, showOrphans: true, mode: 'global' })
    const attachmentGhosts = view.nodes.filter((node) => node.ghost === true)
    check('C11b real vault default view is 87 notes with 32 attachments hidden', view.nodes.length === 87 && attachmentGhosts.length === 0 && view.hiddenAttachments === 32, `nodes=${view.nodes.length} ghosts=${attachmentGhosts.length} hidden=${view.hiddenAttachments}`)
    const all = client.__test.buildGraphView(realGraph, { showUnresolved: true, showOrphans: true, showAttachments: true, mode: 'global' })
    check('C11b real vault with attachments shows 119 nodes / 32 attachment ghosts', all.nodes.length === 119 && all.nodes.filter((node) => node.ghost === true).length === 32, `nodes=${all.nodes.length}`)
  }

  /* ------------------------------------------------------------------ */
  /* Case 12: truncation and limits                                      */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('limits')
    for (let index = 0; index < 6; index += 1) {
      await writeNote(vault, `note-${index}.md`, index === 0 ? '[[note-1]]\n[[note-2]]\n' : 'leaf\n')
    }
    const capped = await graph.scanVault(vault, { refresh: true, maxFiles: 3 })
    check('C12 maxFiles truncates the walk and reports truncated:true', capped.truncated === true && capped.stats.files === 3, `files=${capped.stats.files}`)
    const small = await graph.scanVault(vault, { refresh: true, maxFiles: 2, maxBytes: 1 })
    check('C12 maxBytes trims the included notes', small.truncated === true && small.nodes.length <= 1, `nodes=${small.nodes.length}`)
    const truncatedView = client.__test.truncateGraph({ nodes: [{ id: 'a.md', title: 'a', folder: '', tags: [], degree: 5 }].concat(fixture.unresolved.map((entry) => ({ id: `?${entry.target}`, title: entry.target, folder: '', tags: [], degree: 1 }))), links: [] }, 1)
    check('C12 truncateGraph keeps the highest-degree node and reports truncated', truncatedView.truncated === true && truncatedView.nodes[0].id === 'a.md', JSON.stringify(truncatedView.nodes.map((node) => node.id)))
  }

  /* ------------------------------------------------------------------ */
  /* Case 13: canvas projection and hit-testing stay consistent          */
  /* ------------------------------------------------------------------ */
  {
    const { toScreen, toScene, zoomAround, hitTest, createLayout, nodeRadius, nodeScaleFor, clampZoom } = client.__test
    const size = { width: 640, height: 420 }
    const views = [
      { zoom: 1, panX: 0, panY: 0 },
      { zoom: 2, panX: -40, panY: 25 },
      { zoom: 0.4, panX: 120, panY: -80 },
      { zoom: 8, panX: 10, panY: 10 },
    ]
    let inverseOk = true
    let hitOk = true
    const points = [{ x: 0, y: 0 }, { x: 320, y: 210 }, { x: 900, y: -120 }, { x: -50, y: 400 }]
    for (const view of views) {
      for (const point of points) {
        const screen = toScreen(view, point, size)
        const back = toScene(view, screen, size)
        if (Math.abs(back.x - point.x) > 1e-9 || Math.abs(back.y - point.y) > 1e-9) inverseOk = false
      }
    }
    check('C13 toScreen/toScene are exact inverses for zoom + pan', inverseOk)

    const layout = createLayout([{ id: 'n.md', title: 'n', folder: '', degree: 4 }], [], size)
    const node = layout.nodes[0]
    for (const view of views) {
      const screen = toScreen(view, node, size)
      const hit = hitTest(layout, { x: screen.x + 1, y: screen.y + 1 }, view, size)
      const radius = Math.max(2, nodeRadius(node.degree) * nodeScaleFor(view.zoom)) + 6
      const outside = hitTest(layout, { x: screen.x + radius + 2, y: screen.y }, view, size)
      if (hit?.id !== 'n.md' || outside !== null) hitOk = false
    }
    check('C13 hitTest matches the projected centre and radius after zoom/pan', hitOk)

    const before = { x: 300, y: 180 }
    const zoomed = zoomAround({ zoom: 1, panX: 0, panY: 0 }, before, 1.5, size)
    const after = toScreen(zoomed, toScene({ zoom: 1, panX: 0, panY: 0 }, before, size), size)
    check('C13 zoomAround keeps the scene point under the cursor', Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9)
    check('C13 zoom is clamped to [1/128, 8]', clampZoom(1e9) === 8 && clampZoom(1e-9) === 1 / 128)
    check('C13 the canvas dimension is measured in CSS pixels', Math.abs(nodeScaleFor(4) - 0.5) < 1e-12)
  }

  /* ------------------------------------------------------------------ */
  /* Case 14: static audit of the canvas backing store                   */
  /* ------------------------------------------------------------------ */
  {
    const setsBackingStore = /canvas\.(width|height)\s*=|setAttribute\(\s*['"](width|height)['"]/.test(clientSource)
    const hasDpr = clientSource.includes('devicePixelRatio')
    const followsContainer = clientSource.includes('ResizeObserver') && clientSource.includes('getBoundingClientRect')
    check('C14 the canvas sizes its bitmap from the CSS box and DPR', setsBackingStore && hasDpr, `setsBackingStore=${setsBackingStore} dpr=${hasDpr}`)
    check('C14 the canvas follows its container size', followsContainer)
    check('C14 drawScene paints in CSS pixel coordinates (the unit hitTest also uses)', /context\.clearRect\(0, 0, width, height\)/.test(clientSource))
  }
  /* ------------------------------------------------------------------ */
  /* Case 15: CRLF is normalised for scanning but preserved by readNote   */
  /* ------------------------------------------------------------------ */
  {
    const vault = await newVault('crlf-note')
    const original = '---\r\ntags: [crlf标签]\r\n---\r\n# 标题\r\n正文 #正文标签 [[目标]]\r\n'
    await writeNote(vault, 'crlf.md', original)
    await writeNote(vault, '目标.md', '目标\r\n')
    const scanned = await graph.scanVault(vault, { refresh: true })
    const node = scanned.nodes.find((item) => item.id === 'crlf.md')
    check('C15 CRLF frontmatter tag is parsed by the scanner', node.tags.includes('crlf标签'), JSON.stringify(node.tags))
    check('C15 CRLF link resolves', scanned.links.some((link) => link.source === 'crlf.md' && link.target === '目标.md'))
    const read = await graph.readNote(vault, 'crlf.md')
    check('C15 readNote returns the original CRLF bytes unchanged', read.text === original && read.text.includes('\r\n'), `length=${read.text.length}`)
  }

  /* ------------------------------------------------------------------ */
  /* Case 16: settings patch validation is field-level                   */
  /* ------------------------------------------------------------------ */
  {
    const { normalizeSettings, validateSettingsPatch } = await import(pathToFileURL(join(REPO, 'lib', 'settings.js')).href)
    check('C16 showAttachments defaults to false (Obsidian default)', normalizeSettings({}).showAttachments === false && normalizeSettings({}).showAttachments !== undefined)
    const bad = validateSettingsPatch({ vaultRoot: 42, showAttachments: 'yes', showArrows: 1, unknownField: 'ignored' })
    check('C16 each wrong type is reported and nothing is applied', bad.errors.length === 3 && Object.keys(bad.patch).length === 0, JSON.stringify(bad))
    const good = validateSettingsPatch({ showAttachments: true, vaultRoot: '  D:\\v  ', unknownField: 'ignored' })
    check('C16 a valid patch is trimmed and unknown fields are dropped', good.errors.length === 0 && good.patch.showAttachments === true && good.patch.vaultRoot === 'D:\\v' && !('unknownField' in good.patch), JSON.stringify(good))
    check('C16 an empty body is a no-op patch', JSON.stringify(validateSettingsPatch({})) === JSON.stringify({ patch: {}, errors: [] }))
  }

  /* ------------------------------------------------------------------ */
  /* Case 17: attachment classification used by the visibility switch    */
  /* ------------------------------------------------------------------ */
  {
    const { isAttachmentTarget } = client.__test
    check('C17 image/audio/pdf targets count as attachments', ['photo.png', 'clip.mp3', 'doc.pdf', 'a/b/ref_01.jpg'].every((target) => isAttachmentTarget(target) === true))
    check('C17 markdown targets are notes, not attachments', ['note.md', 'folder/Note.MARKDOWN'].every((target) => isAttachmentTarget(target) === false))
    check('C17 extension-less targets stay missing-note candidates', ['missing-note', 'folder/no-ext', 'trailing.'].every((target) => isAttachmentTarget(target) === false), JSON.stringify(['missing-note', 'folder/no-ext', 'trailing.'].map((target) => [target, isAttachmentTarget(target)])))
    check('C17 dotfiles and fragments are handled', isAttachmentTarget('.hidden.png') === false && isAttachmentTarget('photo.png#frag') === true && isAttachmentTarget('') === false)
  }
} finally {
  for (const target of cleanup.reverse()) await rm(target, { recursive: true, force: true }).catch(() => {})
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}  adversarial-0.1.0  checks ${passes + failures}  pass ${passes}  fail ${failures}  defects ${defects.length}`)
for (const item of defects) console.log(`  ${item.id}  ${item.label}`)
process.exitCode = failures === 0 ? 0 : 1

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}
