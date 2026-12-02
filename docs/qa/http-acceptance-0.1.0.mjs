// Independent HTTP acceptance for dsh-graph-view 0.1.0 against the running DSH host.
//
//   node docs/qa/http-acceptance-0.1.0.mjs
//
// Read-only against the vault. The only write is a /settings POST round-trip that is
// restored to the exact pre-test values; if the settings file did not exist before the
// run, it is removed again so the user's profile is left untouched.
import { existsSync, unlinkSync, readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const BASE = process.env.DSH_BASE ?? 'http://127.0.0.1:61601'
const PREFIX = `${BASE}/plugins/dsh-graph-view`
const ORIGIN = new URL(BASE).origin
const VAULT = process.env.DSH_VAULT ?? 'D:\\阿里云盘同步盘\\liqiang_obsidan'

let passes = 0
let failures = 0
const results = []
const check = (label, condition, detail = '') => {
  if (condition) passes += 1
  else failures += 1
  results.push({ label, ok: condition === true, detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}

const req = async (path, init = {}) => {
  const started = performance.now()
  const response = await fetch(`${PREFIX}${path}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* plain-text error body */
  }
  return { status: response.status, headers: response.headers, json, text, ms: performance.now() - started }
}
const q = (value) => encodeURIComponent(value)
const note = (root, path) => req(`/note?root=${q(root)}&path=${q(path)}`)
const postSettings = (body, headers = {}) => req('/settings', {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

/* ------------------------------------------------------------------ */
/* 0. Baseline                                                         */
/* ------------------------------------------------------------------ */
const settingsPathGuess = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugin-data', 'dsh-graph-view', 'settings.json')
const settingsExistedBefore = existsSync(settingsPathGuess)
const originalSettings = await req('/settings')
check('/settings GET returns defaults', originalSettings.status === 200 && originalSettings.json?.showUnresolved === true && originalSettings.json?.showAttachments === false, JSON.stringify(originalSettings.json))
const original = originalSettings.json

const info = await req('/info')
check('/info names the plugin and route prefix', info.status === 200 && info.json?.name === 'dsh-graph-view' && info.json?.routePrefix === '/plugins/dsh-graph-view', JSON.stringify({ status: info.status, version: info.json?.version }))
check('/info exposes scan limits', info.json?.limits?.maxFiles === 4000 && info.json?.limits?.maxNoteBytes === 307200, JSON.stringify(info.json?.limits))

const vaults = await req('/vaults')
const vaultList = Array.isArray(vaults.json?.vaults) ? vaults.json.vaults : []
check('/vaults lists the user vault', vaults.status === 200 && vaultList.some((item) => item.path === VAULT), JSON.stringify(vaultList))

/* ------------------------------------------------------------------ */
/* 1. Graph scan, statistics, sorting, cache                           */
/* ------------------------------------------------------------------ */
const first = await req(`/graph?root=${q(VAULT)}&refresh=1`)
const payload = first.json
check('/graph returns 200 with a payload', first.status === 200 && payload !== null, `status=${first.status} bytes=${first.text.length}`)
const stats = payload?.stats ?? {}
// The vault is live user data: exact counts drift when notes/tags are added.
// Structural invariants stay strict; ranges only guard against a broken scan.
check('/graph stats look like the live vault (87-120 notes, 100+ links, 18+ tags, 25+ unresolved)',
  stats.notes >= 87 && stats.notes <= 120 && stats.links >= 100 && stats.tags >= 18
  && (payload?.unresolved ?? []).length >= 25, JSON.stringify({ stats, unresolved: (payload?.unresolved ?? []).length }))
check('/graph stats and payload agree', stats.notes === (payload?.nodes ?? []).length && stats.links === (payload?.links ?? []).length, JSON.stringify(stats))
check('/graph is not truncated', payload?.truncated === false, `truncated=${payload?.truncated}`)
check('/graph nodes.length === stats.notes', (payload?.nodes ?? []).length === stats.notes)
check('/graph links.length === stats.links', (payload?.links ?? []).length === stats.links)
const ids = (payload?.nodes ?? []).map((node) => node.id)
check('/graph nodes are sorted by id', ids.every((id, index) => index === 0 || ids[index - 1] <= id))
const linkKeys = (payload?.links ?? []).map((link) => `${link.source}\u0000${link.target}\u0000${link.kind}`)
check('/graph links are sorted', linkKeys.every((key, index) => index === 0 || linkKeys[index - 1] <= key))
const unresolvedKeys = (payload?.unresolved ?? []).map((entry) => `${entry.source}\u0000${entry.target}`)
check('/graph unresolved entries are sorted', unresolvedKeys.every((key, index) => index === 0 || unresolvedKeys[index - 1] <= key))

const cached = await req(`/graph?root=${q(VAULT)}`)
const cachedAgain = await req(`/graph?root=${q(VAULT)}`)
check('/graph cache serves an identical payload', JSON.stringify(cached.json) === JSON.stringify(payload) && JSON.stringify(cachedAgain.json) === JSON.stringify(payload))
check('/graph refresh=1 rescans (slower than a cache hit)', first.ms >= cachedAgain.ms, `refresh=${first.ms.toFixed(1)}ms cached=${cachedAgain.ms.toFixed(1)}ms`)
console.log(`INFO  scan timing: refresh=${first.ms.toFixed(1)}ms cached=${cachedAgain.ms.toFixed(1)}ms`)

/* ------------------------------------------------------------------ */
/* 2. Real-vault link resolution spot checks                           */
/* ------------------------------------------------------------------ */
const links = payload?.links ?? []
const unresolved = payload?.unresolved ?? []
const findLink = (source, fragment) => links.find((link) => link.source === source && link.target.includes(fragment))
check('sample 1: Chinese path [[灵动AI一人公司实战营-IP课01_课程笔记]] resolves', findLink('IP课/01/README.md', '灵动AI一人公司实战营-IP课01_课程笔记')?.target === 'IP课/01/灵动AI一人公司实战营-IP课01_课程笔记.md', findLink('IP课/01/README.md', '灵动AI一人公司实战营-IP课01_课程笔记')?.target ?? '')
check('sample 2: table alias [[note\\|alias]] resolves to the note (alias stripped)', findLink('IP课/IP课中资料.md', '灵动AI一人公司实战营-IP课01_转写全文')?.target === 'IP课/01/灵动AI一人公司实战营-IP课01_转写全文.md', findLink('IP课/IP课中资料.md', '灵动AI一人公司实战营-IP课01_转写全文')?.target ?? '')
const embedEntry = unresolved.find((entry) => entry.source === 'Clippings/DeepSeek-2026-09-19-1357.md' && entry.target === 'Pasted image 20260919135814.png')
check('sample 3: ![[attachment.png]] becomes an unresolved embed', embedEntry?.kind === 'embed', JSON.stringify(embedEntry))
const embedTarget = 'ref_01_front_004.jpg'
const embedEntries = unresolved.filter((entry) => entry.source === '【AI影视创作】/AI影视作业/第七天作业：角色一致性练习.md' && entry.target === embedTarget)
check('sample 4: a repeated embed is reported once per source', embedEntries.length === 1 && embedEntries[0].kind === 'embed', `entries=${embedEntries.length}`)
const tags = payload?.nodes?.find((node) => node.id === 'IP课/01/README.md')?.tags ?? []
check('sample 5: frontmatter tags are collected (IP课 / MOC / 索引)', tags.includes('IP课') && tags.includes('MOC') && tags.includes('索引'), JSON.stringify(tags))
const attachmentKinds = {}
for (const entry of unresolved) {
  const match = /\.([A-Za-z0-9]+)$/.exec(entry.target)
  attachmentKinds[match ? match[1].toLowerCase() : '(no-ext)'] = (attachmentKinds[match ? match[1].toLowerCase() : '(no-ext)'] ?? 0) + 1
}
check('all 32 unresolved targets are non-markdown attachments', Object.keys(attachmentKinds).every((ext) => ext !== 'md'), JSON.stringify(attachmentKinds))
const nonEmbed = unresolved.filter((entry) => entry.kind !== 'embed')
check('31 unresolved are embeds, 1 is a plain attachment link (mp3)', nonEmbed.length === 1 && nonEmbed[0].target.endsWith('.mp3'), JSON.stringify(nonEmbed))

/* ------------------------------------------------------------------ */
/* 3. /note: happy path, containment, type and existence               */
/* ------------------------------------------------------------------ */
const sampleNote = payload?.nodes?.[0]?.id ?? ''
const opened = await note(VAULT, sampleNote)
check('/note opens a real note', opened.status === 200 && opened.json?.path === sampleNote && typeof opened.json?.text === 'string', `status=${opened.status} path=${opened.json?.path}`)
check('/note returns size and mtime', Number(opened.json?.size) > 0 && Number(opened.json?.mtimeMs) > 0)

const traversal = await note(VAULT, '../outside.md')
check('/note rejects ".." traversal with 403', traversal.status === 403 && traversal.json?.error === 'outside-root', JSON.stringify(traversal.json))
const traversalBackslash = await note(VAULT, '..\\..\\secret.md')
check('/note rejects backslash traversal with 403', traversalBackslash.status === 403, JSON.stringify(traversalBackslash.json))
const outsideAbsolute = await note(VAULT, 'C:\\Windows\\win.ini.md')
check('/note rejects an absolute path outside the root with 403', outsideAbsolute.status === 403 && outsideAbsolute.json?.error === 'outside-root', JSON.stringify(outsideAbsolute.json))
const insideAbsolute = await note(VAULT, join(VAULT, sampleNote))
check('/note accepts an absolute path inside the root', insideAbsolute.status === 200 && insideAbsolute.json?.path === sampleNote, `status=${insideAbsolute.status}`)
const nonMarkdown = await note(VAULT, 'image.png')
check('/note rejects non-markdown with 400', nonMarkdown.status === 400 && nonMarkdown.json?.error === 'not-markdown', JSON.stringify(nonMarkdown.json))
const missing = await note(VAULT, 'definitely-missing-note.md')
check('/note reports a missing note with 404', missing.status === 404 && missing.json?.error === 'not-found', JSON.stringify(missing.json))
const emptyPath = await note(VAULT, '')
check('/note rejects an empty path with 400', emptyPath.status === 400 && emptyPath.json?.error === 'invalid-request', JSON.stringify(emptyPath.json))
const fakeRoot = await note('C:\\definitely-missing-root', sampleNote)
check('/note rejects a missing root with 400', fakeRoot.status === 400 && fakeRoot.json?.error === 'invalid-root', JSON.stringify(fakeRoot.json))

/* ------------------------------------------------------------------ */
/* 4. /graph input validation                                          */
/* ------------------------------------------------------------------ */
const relativeRoot = await req('/graph?root=relative/path')
check('/graph rejects a relative root with 400', relativeRoot.status === 400 && relativeRoot.json?.error === 'invalid-root', JSON.stringify(relativeRoot.json))
const missingRoot = await req('/graph?root=C%3A%5Cdefinitely-missing-root')
check('/graph rejects a missing root with 400', missingRoot.status === 400, JSON.stringify(missingRoot.json))
const fileRoot = await req(`/graph?root=${q(join(VAULT, payload?.nodes?.[0]?.id ?? 'x.md'))}`)
check('/graph rejects a file as root with 400', fileRoot.status === 400, JSON.stringify(fileRoot.json))

/* ------------------------------------------------------------------ */
/* 5. /settings round-trip, validation, origin                         */
/* ------------------------------------------------------------------ */
const changed = await postSettings({ vaultRoot: VAULT, showUnresolved: false, showOrphans: false, showArrows: true })
check('/settings POST persists a new root', changed.status === 200 && changed.json?.vaultRoot === VAULT && changed.json?.vaultRootValid === true, JSON.stringify(changed.json))
const reread = await req('/settings')
check('/settings GET reflects the saved values', reread.status === 200 && reread.json?.showUnresolved === false && reread.json?.showArrows === true && reread.json?.resolvedRoot === VAULT, JSON.stringify(reread.json))

const crossOrigin = await postSettings({ vaultRoot: VAULT }, { origin: 'http://evil.example' })
check('/settings POST rejects a cross-origin request with 403', crossOrigin.status === 403 && crossOrigin.json?.error === 'origin-rejected', JSON.stringify(crossOrigin.json))

const noOrigin = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vaultRoot: VAULT }) })
check('/settings POST without Origin is rejected with 403', noOrigin.status === 403 && noOrigin.json?.error === 'origin-rejected', JSON.stringify(noOrigin.json))
const nullOrigin = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ vaultRoot: VAULT }) })
check('/settings POST with a "null" Origin is rejected with 403', nullOrigin.status === 403 && nullOrigin.json?.error === 'origin-rejected', JSON.stringify(nullOrigin.json))
const badOrigin = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'file:///etc/passwd' }, body: JSON.stringify({ vaultRoot: VAULT }) })
check('/settings POST with a non-http Origin is rejected with 403', badOrigin.status === 403, JSON.stringify(badOrigin.json))
const forgedDesktop = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'dsh-auth-probe=1' }, body: JSON.stringify({ vaultRoot: VAULT }) })
check('/settings POST rejects a bare auth cookie without renderer metadata', forgedDesktop.status === 403 && forgedDesktop.json?.error === 'origin-rejected', JSON.stringify(forgedDesktop.json))
const desktopMarker = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'dsh-auth-probe=1', 'x-dsh-graph-view-csrf': '1' }, body: '{}' })
check('/settings POST admits only the marked desktop forward without Origin', desktopMarker.status === 200, JSON.stringify(desktopMarker.json))

const malformed = await postSettings('{')
check('/settings POST rejects malformed JSON with 400', malformed.status === 400 && malformed.json?.error === 'invalid-request', JSON.stringify(malformed.json))
const arrayBody = await postSettings('[]')
check('/settings POST rejects a non-object body with 400', arrayBody.status === 400, JSON.stringify(arrayBody.json))
const tooLarge = await postSettings(JSON.stringify({ vaultRoot: 'x'.repeat(20 * 1024) }))
check('/settings POST rejects a body over 16 KiB with 413', tooLarge.status === 413 && tooLarge.json?.error === 'too-large', JSON.stringify(tooLarge.json))
const normalized = await postSettings({ showUnresolved: 'yes', showArrows: 1, vaultRoot: 42 })
// Field-level validation: a bad PATCH is rejected with a 400 naming the fields, and the
// stored values stay exactly as they were (no silent reset to the built-in defaults).
check('/settings POST rejects invalid field types with 400 invalid-settings', normalized.status === 400 && normalized.json?.error === 'invalid-settings' && /showUnresolved/.test(normalized.json?.message ?? '') && /vaultRoot/.test(normalized.json?.message ?? ''), JSON.stringify(normalized.json))
const afterInvalid = await req('/settings')
check('/settings POST keeps the stored values after a 400', afterInvalid.status === 200 && afterInvalid.json?.vaultRoot === VAULT && afterInvalid.json?.showUnresolved === false && afterInvalid.json?.showArrows === true, JSON.stringify(afterInvalid.json))
const unknownField = await postSettings({ showAttachments: true, nonsense: 'ignored' })
check('/settings POST ignores unknown fields and accepts a valid boolean', unknownField.status === 200 && unknownField.json?.showAttachments === true && !('nonsense' in (unknownField.json ?? {})), JSON.stringify(unknownField.json))
const emptyBody = await req('/settings', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: '' })
check('/settings POST accepts an empty body as a no-op merge', emptyBody.status === 200, JSON.stringify(emptyBody.json))

/* ------------------------------------------------------------------ */
/* 6. Method contract                                                 */
/* ------------------------------------------------------------------ */
const methodGraph = await req(`/graph?root=${q(VAULT)}`, { method: 'POST' })
check('POST /graph returns 405 with Allow: GET', methodGraph.status === 405 && methodGraph.headers.get('allow') === 'GET', JSON.stringify(methodGraph.json))
const methodNote = await req(`/note?root=${q(VAULT)}&path=${q(sampleNote)}`, { method: 'DELETE' })
check('DELETE /note returns 405', methodNote.status === 405, JSON.stringify(methodNote.json))
const methodInfo = await req('/info', { method: 'PUT' })
check('PUT /info returns 405', methodInfo.status === 405, JSON.stringify(methodInfo.json))
const methodVaults = await req('/vaults', { method: 'POST' })
check('POST /vaults returns 405', methodVaults.status === 405, JSON.stringify(methodVaults.json))
const methodSettings = await req('/settings', { method: 'PUT', headers: { origin: ORIGIN } })
check('PUT /settings returns 405 with Allow: GET, POST', methodSettings.status === 405 && methodSettings.headers.get('allow') === 'GET, POST', JSON.stringify(methodSettings.json))

/* ------------------------------------------------------------------ */
/* 7. Restore                                                         */
/* ------------------------------------------------------------------ */
const restored = await postSettings({
  vaultRoot: original?.vaultRoot ?? '',
  showUnresolved: original?.showUnresolved !== false,
  showOrphans: original?.showOrphans !== false,
  showArrows: original?.showArrows === true,
  showAttachments: original?.showAttachments === true,
})
const after = await req('/settings')
check('/settings restored to the pre-test values', after.status === 200 && after.json?.vaultRoot === (original?.vaultRoot ?? '') && after.json?.showUnresolved === (original?.showUnresolved !== false) && after.json?.showArrows === (original?.showArrows === true) && after.json?.showAttachments === (original?.showAttachments === true), JSON.stringify(after.json))
if (!settingsExistedBefore) {
  const path = findSettingsFile()
  if (path !== null) {
    unlinkSync(path)
    console.log(`INFO  removed the settings file created by this run: ${path}`)
    try {
      rmdirSync(join(path, '..'))
      console.log('INFO  removed the empty plugin-data directory created by this run')
    } catch {
      /* the directory had other files */
    }
  }
}

function findSettingsFile() {
  const candidates = [
    settingsPathGuess,
    join(homedir(), '.dsh', 'plugin-data', 'dsh-graph-view', 'settings.json'),
  ]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  try {
    const profile = join(homedir(), '.dsh', 'profiles')
    for (const name of readdirSync(profile)) {
      const candidate = join(profile, name, 'plugin-data', 'dsh-graph-view', 'settings.json')
      if (existsSync(candidate)) return candidate
    }
  } catch {
    /* no profile directory */
  }
  return null
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}  http-acceptance  checks ${passes + failures}  pass ${passes}  fail ${failures}`)
console.log(`INFO  settingsExistedBefore=${settingsExistedBefore} settingsPath=${settingsPathGuess}`)
process.exitCode = failures === 0 ? 0 : 1
