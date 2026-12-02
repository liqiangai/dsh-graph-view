// Same-origin HTTP surface for the graph panel: vault scanning, one note read, the
// Obsidian vault registry, settings and server info. Every request carries its own
// root (the absolute vault directory the client wants to graph).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CACHE_TTL_MS,
  GraphError,
  MAX_BYTES,
  MAX_FILES,
  MAX_NOTE_BYTES,
  readNote,
  resolveRoot,
  scanVault,
} from './graph.js'
import { SettingsStore, validateSettingsPatch } from './settings.js'

export const ROUTE_PREFIX = '/plugins/dsh-graph-view'
const MAX_BODY_BYTES = 16 * 1024
const PACKAGE_NAME = 'dsh-graph-view'

const VERSION = (() => {
  try {
    const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new GraphError('too-large', 'The request body is too large.', 413)
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    throw new GraphError('invalid-request', 'Expected a JSON object body.', 400)
  }
}

/**
 * The request's own origin, derived from the Host header. Used as a fallback when the
 * web server does not expose its origin (bare test servers, reverse proxies).
 */
function hostOrigin(req) {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : ''
  if (host === '') return ''
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase()
  return `${forwarded === 'https' ? 'https' : 'http'}://${host}`
}

const AUTH_COOKIE_PREFIX = 'dsh-auth-'
/** Marker the plugin's own browser half adds to writes (see client `requestJson`). */
const CSRF_HEADER = 'x-dsh-graph-view-csrf'

/** True when the request carries the web server's own `dsh-auth-*` session cookie. */
function hasAuthCookie(req) {
  const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : ''
  if (cookie === '') return false
  return cookie.split(';').some((segment) => segment.trim().startsWith(AUTH_COOKIE_PREFIX))
}

/**
 * DSH Desktop draws the app from the privileged `dsh-app://app` document and proxies
 * Host API calls itself: `forwardWebRequest` deletes `origin` (and `cookie`, then sets
 * the Host auth cookie) before fetching the Host. Such a request therefore proves
 * same-origin-ness through the Host session cookie plus either the plugin's own
 * non-preflighted marker header or the renderer's Fetch metadata. Only that trusted
 * transport is admitted without Origin; anything else (curl, cross-site form post,
 * sandboxed frame) is rejected.
 */
function desktopForwardedRequest(req) {
  if (!hasAuthCookie(req)) return false
  if (hostOrigin(req) === '') return false
  const marker = req.headers[CSRF_HEADER]
  if (typeof marker === 'string' && marker.trim() !== '') return true
  // A Chromium `fetch()` carries both Fetch metadata headers; a bare HTTP client (or
  // Node's `fetch`, which only adds `sec-fetch-mode`) does not.
  return typeof req.headers['sec-fetch-mode'] === 'string' && req.headers['sec-fetch-mode'].trim() !== ''
    && typeof req.headers['sec-fetch-dest'] === 'string' && req.headers['sec-fetch-dest'].trim() !== ''
}

/**
 * A state-changing request must prove it comes from the page the host serves: the
 * Origin header, when present, must match the server origin or the request Host.
 * A missing Origin is only trusted for DSH Desktop's authenticated forward; a plain
 * Origin-less request (curl, cross-site form post, sandboxed frame) is rejected.
 */
function requestAllowed(req, origin) {
  const header = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : ''
  if (header === '') return desktopForwardedRequest(req)
  let parsed
  try {
    parsed = new URL(header)
  } catch {
    return false
  }
  if (parsed.origin === 'null') return false
  const candidates = []
  if (typeof origin === 'string' && origin !== '') candidates.push(origin)
  const host = hostOrigin(req)
  if (host !== '') candidates.push(host)
  if (candidates.length === 0) return false
  for (const candidate of candidates) {
    try {
      if (parsed.origin === new URL(candidate).origin) return true
    } catch {
      /* try the next candidate */
    }
  }
  return false
}

function requireRoot(value) {
  const root = resolveRoot(value)
  if (root === null) throw new GraphError('invalid-root', 'Choose an existing absolute directory.', 400)
  return root
}

/** The Obsidian desktop registry file, or null when the app has never run here. */
export function obsidianConfigPath() {
  const candidates = []
  if (process.platform === 'win32') {
    // Windows deployments are governed by %APPDATA%; a missing file means "no vaults".
    const appData = typeof process.env.APPDATA === 'string' && process.env.APPDATA.trim() !== ''
      ? process.env.APPDATA.trim()
      : join(homedir(), 'AppData', 'Roaming')
    candidates.push(join(appData, 'obsidian', 'obsidian.json'))
  } else if (process.platform === 'darwin') {
    candidates.push(join(homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json'))
  } else {
    candidates.push(join(homedir(), '.config', 'obsidian', 'obsidian.json'))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Vaults registered in Obsidian's desktop config, limited to directories that exist
 * on this machine. A missing or malformed config is an empty list, never an error.
 */
export function listVaults() {
  const configPath = obsidianConfigPath()
  if (configPath === null) return { configPath: null, vaults: [] }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return { configPath, vaults: [] }
  }
  const registry = parsed !== null && typeof parsed === 'object' ? parsed.vaults : null
  if (registry === null || typeof registry !== 'object') return { configPath, vaults: [] }
  const vaults = []
  for (const entry of Object.values(registry)) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = typeof entry.path === 'string' ? entry.path.trim() : ''
    if (raw === '') continue
    try {
      if (!statSync(raw).isDirectory()) continue
    } catch {
      continue
    }
    vaults.push({ path: raw, name: basename(raw), open: entry.open === true })
  }
  vaults.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { configPath, vaults }
}

function settingsPayload(settings) {
  const resolved = resolveRoot(settings.vaultRoot)
  return {
    ...settings,
    defaultRoot: process.cwd(),
    resolvedRoot: resolved ?? '',
    vaultRootValid: settings.vaultRoot === '' ? null : resolved !== null,
  }
}

/**
 * Register the plugin routes. `ctx.webServer.register({ kind: 'exact', path, handler })`
 * is the only host API used, so tests can mount the same handlers on a bare server.
 * Returns a disposer that removes every route.
 */
export function registerRoutes(ctx) {
  const disposers = []
  const settings = new SettingsStore()
  const origin = () => {
    try {
      return ctx.webServer.getOrigin()
    } catch {
      return ''
    }
  }

  const register = (path, handler) => {
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        try {
          await handler(req, res)
        } catch (error) {
          const status = error instanceof GraphError ? error.status : 500
          const code = error instanceof GraphError ? error.code : 'internal'
          if (!res.headersSent) sendJson(res, status, { error: code, message: error?.message ?? String(error) })
          else res.end()
          if (!(error instanceof GraphError)) ctx.logger?.warn?.('dsh-graph-view route failed: %s', error?.message ?? error)
        }
      },
    }))
  }

  /** State-changing requests need a same-origin Origin header (see requestAllowed). */
  const requireSameOrigin = (req, res) => {
    if (requestAllowed(req, origin())) return true
    sendJson(res, 403, {
      error: 'origin-rejected',
      message: 'A same-origin Origin header is required for this request.',
    })
    return false
  }

  const urlOf = (req) => new URL(req.url ?? '/', 'http://localhost')
  const requireGet = (req, res) => {
    if (req.method === 'GET') return true
    res.setHeader('allow', 'GET')
    sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
    return false
  }

  register(`${ROUTE_PREFIX}/info`, async (req, res) => {
    if (!requireGet(req, res)) return
    sendJson(res, 200, {
      name: PACKAGE_NAME,
      version: VERSION,
      routePrefix: ROUTE_PREFIX,
      defaultRoot: process.cwd(),
      platform: process.platform,
      limits: { maxFiles: MAX_FILES, maxBytes: MAX_BYTES, maxNoteBytes: MAX_NOTE_BYTES, cacheTtlMs: CACHE_TTL_MS },
      obsidianConfig: obsidianConfigPath(),
    })
  })

  register(`${ROUTE_PREFIX}/graph`, async (req, res) => {
    if (!requireGet(req, res)) return
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const refresh = query.get('refresh') === '1' || query.get('refresh') === 'true'
    sendJson(res, 200, await scanVault(root, { refresh }))
  })

  register(`${ROUTE_PREFIX}/note`, async (req, res) => {
    if (!requireGet(req, res)) return
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    sendJson(res, 200, await readNote(root, query.get('path')))
  })

  register(`${ROUTE_PREFIX}/vaults`, async (req, res) => {
    if (!requireGet(req, res)) return
    sendJson(res, 200, listVaults())
  })

  register(`${ROUTE_PREFIX}/settings`, async (req, res) => {
    if (req.method === 'GET') {
      sendJson(res, 200, settingsPayload(await settings.read()))
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET or POST.' })
      return
    }
    if (!requireSameOrigin(req, res)) return
    const body = await readJsonBody(req)
    const current = await settings.read()
    const { patch, errors } = validateSettingsPatch(body)
    if (errors.length > 0) {
      sendJson(res, 400, { error: 'invalid-settings', message: `${errors.join('; ')}.` })
      return
    }
    // PATCH semantics: only validated fields are merged, unknown keys are ignored and
    // a rejected body never reaches the store.
    const next = await settings.write({ ...current, ...patch })
    sendJson(res, 200, settingsPayload(next))
  })

  return () => {
    for (const dispose of disposers) dispose()
  }
}
