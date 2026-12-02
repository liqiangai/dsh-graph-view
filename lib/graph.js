// Vault scanning for the graph panel: walk a folder of Markdown notes, parse
// [[wikilinks]], ![[embeds]], frontmatter and body tags, resolve link targets and
// return a stable node/link graph. The vault is only read, never written.
import { readFile, readdir, stat } from 'node:fs/promises'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const MAX_FILES = 4000
export const MAX_BYTES = 32 * 1024 * 1024
export const MAX_NOTE_BYTES = 300 * 1024
export const CACHE_TTL_MS = 5000
// Obsidian hides dot-directories; the named folders below are also skipped explicitly
// (and `node_modules` is not a note folder in any vault).
export const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules'])

const MARKDOWN = /\.md$/i
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

/** Typed failure the route layer turns into a JSON error with a status code. */
export class GraphError extends Error {
  constructor(code, message, status) {
    super(message)
    this.name = 'GraphError'
    this.code = code
    this.status = status
  }
}

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

function foldPath(value) {
  return CASE_INSENSITIVE_FS ? value.toLowerCase() : value
}

/** Resolve a client-supplied root, or null unless it is an absolute existing directory. */
export function resolveRoot(input) {
  if (typeof input !== 'string' || input.trim() === '') return null
  if (!isAbsolute(input.trim())) return null
  const resolved = resolve(input.trim())
  try {
    if (!statSync(resolved).isDirectory()) return null
  } catch {
    return null
  }
  return resolved
}

/** Relative path with forward slashes, as the browser sees it. */
export function toRelative(root, target) {
  return relative(resolve(root), target).split(sep).join('/')
}

/** True when `target` (which must exist) really lives inside `root` after symlink resolution. */
export function isInsideReal(root, target) {
  try {
    const realRoot = foldPath(realpathSync(root))
    const realTarget = foldPath(realpathSync(target))
    return realTarget === realRoot || realTarget.startsWith(realRoot + sep)
  } catch {
    return false
  }
}

/** True when any path segment is `..` (either separator). */
export function hasParentSegment(value) {
  return String(value ?? '').replace(/\\/g, '/').split('/').some((segment) => segment === '..')
}

/** Join a root-relative path under the root, refusing traversal and absolute input. */
export function joinUnderRoot(root, relPath) {
  const text = typeof relPath === 'string' ? relPath.replace(/\\/g, '/').trim() : ''
  if (text === '') return null
  if (hasParentSegment(text)) return null
  if (isAbsolute(text) || /^[A-Za-z]:/.test(text)) return null
  const segments = text.split('/').filter((segment) => segment !== '' && segment !== '.')
  const target = resolve(join(resolve(root), ...segments))
  const rel = relative(resolve(root), target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return target
}

/* ------------------------------------------------------------------ */
/* Markdown text helpers                                               */
/* ------------------------------------------------------------------ */

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Parse-only line-ending normalisation. Windows editors and importers write CRLF;
 * a stray `\r` breaks `$`-anchored frontmatter patterns (and `(.*)` cannot match it),
 * which silently dropped every frontmatter tag. `readNote` still returns the original
 * bytes, so only the scanner sees this normalised text.
 */
export function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n')
}

/** Strip fenced code blocks, keeping the line count so frontmatter offsets stay put. */
export function stripFencedBlocks(text) {
  const lines = normalizeLineEndings(text).split('\n')
  const out = new Array(lines.length)
  let fence = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
      if (open === null) {
        out[index] = line
        continue
      }
      // A backtick fence may not carry a backtick in its info string.
      if (open[1][0] === '`' && line.slice(open[0].length).includes('`')) {
        out[index] = line
        continue
      }
      fence = { marker: open[1][0], length: open[1].length }
      out[index] = ''
      continue
    }
    out[index] = ''
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
    if (close !== null && close[1][0] === fence.marker && close[1].length >= fence.length) fence = null
  }
  return out.join('\n')
}

/** Remove inline code spans from one line (CommonMark: matching backtick run). */
export function stripInlineCode(line) {
  const text = String(line ?? '')
  let out = ''
  let index = 0
  while (index < text.length) {
    if (text[index] !== '`') {
      out += text[index]
      index += 1
      continue
    }
    let run = 1
    while (text[index + run] === '`') run += 1
    const marker = '`'.repeat(run)
    let search = index + run
    let end = -1
    while (search < text.length) {
      const hit = text.indexOf(marker, search)
      if (hit === -1) break
      if (text[hit + run] === '`') {
        search = hit + run
        continue
      }
      end = hit
      break
    }
    if (end === -1) {
      out += marker
      index += run
      continue
    }
    out += ' '
    index = end + run
  }
  return out
}

/** Fences and inline code removed in one pass. */
export function stripCode(text) {
  return stripFencedBlocks(text).split('\n').map(stripInlineCode).join('\n')
}

/** Split leading YAML frontmatter from the note body. */
export function splitFrontmatter(text) {
  const source = normalizeLineEndings(String(text ?? '').replace(/^\uFEFF/, ''))
  if (!source.startsWith('---')) return { frontmatter: null, body: source }
  const lines = source.split('\n')
  if (lines[0].trim() !== '---') return { frontmatter: null, body: source }
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (trimmed === '---' || trimmed === '...') {
      return { frontmatter: lines.slice(1, index).join('\n'), body: lines.slice(index + 1).join('\n') }
    }
  }
  return { frontmatter: null, body: source }
}

/** Normalize one tag candidate, or '' when it is not a legal tag. */
export function normalizeTag(raw) {
  let value = String(raw ?? '').trim()
  if (value === '') return ''
  value = value.replace(/^#+/, '')
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1)
  }
  value = value.trim()
  if (value === '') return ''
  if (/^\d+$/.test(value)) return ''
  if (!/^[\p{L}\p{N}_\-/]+$/u.test(value)) return ''
  return value
}

function addTag(list, raw) {
  const value = normalizeTag(raw)
  if (value === '') return
  const lower = value.toLowerCase()
  if (list.some((item) => item.toLowerCase() === lower)) return
  list.push(value)
}

/** Tags declared in YAML frontmatter: `tags: [a, b]`, `tags: a b` and `- a` lists. */
export function parseFrontmatterTags(frontmatter) {
  if (typeof frontmatter !== 'string' || frontmatter === '') return []
  const lines = normalizeLineEndings(frontmatter).split('\n')
  const tags = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*tags?\s*:\s*(.*)$/i.exec(lines[index])
    if (match === null) continue
    let rest = match[1].trim()
    if (rest === '' || rest === '[]') {
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const item = /^\s*-\s*(.+)$/.exec(lines[cursor])
        if (item === null) {
          if (lines[cursor].trim() === '') continue
          break
        }
        addTag(tags, item[1])
      }
      continue
    }
    if (rest.startsWith('[')) {
      const end = rest.lastIndexOf(']')
      if (end > 0) rest = rest.slice(1, end)
    }
    for (const piece of rest.split(/[,\s]+/)) addTag(tags, piece)
  }
  return tags
}

/** Tags written in the body as `#tag`; heading lines and code never count. */
export function parseBodyTags(body) {
  const lines = stripFencedBlocks(body).split('\n')
  const tags = []
  for (const rawLine of lines) {
    if (/^ {0,3}#{1,6}(\s|$)/.test(rawLine)) continue
    const line = stripInlineCode(rawLine)
    const pattern = /#([\p{L}\p{N}_\-/]+)/gu
    let match
    while ((match = pattern.exec(line)) !== null) {
      const before = match.index === 0 ? '' : line[match.index - 1]
      // Only start-of-line, whitespace or prose punctuation may precede a tag: this
      // keeps Markdown link anchors such as [x](#anchor) and URL fragments out.
      if (before !== '' && !/[\s,，。；：、;:!！?？"'`>」】]/.test(before)) continue
      addTag(tags, match[1])
    }
  }
  return tags
}

/**
 * First `|` splits a wikilink alias. Obsidian treats `\|` as the same separator: the
 * backslash only exists so the alias works inside a Markdown table cell.
 */
function splitAlias(inner) {
  const normalized = String(inner ?? '').replace(/\\\|/g, '|')
  const bar = normalized.indexOf('|')
  return bar === -1 ? normalized : normalized.slice(0, bar)
}

/** Every [[target]] / ![[file]] in the body, with fences and inline code ignored. */
export function parseLinks(text) {
  const lines = stripFencedBlocks(normalizeLineEndings(text)).split('\n')
  const links = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripInlineCode(lines[index])
    const pattern = /(!?)\[\[([^[\]\n]+?)\]\]/g
    let match
    while ((match = pattern.exec(line)) !== null) {
      const kind = match[1] === '!' ? 'embed' : 'link'
      let inner = splitAlias(match[2]).replace(/\\(.)/g, '$1')
      const fragment = inner.search(/[#^]/)
      if (fragment !== -1) inner = inner.slice(0, fragment)
      const target = inner.trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (target === '') continue
      links.push({ target, kind, line: index + 1 })
    }
  }
  return links
}

/* ------------------------------------------------------------------ */
/* Target resolution                                                   */
/* ------------------------------------------------------------------ */

function basenameOf(id) {
  const index = id.lastIndexOf('/')
  return index === -1 ? id : id.slice(index + 1)
}

function titleOf(id) {
  const base = basenameOf(id)
  return MARKDOWN.test(base) ? base.slice(0, -3) : base
}

function folderOf(id) {
  const index = id.lastIndexOf('/')
  return index === -1 ? '' : id.slice(0, index)
}

/** Path and basename lookup tables; ambiguous basenames never resolve. */
export function buildVaultIndex(nodes) {
  const byPath = new Map()
  const byBasename = new Map()
  for (const node of nodes) {
    const lower = String(node.id).toLowerCase()
    byPath.set(lower, node.id)
    if (lower.endsWith('.md')) byPath.set(lower.slice(0, -3), node.id)
    const base = basenameOf(lower).replace(/\.md$/, '')
    const list = byBasename.get(base) ?? []
    list.push(node.id)
    byBasename.set(base, list)
  }
  return { byPath, byBasename }
}

/**
 * Resolve one link target against the vault index: exact vault-relative path with
 * `.md`, then path relative to the source note, then a unique basename. Ambiguous or
 * missing targets resolve to null (the caller records them as unresolved).
 */
export function resolveTarget(index, sourceId, target) {
  const raw = String(target ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (raw === '') return null
  const lower = raw.toLowerCase()
  const candidates = [lower, lower.endsWith('.md') ? lower.slice(0, -3) : `${lower}.md`]
  const source = String(sourceId ?? '')
  const folder = folderOf(source)
  if (folder !== '') {
    const dir = folder.toLowerCase()
    candidates.push(`${dir}/${lower}`, `${dir}/${lower.endsWith('.md') ? lower.slice(0, -3) : `${lower}.md`}`)
  }
  for (const candidate of candidates) {
    if (candidate === '') continue
    const hit = index.byPath.get(candidate)
    if (hit !== undefined) return hit
  }
  const base = basenameOf(lower).replace(/\.md$/, '')
  if (base !== '') {
    const list = index.byBasename.get(base)
    if (list !== undefined && list.length === 1) return list[0]
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Vault walk                                                          */
/* ------------------------------------------------------------------ */

function shouldSkipDirectory(name) {
  return name.startsWith('.') || SKIP_DIRS.has(name)
}

function clampLimit(value, fallback, min = 1) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(min, Math.min(fallback, Math.floor(numeric)))
}

async function walkVault(root, maxFiles) {
  const entries = []
  let truncated = false
  let stopped = false
  const stack = [{ dir: root, rel: '' }]
  while (stack.length > 0 && !stopped) {
    const current = stack.pop()
    let listing
    try {
      listing = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    listing.sort((a, b) => compareText(a.name, b.name))
    const children = []
    for (const entry of listing) {
      const name = entry.name
      if (entry.isSymbolicLink()) continue
      const rel = current.rel === '' ? name : `${current.rel}/${name}`
      if (entry.isDirectory()) {
        if (shouldSkipDirectory(name)) continue
        children.push({ dir: join(current.dir, name), rel })
        continue
      }
      if (!entry.isFile()) continue
      if (name.startsWith('.')) continue
      if (!MARKDOWN.test(name)) continue
      if (entries.length >= maxFiles) {
        truncated = true
        stopped = true
        break
      }
      let size = 0
      try {
        size = (await stat(join(current.dir, name))).size
      } catch {
        continue
      }
      entries.push({ rel, abs: join(current.dir, name), size })
    }
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index])
  }
  entries.sort((a, b) => compareText(a.rel, b.rel))
  return { entries, truncated }
}

/* ------------------------------------------------------------------ */
/* Scan                                                                */
/* ------------------------------------------------------------------ */

const cache = new Map()

export function clearCache() {
  cache.clear()
}

/**
 * Scan one vault folder into a graph payload. `root` must be an absolute existing
 * directory. Results are cached for five seconds per (root, limits) pair; pass
 * `refresh: true` to bypass the cache.
 */
export async function scanVault(rootInput, options = {}) {
  const root = resolveRoot(rootInput)
  if (root === null) throw new GraphError('invalid-root', 'Choose an existing absolute directory.', 400)
  const maxFiles = clampLimit(options.maxFiles, MAX_FILES)
  const maxBytes = clampLimit(options.maxBytes, MAX_BYTES, 1)
  const key = `${root}\u0000${maxFiles}\u0000${maxBytes}`
  const cached = cache.get(key)
  if (options.refresh !== true && cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) return cached.value
  const value = await buildGraph(root, maxFiles, maxBytes)
  cache.set(key, { at: Date.now(), value })
  return value
}

async function buildGraph(root, maxFiles, maxBytes) {
  const walked = await walkVault(root, maxFiles)
  let truncated = walked.truncated
  const included = []
  let bytes = 0
  for (const file of walked.entries) {
    if (bytes + file.size > maxBytes) {
      truncated = true
      break
    }
    bytes += file.size
    included.push(file)
  }

  const nodes = included.map((file) => ({
    id: file.rel,
    title: titleOf(file.rel),
    folder: folderOf(file.rel),
    tags: [],
    degree: 0,
    out: 0,
    in: 0,
  }))
  const index = buildVaultIndex(nodes)
  const links = []
  const unresolved = []
  const seenLinks = new Set()
  const seenUnresolved = new Set()
  const tagSet = new Set()

  for (let position = 0; position < included.length; position += 1) {
    const file = included[position]
    const node = nodes[position]
    let text
    try {
      text = (await readFile(file.abs, 'utf8')).replace(/^\uFEFF/, '')
    } catch {
      continue
    }
    const parts = splitFrontmatter(text)
    const tags = []
    for (const tag of parseFrontmatterTags(parts.frontmatter)) addTag(tags, tag)
    for (const tag of parseBodyTags(parts.body)) addTag(tags, tag)
    tags.sort((a, b) => compareText(a.toLowerCase(), b.toLowerCase()))
    node.tags = tags
    for (const tag of tags) tagSet.add(tag)

    for (const link of parseLinks(parts.body)) {
      const targetId = resolveTarget(index, node.id, link.target)
      if (targetId === null) {
        const key = `${node.id}\u0000${link.target}`
        if (!seenUnresolved.has(key)) {
          seenUnresolved.add(key)
          unresolved.push({ source: node.id, target: link.target, kind: link.kind })
        }
        continue
      }
      if (targetId === node.id) continue
      const key = `${node.id}\u0000${targetId}\u0000${link.kind}`
      if (seenLinks.has(key)) continue
      seenLinks.add(key)
      links.push({ source: node.id, target: targetId, kind: link.kind })
    }
  }

  const byId = new Map(nodes.map((node) => [node.id, node]))
  for (const link of links) {
    const source = byId.get(link.source)
    const target = byId.get(link.target)
    if (source === undefined || target === undefined) continue
    source.out += 1
    target.in += 1
  }
  for (const node of nodes) node.degree = node.out + node.in

  nodes.sort((a, b) => compareText(a.id, b.id))
  links.sort((a, b) => compareText(a.source, b.source) || compareText(a.target, b.target) || compareText(a.kind, b.kind))
  unresolved.sort((a, b) => compareText(a.source, b.source) || compareText(a.target, b.target))

  return {
    root,
    nodes,
    links,
    unresolved,
    stats: {
      notes: nodes.length,
      links: links.length,
      tags: tagSet.size,
      files: walked.entries.length,
    },
    truncated,
  }
}

/* ------------------------------------------------------------------ */
/* Note read                                                           */
/* ------------------------------------------------------------------ */

const MAX_NOTE_TITLE = 200

/** Read one `.md` note inside the vault; rejects traversal, non-Markdown and >300 KB. */
export async function readNote(rootInput, pathInput) {
  const root = resolveRoot(rootInput)
  if (root === null) throw new GraphError('invalid-root', 'Choose an existing absolute directory.', 400)
  const raw = typeof pathInput === 'string' ? pathInput.trim() : ''
  if (raw === '') throw new GraphError('invalid-request', 'A note path is required.', 400)
  if (!MARKDOWN.test(raw)) throw new GraphError('not-markdown', 'Only .md notes can be opened.', 400)
  let target
  if (isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    target = resolve(raw)
    const rel = relative(root, target)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new GraphError('outside-root', 'That note is outside the vault root.', 403)
    }
  } else {
    if (hasParentSegment(raw)) throw new GraphError('outside-root', 'The note path may not contain "..".', 403)
    target = joinUnderRoot(root, raw)
    if (target === null) throw new GraphError('outside-root', 'That note is outside the vault root.', 403)
  }
  let stats
  try {
    stats = await stat(target)
  } catch {
    throw new GraphError('not-found', 'That note does not exist.', 404)
  }
  if (!stats.isFile()) throw new GraphError('not-found', 'That note does not exist.', 404)
  // Existence first (404), then a realpath containment check that catches symlink escapes.
  if (!isInsideReal(root, target)) throw new GraphError('outside-root', 'That note is outside the vault root.', 403)
  if (stats.size > MAX_NOTE_BYTES) throw new GraphError('too-large', 'That note is larger than 300 KB.', 413)
  const text = (await readFile(target, 'utf8')).replace(/^\uFEFF/, '')
  const rel = toRelative(root, target)
  return {
    path: rel,
    title: titleOf(rel).slice(0, MAX_NOTE_TITLE),
    text,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
  }
}
