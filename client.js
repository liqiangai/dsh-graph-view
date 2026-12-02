// dsh-graph-view — browser half.
//
// A right-sidebar tab type that draws an Obsidian-style vault graph for a folder of
// Markdown notes: Canvas 2D force layout, global/local scope, search and tag filters,
// unresolved links, link inspection and note preview.
// Defaults follow the Obsidian 1.15.1 graph engine (see docs/rea/obsidian-graph.md):
// node size max(8, min(sqrt(degree+1)*3, 30)) capped at 30, label 14 + size/4,
// forceX/forceY(.1) + forceLink(distance 250, strength 1) + forceManyBody(-1000),
// velocityDecay .6, alpha 1 → .001 over 300 frames, zoom [1/128, 8], wheel ×1.5,
// nodeScale sqrt(1/scale), text alpha clamp(log2(scale)+1, 0, 1).
// Only `react` and browser APIs are used; no @deepseek-ai/* imports, no build step.

window.__ModuleLoader__.load({
  id: 'dsh-graph-view',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'dsh-graph-view'
    const TYPE_ID = 'dsh-graph-view'
    const KIND = 'graph-view'
    const ROUTE_PREFIX = 'plugins/dsh-graph-view/'
    const STORAGE_PREFIX = 'dsh-graph-view.v1.'

    /* ------------------------------------------------------------------ */
    /* Geometry, force and render defaults (Obsidian 1.15.1 aligned)       */
    /* ------------------------------------------------------------------ */

    const MAX_SIM_NODES = 1200
    // Obsidian: scale range [1/128, 8], one wheel notch ×1.5 (deltaY 120).
    const MIN_ZOOM = 1 / 128
    const MAX_ZOOM = 8
    const ZOOM_WHEEL_BASE = 1.5
    const WHEEL_DELTA_UNIT = 120
    const LABEL_ZOOM = 1.15
    const LABEL_DEGREE = 5
    // Obsidian getSize(): nodeSizeMultiplier * max(8, min(sqrt(weight+1)*3, 30)).
    const RADIUS_MIN = 8
    const RADIUS_SCALE = 3
    const RADIUS_CAP = 30
    const LABEL_FONT_BASE = 14
    const LABEL_FONT_RATIO = 4
    const SELECTED_LABEL_OFFSET = 15
    const LABEL_MAX_CHARS = 28
    const HIGHLIGHT_DIM = 0.2
    const HIGHLIGHT_EASING = 0.9
    const LINE_SIZE_MULTIPLIER = 1
    const TAG_LIMIT = 200
    const SELECTION_RADIUS = 3
    const VIEW_FALLBACK = { width: 640, height: 420 }
    // Toggling a toolbar switch persists it after a short pause so a burst of clicks
    // becomes one PATCH; the view itself never waits on the request.
    const SETTINGS_SAVE_DELAY_MS = 300
    const TOGGLE_KEYS = ['showUnresolved', 'showOrphans', 'showArrows', 'showAttachments']
    const UNRESOLVED_COLOR = '#9aa0a6'
    const LOCAL_ROOT_WEIGHT = 30
    const PALETTE = ['#4f8cff', '#f2994a', '#27ae60', '#bb6bd9', '#eb5757', '#2d9cdb', '#f2c94c', '#56ccf2', '#a17fe0', '#6fcf97']

    const FORCE = {
      // d3-force values Obsidian passes to its worker (sim.js defaults).
      centerStrength: 0.1,
      linkStrength: 1,
      linkDistance: 250,
      repelStrength: 1000,
      repelDistanceMin: 30,
      velocityDecay: 0.6,
      alphaMin: 0.001,
      alphaTarget: 0.001,
      alphaFrames: 300,
      maxVelocity: 30,
    }
    FORCE.alphaDecay = 1 - Math.pow(FORCE.alphaMin, 1 / FORCE.alphaFrames)
    // d3-force integrates node.velocity *= velocityDecay; Obsidian exposes .6, so the
    // retained fraction per frame is 1 - .6 = .4.
    FORCE.damping = 1 - FORCE.velocityDecay

    const FALLBACK_THEME = {
      label: '#d7dae0',
      edge: 'rgba(148, 158, 174, 0.38)',
      ring: '#8ab4ff',
      labelBackground: '#12151b',
      labelFont: '"Segoe UI", system-ui, sans-serif',
    }

    /* ------------------------------------------------------------------ */
    /* i18n                                                                */
    /* ------------------------------------------------------------------ */

    const ZH = {
      'type.label': '关系图谱',
      'tab.title': '关系图谱',
      'guide.title': '关系图谱',
      'guide.description': '把笔记之间的 [[双链]] 画成一张可缩放、可搜索的图。',
      'graph.canvas': '关系图谱画布',
      'toolbar.search': '搜索标题、路径或标签',
      'toolbar.mode': '图谱范围',
      'toolbar.global': '全局',
      'toolbar.local': '局部',
      'toolbar.depth': '深度',
      'toolbar.unresolved': '未解析',
      'toolbar.orphans': '孤立',
      'toolbar.arrows': '箭头',
      'toolbar.attachments': '附件',
      'toolbar.tags': '标签过滤',
      'toolbar.allTags': '全部标签',
      'toolbar.rescan': '重新扫描',
      'toolbar.scanning': '扫描中…',
      'stats.notes': '笔记',
      'stats.links': '链接',
      'stats.tags': '标签',
      'stats.truncated': '已截断',
      'stats.attachmentsHidden': '附件 {count} 已隐藏',
      'stats.empty': '没有可显示的笔记',
      'stats.localEmpty': '选中一个笔记后查看它的局部图谱',
      'empty.title': '还没有选择仓库',
      'empty.hint': '填入 Obsidian 仓库的绝对路径，或从已注册仓库里选一个。',
      'empty.configure': '设置仓库',
      'setup.title': '仓库根目录',
      'setup.none': '未选择仓库',
      'setup.rootLabel': 'Obsidian 仓库绝对路径',
      'setup.placeholder': '例如 D:\\notes\\vault',
      'setup.apply': '应用',
      'setup.useWorkspace': '使用工作区',
      'setup.workspaceUnavailable': '当前会话没有工作区目录',
      'setup.browse': '浏览…',
      'setup.browseTitle': '选择 Obsidian 仓库目录',
      'setup.pickerUnavailable': '当前环境不支持目录选择，请手动输入路径',
      'setup.vaults': '已注册的 Obsidian 仓库',
      'setup.vaultsEmpty': '没有找到已注册的 Obsidian 仓库（%APPDATA%\\obsidian\\obsidian.json）。',
      'setup.busy': '保存中…',
      'detail.title': '笔记详情',
      'detail.path': '路径',
      'detail.folder': '目录',
      'detail.tags': '标签',
      'detail.out': '出链',
      'detail.in': '入链',
      'detail.none': '（无）',
      'detail.open': '打开预览',
      'detail.close': '关闭详情',
      'detail.embed': '嵌入',
      'detail.ghostHint': '这个链接目标在仓库里不存在，图谱里以灰色虚线节点显示。',
      'preview.title': '笔记预览',
      'preview.loading': '加载中…',
      'preview.close': '关闭预览',
      'preview.links': '本笔记中的链接',
      'error.retry': '重试',
      'error.noRoot': '请先选择仓库根目录。',
      'error.pickFailed': '目录选择失败',
    }

    const EN = {
      'type.label': 'Vault graph',
      'tab.title': 'Vault graph',
      'guide.title': 'Vault graph',
      'guide.description': 'Draw the [[wikilink]] graph of your notes as a zoomable, searchable map.',
      'graph.canvas': 'Vault graph canvas',
      'toolbar.search': 'Search title, path or tag',
      'toolbar.mode': 'Graph scope',
      'toolbar.global': 'Global',
      'toolbar.local': 'Local',
      'toolbar.depth': 'Depth',
      'toolbar.unresolved': 'Unresolved',
      'toolbar.orphans': 'Orphans',
      'toolbar.arrows': 'Arrows',
      'toolbar.attachments': 'Attachments',
      'toolbar.tags': 'Tag filter',
      'toolbar.allTags': 'All tags',
      'toolbar.rescan': 'Rescan',
      'toolbar.scanning': 'Scanning…',
      'stats.notes': 'notes',
      'stats.links': 'links',
      'stats.tags': 'tags',
      'stats.truncated': 'truncated',
      'stats.attachmentsHidden': '{count} attachments hidden',
      'stats.empty': 'No notes to display',
      'stats.localEmpty': 'Select a note to see its local graph',
      'empty.title': 'No vault selected',
      'empty.hint': 'Enter the absolute path of an Obsidian vault, or pick a registered one.',
      'empty.configure': 'Choose a vault',
      'setup.title': 'Vault root',
      'setup.none': 'No vault selected',
      'setup.rootLabel': 'Obsidian vault absolute path',
      'setup.placeholder': 'e.g. D:\\notes\\vault',
      'setup.apply': 'Apply',
      'setup.useWorkspace': 'Use workspace',
      'setup.workspaceUnavailable': 'The current session has no workspace folder',
      'setup.browse': 'Browse…',
      'setup.browseTitle': 'Choose a vault folder',
      'setup.pickerUnavailable': 'Directory picker unavailable here; type the path instead',
      'setup.vaults': 'Registered Obsidian vaults',
      'setup.vaultsEmpty': 'No registered Obsidian vault found (%APPDATA%\\obsidian\\obsidian.json).',
      'setup.busy': 'Saving…',
      'detail.title': 'Note details',
      'detail.path': 'Path',
      'detail.folder': 'Folder',
      'detail.tags': 'Tags',
      'detail.out': 'Outgoing',
      'detail.in': 'Incoming',
      'detail.none': '(none)',
      'detail.open': 'Open preview',
      'detail.close': 'Close details',
      'detail.embed': 'embed',
      'detail.ghostHint': 'This link target does not exist in the vault; it is drawn as a dashed grey node.',
      'preview.title': 'Note preview',
      'preview.loading': 'Loading…',
      'preview.close': 'Close preview',
      'preview.links': 'Links in this note',
      'error.retry': 'Retry',
      'error.noRoot': 'Choose a vault root first.',
      'error.pickFailed': 'Directory selection failed',
    }

    let boundTranslate = null
    const t = (key) => (typeof boundTranslate === 'function' ? boundTranslate(key) : (ZH[key] ?? key))
    /** Interpolate the single `{count}` placeholder the stats strings use. */
    const tCount = (key, count) => t(key).replace('{count}', String(count))

    /* ------------------------------------------------------------------ */
    /* Plain helpers                                                       */
    /* ------------------------------------------------------------------ */

    function compareText(a, b) {
      return a < b ? -1 : a > b ? 1 : 0
    }

    function firstSegment(value) {
      const text = String(value ?? '').replace(/\\/g, '/')
      const index = text.indexOf('/')
      return index === -1 ? '' : text.slice(0, index)
    }

    /** FNV-1a modulo the palette length: stable across sessions and reloads. */
    function paletteIndex(key) {
      const text = String(key ?? '')
      let hash = 2166136261
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 16777619)
      }
      return (hash >>> 0) % PALETTE.length
    }

    /** Colour family for a note: the top-level folder of the vault. */
    function colorForFolder(folder) {
      return PALETTE[paletteIndex(firstSegment(folder))]
    }

    /** Obsidian getSize(): max(8, min(sqrt(degree+1)*3, 30)). */
    function nodeRadius(degree) {
      const value = Number(degree)
      const weight = Number.isFinite(value) && value > 0 ? value : 0
      return Math.max(RADIUS_MIN, Math.min(Math.sqrt(weight + 1) * RADIUS_SCALE, RADIUS_CAP))
    }

    /** Obsidian nodeScale = sqrt(1/scale): nodes grow slower than the canvas. */
    function nodeScaleFor(zoom) {
      const scale = Number(zoom) > 0 ? Number(zoom) : 1
      return Math.sqrt(1 / scale)
    }

    /** Obsidian textAlpha = clamp(log2(scale) + 1 - textFadeMultiplier, 0, 1). */
    function textAlphaFor(zoom) {
      const scale = Number(zoom) > 0 ? Number(zoom) : 1
      return Math.max(0, Math.min(1, Math.log2(scale) + 1))
    }

    /** Obsidian label font: fontSize = 14 + size/4. */
    function labelFontFor(radius) {
      const value = Number(radius) > 0 ? Number(radius) : RADIUS_MIN
      return LABEL_FONT_BASE + value / LABEL_FONT_RATIO
    }

    function clampZoom(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return 1
      return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, numeric))
    }

    /** One wheel notch is ×1.5 (deltaY -120 zooms in). */
    function wheelFactor(deltaY) {
      const delta = Number(deltaY)
      if (!Number.isFinite(delta) || delta === 0) return 1
      return Math.pow(ZOOM_WHEEL_BASE, -delta / WHEEL_DELTA_UNIT)
    }

    /** Scene → screen: zoom is centred on the viewport, then panned. */
    function toScreen(view, point, size) {
      const zoom = Number(view?.zoom) > 0 ? Number(view.zoom) : 1
      const panX = Number(view?.panX) || 0
      const panY = Number(view?.panY) || 0
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const x = Number(point?.x) || 0
      const y = Number(point?.y) || 0
      return { x: (x - width / 2) * zoom + width / 2 + panX, y: (y - height / 2) * zoom + height / 2 + panY }
    }

    /** Screen → scene, the exact inverse of `toScreen`. */
    function toScene(view, screen, size) {
      const zoom = Number(view?.zoom) > 0 ? Number(view.zoom) : 1
      const panX = Number(view?.panX) || 0
      const panY = Number(view?.panY) || 0
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const x = Number(screen?.x) || 0
      const y = Number(screen?.y) || 0
      return { x: (x - width / 2 - panX) / zoom + width / 2, y: (y - height / 2 - panY) / zoom + height / 2 }
    }

    /** Zoom while keeping the scene point under the cursor fixed. */
    function zoomAround(view, cursor, factor, size) {
      const zoom = clampZoom((Number(view?.zoom) > 0 ? Number(view.zoom) : 1) * factor)
      const before = toScene(view, cursor, size)
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const panX = (Number(cursor?.x) || 0) - width / 2 - (before.x - width / 2) * zoom
      const panY = (Number(cursor?.y) || 0) - height / 2 - (before.y - height / 2) * zoom
      return { zoom, panX, panY }
    }

    function matchesQuery(node, query) {
      const needle = String(query ?? '').trim().toLowerCase()
      if (needle === '') return true
      const title = String(node?.title ?? '').toLowerCase()
      const id = String(node?.id ?? '').toLowerCase()
      const tags = Array.isArray(node?.tags) ? node.tags : []
      if (title.includes(needle) || id.includes(needle)) return true
      return tags.some((tag) => String(tag).toLowerCase().includes(needle))
    }

    /** Matching node ids, or null when the query is empty (nothing is dimmed). */
    function matchIds(nodes, query) {
      const needle = String(query ?? '').trim()
      if (needle === '') return null
      const ids = new Set()
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (matchesQuery(node, needle)) ids.add(node.id)
      }
      return ids
    }

    function ghostNodeId(target) {
      return `?${String(target ?? '')}`
    }

    /** The four toolbar booleans, normalised the same way GET /settings is read. */
    function toggleSnapshot(settings) {
      return {
        showUnresolved: settings?.showUnresolved !== false,
        showOrphans: settings?.showOrphans !== false,
        showArrows: settings?.showArrows === true,
        showAttachments: settings?.showAttachments === true,
      }
    }

    /**
     * Resolve the optional DSH client `uiWorkspace` service (native directory picker).
     * It is deliberately NOT a hard cordis inject: a missing service would keep the whole
     * tab from mounting, and some environments have no directory picker at all. A null
     * return disables the Browse button while manual paths and `/vaults` keep working.
     */
    function resolvePickDirectory(ctx) {
      let service = null
      try {
        if (ctx !== null && ctx !== undefined && typeof ctx.get === 'function') service = ctx.get('uiWorkspace')
      } catch {
        service = null
      }
      const pick = service !== null && service !== undefined ? service.pickDirectory : undefined
      if (typeof pick !== 'function') return null
      return () => {
        try {
          return Promise.resolve(pick.call(service))
        } catch (failure) {
          return Promise.reject(failure)
        }
      }
    }

    const MARKDOWN_TARGET = /\.(md|markdown)$/i

    /**
     * True when an unresolved wikilink target points at a file rather than a note.
     * Obsidian's `showAttachments` default (false) hides those targets; the scanner
     * only walks `.md` files, so any other extension is an attachment (image, PDF,
     * audio…). Targets without an extension stay note candidates, because the vault
     * may simply be missing that note.
     */
    function isAttachmentTarget(target) {
      const text = String(target ?? '').trim().replace(/\\/g, '/').split(/[?#]/)[0]
      if (text === '') return false
      const base = text.slice(text.lastIndexOf('/') + 1)
      if (base === '' || base.startsWith('.')) return false
      const dot = base.lastIndexOf('.')
      if (dot <= 0 || dot === base.length - 1) return false
      return !MARKDOWN_TARGET.test(base)
    }

    function removeOrphans(graph) {
      if (!Array.isArray(graph?.nodes)) return { nodes: [], links: [] }
      const nodes = graph.nodes.filter((node) => node.ghost === true || (Number(node.degree) || 0) > 0)
      const ids = new Set(nodes.map((node) => node.id))
      return { nodes, links: graph.links.filter((link) => ids.has(link.source) && ids.has(link.target)) }
    }

    function filterByTag(graph, tag) {
      const wanted = String(tag ?? '').trim().toLowerCase()
      if (wanted === '') return graph
      const nodes = graph.nodes.filter((node) => (node.tags ?? []).some((item) => String(item).toLowerCase() === wanted))
      const ids = new Set(nodes.map((node) => node.id))
      return { nodes, links: graph.links.filter((link) => ids.has(link.source) && ids.has(link.target)) }
    }

    /** Obsidian local graph weights: 30 at the root, decreasing one layer out. */
    function localWeight(layer) {
      const level = Number(layer)
      if (!Number.isFinite(level) || level <= 0) return LOCAL_ROOT_WEIGHT
      return Math.max(1, Math.round(LOCAL_ROOT_WEIGHT / (level + 1)))
    }

    /**
     * Local graph: breadth-first from the selection, following outgoing and incoming
     * links (both directions). Layer-0 → layer-1 → layer-2 links are kept, but links
     * inside one layer are dropped (Obsidian localInterlinks:false).
     */
    function localGraph(graph, selectedId, depth) {
      const start = typeof selectedId === 'string' ? selectedId : ''
      if (start === '' || !graph.nodes.some((node) => node.id === start)) return { nodes: [], links: [] }
      const steps = Number(depth) === 2 ? 2 : 1
      const adjacency = new Map()
      for (const link of graph.links) {
        if (!adjacency.has(link.source)) adjacency.set(link.source, [])
        if (!adjacency.has(link.target)) adjacency.set(link.target, [])
        adjacency.get(link.source).push(link.target)
        adjacency.get(link.target).push(link.source)
      }
      const layers = new Map([[start, 0]])
      let frontier = [start]
      for (let step = 1; step <= steps; step += 1) {
        const next = []
        for (const id of frontier) {
          for (const neighbour of adjacency.get(id) ?? []) {
            if (layers.has(neighbour)) continue
            layers.set(neighbour, step)
            next.push(neighbour)
          }
        }
        frontier = next
      }
      const nodes = graph.nodes
        .filter((node) => layers.has(node.id))
        .map((node) => ({ ...node, weight: localWeight(layers.get(node.id)) }))
      const links = graph.links.filter((link) => {
        const source = layers.get(link.source)
        const target = layers.get(link.target)
        if (source === undefined || target === undefined) return false
        return Math.abs(source - target) === 1
      })
      return { nodes, links }
    }

    /** Add one dashed ghost node per unresolved target. */
    function withUnresolved(graph, unresolved, enabled) {
      if (enabled !== true) return { nodes: graph.nodes, links: graph.links }
      const known = new Set(graph.nodes.map((node) => node.id))
      const nodes = [...graph.nodes]
      const links = [...graph.links]
      const seen = new Set()
      for (const entry of Array.isArray(unresolved) ? unresolved : []) {
        if (entry === null || typeof entry !== 'object') continue
        if (!known.has(entry.source)) continue
        const id = ghostNodeId(entry.target)
        if (!seen.has(id)) {
          seen.add(id)
          nodes.push({
            id,
            title: String(entry.target ?? ''),
            folder: '',
            tags: [],
            degree: 1,
            out: 0,
            in: 0,
            ghost: true,
            unresolved: true,
          })
        }
        links.push({ source: entry.source, target: id, kind: entry.kind === 'embed' ? 'embed' : 'link' })
      }
      return { nodes, links }
    }

    /** Keep the highest-degree nodes when a vault is too large to simulate. */
    function truncateGraph(graph, limit) {
      const numeric = Number(limit)
      const max = Number.isFinite(numeric) ? Math.max(1, Math.floor(numeric)) : MAX_SIM_NODES
      if (graph.nodes.length <= max) return { nodes: graph.nodes, links: graph.links, truncated: false }
      const ranked = [...graph.nodes].sort((a, b) => (Number(b.degree) || 0) - (Number(a.degree) || 0) || compareText(a.id, b.id))
      const keep = new Set(ranked.slice(0, max).map((node) => node.id))
      return {
        nodes: graph.nodes.filter((node) => keep.has(node.id)),
        links: graph.links.filter((link) => keep.has(link.source) && keep.has(link.target)),
        truncated: true,
      }
    }

    /**
     * Attachment visibility (Obsidian `showAttachments:false`). When hidden, embedded
     * links (`![[…]]`, `kind:'embed'`) never become edges/ghosts, and unresolved targets
     * that name a non-Markdown file never become ghost nodes. Returns the filtered view
     * plus how many attachment targets were hidden, for the stats bar.
     */
    function withoutAttachments(view, unresolved) {
      const hiddenTargets = new Set()
      const kept = []
      for (const entry of Array.isArray(unresolved) ? unresolved : []) {
        if (entry === null || typeof entry !== 'object') continue
        if (isAttachmentTarget(entry.target)) {
          hiddenTargets.add(String(entry.target ?? ''))
          continue
        }
        // An embed of a note (`![[note]]`) is part of the embed graph the switch hides.
        if (entry.kind === 'embed') continue
        kept.push(entry)
      }
      return {
        view: { nodes: view.nodes, links: view.links.filter((link) => link?.kind !== 'embed') },
        unresolved: kept,
        hiddenAttachments: hiddenTargets.size,
      }
    }

    /**
     * The one render pipeline: tag filter → attachment visibility → orphan removal →
     * local subgraph → unresolved ghosts → simulation cap. Every stage keeps links
     * inside the surviving node set.
     */
    function buildGraphView(graph, options = {}) {
      if (graph === null || typeof graph !== 'object' || !Array.isArray(graph.nodes)) return { nodes: [], links: [], truncated: false, hiddenAttachments: 0 }
      let current = { nodes: graph.nodes, links: Array.isArray(graph.links) ? graph.links : [] }
      let unresolved = Array.isArray(graph.unresolved) ? graph.unresolved : []
      let hiddenAttachments = 0
      if (typeof options.tag === 'string' && options.tag !== '') current = filterByTag(current, options.tag)
      if (options.showAttachments !== true) {
        const filtered = withoutAttachments(current, unresolved)
        current = filtered.view
        unresolved = filtered.unresolved
        hiddenAttachments = filtered.hiddenAttachments
      }
      if (options.showOrphans === false) current = removeOrphans(current)
      if (options.mode === 'local') current = localGraph(current, options.selectedId, options.depth)
      current = withUnresolved(current, unresolved, options.showUnresolved === true)
      const capped = truncateGraph(current, options.limit)
      return { nodes: capped.nodes, links: capped.links, truncated: capped.truncated, hiddenAttachments }
    }

    function collectTags(graph) {
      const seen = new Map()
      for (const node of graph?.nodes ?? []) {
        for (const tag of node.tags ?? []) {
          const key = String(tag).toLowerCase()
          if (!seen.has(key)) seen.set(key, String(tag))
        }
      }
      return [...seen.values()].sort((a, b) => compareText(a.toLowerCase(), b.toLowerCase())).slice(0, TAG_LIMIT)
    }

    /* ------------------------------------------------------------------ */
    /* Force layout (d3-force semantics, Obsidian's defaults)              */
    /* ------------------------------------------------------------------ */

    function createLayout(nodes, links, size) {
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const list = (Array.isArray(nodes) ? nodes : []).map((node, index) => {
        // Golden-angle spiral: deterministic, evenly spread, no RNG.
        const angle = index * 2.399963229728653
        const radius = 40 * Math.sqrt(index + 1)
        return {
          id: String(node?.id ?? ''),
          title: String(node?.title ?? node?.id ?? ''),
          folder: String(node?.folder ?? ''),
          tags: Array.isArray(node?.tags) ? node.tags : [],
          degree: Number(node?.degree) || 0,
          weight: Number(node?.weight) || 0,
          ghost: node?.ghost === true,
          x: width / 2 + Math.cos(angle) * radius,
          y: height / 2 + Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
          fade: 1,
          fadeTarget: 1,
          pinned: false,
          fx: null,
          fy: null,
        }
      })
      const position = new Map(list.map((node, index) => [node.id, index]))
      const layoutLinks = (Array.isArray(links) ? links : [])
        .map((link) => ({ s: position.get(String(link?.source ?? '')), t: position.get(String(link?.target ?? '')), kind: link?.kind === 'embed' ? 'embed' : 'link' }))
        .filter((link) => link.s !== undefined && link.t !== undefined && link.s !== link.t)
      return { nodes: list, links: layoutLinks, alpha: 1 }
    }

    /** Re-heat the simulation (d3 alphaTarget kick on drag or data change). */
    function heatLayout(layout) {
      if (layout !== null && typeof layout === 'object') layout.alpha = Math.max(layout.alpha ?? 0, 0.3)
    }

    /**
     * One d3-force style tick: forceX/forceY(0.1) centring, forceLink(distance 250,
     * strength 1), forceManyBody(-1000, distanceMin 30), velocityDecay .6 and
     * alpha decay 1 - .001^(1/300).
     */
    function stepLayout(layout, size) {
      const nodes = Array.isArray(layout?.nodes) ? layout.nodes : []
      const count = nodes.length
      if (count === 0) return { moved: 0 }
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const centerX = width / 2
      const centerY = height / 2
      const alpha = Number.isFinite(layout.alpha) ? layout.alpha : 1
      const minDistanceSquared = FORCE.repelDistanceMin * FORCE.repelDistanceMin

      for (let i = 0; i < count; i += 1) {
        const a = nodes[i]
        for (let j = i + 1; j < count; j += 1) {
          const b = nodes[j]
          const dx = a.x - b.x
          const dy = a.y - b.y
          let squared = dx * dx + dy * dy
          if (squared === 0) {
            // Coincident nodes need a deterministic nudge out of the singularity.
            const angle = ((i * 7 + j * 13) % 17) * (Math.PI * 2 / 17)
            a.vx += Math.cos(angle) * 0.5
            a.vy += Math.sin(angle) * 0.5
            b.vx -= Math.cos(angle) * 0.5
            b.vy -= Math.sin(angle) * 0.5
            continue
          }
          if (squared < minDistanceSquared) squared = Math.sqrt(minDistanceSquared * squared)
          // d3-force manyBody: w = strength * alpha / l, strength = -1000.
          const w = (FORCE.repelStrength * alpha) / squared
          a.vx += dx * w
          a.vy += dy * w
          b.vx -= dx * w
          b.vy -= dy * w
        }
      }

      for (const link of Array.isArray(layout?.links) ? layout.links : []) {
        const a = nodes[link.s]
        const b = nodes[link.t]
        if (a === undefined || b === undefined) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy) || 0.01
        // d3 link: (distance - linkDistance) / distance * alpha * strength.
        const scale = ((distance - FORCE.linkDistance) / distance) * alpha * FORCE.linkStrength
        const fx = dx * scale
        const fy = dy * scale
        a.vx += fx
        a.vy += fy
        b.vx -= fx
        b.vy -= fy
      }

      for (const node of nodes) {
        const pinnedX = node.fx !== null && node.fx !== undefined
        const pinnedY = node.fy !== null && node.fy !== undefined
        if (pinnedX) {
          node.x = node.fx
          node.vx = 0
        }
        if (pinnedY) {
          node.y = node.fy
          node.vy = 0
        }
        // forceX/forceY(0.1): acceleration toward the viewport centre (d3 skips a
        // pinned axis entirely, so a dragged node stays exactly where it was dropped).
        if (!pinnedX) {
          node.vx += (centerX - node.x) * FORCE.centerStrength * alpha
          node.vx *= FORCE.damping
          const speedX = Math.abs(node.vx)
          if (speedX > FORCE.maxVelocity) node.vx = Math.sign(node.vx) * FORCE.maxVelocity
          node.x += node.vx
        }
        if (!pinnedY) {
          node.vy += (centerY - node.y) * FORCE.centerStrength * alpha
          node.vy *= FORCE.damping
          const speedY = Math.abs(node.vy)
          if (speedY > FORCE.maxVelocity) node.vy = Math.sign(node.vy) * FORCE.maxVelocity
          node.y += node.vy
        }
        if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) {
          node.x = centerX
          node.y = centerY
          node.vx = 0
          node.vy = 0
        }
      }

      layout.alpha = alpha + (FORCE.alphaTarget - alpha) * FORCE.alphaDecay
      return { alpha: layout.alpha }
    }

    /** Highlight easing: new = old * 0.9 + target * 0.1 (Obsidian's 0.9 factor). */
    function advanceFades(layout, easing = HIGHLIGHT_EASING) {
      const nodes = Array.isArray(layout?.nodes) ? layout.nodes : []
      let moving = false
      const factor = 1 - easing
      for (const node of nodes) {
        const target = Number.isFinite(node.fadeTarget) ? node.fadeTarget : 1
        const current = Number.isFinite(node.fade) ? node.fade : 1
        const next = current * easing + target * factor
        node.fade = Math.abs(target - next) < 0.004 ? target : next
        if (Math.abs(target - node.fade) > 0.003) moving = true
      }
      return moving
    }

    /** Nodes that stay fully opaque around the hovered/selected node (self + neighbours). */
    function neighbourIds(layout, focusId) {
      const ids = new Set()
      if (focusId === null || focusId === undefined || focusId === '') return ids
      ids.add(focusId)
      for (const link of layout?.links ?? []) {
        const source = layout.nodes[link.s]
        const target = layout.nodes[link.t]
        if (source === undefined || target === undefined) continue
        if (source.id === focusId) ids.add(target.id)
        else if (target.id === focusId) ids.add(source.id)
      }
      return ids
    }

    /** Zoom/pan that fits every node inside the viewport once the layout settles. */
    function fitView(layout, size, options = {}) {
      const nodes = Array.isArray(layout?.nodes) ? layout.nodes : []
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      if (nodes.length === 0) return { zoom: 1, panX: 0, panY: 0 }
      const padding = Number(options.padding) > 0 ? Number(options.padding) : 48
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const node of nodes) {
        const radius = nodeRadius(node.degree)
        minX = Math.min(minX, node.x - radius)
        minY = Math.min(minY, node.y - radius)
        maxX = Math.max(maxX, node.x + radius)
        maxY = Math.max(maxY, node.y + radius)
      }
      const spanX = Math.max(1, maxX - minX)
      const spanY = Math.max(1, maxY - minY)
      const zoom = clampZoom(Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY, 1.2))
      const centerX = (minX + maxX) / 2
      const centerY = (minY + maxY) / 2
      return {
        zoom,
        panX: -(centerX - width / 2) * zoom,
        panY: -(centerY - height / 2) * zoom,
      }
    }

    function hitTest(layout, screenPoint, view, size) {      const nodes = Array.isArray(layout?.nodes) ? layout.nodes : []
      const zoom = Number(view?.zoom) > 0 ? Number(view.zoom) : 1
      let best = null
      let bestDistance = Infinity
      for (const node of nodes) {
        const point = toScreen(view, node, size)
        const distance = Math.hypot(point.x - (Number(screenPoint?.x) || 0), point.y - (Number(screenPoint?.y) || 0))
        const radius = Math.max(2, nodeRadius(node.degree) * nodeScaleFor(zoom)) + 6
        if (distance <= radius && distance < bestDistance) {
          best = node
          bestDistance = distance
        }
      }
      return best
    }

    function shouldDrawLabel(node, view, hoveredId, selectedId) {
      if (node === null || node === undefined) return false
      if (node.id === selectedId || node.id === hoveredId) return true
      if (Number(view?.zoom) >= LABEL_ZOOM) return true
      return (Number(node.degree) || 0) >= LABEL_DEGREE
    }

    /* ------------------------------------------------------------------ */
    /* Canvas drawing                                                      */
    /* ------------------------------------------------------------------ */

    function readTheme(element) {
      if (element === null || element === undefined || typeof getComputedStyle !== 'function') return FALLBACK_THEME
      try {
        const style = getComputedStyle(element)
        if (style === null || style === undefined) return FALLBACK_THEME
        const read = (name, fallback) => {
          const value = style.getPropertyValue(name)
          return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
        }
        return {
          label: read('--dsw-alias-label-primary', FALLBACK_THEME.label),
          edge: read('--dsw-alias-border-l2', FALLBACK_THEME.edge),
          ring: read('--dsw-alias-brand-primary', FALLBACK_THEME.ring),
          labelBackground: read('--dsw-alias-bg-layer-1', FALLBACK_THEME.labelBackground),
          labelFont: FALLBACK_THEME.labelFont,
        }
      } catch {
        return FALLBACK_THEME
      }
    }

    function labelText(node) {
      const title = String(node?.title ?? node?.id ?? '')
      return title.length > LABEL_MAX_CHARS ? `${title.slice(0, LABEL_MAX_CHARS - 1)}…` : title
    }

    function textWidth(context, text) {
      try {
        if (typeof context?.measureText === 'function') {
          const metrics = context.measureText(text)
          if (metrics !== null && metrics !== undefined && Number.isFinite(metrics.width) && metrics.width > 0) return metrics.width
        }
      } catch {
        /* fall through to the estimate */
      }
      return String(text).length * 6.5
    }

    function setDash(context, values) {
      if (typeof context?.setLineDash === 'function') context.setLineDash(values)
    }

    /** Link width: 2 * sqrt(lineSizeMultiplier) / scale, never below half a pixel. */
    function linkWidth(zoom) {
      const scale = Number(zoom) > 0 ? Number(zoom) : 1
      return Math.max(0.5, (2 * Math.sqrt(LINE_SIZE_MULTIPLIER)) / scale)
    }

    /** Trim a link so it starts and ends at the node edges, not their centres. */
    function trimSegment(a, b, radiusA, radiusB) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distance = Math.hypot(dx, dy)
      if (!(distance > 0) || distance <= radiusA + radiusB + 1) return null
      const ux = dx / distance
      const uy = dy / distance
      return {
        ax: a.x + ux * radiusA,
        ay: a.y + uy * radiusA,
        bx: b.x - ux * radiusB,
        by: b.y - uy * radiusB,
        angle: Math.atan2(uy, ux),
      }
    }

    function drawArrow(context, tipX, tipY, angle, size, color) {
      const length = Math.max(5, Math.min(18, size * 0.9))
      context.fillStyle = color
      context.beginPath()
      context.moveTo(tipX, tipY)
      context.lineTo(tipX - length * Math.cos(angle - 0.42), tipY - length * Math.sin(angle - 0.42))
      context.lineTo(tipX - length * Math.cos(angle + 0.42), tipY - length * Math.sin(angle + 0.42))
      context.closePath()
      context.fill()
    }

    /**
     * Paint one frame. Everything is projected to screen pixels (no canvas
     * transform), which keeps hit testing and test assertions in one coordinate
     * space; the cost is negligible for the node cap.
     */
    function drawScene(context, layout, view, size, options = {}) {
      if (context === null || context === undefined) return { nodes: 0, links: 0 }
      const nodes = Array.isArray(layout?.nodes) ? layout.nodes : []
      const links = Array.isArray(layout?.links) ? layout.links : []
      const width = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const height = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const zoom = Number(view?.zoom) > 0 ? Number(view.zoom) : 1
      const theme = options.theme ?? FALLBACK_THEME
      const matched = options.matched ?? null
      const selectedId = options.selectedId ?? null
      const hoveredId = options.hoveredId ?? null
      const showArrows = options.showArrows === true
      const focusId = selectedId ?? hoveredId ?? null
      const neighbours = neighbourIds(layout, focusId)
      const nodeScale = nodeScaleFor(zoom)
      const lineWidth = linkWidth(zoom)
      const textAlpha = textAlphaFor(zoom)

      const dimmed = new Map()
      for (const node of nodes) {
        const searchDim = matched !== null && !matched.has(node.id)
        const focusDim = focusId !== null && !neighbours.has(node.id)
        dimmed.set(node.id, searchDim || focusDim)
        node.fadeTarget = searchDim || focusDim ? HIGHLIGHT_DIM : 1
      }

      context.clearRect(0, 0, width, height)

      for (const link of links) {
        const source = nodes[link.s]
        const target = nodes[link.t]
        if (source === undefined || target === undefined) continue
        const a = toScreen(view, source, size)
        const b = toScreen(view, target, size)
        const radiusA = Math.max(1.5, nodeRadius(source.degree) * nodeScale)
        const radiusB = Math.max(1.5, nodeRadius(target.degree) * nodeScale)
        const segment = trimSegment(a, b, radiusA, radiusB)
        if (segment === null) continue
        const ghost = source.ghost === true || target.ghost === true
        const highlighted = focusId !== null && (source.id === focusId || target.id === focusId)
        const alpha = Math.min(source.fade ?? 1, target.fade ?? 1)
        const color = ghost ? UNRESOLVED_COLOR : highlighted ? theme.ring : theme.edge
        context.globalAlpha = alpha * (ghost ? 0.7 : highlighted ? 0.95 : 0.85)
        context.strokeStyle = color
        context.lineWidth = ghost || highlighted ? lineWidth * 1.2 : lineWidth
        setDash(context, link.kind === 'embed' || ghost ? [3, 3] : [])
        context.beginPath()
        context.moveTo(segment.ax, segment.ay)
        context.lineTo(segment.bx, segment.by)
        context.stroke()
        if (showArrows) drawArrow(context, segment.bx, segment.by, segment.angle, radiusB, color)
      }
      setDash(context, [])

      for (const node of nodes) {
        const point = toScreen(view, node, size)
        const radius = Math.max(1.5, nodeRadius(node.degree) * nodeScale)
        const fade = Number.isFinite(node.fade) ? node.fade : 1
        context.globalAlpha = fade
        context.beginPath()
        if (node.ghost === true) {
          context.strokeStyle = UNRESOLVED_COLOR
          context.lineWidth = Math.max(1, lineWidth)
          setDash(context, [3, 3])
          context.arc(point.x, point.y, radius, 0, Math.PI * 2)
          context.stroke()
        } else {
          context.fillStyle = colorForFolder(node.folder)
          context.arc(point.x, point.y, radius, 0, Math.PI * 2)
          context.fill()
          if (node.id === selectedId) {
            context.strokeStyle = theme.ring
            context.lineWidth = 2
            setDash(context, [])
            context.beginPath()
            context.arc(point.x, point.y, radius + SELECTION_RADIUS, 0, Math.PI * 2)
            context.stroke()
          } else if (node.id === hoveredId) {
            context.strokeStyle = theme.label
            context.lineWidth = 1
            setDash(context, [])
            context.beginPath()
            context.arc(point.x, point.y, radius + 2, 0, Math.PI * 2)
            context.stroke()
          }
        }
        setDash(context, [])
      }

      context.globalAlpha = 1
      context.textAlign = 'center'
      context.textBaseline = 'top'
      for (const node of nodes) {
        if (!shouldDrawLabel(node, view, hoveredId, selectedId)) continue
        if (textAlpha <= 0.001) continue
        const point = toScreen(view, node, size)
        const baseRadius = nodeRadius(node.degree)
        const radius = Math.max(1.5, baseRadius * nodeScale)
        const fontSize = Math.max(8, labelFontFor(baseRadius) * nodeScale)
        const text = labelText(node)
        const opacity = textAlpha * (Number.isFinite(node.fade) ? node.fade : 1)
        context.font = `${fontSize.toFixed(1)}px ${theme.labelFont}`
        const boxWidth = textWidth(context, text) + 6
        const boxY = point.y + radius + 4 + (node.id === selectedId ? SELECTED_LABEL_OFFSET : 0)
        context.globalAlpha = opacity * 0.7
        context.fillStyle = theme.labelBackground
        context.fillRect(point.x - boxWidth / 2, boxY, boxWidth, fontSize + 2)
        context.globalAlpha = opacity
        context.fillStyle = theme.label
        context.fillText(text, point.x, boxY + 1)
      }
      return { nodes: nodes.length, links: links.length }
    }

    /* ------------------------------------------------------------------ */
    /* Markdown link reading (preview chips and tests)                     */
    /* ------------------------------------------------------------------ */

    function stripFencedBlocks(text) {
      const lines = String(text ?? '').split('\n')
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

    function stripInlineCode(line) {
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

    /** `[[target]]` targets of one note, used by the preview footer. */
    function parseWikiLinks(text) {
      const targets = []
      for (const line of stripFencedBlocks(String(text ?? '')).split('\n')) {
        const clean = stripInlineCode(line)
        const pattern = /!?\[\[([^[\]\n]+?)\]\]/g
        let match
        while ((match = pattern.exec(clean)) !== null) {
          // `\|` is the table-cell spelling of the alias separator.
          let inner = match[1].replace(/\\\|/g, '|')
          const bar = inner.indexOf('|')
          if (bar !== -1) inner = inner.slice(0, bar)
          const fragment = inner.search(/[#^]/)
          if (fragment !== -1) inner = inner.slice(0, fragment)
          const target = inner.replace(/\\(.)/g, '$1').trim()
          if (target !== '' && !targets.includes(target)) targets.push(target)
        }
      }
      return targets
    }

    /* ------------------------------------------------------------------ */
    /* HTTP                                                                */
    /* ------------------------------------------------------------------ */

    /**
     * Same-origin API call. Writes also send `x-dsh-graph-view-csrf`, which a
     * cross-origin page cannot attach without a CORS preflight the Host never answers;
     * DSH Desktop needs it because its `dsh-app://app` proxy strips `Origin`.
     */
    async function requestJson(path, init) {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
      const request = init !== null && typeof init === 'object' ? { ...init } : {}
      if (String(request.method ?? 'GET').toUpperCase() !== 'GET') {
        const headers = request.headers !== null && typeof request.headers === 'object' ? { ...request.headers } : {}
        headers['x-dsh-graph-view-csrf'] = '1'
        request.headers = headers
      }
      const response = await fetch(`${ROUTE_PREFIX}${path}`, request)
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (response.ok !== true) {
        const failure = new Error(String(payload?.message ?? payload?.error ?? `HTTP ${response.status}`))
        failure.code = payload?.error ?? 'http'
        failure.status = response.status
        throw failure
      }
      return payload
    }

    function messageOf(failure) {
      if (failure !== null && failure !== undefined && typeof failure.message === 'string' && failure.message !== '') return failure.message
      return String(failure)
    }

    /* ------------------------------------------------------------------ */
    /* Components                                                          */
    /* ------------------------------------------------------------------ */

    function GraphGlyph({ size = 14 }) {
      const dimension = Number(size) > 0 ? Number(size) : 14
      return h('svg', {
        width: dimension,
        height: dimension,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none' },
      },
      h('g', { fill: 'none', stroke: 'var(--dsw-alias-label-secondary)', strokeWidth: 1.1, strokeLinecap: 'round' },
        h('path', { d: 'M5 4.2 8 3l3 1.2' }),
        h('path', { d: 'M5 4.2v4L8 11' }),
        h('path', { d: 'M11 4.2v4L8 11' }),
      ),
      h('g', { fill: 'var(--dsw-alias-brand-primary)' },
        h('circle', { cx: 5, cy: 4.2, r: 1.7 }),
        h('circle', { cx: 11, cy: 4.2, r: 1.7 }),
        h('circle', { cx: 8, cy: 3, r: 1.4 }),
        h('circle', { cx: 8, cy: 11, r: 1.9 }),
      ))
    }

    function RootBar({ root, draft, vaults, open, busy, workspace, workspaceAvailable, pickerAvailable, onToggle, onDraft, onApply, onUseWorkspace, onBrowse, onPick }) {
      return h('div', { className: 'dsh-gv-rootbar' },
        h('button', {
          type: 'button',
          className: 'dsh-gv-root-toggle',
          onClick: onToggle,
          title: root === '' ? t('setup.none') : root,
          'aria-expanded': open,
        },
        h(GraphGlyph, { size: 13 }),
        h('span', { className: 'dsh-gv-root-path' }, root === '' ? t('setup.none') : root)),
        open === true
          ? h('div', { className: 'dsh-gv-root-form' },
            h('label', { className: 'dsh-gv-root-label', htmlFor: 'dsh-gv-root-input' }, t('setup.rootLabel')),
            h('div', { className: 'dsh-gv-root-row' },
              h('input', {
                id: 'dsh-gv-root-input',
                className: 'dsh-gv-root-input',
                type: 'text',
                value: draft,
                spellCheck: false,
                placeholder: t('setup.placeholder'),
                onChange: (event) => onDraft(String(event?.target?.value ?? '')),
                onKeyDown: (event) => {
                  if (event?.key === 'Enter' && typeof onApply === 'function') onApply()
                },
              }),
              h('button', {
                type: 'button',
                className: 'dsh-gv-btn dsh-gv-browse',
                disabled: busy === true || pickerAvailable !== true,
                title: pickerAvailable === true ? t('setup.browseTitle') : t('setup.pickerUnavailable'),
                onClick: onBrowse,
              }, t('setup.browse'))),
            h('div', { className: 'dsh-gv-root-actions' },
              h('button', { type: 'button', className: 'dsh-gv-btn dsh-gv-apply', disabled: busy === true, onClick: onApply }, busy === true ? t('setup.busy') : t('setup.apply')),
              h('button', {
                type: 'button',
                className: 'dsh-gv-btn dsh-gv-workspace',
                disabled: busy === true || workspaceAvailable !== true,
                title: workspaceAvailable === true ? workspace : t('setup.workspaceUnavailable'),
                onClick: onUseWorkspace,
              }, t('setup.useWorkspace'))),
            workspaceAvailable === true
              ? null
              : h('div', { className: 'dsh-gv-hint dsh-gv-workspace-hint' }, t('setup.workspaceUnavailable')),
            h('div', { className: 'dsh-gv-root-label' }, t('setup.vaults')),
            vaults.length === 0
              ? h('div', { className: 'dsh-gv-hint' }, t('setup.vaultsEmpty'))
              : h('ul', { className: 'dsh-gv-vault-list' }, vaults.map((vault) => h('li', { key: vault.path },
                h('button', { type: 'button', className: 'dsh-gv-vault', onClick: () => onPick(vault.path), title: vault.path },
                  h('span', null, vault.name),
                  h('span', { className: 'dsh-gv-vault-path' }, vault.path))))))
          : null)
    }

    function Toolbar({
      query, onQuery, mode, onMode, depth, onDepth, showUnresolved, onShowUnresolved,
      showOrphans, onShowOrphans, showArrows, onShowArrows, showAttachments, onShowAttachments,
      tag, onTag, tagOptions, onRescan, loading, hasRoot,
    }) {
      return h('div', { className: 'dsh-gv-toolbar' },
        h('input', {
          className: 'dsh-gv-search',
          type: 'search',
          value: query,
          placeholder: t('toolbar.search'),
          'aria-label': t('toolbar.search'),
          onChange: (event) => onQuery(String(event?.target?.value ?? '')),
        }),
        h('div', { className: 'dsh-gv-modes', role: 'group', 'aria-label': t('toolbar.mode') },
          h('button', {
            type: 'button',
            className: mode === 'global' ? 'dsh-gv-mode is-active' : 'dsh-gv-mode',
            'aria-pressed': mode === 'global',
            onClick: () => onMode('global'),
          }, t('toolbar.global')),
          h('button', {
            type: 'button',
            className: mode === 'local' ? 'dsh-gv-mode is-active' : 'dsh-gv-mode',
            'aria-pressed': mode === 'local',
            onClick: () => onMode('local'),
          }, t('toolbar.local')),
          mode === 'local'
            ? h('select', {
              className: 'dsh-gv-depth',
              value: String(depth),
              'aria-label': t('toolbar.depth'),
              onChange: (event) => onDepth(Number(event?.target?.value) === 2 ? 2 : 1),
            },
            h('option', { value: '1' }, `${t('toolbar.depth')} 1`),
            h('option', { value: '2' }, `${t('toolbar.depth')} 2`))
            : null),
        h('label', { className: 'dsh-gv-check', title: t('toolbar.attachments') },
          h('input', {
            type: 'checkbox',
            className: 'dsh-gv-attachments',
            checked: showAttachments,
            onChange: (event) => onShowAttachments(event?.target?.checked === true),
          }),
          h('span', null, t('toolbar.attachments'))),
        h('label', { className: 'dsh-gv-check', title: t('toolbar.unresolved') },
          h('input', {
            type: 'checkbox',
            className: 'dsh-gv-unresolved',
            checked: showUnresolved,
            onChange: (event) => onShowUnresolved(event?.target?.checked === true),
          }),
          h('span', null, t('toolbar.unresolved'))),
        h('label', { className: 'dsh-gv-check', title: t('toolbar.orphans') },
          h('input', {
            type: 'checkbox',
            className: 'dsh-gv-orphans',
            checked: showOrphans,
            onChange: (event) => onShowOrphans(event?.target?.checked === true),
          }),
          h('span', null, t('toolbar.orphans'))),
        h('label', { className: 'dsh-gv-check', title: t('toolbar.arrows') },
          h('input', {
            type: 'checkbox',
            className: 'dsh-gv-arrows',
            checked: showArrows,
            onChange: (event) => onShowArrows(event?.target?.checked === true),
          }),
          h('span', null, t('toolbar.arrows'))),
        h('select', {
          className: 'dsh-gv-tags',
          value: tag,
          'aria-label': t('toolbar.tags'),
          onChange: (event) => onTag(String(event?.target?.value ?? '')),
        },
        h('option', { value: '' }, t('toolbar.allTags')),
        tagOptions.map((name) => h('option', { key: name, value: name }, `#${name}`))),
        h('button', {
          type: 'button',
          className: 'dsh-gv-rescan',
          disabled: loading === true || hasRoot !== true,
          onClick: onRescan,
        }, loading === true ? t('toolbar.scanning') : t('toolbar.rescan')))
    }

    function StatsBar({ stats, truncated, loading, hiddenAttachments }) {
      const hidden = Number(hiddenAttachments) || 0
      return h('div', { className: 'dsh-gv-stats' },
        stats === null
          ? null
          : [
            h('span', { key: 'notes', className: 'dsh-gv-stat-notes' }, `${t('stats.notes')} ${stats.notes}`),
            h('span', { key: 'links', className: 'dsh-gv-stat-links' }, `${t('stats.links')} ${stats.links}`),
            h('span', { key: 'tags', className: 'dsh-gv-stat-tags' }, `${t('stats.tags')} ${stats.tags}`),
          ],
        hidden > 0
          ? h('span', { key: 'attachments', className: 'dsh-gv-hidden-attachments' }, tCount('stats.attachmentsHidden', hidden))
          : null,
        truncated === true ? h('span', { key: 'truncated', className: 'dsh-gv-truncated' }, t('stats.truncated')) : null,
        loading === true ? h('span', { key: 'loading', className: 'dsh-gv-scanning' }, t('toolbar.scanning')) : null)
    }

    function DetailList({ label, items, onSelect }) {
      return h('div', { className: 'dsh-gv-detail-section' },
        h('div', { className: 'dsh-gv-detail-label' }, label),
        items.length === 0
          ? h('div', { className: 'dsh-gv-detail-empty' }, t('detail.none'))
          : h('ul', { className: 'dsh-gv-detail-list' }, items.map((item) => h('li', { key: `${label}:${item.id}` },
            h('button', {
              type: 'button',
              className: 'dsh-gv-detail-link',
              title: item.id,
              onClick: () => onSelect(item.id),
            },
            h('span', { className: 'dsh-gv-detail-link-title' }, item.title),
            item.kind === 'embed' ? h('span', { className: 'dsh-gv-detail-kind' }, t('detail.embed')) : null)))))
    }

    function Details({ node, inbound, outbound, onSelect, onOpen, onTag, onClose }) {
      const ghost = node.ghost === true
      return h('div', { className: 'dsh-gv-detail', 'data-ghost': ghost ? 'true' : 'false' },
        h('div', { className: 'dsh-gv-detail-head' },
          h('span', { className: 'dsh-gv-detail-title', title: node.id }, node.title),
          h('button', { type: 'button', className: 'dsh-gv-detail-close', onClick: onClose, 'aria-label': t('detail.close') }, '×')),
        ghost
          ? h('div', { className: 'dsh-gv-detail-ghost' }, t('detail.ghostHint'))
          : [
            h('div', { key: 'path', className: 'dsh-gv-detail-row' },
              h('span', { className: 'dsh-gv-detail-key' }, t('detail.path')),
              h('span', { className: 'dsh-gv-detail-value' }, node.id)),
            h('div', { key: 'folder', className: 'dsh-gv-detail-row' },
              h('span', { className: 'dsh-gv-detail-key' }, t('detail.folder')),
              h('span', { className: 'dsh-gv-detail-value' }, node.folder === '' ? '.' : node.folder)),
            (node.tags ?? []).length > 0
              ? h('div', { key: 'tags', className: 'dsh-gv-detail-row' },
                h('span', { className: 'dsh-gv-detail-key' }, t('detail.tags')),
                h('span', { className: 'dsh-gv-detail-tags' }, node.tags.map((tag) => h('button', {
                  key: tag,
                  type: 'button',
                  className: 'dsh-gv-chip',
                  onClick: () => onTag(tag),
                }, `#${tag}`))))
              : null,
            h('div', { key: 'actions', className: 'dsh-gv-detail-actions' },
              h('button', { type: 'button', className: 'dsh-gv-open', onClick: () => onOpen(node.id) }, t('detail.open'))),
          ],
        ghost ? null : h(DetailList, { label: t('detail.out'), items: outbound, onSelect }),
        ghost ? null : h(DetailList, { label: t('detail.in'), items: inbound, onSelect }))
    }

    function PreviewOverlay({ preview, onClose }) {
      return h('div', { className: 'dsh-gv-preview' },
        h('div', { className: 'dsh-gv-preview-head' },
          h('span', { className: 'dsh-gv-preview-title' }, preview.loading === true ? t('preview.loading') : (preview.title || preview.id)),
          h('button', { type: 'button', className: 'dsh-gv-preview-close', onClick: onClose }, t('preview.close'))),
        preview.error !== ''
          ? h('div', { className: 'dsh-gv-preview-error', role: 'alert' }, preview.error)
          : null,
        preview.loading === true
          ? null
          : h('pre', { className: 'dsh-gv-preview-text' }, preview.text),
        preview.loading !== true && preview.links.length > 0
          ? h('div', { className: 'dsh-gv-preview-links' },
            h('span', { className: 'dsh-gv-preview-links-label' }, t('preview.links')),
            preview.links.map((target) => h('span', { key: target, className: 'dsh-gv-preview-link' }, target)))
          : null)
    }

    /** Device pixel ratio, defensively clamped to a positive number. */
    function devicePixelRatioOf() {
      try {
        const value = typeof window !== 'undefined' && window.devicePixelRatio !== undefined ? Number(window.devicePixelRatio) : 1
        return Number.isFinite(value) && value > 0 ? value : 1
      } catch {
        return 1
      }
    }

    /** CSS-pixel size of one element, or null when the layout engine gives nothing. */
    function cssSizeOf(element) {
      if (element === null || element === undefined) return null
      let rect = null
      try {
        if (typeof element.getBoundingClientRect === 'function') rect = element.getBoundingClientRect()
      } catch {
        rect = null
      }
      if (rect !== null && rect !== undefined && Number(rect.width) > 0 && Number(rect.height) > 0) {
        return { width: Number(rect.width), height: Number(rect.height) }
      }
      const width = Number(element.clientWidth)
      const height = Number(element.clientHeight)
      if (width > 0 && height > 0) return { width, height }
      return null
    }

    /**
     * Resize one canvas' backing store to `size` CSS pixels at `dpr` and pin its CSS box.
     * A canvas defaults to a 300×150 bitmap and is then stretched by CSS, clipping every
     * CSS-pixel drawing coordinate outside it; this keeps bitmap and layout box aligned.
     */
    function resizeBackingStore(canvas, size, dpr) {
      const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
      const cssWidth = Number(size?.width) > 0 ? Number(size.width) : VIEW_FALLBACK.width
      const cssHeight = Number(size?.height) > 0 ? Number(size.height) : VIEW_FALLBACK.height
      const width = Math.max(1, Math.round(cssWidth * ratio))
      const height = Math.max(1, Math.round(cssHeight * ratio))
      if (canvas !== null && canvas !== undefined) {
        if (Number(canvas.width) !== width) canvas.width = width
        if (Number(canvas.height) !== height) canvas.height = height
        if (canvas.style !== null && canvas.style !== undefined) {
          if (canvas.style.width !== `${cssWidth}px`) canvas.style.width = `${cssWidth}px`
          if (canvas.style.height !== `${cssHeight}px`) canvas.style.height = `${cssHeight}px`
        }
      }
      return { width, height, cssWidth, cssHeight, dpr: ratio }
    }

    function GraphCanvas({ graph, selectedId, hoveredId, matched, showArrows, hostRef, onSelect, onHover, onOpen }) {
      const canvasRef = useRef(null)
      const layoutRef = useRef(null)
      const viewRef = useRef({ zoom: 1, panX: 0, panY: 0 })
      const dragRef = useRef(null)
      const frameRef = useRef(0)
      const fitRef = useRef(true)
      const sizeRef = useRef({ width: VIEW_FALLBACK.width, height: VIEW_FALLBACK.height })
      const dprRef = useRef(1)

      const containerElement = () => (hostRef !== null && hostRef !== undefined ? hostRef.current : null)

      /** CSS-pixel viewport size; drawing and hit testing both use this space. */
      const measure = () => {
        const measured = cssSizeOf(containerElement()) ?? cssSizeOf(canvasRef.current)
        if (measured !== null) sizeRef.current = measured
        return sizeRef.current
      }

      /**
       * Bitmap = CSS box × DPR, CSS box pinned to the measured size. Without this the
       * canvas keeps its 300×150 default bitmap and clips every CSS-pixel drawing
       * coordinate beyond it (the real sidebar renders completely empty).
       */
      const syncSize = () => {
        const canvas = canvasRef.current
        const measured = cssSizeOf(containerElement()) ?? cssSizeOf(canvas)
        const size = measured ?? sizeRef.current
        const applied = resizeBackingStore(canvas, size, devicePixelRatioOf())
        sizeRef.current = { width: applied.cssWidth, height: applied.cssHeight }
        dprRef.current = applied.dpr
        return { width: applied.cssWidth, height: applied.cssHeight, dpr: applied.dpr }
      }

      const paint = () => {
        const canvas = canvasRef.current
        if (canvas === null || canvas === undefined || typeof canvas.getContext !== 'function') return
        const size = syncSize()
        let context = null
        try {
          context = canvas.getContext('2d')
        } catch {
          context = null
        }
        if (context === null || context === undefined) return
        // Draw in CSS pixels: scale the device-pixel bitmap by DPR once per frame so
        // hitTest/toScreen/pointer coordinates stay in one space.
        if (typeof context.setTransform === 'function') context.setTransform(size.dpr, 0, 0, size.dpr, 0, 0)
        drawScene(context, layoutRef.current, viewRef.current, { width: size.width, height: size.height }, {
          theme: readTheme(canvas),
          selectedId,
          hoveredId,
          matched,
          showArrows,
        })
      }
      const paintRef = useRef(paint)
      paintRef.current = paint

      const runFrame = () => {
        if (typeof requestAnimationFrame !== 'function') return
        if (frameRef.current !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current)
        const tick = () => {
          frameRef.current = 0
          const layout = layoutRef.current
          if (layout === null) return
          const size = measure()
          const running = layout.alpha > FORCE.alphaMin
          if (running) stepLayout(layout, size)
          // First time the layout cools down, fit it into the viewport (Obsidian fits
          // on open); a user gesture disables the automatic fit for this graph.
          if (running && layout.alpha <= FORCE.alphaMin && fitRef.current === true) {
            fitRef.current = false
            viewRef.current = fitView(layout, size)
          }
          const fading = advanceFades(layout)
          paintRef.current()
          if (running || fading || dragRef.current !== null) frameRef.current = requestAnimationFrame(tick)
        }
        frameRef.current = requestAnimationFrame(tick)
      }

      useEffect(() => {
        const size = syncSize()
        layoutRef.current = createLayout(graph.nodes, graph.links, size)
        dragRef.current = null
        fitRef.current = true
        paintRef.current()
        runFrame()
        return () => {
          if (frameRef.current !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current)
          frameRef.current = 0
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [graph])

      useEffect(() => {
        paintRef.current()
      })

      // Follow the container: a ResizeObserver when available, window resize otherwise.
      useEffect(() => {
        const host = containerElement() ?? canvasRef.current
        if (host === null || host === undefined) return undefined
        const handle = () => {
          syncSize()
          paintRef.current()
          runFrame()
        }
        let observer = null
        let listening = false
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => handle())
          if (typeof observer.observe === 'function') observer.observe(host)
        } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', handle)
          listening = true
        }
        return () => {
          if (observer !== null && typeof observer.disconnect === 'function') observer.disconnect()
          if (listening === true && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', handle)
          }
        }
      }, [])

      // Selection/hover changes re-run the easing loop so highlights settle smoothly.
      useEffect(() => {
        runFrame()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [selectedId, hoveredId])

      const pointerFor = (event) => {
        const canvas = canvasRef.current
        const rect = canvas !== null && canvas !== undefined && typeof canvas.getBoundingClientRect === 'function'
          ? canvas.getBoundingClientRect()
          : { left: 0, top: 0 }
        return {
          x: (Number(event?.clientX) || 0) - (Number(rect?.left) || 0),
          y: (Number(event?.clientY) || 0) - (Number(rect?.top) || 0),
        }
      }

      const handleWheel = (event) => {
        if (typeof event?.preventDefault === 'function') event.preventDefault()
        fitRef.current = false
        const size = measure()
        viewRef.current = zoomAround(viewRef.current, pointerFor(event), wheelFactor(event?.deltaY), size)
        paintRef.current()
      }

      const handleMouseDown = (event) => {
        fitRef.current = false
        const size = measure()
        const pointer = pointerFor(event)
        const hit = hitTest(layoutRef.current, pointer, viewRef.current, size)
        if (hit !== null) {
          const layout = layoutRef.current
          if (layout !== null) {
            layout.alpha = Math.max(layout.alpha, 0.3)
            runFrame()
          }
          dragRef.current = { kind: 'node', id: hit.id, moved: 0, lastX: pointer.x, lastY: pointer.y }
          if (typeof onSelect === 'function') onSelect(hit.id)
        } else {
          dragRef.current = { kind: 'pan', x: pointer.x, y: pointer.y, moved: 0 }
        }
        paintRef.current()
      }

      const handleMouseMove = (event) => {
        const size = measure()
        const pointer = pointerFor(event)
        const drag = dragRef.current
        if (drag === null) {
          const hit = hitTest(layoutRef.current, pointer, viewRef.current, size)
          const id = hit === null ? null : hit.id
          if (id !== (hoveredId ?? null) && typeof onHover === 'function') onHover(id)
          return
        }
        if (drag.kind === 'node') {
          const layout = layoutRef.current
          const node = layout?.nodes.find((item) => item.id === drag.id)
          if (node === undefined || node === null) return
          drag.moved += Math.hypot(pointer.x - drag.lastX, pointer.y - drag.lastY)
          drag.lastX = pointer.x
          drag.lastY = pointer.y
          // Obsidian pins a dragged node (fx/fy) and releases it on mouse-up.
          const scene = toScene(viewRef.current, pointer, size)
          node.fx = scene.x
          node.fy = scene.y
          node.x = scene.x
          node.y = scene.y
          paintRef.current()
          return
        }
        const dx = pointer.x - drag.x
        const dy = pointer.y - drag.y
        drag.moved += Math.abs(dx) + Math.abs(dy)
        drag.x = pointer.x
        drag.y = pointer.y
        viewRef.current = { zoom: viewRef.current.zoom, panX: viewRef.current.panX + dx, panY: viewRef.current.panY + dy }
        paintRef.current()
      }

      const handleMouseUp = () => {
        const drag = dragRef.current
        dragRef.current = null
        if (drag === null) return
        if (drag.kind === 'node') {
          const layout = layoutRef.current
          const node = layout?.nodes.find((item) => item.id === drag.id)
          if (node !== undefined && node !== null) {
            node.fx = null
            node.fy = null
          }
          if (layout !== null) {
            layout.alpha = Math.max(layout.alpha, 0.3)
            runFrame()
          }
          return
        }
        if (drag.moved < 4 && typeof onSelect === 'function') onSelect(null)
      }

      const handleMouseLeave = () => {
        dragRef.current = null
        if (typeof onHover === 'function') onHover(null)
      }

      const handleDoubleClick = (event) => {
        const size = measure()
        const hit = hitTest(layoutRef.current, pointerFor(event), viewRef.current, size)
        if (hit !== null && typeof onOpen === 'function') onOpen(hit.id)
      }

      return h('canvas', {
        ref: canvasRef,
        className: 'dsh-gv-canvas',
        role: 'img',
        'aria-label': t('graph.canvas'),
        onWheel: handleWheel,
        onMouseDown: handleMouseDown,
        onMouseMove: handleMouseMove,
        onMouseUp: handleMouseUp,
        onMouseLeave: handleMouseLeave,
        onDoubleClick: handleDoubleClick,
      })
    }

    function uniqueTargets(items) {
      const seen = new Set()
      const out = []
      for (const item of items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        out.push(item)
      }
      return out
    }

    function GraphPanel(props) {
      const sessionProps = props !== null && typeof props === 'object' ? props : {}
      const sessionId = typeof sessionProps.sessionId === 'string' ? sessionProps.sessionId : ''
      const useSessions = sessionProps.useSessions
      // Optional native directory picker, bound by `apply` from the `uiWorkspace` client
      // service; null when the environment has none.
      const pickDirectory = typeof sessionProps.pickDirectory === 'function' ? sessionProps.pickDirectory : null
      // Standard slot props (`sidebar.right.pane.tab` is session-scoped): the workspace
      // button must target the current session cwd, never the Host process cwd.
      let sessionWorkspace = ''
      if (typeof useSessions === 'function') {
        const cwd = useSessions((sessions) => (sessions !== null && typeof sessions === 'object' && sessions.byId !== undefined
          ? (sessions.byId[sessionId]?.cwd ?? '')
          : ''))
        sessionWorkspace = typeof cwd === 'string' ? cwd.trim() : ''
      }
      const workspaceAvailable = sessionWorkspace !== ''
      const hostRef = useRef(null)
      // Last toggle values confirmed by the server; null until the GET completes.
      const persistedToggles = useRef(null)
      const persistTimer = useRef(0)
      const persistQueue = useRef(Promise.resolve())
      const [settings, setSettings] = useState(null)
      const [info, setInfo] = useState(null)
      const [vaults, setVaults] = useState([])
      const [graph, setGraph] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const [query, setQuery] = useState('')
      const [mode, setMode] = useState('global')
      const [depth, setDepth] = useState(1)
      const [tag, setTag] = useState('')
      const [showUnresolved, setShowUnresolved] = useState(true)
      const [showOrphans, setShowOrphans] = useState(true)
      const [showArrows, setShowArrows] = useState(false)
      const [showAttachments, setShowAttachments] = useState(false)
      const [selectedId, setSelectedId] = useState(null)
      const [hoveredId, setHoveredId] = useState(null)
      const [preview, setPreview] = useState(null)
      const [rootDraft, setRootDraft] = useState('')
      const [rootOpen, setRootOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [scanTick, setScanTick] = useState(0)
      const root = typeof settings?.vaultRoot === 'string' ? settings.vaultRoot : ''

      /* Load server settings, info and the Obsidian vault registry once. */
      useEffect(() => {
        let cancelled = false
        const load = async () => {
          try {
            const [loaded, meta] = await Promise.all([requestJson('settings'), requestJson('info')])
            if (cancelled) return
            persistedToggles.current = toggleSnapshot(loaded)
            setSettings(loaded)
            setInfo(meta)
            const stored = typeof loaded?.vaultRoot === 'string' ? loaded.vaultRoot : ''
            setRootDraft(stored !== '' ? stored : String(meta?.defaultRoot ?? ''))
            setShowUnresolved(loaded?.showUnresolved !== false)
            setShowOrphans(loaded?.showOrphans !== false)
            setShowArrows(loaded?.showArrows === true)
            setShowAttachments(loaded?.showAttachments === true)
            setRootOpen(stored === '')
          } catch (failure) {
            if (!cancelled) setError(messageOf(failure))
          }
          try {
            const registry = await requestJson('vaults')
            if (!cancelled) setVaults(Array.isArray(registry?.vaults) ? registry.vaults : [])
          } catch {
            /* the Obsidian registry is optional */
          }
        }
        void load()
        return () => {
          cancelled = true
        }
      }, [])

      /**
       * Persist toolbar switches: after a 300 ms pause send only the fields that differ
       * from the last server-confirmed values (PATCH semantics). Requests are queued so
       * quick successive toggles cannot land out of order, and a failure is silent — the
       * local view keeps the user's choice and the next change retries.
       */
      useEffect(() => {
        const known = persistedToggles.current
        if (known === null) return undefined
        const current = { showUnresolved, showOrphans, showArrows, showAttachments }
        const patch = {}
        for (const key of TOGGLE_KEYS) {
          if (current[key] !== known[key]) patch[key] = current[key]
        }
        if (Object.keys(patch).length === 0) return undefined
        if (persistTimer.current !== 0) clearTimeout(persistTimer.current)
        persistTimer.current = setTimeout(() => {
          persistTimer.current = 0
          const send = () => requestJson('settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          }).then((saved) => {
            persistedToggles.current = toggleSnapshot(saved)
          }).catch(() => {
            /* best effort: keep the local state, retry on the next change */
          })
          persistQueue.current = persistQueue.current.then(send, send)
        }, SETTINGS_SAVE_DELAY_MS)
        return () => {
          if (persistTimer.current !== 0) {
            clearTimeout(persistTimer.current)
            persistTimer.current = 0
          }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [showUnresolved, showOrphans, showArrows, showAttachments])

      /* Scan whenever the stored root (or an explicit rescan) changes. */
      useEffect(() => {
        if (root === '') {
          setGraph(null)
          setLoading(false)
          return undefined
        }
        let cancelled = false
        setLoading(true)
        setError('')
        const suffix = `graph?root=${encodeURIComponent(root)}${scanTick > 0 ? '&refresh=1' : ''}`
        requestJson(suffix)
          .then((payload) => {
            if (cancelled) return
            setGraph(payload)
            setSelectedId(null)
            setPreview(null)
          })
          .catch((failure) => {
            if (cancelled) return
            setGraph(null)
            setError(messageOf(failure))
          })
          .finally(() => {
            if (!cancelled) setLoading(false)
          })
        return () => {
          cancelled = true
        }
      }, [root, scanTick])

      const viewGraph = useMemo(() => buildGraphView(graph, {
        tag,
        mode,
        depth,
        selectedId,
        showUnresolved,
        showOrphans,
        showAttachments,
      }), [graph, tag, mode, depth, selectedId, showUnresolved, showOrphans, showAttachments])
      const tagOptions = useMemo(() => collectTags(graph), [graph])
      const matched = useMemo(() => matchIds(viewGraph.nodes, query), [viewGraph, query])
      const selectedNode = useMemo(() => {
        if (selectedId === null) return null
        return viewGraph.nodes.find((node) => node.id === selectedId)
          ?? (graph?.nodes ?? []).find((node) => node.id === selectedId)
          ?? null
      }, [viewGraph, graph, selectedId])

      useEffect(() => {
        if (selectedId !== null && selectedNode === null) setSelectedId(null)
      }, [selectedId, selectedNode])

      const selectionLists = useMemo(() => {
        if (selectedNode === null || graph === null) return { outbound: [], inbound: [] }
        const titles = new Map((graph.nodes ?? []).map((node) => [node.id, node.title]))
        const outbound = uniqueTargets(graph.links
          .filter((link) => link.source === selectedNode.id)
          .map((link) => ({ id: link.target, title: titles.get(link.target) ?? link.target, kind: link.kind })))
        const inbound = uniqueTargets(graph.links
          .filter((link) => link.target === selectedNode.id)
          .map((link) => ({ id: link.source, title: titles.get(link.source) ?? link.source, kind: link.kind })))
        if (selectedNode.ghost === true) {
          for (const entry of graph.unresolved ?? []) {
            if (ghostNodeId(entry.target) !== selectedNode.id) continue
            inbound.push({ id: entry.source, title: titles.get(entry.source) ?? entry.source, kind: entry.kind ?? 'link' })
          }
        }
        return { outbound, inbound: uniqueTargets(inbound) }
      }, [graph, selectedNode])

      const saveRoot = useCallback(async (value) => {
        const next = String(value ?? '').trim()
        setBusy(true)
        try {
          const saved = await requestJson('settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ vaultRoot: next }),
          })
          setSettings(saved)
          setRootDraft(next === '' ? String(info?.defaultRoot ?? '') : next)
          setRootOpen(next === '')
          setScanTick((tick) => tick + 1)
        } catch (failure) {
          setError(messageOf(failure))
        } finally {
          setBusy(false)
        }
      }, [info])

      const openPreview = useCallback(async (id) => {
        if (typeof id !== 'string' || id === '' || id.startsWith('?')) return
        setPreview({ id, title: '', text: '', links: [], loading: true, error: '' })
        try {
          const note = await requestJson(`note?root=${encodeURIComponent(root)}&path=${encodeURIComponent(id)}`)
          const text = typeof note?.text === 'string' ? note.text : ''
          setPreview({ id, title: String(note?.title ?? id), text, links: parseWikiLinks(text), loading: false, error: '' })
        } catch (failure) {
          setPreview({ id, title: id, text: '', links: [], loading: false, error: messageOf(failure) })
        }
      }, [root])

      const applyRoot = () => {
        void saveRoot(rootDraft)
      }
      /** Browse… → native picker → same save/rescan path as a typed path. */
      const browseRoot = async () => {
        if (pickDirectory === null) return
        setError('')
        try {
          const picked = await pickDirectory()
          if (typeof picked !== 'string') return
          const value = picked.trim()
          if (value === '') return
          setRootDraft(value)
          await saveRoot(value)
        } catch (failure) {
          setError(`${t('error.pickFailed')}: ${messageOf(failure)}`)
        }
      }
      const useWorkspace = () => {
        if (!workspaceAvailable) return
        setRootDraft(sessionWorkspace)
        void saveRoot(sessionWorkspace)
      }
      const pickVault = (path) => {
        setRootDraft(path)
        void saveRoot(path)
      }
      const rescan = () => setScanTick((tick) => tick + 1)

      const localWithoutSelection = mode === 'local' && selectedId === null
      return h('div', {
        className: 'dsh-gv-root',
        'data-mode': mode,
        'data-depth': String(depth),
        'data-root': root,
        'data-root-open': rootOpen ? 'true' : 'false',
        'data-view-nodes': String(viewGraph.nodes.length),
        'data-view-links': String(viewGraph.links.length),
        'data-matches': matched === null ? '' : String(matched.size),
        'data-selected': selectedId ?? '',
        'data-loading': loading ? 'true' : 'false',
        'data-show-attachments': showAttachments ? 'true' : 'false',
        'data-hidden-attachments': String(Number(viewGraph.hiddenAttachments) || 0),
        'data-workspace': workspaceAvailable ? 'available' : 'unavailable',
      },
      h('style', { 'data-dsh-gv-style': 'panel' }, CSS),
      h(RootBar, {
        root,
        draft: rootDraft,
        vaults,
        open: rootOpen,
        busy,
        workspace: sessionWorkspace,
        workspaceAvailable,
        pickerAvailable: pickDirectory !== null,
        onToggle: () => setRootOpen((open) => !open),
        onDraft: setRootDraft,
        onApply: applyRoot,
        onUseWorkspace: useWorkspace,
        onBrowse: browseRoot,
        onPick: pickVault,
      }),
      h(Toolbar, {
        query,
        onQuery: setQuery,
        mode,
        onMode: setMode,
        depth,
        onDepth: setDepth,
        showUnresolved,
        onShowUnresolved: setShowUnresolved,
        showOrphans,
        onShowOrphans: setShowOrphans,
        showArrows,
        onShowArrows: setShowArrows,
        showAttachments,
        onShowAttachments: setShowAttachments,
        tag,
        onTag: setTag,
        tagOptions,
        onRescan: rescan,
        loading,
        hasRoot: root !== '',
      }),
      h(StatsBar, {
        stats: graph?.stats ?? null,
        truncated: graph?.truncated === true,
        loading,
        hiddenAttachments: Number(viewGraph.hiddenAttachments) || 0,
      }),
      h('div', { className: 'dsh-gv-body' },
        h('div', { className: 'dsh-gv-canvas-host', ref: hostRef },
          graph !== null && root !== ''
            ? h(GraphCanvas, {
              graph: viewGraph,
              selectedId,
              hoveredId,
              matched,
              showArrows,
              hostRef,
              onSelect: setSelectedId,
              onHover: (id) => setHoveredId(id ?? null),
              onOpen: (id) => {
                setSelectedId(id)
                void openPreview(id)
              },
            })
            : null,
          root === '' || graph === null
            ? h('div', { className: 'dsh-gv-empty' },
              h('div', { className: 'dsh-gv-empty-title' }, root === '' ? t('empty.title') : t('toolbar.scanning')),
              root === '' ? h('div', { className: 'dsh-gv-empty-hint' }, t('empty.hint')) : null,
              root === ''
                ? h('button', { type: 'button', className: 'dsh-gv-empty-action', onClick: () => setRootOpen(true) }, t('empty.configure'))
                : null)
            : null,
          graph !== null && viewGraph.nodes.length === 0
            ? h('div', { className: 'dsh-gv-status' }, localWithoutSelection ? t('stats.localEmpty') : t('stats.empty'))
            : null,
          error !== ''
            ? h('div', { className: 'dsh-gv-error', role: 'alert' },
              h('span', { className: 'dsh-gv-error-text' }, error),
              h('button', { type: 'button', className: 'dsh-gv-retry', onClick: rescan }, t('error.retry')))
            : null),
        selectedNode !== null
          ? h(Details, {
            node: selectedNode,
            inbound: selectionLists.inbound,
            outbound: selectionLists.outbound,
            onSelect: setSelectedId,
            onOpen: (id) => void openPreview(id),
            onTag: (name) => setTag(name),
            onClose: () => setSelectedId(null),
          })
          : null),
      preview !== null ? h(PreviewOverlay, { preview, onClose: () => setPreview(null) }) : null)
    }

    /* ------------------------------------------------------------------ */
    /* Styles (DSH theme tokens only)                                      */
    /* ------------------------------------------------------------------ */

    const CSS = `
.dsh-gv-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12px}
.dsh-gv-rootbar{display:flex;flex-direction:column;gap:6px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dsh-gv-root-toggle{display:flex;align-items:center;gap:6px;width:100%;background:transparent;border:0;color:var(--dsw-alias-label-secondary);padding:2px 0;cursor:pointer;text-align:left;font:inherit}
.dsh-gv-root-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-gv-root-form{display:flex;flex-direction:column;gap:4px}
.dsh-gv-root-label{color:var(--dsw-alias-label-secondary);font-size:11px}
.dsh-gv-root-input{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 6px;font:inherit}
.dsh-gv-root-row{display:flex;align-items:center;gap:6px}
.dsh-gv-root-row .dsh-gv-root-input{flex:1 1 auto;min-width:0;width:auto}
.dsh-gv-browse{flex:none;white-space:nowrap}
.dsh-gv-root-actions{display:flex;gap:6px}
.dsh-gv-btn{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:3px 8px;font:inherit;cursor:pointer}
.dsh-gv-btn:disabled{opacity:.5;cursor:default}
.dsh-gv-hint{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5}
.dsh-gv-vault-list{list-style:none;margin:0;padding:0;max-height:140px;overflow:auto}
.dsh-gv-vault{display:flex;flex-direction:column;width:100%;text-align:left;background:transparent;border:0;border-radius:6px;padding:3px 6px;color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
.dsh-gv-vault:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-gv-vault-path{color:var(--dsw-alias-label-secondary);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-gv-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dsh-gv-search{flex:1 1 140px;min-width:110px;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:3px 7px;font:inherit}
.dsh-gv-modes{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;overflow:hidden}
.dsh-gv-mode{background:transparent;border:0;color:var(--dsw-alias-label-secondary);padding:3px 8px;font:inherit;cursor:pointer}
.dsh-gv-mode.is-active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-gv-depth,.dsh-gv-tags{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px 4px;font:inherit;max-width:130px}
.dsh-gv-check{display:inline-flex;align-items:center;gap:3px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-gv-stats{display:flex;gap:8px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;flex-wrap:wrap}
.dsh-gv-truncated{color:var(--dsw-alias-state-warn-primary)}
.dsh-gv-scanning{color:var(--dsw-alias-brand-primary)}
.dsh-gv-body{display:flex;flex-direction:column;flex:1 1 auto;min-height:0}
.dsh-gv-canvas-host{position:relative;flex:1 1 220px;min-height:180px;background:var(--dsw-alias-bg-base)}
.dsh-gv-canvas{display:block;width:100%;height:100%;cursor:grab}
.dsh-gv-canvas:active{cursor:grabbing}
.dsh-gv-status,.dsh-gv-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:16px;text-align:center;color:var(--dsw-alias-label-secondary)}
.dsh-gv-empty-title{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-gv-empty-hint{max-width:280px;line-height:1.5}
.dsh-gv-error{position:absolute;left:8px;right:8px;bottom:8px;display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:6px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-state-error-primary)}
.dsh-gv-error-text{flex:1 1 auto;overflow-wrap:anywhere}
.dsh-gv-detail{border-top:1px solid var(--dsw-alias-border-l1);max-height:45%;overflow:auto;padding:6px 8px;background:var(--dsw-alias-bg-layer-1)}
.dsh-gv-detail-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-gv-detail-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-gv-detail-close{background:transparent;border:0;color:var(--dsw-alias-label-secondary);font-size:16px;line-height:1;cursor:pointer}
.dsh-gv-detail-row{display:flex;gap:6px;margin-top:3px;font-size:11px}
.dsh-gv-detail-key{color:var(--dsw-alias-label-secondary);flex:none}
.dsh-gv-detail-value{overflow-wrap:anywhere}
.dsh-gv-detail-tags{display:flex;flex-wrap:wrap;gap:4px}
.dsh-gv-chip{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:0 6px;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer}
.dsh-gv-detail-actions{margin-top:6px}
.dsh-gv-detail-section{margin-top:8px}
.dsh-gv-detail-label{color:var(--dsw-alias-label-secondary);font-size:11px;text-transform:uppercase;letter-spacing:.04em}
.dsh-gv-detail-list{list-style:none;margin:3px 0 0;padding:0}
.dsh-gv-detail-link{display:flex;align-items:center;gap:6px;width:100%;background:transparent;border:0;border-radius:4px;padding:2px 4px;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
.dsh-gv-detail-link:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-gv-detail-kind{color:var(--dsw-alias-label-secondary);font-size:10px;flex:none}
.dsh-gv-detail-empty{color:var(--dsw-alias-label-secondary);font-size:11px;margin-top:2px}
.dsh-gv-detail-ghost{margin-top:6px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dsh-gv-preview{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden}
.dsh-gv-preview-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-gv-preview-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-gv-preview-close{background:transparent;border:0;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit}
.dsh-gv-preview-error{padding:8px;color:var(--dsw-alias-state-error-primary)}
.dsh-gv-preview-text{flex:1 1 auto;overflow:auto;margin:0;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-gv-preview-links{display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:6px 8px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px}
.dsh-gv-preview-link{background:var(--dsw-alias-bg-layer-2);border-radius:10px;padding:1px 6px;border:1px solid var(--dsw-alias-border-l2)}
`

    /* ------------------------------------------------------------------ */
    /* Registration                                                        */
    /* ------------------------------------------------------------------ */

    function GraphTitle() {
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h(GraphGlyph, { size: 14 }),
        h('span', null, t('type.label')))
    }

    class Guard extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch() {
        /* the entry renders nothing instead of breaking the slot */
      }

      render() {
        if (this.state.failed) return null
        return this.props.children
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-graph-view: zh dictionary')
      ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-graph-view: en dictionary')
      ctx.effect(() => {
        boundTranslate = ctx.locale.bind(NS)
        return () => {
          boundTranslate = null
        }
      }, 'dsh-graph-view: translator')

      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TYPE_ID,
        kind: KIND,
        priority: 'extension',
        keepMounted: true,
        title: () => t('tab.title'),
        guide: [{
          id: 'graph',
          order: 40,
          title: () => t('guide.title'),
          description: () => t('guide.description'),
          icon: GraphGlyph,
        }],
      }), 'dsh-graph-view: tab type')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TYPE_ID,
        locale: NS,
      }, (props) => h(Guard, null, h(GraphPanel, { ...(props !== null && typeof props === 'object' ? props : {}), pickDirectory: resolvePickDirectory(ctx) })))), 'dsh-graph-view: tab body')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: TYPE_ID,
        locale: NS,
      }, GraphTitle)), 'dsh-graph-view: tab title')
    }

    // `__test` exposes the layout/geometry internals to the headless harness; the
    // loader ignores unknown fields.
    return {
      inject: ['slots', 'locale', 'sidebarRightTabs'],
      apply,
      __test: {
        GraphPanel,
        GraphCanvas,
        GraphGlyph,
        CSS,
        ZH,
        EN,
        PALETTE,
        UNRESOLVED_COLOR,
        MAX_SIM_NODES,
        MIN_ZOOM,
        MAX_ZOOM,
        LABEL_ZOOM,
        LABEL_DEGREE,
        RADIUS_MIN,
        RADIUS_CAP,
        LABEL_MAX_CHARS,
        SELECTED_LABEL_OFFSET,
        HIGHLIGHT_DIM,
        HIGHLIGHT_EASING,
        FORCE,
        LOCAL_ROOT_WEIGHT,
        VIEW_FALLBACK,
        compareText,
        firstSegment,
        paletteIndex,
        colorForFolder,
        nodeRadius,
        nodeScaleFor,
        textAlphaFor,
        labelFontFor,
        clampZoom,
        wheelFactor,
        toScreen,
        toScene,
        zoomAround,
        matchesQuery,
        matchIds,
        ghostNodeId,
        isAttachmentTarget,
        withoutAttachments,
        resolvePickDirectory,
        removeOrphans,
        filterByTag,
        localWeight,
        localGraph,
        withUnresolved,
        truncateGraph,
        buildGraphView,
        collectTags,
        createLayout,
        heatLayout,
        stepLayout,
        advanceFades,
        neighbourIds,
        fitView,
        hitTest,
        shouldDrawLabel,
        linkWidth,
        trimSegment,
        drawScene,
        devicePixelRatioOf,
        cssSizeOf,
        resizeBackingStore,
        readTheme,
        labelText,
        parseWikiLinks,
        stripFencedBlocks,
        stripInlineCode,
      },
    }
  },
})
