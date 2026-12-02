// Plugin-owned settings for the graph view, stored outside the workspace.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULTS = {
  vaultRoot: '',
  showUnresolved: true,
  showOrphans: true,
  showArrows: false,
  // Obsidian's own default (docs/rea/obsidian-graph.md): attachments are not nodes.
  showAttachments: false,
}

/** Boolean settings, in error-report order. */
export const BOOLEAN_FIELDS = ['showUnresolved', 'showOrphans', 'showArrows', 'showAttachments']

const MAX_VAULT_ROOT = 1024

export function settingsPath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-graph-view', 'settings.json')
}

function trimRoot(value) {
  return value.trim().slice(0, MAX_VAULT_ROOT)
}

/**
 * Lenient normalisation for values read back from disk: a hand-edited or older
 * settings file never breaks the panel, it just falls back to the built-in default.
 * Request bodies go through `validateSettingsPatch` instead, which rejects bad types.
 */
export function normalizeSettings(input) {
  const value = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const vaultRoot = typeof value.vaultRoot === 'string' ? trimRoot(value.vaultRoot) : DEFAULTS.vaultRoot
  const normalized = { vaultRoot }
  for (const field of BOOLEAN_FIELDS) {
    normalized[field] = typeof value[field] === 'boolean' ? value[field] : DEFAULTS[field]
  }
  return normalized
}

/**
 * Field-level validation for a PATCH body. Returns the accepted patch (unknown fields
 * are ignored) plus one message per rejected field, so the route can answer 400 instead
 * of silently resetting the stored value to its default.
 */
export function validateSettingsPatch(input) {
  const value = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const patch = {}
  const errors = []
  if (Object.prototype.hasOwnProperty.call(value, 'vaultRoot')) {
    if (typeof value.vaultRoot !== 'string') errors.push('vaultRoot must be a string')
    else patch.vaultRoot = trimRoot(value.vaultRoot)
  }
  for (const field of BOOLEAN_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(value, field)) continue
    if (typeof value[field] !== 'boolean') errors.push(`${field} must be a boolean`)
    else patch[field] = value[field]
  }
  return { patch, errors }
}

export class SettingsStore {
  constructor(path = settingsPath()) {
    this.path = path
    this.loaded = null
    this.pending = Promise.resolve()
  }

  async read() {
    if (this.loaded !== null) return this.loaded
    try {
      const text = await readFile(this.path, 'utf8')
      this.loaded = normalizeSettings(JSON.parse(text.replace(/^\uFEFF/, '')))
    } catch {
      this.loaded = { ...DEFAULTS }
    }
    return this.loaded
  }

  async write(next) {
    const value = normalizeSettings(next)
    this.loaded = value
    const body = JSON.stringify(value, null, 2)
    this.pending = this.pending.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      await writeFile(temporary, body, 'utf8')
      await rename(temporary, this.path)
    })
    await this.pending
    return value
  }

  async merge(patch) {
    const current = await this.read()
    return this.write({ ...current, ...patch })
  }
}
