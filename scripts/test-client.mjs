// Headless test for the graph-view client without a browser: load the bundle with a
// stub React runtime, verify the right-sidebar type registration, then render the panel
// against a fake graph API and drive the canvas, toolbar, details and settings.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const CANVAS = { width: 640, height: 420 }
const SESSION_CWD = '/workspace'
const HOST_CWD = '/host-cwd'
const TOKENS = {
  '--dsw-alias-label-primary': '#e6e8ec',
  '--dsw-alias-border-l2': '#334455',
  '--dsw-alias-brand-primary': '#5b8dff',
  '--dsw-alias-bg-layer-1': '#1a1d24',
}

export async function main({ quiet = false } = {}) {
  let failures = 0
  let passes = 0
  const check = (label, condition, detail = '') => {
    if (condition) passes += 1
    else failures += 1
    if (!quiet) console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
  }

  /* ------------------------------------------------------------------ */
  /* Environment                                                         */
  /* ------------------------------------------------------------------ */
  let registry = null
  globalThis.window = globalThis
  globalThis.document = { baseURI: 'http://127.0.0.1:57600/' }
  globalThis.window.__ModuleLoader__ = { load: (entry) => { registry = entry } }
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => TOKENS[name] ?? '' })
  globalThis.devicePixelRatio = 1

  // The graph panel follows its container with ResizeObserver (window resize fallback);
  // this stub records the observers so a test can fire a container resize.
  const resizeObservers = []
  class ResizeObserverStub {
    constructor(callback) {
      this.callback = callback
      this.targets = []
      this.disconnected = false
      resizeObservers.push(this)
    }

    observe(target) {
      this.targets.push(target)
    }

    disconnect() {
      this.disconnected = true
      this.targets = []
    }
  }
  globalThis.ResizeObserver = ResizeObserverStub
  const fireResize = () => {
    for (const observer of resizeObservers) observer.callback([], observer)
  }

  let rafQueue = []
  let rafId = 0
  globalThis.requestAnimationFrame = (callback) => {
    rafId += 1
    rafQueue.push({ id: rafId, callback })
    return rafId
  }
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue = rafQueue.filter((item) => item.id !== id)
  }
  const flushFrames = (count = 1) => {
    for (let round = 0; round < count; round += 1) {
      const queued = rafQueue
      rafQueue = []
      for (const item of queued) item.callback()
    }
  }

  /* fake graph API */
  const FIXTURE = {
    root: '/vault',
    nodes: [
      { id: 'index.md', title: 'index', folder: '', tags: ['hub', 'start'], degree: 6, out: 3, in: 3 },
      { id: 'alpha.md', title: 'alpha', folder: '', tags: ['first'], degree: 3, out: 2, in: 1 },
      { id: 'Beta Note.md', title: 'Beta Note', folder: '', tags: [], degree: 3, out: 1, in: 2 },
      { id: 'sub/delta.md', title: 'delta', folder: 'sub', tags: ['nested/inner'], degree: 2, out: 0, in: 2 },
      { id: 'notes/hub2.md', title: 'hub2', folder: 'notes', tags: ['hub', 'second'], degree: 2, out: 2, in: 0 },
      { id: 'notes/deep.md', title: 'deep', folder: 'notes', tags: ['deep'], degree: 1, out: 1, in: 1 },
      { id: 'notes/side.md', title: 'side', folder: 'notes', tags: [], degree: 2, out: 1, in: 1 },
      { id: 'notes/orphan.md', title: 'orphan', folder: 'notes', tags: [], degree: 0, out: 0, in: 0 },
    ],
    links: [
      { source: 'index.md', target: 'alpha.md', kind: 'link' },
      { source: 'index.md', target: 'Beta Note.md', kind: 'link' },
      { source: 'index.md', target: 'sub/delta.md', kind: 'link' },
      { source: 'alpha.md', target: 'Beta Note.md', kind: 'link' },
      { source: 'alpha.md', target: 'sub/delta.md', kind: 'embed' },
      { source: 'Beta Note.md', target: 'index.md', kind: 'link' },
      { source: 'notes/hub2.md', target: 'index.md', kind: 'link' },
      { source: 'notes/hub2.md', target: 'notes/deep.md', kind: 'link' },
      { source: 'notes/deep.md', target: 'notes/side.md', kind: 'link' },
      { source: 'notes/side.md', target: 'index.md', kind: 'link' },
    ],
    unresolved: [
      { source: 'index.md', target: 'missing-note', kind: 'link' },
      { source: 'alpha.md', target: 'picture.png', kind: 'embed' },
      { source: 'sub/delta.md', target: 'ghost', kind: 'link' },
    ],
    stats: { notes: 8, links: 10, tags: 6, files: 8 },
    truncated: false,
  }
  const NOTES = {
    'alpha.md': 'Alpha note\n\nLinks to [[Beta Note]] and ![[picture.png]]\n',
    'index.md': '# index\n\nThe hub note.\n',
  }
  const server = {
    settings: {
      vaultRoot: '/vault',
      showUnresolved: true,
      showOrphans: true,
      showArrows: false,
      // Non-default on purpose: the panel must hydrate switches from GET /settings.
      showAttachments: true,
      defaultRoot: HOST_CWD,
      resolvedRoot: '/vault',
      vaultRootValid: true,
    },
    info: {
      name: 'dsh-graph-view',
      version: '0.1.0',
      routePrefix: '/plugins/dsh-graph-view',
      defaultRoot: HOST_CWD,
      platform: 'test',
      limits: { maxFiles: 4000 },
    },
    vaults: [
      { path: '/vault', name: 'vault', open: true },
      { path: '/other-vault', name: 'other-vault', open: false },
    ],
    failingRoots: new Set(['/bad']),
    failSettingsPost: false,
  }
  const calls = []
  const jsonResponse = (status, payload) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  })
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url, 'http://127.0.0.1:57600/')
    const path = parsed.pathname
    const method = String(options.method ?? 'GET').toUpperCase()
    const rawBody = typeof options.body === 'string' ? options.body : null
    const query = Object.fromEntries(parsed.searchParams.entries())
    calls.push({ path, method, query, body: rawBody === null ? null : JSON.parse(rawBody), headers: options.headers ?? {} })
    if (path.endsWith('/settings')) {
      if (method === 'POST') {
        if (server.failSettingsPost === true) {
          return jsonResponse(400, { error: 'invalid-settings', message: 'forced failure' })
        }
        const body = rawBody === null ? {} : JSON.parse(rawBody)
        if (typeof body.vaultRoot === 'string') {
          server.settings.vaultRoot = body.vaultRoot
          server.settings.resolvedRoot = server.failingRoots.has(body.vaultRoot) ? '' : body.vaultRoot
          server.settings.vaultRootValid = !server.failingRoots.has(body.vaultRoot)
        }
        for (const key of ['showUnresolved', 'showOrphans', 'showArrows', 'showAttachments']) {
          if (typeof body[key] === 'boolean') server.settings[key] = body[key]
        }
        return jsonResponse(200, { ...server.settings })
      }
      return jsonResponse(200, { ...server.settings })
    }
    if (path.endsWith('/info')) return jsonResponse(200, { ...server.info })
    if (path.endsWith('/vaults')) return jsonResponse(200, { configPath: '/obsidian.json', vaults: server.vaults })
    if (path.endsWith('/graph')) {
      if (server.failingRoots.has(query.root ?? '')) {
        return jsonResponse(400, { error: 'invalid-root', message: 'Choose an existing absolute directory.' })
      }
      return jsonResponse(200, { ...FIXTURE, root: query.root ?? '' })
    }
    if (path.endsWith('/note')) {
      const note = NOTES[query.path ?? '']
      if (note === undefined) return jsonResponse(404, { error: 'not-found', message: 'That note does not exist.' })
      return jsonResponse(200, { path: query.path, title: String(query.path).replace(/\.md$/, ''), text: note, size: note.length, mtimeMs: 1 })
    }
    return jsonResponse(404, { error: 'not-found' })
  }

  /* ------------------------------------------------------------------ */
  /* Stub React                                                          */
  /* ------------------------------------------------------------------ */
  const stateStore = new Map()
  const cleanups = new Map()
  let currentComponent = 'root'
  let hookIndex = 0
  let pendingEffects = []

  const resetHooks = (name) => {
    currentComponent = name
    hookIndex = 0
  }
  const sameDeps = (previous, deps) => previous !== undefined && deps !== undefined && previous.deps !== undefined
    && deps.length === previous.deps.length
    && deps.every((item, index) => Object.is(item, previous.deps[index]))

  const React = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    useState: (initial) => {
      const key = `${currentComponent}#${hookIndex++}`
      if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? initial() : initial)
      return [stateStore.get(key), (next) => {
        stateStore.set(key, typeof next === 'function' ? next(stateStore.get(key)) : next)
      }]
    },
    useMemo: (factory, deps) => {
      const key = `${currentComponent}#memo#${hookIndex++}`
      const previous = stateStore.get(key)
      if (sameDeps(previous, deps)) return previous.value
      const value = factory()
      stateStore.set(key, { deps, value })
      return value
    },
    useCallback: (fn, deps) => {
      const key = `${currentComponent}#cb#${hookIndex++}`
      const previous = stateStore.get(key)
      if (sameDeps(previous, deps)) return previous.value
      stateStore.set(key, { deps, value: fn })
      return fn
    },
    useRef: (value) => {
      const key = `${currentComponent}#ref#${hookIndex++}`
      if (!stateStore.has(key)) stateStore.set(key, { current: value })
      return stateStore.get(key)
    },
    useEffect: (fn, deps) => {
      const key = `${currentComponent}#effect#${hookIndex++}`
      const previous = stateStore.get(key)
      if (sameDeps(previous, deps)) return
      stateStore.set(key, { deps })
      pendingEffects.push({ key, fn })
    },
    Component: class {
      constructor(props) {
        this.props = props ?? {}
        this.state = {}
      }

      setState(patch) {
        this.state = { ...this.state, ...patch }
      }
    },
  }
  React.Component.prototype.isReactComponent = true

  function makeContext(ops) {
    const state = { globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic' }
    const context = {}
    for (const key of Object.keys(state)) {
      Object.defineProperty(context, key, {
        get: () => state[key],
        set: (value) => { state[key] = value },
        enumerable: true,
      })
    }
    const record = (op, extra = {}) => ops.push({
      op,
      ...extra,
      globalAlpha: state.globalAlpha,
      strokeStyle: state.strokeStyle,
      fillStyle: state.fillStyle,
      lineWidth: state.lineWidth,
      font: state.font,
    })
    context.clearRect = () => record('clearRect')
    context.beginPath = () => record('beginPath')
    context.moveTo = (x, y) => record('moveTo', { x, y })
    context.lineTo = (x, y) => record('lineTo', { x, y })
    context.arc = (x, y, r) => record('arc', { x, y, r })
    context.fill = () => record('fill')
    context.stroke = () => record('stroke')
    context.closePath = () => record('closePath')
    context.fillRect = (x, y, width, height) => record('fillRect', { x, y, width, height })
    context.fillText = (text, x, y) => record('fillText', { text, x, y })
    context.setLineDash = (values) => record('setLineDash', { values: [...values] })
    context.setTransform = (a, b, c, d, e, f) => record('setTransform', { a, b, c, d, e, f })
    context.measureText = (text) => ({ width: String(text).length * 6 })
    context.save = () => {}
    context.restore = () => {}
    return context
  }

  // Layout box the canvas container reports; a test mutates it and fires the observer
  // to emulate a sidebar resize.
  const HOST_BOX = { width: CANVAS.width, height: CANVAS.height }

  function makeHostNode(type, props, children) {
    const node = { type, props, children }
    if (type === 'canvas') {
      node.ops = []
      const context = makeContext(node.ops)
      node.getContext = (kind) => (kind === '2d' ? context : null)
      node.clientWidth = CANVAS.width
      node.clientHeight = CANVAS.height
      // A real canvas starts at the browser default 300x150 bitmap; the panel must
      // resize it to the CSS box × DPR.
      node.width = 300
      node.height = 150
      node.style = {}
      node.getBoundingClientRect = () => ({ left: 0, top: 0, width: CANVAS.width, height: CANVAS.height })
    }
    if (type === 'div' && typeof props?.className === 'string' && props.className.split(' ').includes('dsh-gv-canvas-host')) {
      node.clientWidth = HOST_BOX.width
      node.clientHeight = HOST_BOX.height
      node.getBoundingClientRect = () => ({ left: 0, top: 0, width: HOST_BOX.width, height: HOST_BOX.height })
    }
    const ref = props?.ref
    if (ref !== null && typeof ref === 'object') ref.current = node
    return node
  }

  function render(node) {
    if (node === null || node === undefined || node === false || node === true) return null
    if (Array.isArray(node)) return node.map(render)
    if (typeof node === 'string' || typeof node === 'number') return node
    const { type, props, children } = node
    const allProps = { ...props }
    if (children.length === 1) allProps.children = children[0]
    else if (children.length > 1) allProps.children = children
    if (typeof type === 'function') {
      if (type.prototype && type.prototype.isReactComponent) return render(new type(allProps).render())
      resetHooks(type.name || 'anon')
      return render(type(allProps))
    }
    if (type === 'Fragment') return render(children)
    return makeHostNode(type, allProps, children.map(render))
  }

  function walk(node, visit) {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, visit)
      return
    }
    if (typeof node === 'string' || typeof node === 'number') return
    visit(node)
    for (const child of node.children ?? []) walk(child, visit)
  }

  function find(node, predicate) {
    const found = []
    walk(node, (element) => { if (predicate(element)) found.push(element) })
    return found
  }

  function labelOf(node) {
    let out = ''
    const visit = (value) => {
      if (value === null || value === undefined || value === false) return
      if (Array.isArray(value)) {
        for (const item of value) visit(item)
        return
      }
      if (typeof value === 'string' || typeof value === 'number') {
        out += String(value)
        return
      }
      visit(value.children ?? [])
    }
    visit(node)
    return out
  }

  const classIncludes = (element, name) => {
    const className = element?.props?.className
    return typeof className === 'string' && className.split(' ').includes(name)
  }

  async function settle() {
    for (let round = 0; round < 8; round += 1) {
      for (const { key, fn } of pendingEffects.splice(0)) {
        const previous = cleanups.get(key)
        if (typeof previous === 'function') previous()
        try {
          const cleanup = fn()
          cleanups.set(key, typeof cleanup === 'function' ? cleanup : undefined)
        } catch (error) {
          check('effect threw', false, error.message)
        }
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  /* ------------------------------------------------------------------ */
  /* Load the bundle                                                     */
  /* ------------------------------------------------------------------ */
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  new Function('window', 'document', 'URL', 'fetch', source)(globalThis, globalThis.document, globalThis.URL, globalThis.fetch)
  check('loader entry registered', registry !== null && registry.id === 'dsh-graph-view')
  const requires = [...source.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((match) => match[2])
  check('client only requires react', requires.length > 0 && requires.every((name) => name === 'react'), requires.join(','))
  check('client never imports @deepseek-ai packages', !/require\(['"]@deepseek-ai\//.test(source))

  const client = registry.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  const T = client.__test

  /* ------------------------------------------------------------------ */
  /* Registrations                                                       */
  /* ------------------------------------------------------------------ */
  const types = []
  const slots = []
  const dictionaries = {}
  // Optional `uiWorkspace` client service: the panel must resolve it without a hard
  // cordis inject, so the harness exposes it through `ctx.get()` and can remove it.
  let picker = {
    mode: 'path',
    value: '/picked-vault',
    calls: 0,
  }
  const ctx = {
    get: (name) => {
      if (name !== 'uiWorkspace') return undefined
      if (picker === null) return undefined
      return {
        pickDirectory: async () => {
          picker.calls += 1
          if (picker.mode === 'throw') throw new Error('picker exploded')
          if (picker.mode === 'null') return null
          return picker.value
        },
      }
    },
    locale: {
      register: (ns, locale, dict) => {
        dictionaries[locale] = dict
        return () => {}
      },
      bind: () => (key) => dictionaries.zh?.[key] ?? dictionaries.en?.[key] ?? key,
    },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ name: options.name, key: options.key, component }); return () => {} },
    },
    sidebarRightTabs: { register: (definition) => { types.push(definition); return () => {} } },
    effect: (fn) => fn(),
  }
  client.apply(ctx)

  const type = types[0]
  check('one right-sidebar type registered', types.length === 1)
  check('type id and kind', type?.id === 'dsh-graph-view' && type?.kind === 'graph-view', `${type?.id}/${type?.kind}`)
  check('type keeps mounted', type?.keepMounted === true)
  check('type uses extension priority', type?.priority === 'extension', String(type?.priority))
  check('type title is localized', type?.title?.() === '关系图谱', type?.title?.())
  check('type has one guide entry', Array.isArray(type?.guide) && type.guide.length === 1 && type.guide[0].id === 'graph' && type.guide[0].order === 40, JSON.stringify(type?.guide?.[0]?.id))
  check('guide title and description resolve', typeof type?.guide?.[0]?.title === 'function' && type.guide[0].title().length > 0 && type.guide[0].description().length > 0)
  check('body registered on the keyed slot', slots.some((slot) => slot.name === 'sidebar.right.pane.tab' && slot.key === 'dsh-graph-view'))
  check('title registered on the keyed slot', slots.some((slot) => slot.name === 'sidebar.right.pane.tab.title' && slot.key === 'dsh-graph-view'))
  check('zh and en dictionaries are symmetric', JSON.stringify(Object.keys(dictionaries.zh ?? {}).sort()) === JSON.stringify(Object.keys(dictionaries.en ?? {}).sort()), String(Object.keys(dictionaries.zh ?? {}).length))
  check('dictionaries are not empty', Object.keys(dictionaries.zh ?? {}).length > 30 && dictionaries.en['tab.title'] === 'Vault graph')
  check('optional services stay out of the hard inject list', JSON.stringify(client.inject) === JSON.stringify(['slots', 'locale', 'sidebarRightTabs']), JSON.stringify(client.inject))
  check('picker resolution tolerates a context without get', T.resolvePickDirectory(undefined) === null && T.resolvePickDirectory({}) === null && T.resolvePickDirectory(null) === null)
  check('picker resolution tolerates a throwing get', T.resolvePickDirectory({ get: () => { throw new Error('no services') } }) === null)
  check('picker resolution needs a callable pickDirectory', T.resolvePickDirectory({ get: () => ({}) }) === null && T.resolvePickDirectory({ get: () => ({ pickDirectory: 'nope' }) }) === null)
  check('picker resolution binds a working pickDirectory', (() => {
    const bound = T.resolvePickDirectory({ get: () => ({ pickDirectory: () => '/vault' }) })
    return typeof bound === 'function'
  })())

  /* ------------------------------------------------------------------ */
  /* Render the panel                                                    */
  /* ------------------------------------------------------------------ */
  const Panel = slots.find((slot) => slot.name === 'sidebar.right.pane.tab').component
  // Standard session-scoped slot props: `sessionId` plus the `useSessions` selector hook.
  const PANEL_PROPS = {
    sessionId: 'session-1',
    useSessions: (selector) => selector({ byId: { 'session-1': { cwd: SESSION_CWD } } }),
  }
  const paint = async (props = PANEL_PROPS) => {
    let tree = render(React.createElement(Panel, props))
    await settle()
    for (let round = 0; round < 4; round += 1) {
      tree = render(React.createElement(Panel, props))
      await settle()
    }
    return tree
  }
  const canvasOf = (tree) => find(tree, (element) => element.type === 'canvas' && classIncludes(element, 'dsh-gv-canvas'))[0]
  const nodeCountOf = (tree) => Number(tree?.props?.['data-view-nodes'] ?? -1)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const settingsPosts = () => calls.filter((call) => call.path.endsWith('/settings') && call.method === 'POST')
  const rootPosts = () => settingsPosts().filter((call) => call.body !== null && call.body !== undefined && 'vaultRoot' in call.body)
  const togglePosts = () => settingsPosts().filter((call) => call.body !== null && call.body !== undefined && !('vaultRoot' in call.body))
  const frameOps = (canvas, from = 0) => {
    if (canvas === undefined) return []
    const ops = canvas.ops
    let start = from
    for (let index = ops.length - 1; index >= from; index -= 1) {
      if (ops[index].op === 'clearRect') {
        start = index
        break
      }
    }
    return ops.slice(start)
  }
  const baseArcs = (tree) => {
    const canvas = canvasOf(tree)
    const frame = frameOps(canvas)
    return frame.filter((op) => op.op === 'arc').slice(0, nodeCountOf(tree))
  }
  const click = async (tree, point) => {
    const canvas = canvasOf(tree)
    canvas.props.onMouseDown({ clientX: point.x, clientY: point.y, preventDefault() {} })
    canvas.props.onMouseUp({})
    return paint()
  }
  const doubleClick = async (tree, point) => {
    canvasOf(tree).props.onDoubleClick({ clientX: point.x, clientY: point.y, preventDefault() {} })
    return paint()
  }
  const byClass = (tree, name) => find(tree, (element) => classIncludes(element, name))

  let tree = await paint()
  check('panel renders its root element', tree?.props?.className === 'dsh-gv-root', tree?.props?.className)
  check('initial mode is global', tree?.props?.['data-mode'] === 'global')
  check('root path loaded from settings', tree?.props?.['data-root'] === '/vault', tree?.props?.['data-root'])
  check('panel injects its stylesheet', find(tree, (element) => element.type === 'style' && element.props?.['data-dsh-gv-style'] === 'panel').length === 1)
  check('stylesheet uses DSH tokens only', T.CSS.includes('--dsw-alias-bg-base') && !/#[0-9a-fA-F]{3,6}/.test(T.CSS), '')
  check('toolbar renders a search box', byClass(tree, 'dsh-gv-search').length === 1)
  check('toolbar renders the scope buttons', byClass(tree, 'dsh-gv-mode').length === 2)
  check('toolbar renders unresolved/orphans/arrow switches', byClass(tree, 'dsh-gv-unresolved').length === 1 && byClass(tree, 'dsh-gv-orphans').length === 1 && byClass(tree, 'dsh-gv-arrows').length === 1)
  check('toolbar renders the attachment switch', byClass(tree, 'dsh-gv-attachments').length === 1)
  check('toolbar renders the tag filter', byClass(tree, 'dsh-gv-tags').length === 1)
  check('toolbar renders the rescan button', byClass(tree, 'dsh-gv-rescan').length === 1)
  let canvas = canvasOf(tree)
  check('canvas rendered as an image surface', canvas !== undefined && canvas.props.role === 'img')
  check('graph requested with the stored root', calls.some((call) => call.path.endsWith('/graph') && call.query.root === '/vault' && call.query.refresh === undefined), JSON.stringify(calls.filter((call) => call.path.endsWith('/graph')).slice(-1)))

  /* ------------------------------------------------------------------ */
  /* D3: canvas backing store follows the CSS box and the DPR            */
  /* ------------------------------------------------------------------ */
  check('canvas bitmap is sized to the CSS box (not the 300x150 default)', canvas !== undefined && canvas.width === CANVAS.width && canvas.height === CANVAS.height, `${canvas?.width}x${canvas?.height}`)
  check('canvas CSS size is pinned to the measured box', canvas !== undefined && canvas.style.width === `${CANVAS.width}px` && canvas.style.height === `${CANVAS.height}px`, `${canvas?.style?.width} / ${canvas?.style?.height}`)
  check('paint scales the context by the device pixel ratio', canvas !== undefined && canvas.ops.some((op) => op.op === 'setTransform' && op.a === 1 && op.d === 1), '')
  check('DPR is read defensively', T.devicePixelRatioOf() === 1 && typeof T.cssSizeOf === 'function')
  check('resizeBackingStore computes CSS x DPR pixels', (() => {
    const fake = { width: 300, height: 150, style: {} }
    const applied = T.resizeBackingStore(fake, { width: 800, height: 500 }, 1.5)
    return applied.width === 1200 && applied.height === 750 && fake.width === 1200 && fake.height === 750
      && fake.style.width === '800px' && fake.style.height === '500px'
  })())

  /* ------------------------------------------------------------------ */
  /* D1 + GAP-1: server settings hydrate the switches, toggles persist   */
  /* ------------------------------------------------------------------ */
  check('panel hydrates switches from GET /settings (attachments on)', tree?.props?.['data-show-attachments'] === 'true' && byClass(tree, 'dsh-gv-attachments')[0]?.props?.checked === true, JSON.stringify({ show: tree?.props?.['data-show-attachments'], checked: byClass(tree, 'dsh-gv-attachments')[0]?.props?.checked }))
  check('initial hydration never POSTs settings', settingsPosts().length === 0, JSON.stringify(settingsPosts().map((call) => call.body)))
  check('global graph includes attachments when the server enables them', nodeCountOf(tree) === 11 && tree?.props?.['data-view-links'] === '13', `${nodeCountOf(tree)}/${tree?.props?.['data-view-links']}`)
  check('no hidden-attachment counter while attachments are shown', tree?.props?.['data-hidden-attachments'] === '0' && byClass(tree, 'dsh-gv-hidden-attachments').length === 0)

  byClass(tree, 'dsh-gv-attachments')[0].props.onChange({ target: { checked: false } })
  tree = await paint()
  await wait(400)
  check('disabling attachments hides their ghosts', nodeCountOf(tree) === 10 && tree?.props?.['data-view-links'] === '11', `${nodeCountOf(tree)}/${tree?.props?.['data-view-links']}`)
  check('hidden attachment count is reported', tree?.props?.['data-hidden-attachments'] === '1' && tree?.props?.['data-show-attachments'] === 'false', JSON.stringify({ hidden: tree?.props?.['data-hidden-attachments'], on: tree?.props?.['data-show-attachments'] }))
  check('stats bar explains the hidden attachments', byClass(tree, 'dsh-gv-hidden-attachments').length === 1 && labelOf(byClass(tree, 'dsh-gv-hidden-attachments')[0]).includes('附件 1 已隐藏'), labelOf(byClass(tree, 'dsh-gv-hidden-attachments')[0] ?? tree))
  check('attachment toggle persists exactly its changed field', (() => {
    const posts = togglePosts()
    return posts.length === 1 && JSON.stringify(posts[0].body) === JSON.stringify({ showAttachments: false })
  })(), JSON.stringify(togglePosts().map((call) => call.body)))
  check('the persisted attachment state reaches the settings store', server.settings.showAttachments === false, JSON.stringify(server.settings))

  byClass(tree, 'dsh-gv-attachments')[0].props.onChange({ target: { checked: true } })
  tree = await paint()
  await wait(400)
  check('enabling attachments restores embed ghosts', nodeCountOf(tree) === 11 && tree?.props?.['data-view-links'] === '13', `${nodeCountOf(tree)}/${tree?.props?.['data-view-links']}`)
  check('enabling attachments clears the hidden counter', tree?.props?.['data-hidden-attachments'] === '0' && byClass(tree, 'dsh-gv-hidden-attachments').length === 0, String(tree?.props?.['data-hidden-attachments']))
  check('attachments-on is persisted too', JSON.stringify(togglePosts().slice(-1)[0]?.body) === JSON.stringify({ showAttachments: true }), JSON.stringify(togglePosts().map((call) => call.body)))
  check('the re-enabled attachment state reaches the settings store', server.settings.showAttachments === true, JSON.stringify(server.settings))
  canvas = canvasOf(tree)

  check('global graph includes every note and unresolved ghost', nodeCountOf(tree) === 11, String(nodeCountOf(tree)))
  check('global graph links include ghost edges', tree?.props?.['data-view-links'] === '13', tree?.props?.['data-view-links'])
  check('stats bar reports the scan totals', labelOf(tree).includes('笔记 8') && labelOf(tree).includes('链接 10') && labelOf(tree).includes('标签 6'), labelOf(byClass(tree, 'dsh-gv-stats')[0] ?? tree))

  const initialFrame = frameOps(canvas)
  const initialArcs = initialFrame.filter((op) => op.op === 'arc')
  check('every node is drawn', initialArcs.length === 11, String(initialArcs.length))
  check('node radius follows Obsidian getSize', initialArcs.every((op) => Math.abs(op.r - T.nodeRadius(0)) < 3), initialArcs.map((op) => op.r.toFixed(2)).join(','))
  check('unresolved nodes are dashed grey', initialArcs.some((op) => op.strokeStyle === T.UNRESOLVED_COLOR) && initialFrame.some((op) => op.op === 'setLineDash' && op.values[0] === 3), '')
  check('links use the DSH border token', initialFrame.some((op) => op.op === 'stroke' && op.strokeStyle === TOKENS['--dsw-alias-border-l2']))
  check('link width follows 2 / scale', initialFrame.some((op) => op.op === 'stroke' && Math.abs(op.lineWidth - 2) < 1e-6), initialFrame.filter((op) => op.op === 'stroke').map((op) => op.lineWidth).join(','))
  check('degree>=5 node draws its label', initialFrame.filter((op) => op.op === 'fillText').map((op) => op.text).join(',').includes('index'), initialFrame.filter((op) => op.op === 'fillText').length)
  check('label font is 14 + radius/4', initialFrame.some((op) => op.op === 'fillText' && op.font.startsWith(String(Math.round(T.labelFontFor(T.nodeRadius(6)) * T.nodeScaleFor(1))))), initialFrame.filter((op) => op.op === 'fillText').map((op) => op.font).join('|'))

  /* ------------------------------------------------------------------ */
  /* Selection, details, preview                                         */
  /* ------------------------------------------------------------------ */
  const arcs = baseArcs(tree)
  const indexArc = arcs[0]
  tree = await click(tree, indexArc)
  check('clicking a node selects it', tree?.props?.['data-selected'] === 'index.md', String(tree?.props?.['data-selected']))
  check('details panel shows the note title', byClass(tree, 'dsh-gv-detail-title')[0]?.props?.children === 'index')
  check('details panel shows the path', labelOf(byClass(tree, 'dsh-gv-detail')[0] ?? tree).includes('index.md'))
  check('details panel lists tags as chips', byClass(tree, 'dsh-gv-chip').length === 2, String(byClass(tree, 'dsh-gv-chip').length))
  const outLabels = byClass(tree, 'dsh-gv-detail-link').map((element) => labelOf(element))
  check('details panel lists outgoing links', outLabels.some((text) => text.startsWith('alpha')), outLabels.join('|'))
  const selectedFrame = frameOps(canvasOf(tree))
  check('selected node draws a highlight ring', selectedFrame.filter((op) => op.op === 'arc').length > 11, String(selectedFrame.filter((op) => op.op === 'arc').length))
  check('selected label is shifted down 15px', (() => {
    const labels = selectedFrame.filter((op) => op.op === 'fillText')
    const index = labels.find((op) => op.text === 'index')
    const base = baseArcs(tree)[0]
    return index !== undefined && index.y > base.y + T.SELECTED_LABEL_OFFSET
  })(), '')

  const alphaLink = byClass(tree, 'dsh-gv-detail-link').find((element) => labelOf(element).startsWith('alpha'))
  alphaLink.props.onClick()
  tree = await paint()
  check('clicking an outgoing link follows it', tree?.props?.['data-selected'] === 'alpha.md', String(tree?.props?.['data-selected']))
  check('details panel follows the selection', byClass(tree, 'dsh-gv-detail-title')[0]?.props?.children === 'alpha')

  byClass(tree, 'dsh-gv-detail-close')[0].props.onClick()
  tree = await paint()
  check('closing details clears the selection', tree?.props?.['data-selected'] === '')

  tree = await doubleClick(tree, baseArcs(tree)[1])
  const noteCalls = calls.filter((call) => call.path.endsWith('/note'))
  check('double click opens a note preview', noteCalls.length === 1 && noteCalls[0].query.path === 'alpha.md', JSON.stringify(noteCalls.slice(-1)))
  check('preview renders the note text', find(tree, (element) => classIncludes(element, 'dsh-gv-preview-text'))[0]?.props?.children?.includes('Links to'))
  const chips = byClass(tree, 'dsh-gv-preview-link').map((element) => labelOf(element))
  check('preview lists the wikilink targets', chips.includes('Beta Note') && chips.includes('picture.png'), chips.join(','))
  byClass(tree, 'dsh-gv-preview-close')[0].props.onClick()
  tree = await paint()
  check('closing the preview removes it', byClass(tree, 'dsh-gv-preview').length === 0)

  tree = await click(tree, baseArcs(tree)[0])
  byClass(tree, 'dsh-gv-open')[0].props.onClick()
  tree = await paint()
  check('details open button requests the note', calls.filter((call) => call.path.endsWith('/note')).slice(-1)[0]?.query.path === 'index.md')
  byClass(tree, 'dsh-gv-preview-close')[0].props.onClick()
  tree = await paint()
  byClass(tree, 'dsh-gv-detail-close')[0].props.onClick()
  tree = await paint()

  /* ------------------------------------------------------------------ */
  /* Filters                                                             */
  /* ------------------------------------------------------------------ */
  byClass(tree, 'dsh-gv-search')[0].props.onChange({ target: { value: 'alpha' } })
  tree = await paint()
  check('search reports the match count', tree?.props?.['data-matches'] === '1', String(tree?.props?.['data-matches']))
  check('search keeps every node in the view', nodeCountOf(tree) === 11)
  byClass(tree, 'dsh-gv-search')[0].props.onChange({ target: { value: '' } })
  tree = await paint()
  check('clearing search removes the match set', tree?.props?.['data-matches'] === '')

  byClass(tree, 'dsh-gv-tags')[0].props.onChange({ target: { value: 'hub' } })
  tree = await paint()
  check('tag filter keeps matching notes', nodeCountOf(tree) === 3, String(nodeCountOf(tree)))
  check('tag filter keeps only internal links', tree?.props?.['data-view-links'] === '2', tree?.props?.['data-view-links'])
  byClass(tree, 'dsh-gv-tags')[0].props.onChange({ target: { value: '' } })
  tree = await paint()
  check('clearing the tag filter restores the graph', nodeCountOf(tree) === 11)

  byClass(tree, 'dsh-gv-orphans')[0].props.onChange({ target: { checked: false } })
  tree = await paint()
  check('hiding orphans removes degree-0 notes', nodeCountOf(tree) === 10, String(nodeCountOf(tree)))
  byClass(tree, 'dsh-gv-orphans')[0].props.onChange({ target: { checked: true } })
  tree = await paint()
  check('showing orphans brings them back', nodeCountOf(tree) === 11)

  byClass(tree, 'dsh-gv-unresolved')[0].props.onChange({ target: { checked: false } })
  tree = await paint()
  check('hiding unresolved drops ghost nodes', nodeCountOf(tree) === 8, String(nodeCountOf(tree)))
  byClass(tree, 'dsh-gv-unresolved')[0].props.onChange({ target: { checked: true } })
  tree = await paint()

  let beforeArrows = frameOps(canvasOf(tree))
  check('arrows are off by default', !beforeArrows.some((op) => op.op === 'closePath'))
  byClass(tree, 'dsh-gv-arrows')[0].props.onChange({ target: { checked: true } })
  tree = await paint()
  check('arrows draw an arrow head per link', frameOps(canvasOf(tree)).some((op) => op.op === 'closePath'))
  byClass(tree, 'dsh-gv-arrows')[0].props.onChange({ target: { checked: false } })
  tree = await paint()
  check('turning arrows off removes the heads', !frameOps(canvasOf(tree)).some((op) => op.op === 'closePath'))

  /* ------------------------------------------------------------------ */
  /* Local graph                                                         */
  /* ------------------------------------------------------------------ */
  tree = await click(tree, baseArcs(tree)[0])
  const modeButtons = byClass(tree, 'dsh-gv-mode')
  modeButtons.find((button) => labelOf(button) === '局部').props.onClick()
  tree = await paint()
  check('local mode keeps depth 1 by default', tree?.props?.['data-mode'] === 'local' && tree?.props?.['data-depth'] === '1')
  check('local depth 1 keeps the neighbourhood', nodeCountOf(tree) === 9 && tree?.props?.['data-view-links'] === '9', `${nodeCountOf(tree)}/${tree?.props?.['data-view-links']}`)
  byClass(tree, 'dsh-gv-depth')[0].props.onChange({ target: { value: '2' } })
  tree = await paint()
  check('local depth 2 walks one layer further', nodeCountOf(tree) === 10 && tree?.props?.['data-view-links'] === '11', `${nodeCountOf(tree)}/${tree?.props?.['data-view-links']}`)
  byClass(tree, 'dsh-gv-detail-close')[0].props.onClick()
  tree = await paint()
  check('local mode without a selection explains itself', nodeCountOf(tree) === 0 && labelOf(tree).includes('选中一个笔记后查看它的局部图谱'), String(nodeCountOf(tree)))
  byClass(tree, 'dsh-gv-mode').find((button) => labelOf(button) === '全局').props.onClick()
  tree = await paint()
  check('global mode restores the full graph', tree?.props?.['data-mode'] === 'global' && nodeCountOf(tree) === 11)

  /* ------------------------------------------------------------------ */
  /* Root settings                                                       */
  /* ------------------------------------------------------------------ */
  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  check('root editor opens', tree?.props?.['data-root-open'] === 'true')
  check('vault registry is listed', byClass(tree, 'dsh-gv-vault').length === 2, String(byClass(tree, 'dsh-gv-vault').length))
  byClass(tree, 'dsh-gv-root-input')[0].props.onChange({ target: { value: '/other-vault' } })
  tree = await paint()
  byClass(tree, 'dsh-gv-apply')[0].props.onClick()
  tree = await paint()
  const posted = rootPosts()
  check('apply posts the vault root', posted.length === 1 && posted[0].body?.vaultRoot === '/other-vault', JSON.stringify(posted[0]?.body))
  check('settings POST carries the same-origin CSRF marker', posted[0]?.headers?.['x-dsh-graph-view-csrf'] === '1', JSON.stringify(posted[0]?.headers))
  check('apply reloads the graph for the new root', calls.filter((call) => call.path.endsWith('/graph')).slice(-1)[0]?.query.root === '/other-vault')
  check('root bar reflects the new root', tree?.props?.['data-root'] === '/other-vault')

  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  const workspaceButton = byClass(tree, 'dsh-gv-workspace')[0]
  check('use workspace is enabled when the session exposes a cwd', workspaceButton?.props?.disabled !== true && workspaceButton?.props?.title === SESSION_CWD, JSON.stringify({ disabled: workspaceButton?.props?.disabled, title: workspaceButton?.props?.title }))
  workspaceButton.props.onClick()
  tree = await paint()
  check('use workspace posts the session cwd, not the host cwd', rootPosts().slice(-1)[0]?.body?.vaultRoot === SESSION_CWD, JSON.stringify({ posted: rootPosts().slice(-1)[0]?.body, hostCwd: HOST_CWD }))
  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  const vaultButtons = byClass(tree, 'dsh-gv-vault')
  check('vault entries render names and paths', vaultButtons.length === 2 && labelOf(vaultButtons[0]).includes('/vault'))
  vaultButtons[0].props.onClick()
  tree = await paint()
  check('picking a registered vault applies it', rootPosts().slice(-1)[0]?.body?.vaultRoot === '/vault')

  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  byClass(tree, 'dsh-gv-root-input')[0].props.onChange({ target: { value: '/bad' } })
  tree = await paint()
  byClass(tree, 'dsh-gv-apply')[0].props.onClick()
  tree = await paint()
  check('invalid root surfaces the server error', byClass(tree, 'dsh-gv-error').length === 1 && labelOf(byClass(tree, 'dsh-gv-error')[0]).includes('Choose an existing absolute directory'), labelOf(byClass(tree, 'dsh-gv-error')[0] ?? tree))
  const retryCount = calls.filter((call) => call.path.endsWith('/graph')).length
  byClass(tree, 'dsh-gv-retry')[0].props.onClick()
  tree = await paint()
  check('retry re-requests the graph', calls.filter((call) => call.path.endsWith('/graph')).length > retryCount)

  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  byClass(tree, 'dsh-gv-root-input')[0].props.onChange({ target: { value: '/vault' } })
  tree = await paint()
  byClass(tree, 'dsh-gv-apply')[0].props.onClick()
  tree = await paint()
  check('restoring the vault clears the error', byClass(tree, 'dsh-gv-error').length === 0 && nodeCountOf(tree) === 11, String(nodeCountOf(tree)))

  /* ------------------------------------------------------------------ */
  /* task-6: Browse… resolves the optional uiWorkspace directory picker  */
  /* ------------------------------------------------------------------ */
  const openRootForm = async () => {
    byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
    tree = await paint()
  }
  const clickBrowse = async () => {
    const button = byClass(tree, 'dsh-gv-browse')[0]
    button.props.onClick()
    await wait(40)
    tree = await paint()
  }
  await openRootForm()
  let browse = byClass(tree, 'dsh-gv-browse')[0]
  check('browse button renders and is enabled with a picker', browse !== undefined && browse.props.disabled !== true && browse.props.title === '选择 Obsidian 仓库目录', JSON.stringify({ disabled: browse?.props?.disabled, title: browse?.props?.title }))
  check('browse button sits beside the path input', byClass(tree, 'dsh-gv-root-row').length === 1 && byClass(tree, 'dsh-gv-root-row')[0].children.length === 2, String(byClass(tree, 'dsh-gv-root-row')[0]?.children?.length))

  picker.calls = 0
  const rootPostsBeforeBrowse = rootPosts().length
  await clickBrowse()
  check('browse invokes the picker once', picker.calls === 1, String(picker.calls))
  check('browse saves the picked directory', rootPosts().length === rootPostsBeforeBrowse + 1 && rootPosts().slice(-1)[0]?.body?.vaultRoot === '/picked-vault', JSON.stringify(rootPosts().slice(-1)[0]?.body))
  check('browse rescans the picked root', tree?.props?.['data-root'] === '/picked-vault' && calls.filter((call) => call.path.endsWith('/graph')).slice(-1)[0]?.query.root === '/picked-vault', `${tree?.props?.['data-root']}`)

  picker.mode = 'null'
  picker.calls = 0
  await openRootForm()
  const draftBeforeCancel = byClass(tree, 'dsh-gv-root-input')[0].props.value
  const rootPostsBeforeCancel = rootPosts().length
  await clickBrowse()
  check('cancelling the picker changes nothing', picker.calls === 1 && rootPosts().length === rootPostsBeforeCancel && tree?.props?.['data-root'] === '/picked-vault', JSON.stringify({ calls: picker.calls, posts: rootPosts().length - rootPostsBeforeCancel, root: tree?.props?.['data-root'] }))
  check('cancelling keeps the typed path and shows no error', byClass(tree, 'dsh-gv-root-input')[0].props.value === draftBeforeCancel && byClass(tree, 'dsh-gv-error').length === 0, JSON.stringify({ draft: byClass(tree, 'dsh-gv-root-input')[0].props.value, before: draftBeforeCancel }))

  picker.mode = 'throw'
  picker.calls = 0
  const rootPostsBeforeThrow = rootPosts().length
  await clickBrowse()
  const pickError = byClass(tree, 'dsh-gv-error')[0]
  check('a throwing picker surfaces a readable error', pickError !== undefined && labelOf(pickError).includes('目录选择失败') && labelOf(pickError).includes('picker exploded'), labelOf(pickError ?? { children: [] }))
  check('a throwing picker changes neither root nor settings', rootPosts().length === rootPostsBeforeThrow && tree?.props?.['data-root'] === '/picked-vault', JSON.stringify({ posts: rootPosts().length - rootPostsBeforeThrow, root: tree?.props?.['data-root'] }))

  picker = null
  tree = await paint()
  browse = byClass(tree, 'dsh-gv-browse')[0]
  check('browse is disabled without the uiWorkspace service', browse !== undefined && browse.props.disabled === true && String(browse.props.title).includes('不支持目录选择'), JSON.stringify({ disabled: browse?.props?.disabled, title: browse?.props?.title }))
  byClass(tree, 'dsh-gv-root-input')[0].props.onChange({ target: { value: '/other-vault' } })
  tree = await paint()
  byClass(tree, 'dsh-gv-apply')[0].props.onClick()
  await wait(40)
  tree = await paint()
  check('manual input still works without the picker', rootPosts().slice(-1)[0]?.body?.vaultRoot === '/other-vault' && tree?.props?.['data-root'] === '/other-vault', JSON.stringify({ posted: rootPosts().slice(-1)[0]?.body, root: tree?.props?.['data-root'] }))

  // All three path sources coexist and each writes its own value.
  picker = { mode: 'path', value: '/picked-vault', calls: 0 }
  tree = await paint()
  await openRootForm()
  await clickBrowse()
  check('browse and the vault list stay independent (browse)', rootPosts().slice(-1)[0]?.body?.vaultRoot === '/picked-vault')
  await openRootForm()
  byClass(tree, 'dsh-gv-vault')[0].props.onClick()
  await wait(40)
  tree = await paint()
  check('browse and the vault list stay independent (registered vault)', rootPosts().slice(-1)[0]?.body?.vaultRoot === '/vault', JSON.stringify(rootPosts().slice(-1)[0]?.body))
  await openRootForm()
  byClass(tree, 'dsh-gv-workspace')[0].props.onClick()
  await wait(40)
  tree = await paint()
  check('browse and use-workspace stay independent (session cwd)', rootPosts().slice(-1)[0]?.body?.vaultRoot === SESSION_CWD, JSON.stringify(rootPosts().slice(-1)[0]?.body))
  // Restore the fixture root for the following sections.
  await openRootForm()
  byClass(tree, 'dsh-gv-root-input')[0].props.onChange({ target: { value: '/vault' } })
  tree = await paint()
  byClass(tree, 'dsh-gv-apply')[0].props.onClick()
  await wait(40)
  tree = await paint()
  check('browse tests restore the fixture root', tree?.props?.['data-root'] === '/vault')

  /* ------------------------------------------------------------------ */
  /* GAP-1: every toggle persists; bursts coalesce; failures are silent  */
  /* ------------------------------------------------------------------ */
  await wait(420) // flush any timer scheduled by the filter section above
  const appToggle = (name, checked) => byClass(tree, name)[0].props.onChange({ target: { checked } })
  const lastToggleBody = () => togglePosts().slice(-1)[0]?.body

  appToggle('dsh-gv-unresolved', false)
  tree = await paint()
  check('unresolved toggle applies locally before the POST', nodeCountOf(tree) === 8, String(nodeCountOf(tree)))
  await wait(420)
  check('unresolved toggle persists its changed field', JSON.stringify(lastToggleBody()) === JSON.stringify({ showUnresolved: false }), JSON.stringify(lastToggleBody()))
  appToggle('dsh-gv-unresolved', true)
  tree = await paint()
  await wait(420)
  check('unresolved toggle persists being switched back on', JSON.stringify(lastToggleBody()) === JSON.stringify({ showUnresolved: true }), JSON.stringify(lastToggleBody()))

  appToggle('dsh-gv-orphans', false)
  tree = await paint()
  check('orphan toggle applies locally before the POST', nodeCountOf(tree) === 10, String(nodeCountOf(tree)))
  await wait(420)
  check('orphan toggle persists its changed field', JSON.stringify(lastToggleBody()) === JSON.stringify({ showOrphans: false }), JSON.stringify(lastToggleBody()))
  appToggle('dsh-gv-orphans', true)
  tree = await paint()
  await wait(420)
  check('orphan toggle persists being switched back on', JSON.stringify(lastToggleBody()) === JSON.stringify({ showOrphans: true }), JSON.stringify(lastToggleBody()))

  appToggle('dsh-gv-arrows', true)
  tree = await paint()
  check('arrow toggle applies locally before the POST', frameOps(canvasOf(tree)).some((op) => op.op === 'closePath'))
  await wait(420)
  check('arrow toggle persists its changed field', JSON.stringify(lastToggleBody()) === JSON.stringify({ showArrows: true }), JSON.stringify(lastToggleBody()))
  appToggle('dsh-gv-arrows', false)
  tree = await paint()
  await wait(420)
  check('arrow toggle persists being switched back off', JSON.stringify(lastToggleBody()) === JSON.stringify({ showArrows: false }), JSON.stringify(lastToggleBody()))

  const burstMark = togglePosts().length
  appToggle('dsh-gv-orphans', false)
  tree = await paint()
  appToggle('dsh-gv-arrows', true)
  tree = await paint()
  await wait(450)
  const burst = togglePosts().slice(burstMark)
  check('rapid toggles coalesce into one PATCH', burst.length === 1 && JSON.stringify(burst[0]?.body) === JSON.stringify({ showOrphans: false, showArrows: true }), JSON.stringify(burst.map((call) => call.body)))
  appToggle('dsh-gv-orphans', true)
  tree = await paint()
  appToggle('dsh-gv-arrows', false)
  tree = await paint()
  await wait(450)
  check('a rapid switch back also coalesces', JSON.stringify(lastToggleBody()) === JSON.stringify({ showOrphans: true, showArrows: false }), JSON.stringify(lastToggleBody()))

  server.failSettingsPost = true
  appToggle('dsh-gv-attachments', false)
  tree = await paint()
  await wait(450)
  check('a failed settings POST is silent and keeps the local switch', byClass(tree, 'dsh-gv-error').length === 0 && tree?.props?.['data-show-attachments'] === 'false' && nodeCountOf(tree) === 10, JSON.stringify({ error: labelOf(byClass(tree, 'dsh-gv-error')[0] ?? { children: [] }), show: tree?.props?.['data-show-attachments'], nodes: nodeCountOf(tree) }))
  server.failSettingsPost = false
  appToggle('dsh-gv-attachments', true)
  tree = await paint()
  await wait(450)
  check('the switch still works after a failed POST', tree?.props?.['data-show-attachments'] === 'true' && nodeCountOf(tree) === 11, JSON.stringify({ show: tree?.props?.['data-show-attachments'], nodes: nodeCountOf(tree) }))

  /* ------------------------------------------------------------------ */
  /* Pan, drag and zoom                                                  */
  /* ------------------------------------------------------------------ */
  let panTree = tree
  let panCanvas = canvasOf(panTree)
  const beforePan = baseArcs(panTree)
  const panMark = panCanvas.ops.length
  panCanvas.props.onMouseDown({ clientX: 2, clientY: 2, preventDefault() {} })
  panCanvas.props.onMouseMove({ clientX: 62, clientY: 2, preventDefault() {} })
  panCanvas.props.onMouseUp({})
  const afterPan = frameOps(panCanvas, panMark).filter((op) => op.op === 'arc')
  check('dragging empty space pans the view', afterPan.length >= beforePan.length && Math.abs(afterPan[0].x - (beforePan[0].x + 60)) < 1, `${beforePan[0]?.x?.toFixed(1)} -> ${afterPan[0]?.x?.toFixed(1)}`)

  panCanvas = canvasOf(panTree)
  const dragStart = baseArcs(panTree)[0]
  const dragMark = panCanvas.ops.length
  panCanvas.props.onMouseDown({ clientX: dragStart.x, clientY: dragStart.y, preventDefault() {} })
  panCanvas.props.onMouseMove({ clientX: dragStart.x + 40, clientY: dragStart.y + 10, preventDefault() {} })
  panCanvas.props.onMouseUp({})
  const afterDrag = frameOps(panCanvas, dragMark).filter((op) => op.op === 'arc')
  check('dragging a node moves it', afterDrag.length > 0 && Math.abs(afterDrag[0].x - (dragStart.x + 40)) < 2, `${dragStart.x.toFixed(1)} -> ${afterDrag[0]?.x?.toFixed(1)}`)

  panCanvas = canvasOf(panTree)
  const wheelMark = panCanvas.ops.length
  panCanvas.props.onWheel({ clientX: CANVAS.width / 2, clientY: CANVAS.height / 2, deltaY: -120, preventDefault() {} })
  const zoomedIn = frameOps(panCanvas, wheelMark).filter((op) => op.op === 'arc')
  check('wheel zooms in around the cursor', zoomedIn.length > 0 && zoomedIn[0].r < dragStart.r, `${dragStart.r.toFixed(2)} -> ${zoomedIn[0]?.r?.toFixed(2)}`)
  const wheelMark2 = panCanvas.ops.length
  panCanvas.props.onWheel({ clientX: CANVAS.width / 2, clientY: CANVAS.height / 2, deltaY: 120, preventDefault() {} })
  const zoomedBack = frameOps(panCanvas, wheelMark2).filter((op) => op.op === 'arc')
  check('one wheel notch is a 1.5 factor', Math.abs(T.wheelFactor(-120) - 1.5) < 1e-9 && zoomedBack.length > 0 && Math.abs(zoomedBack[0].r - dragStart.r) < 0.05, `${zoomedBack[0]?.r?.toFixed(3)} vs ${dragStart.r.toFixed(3)}`)

  const clampMark = panCanvas.ops.length
  for (let step = 0; step < 20; step += 1) panCanvas.props.onWheel({ clientX: CANVAS.width / 2, clientY: CANVAS.height / 2, deltaY: -240, preventDefault() {} })
  const maxZoomArcs = frameOps(panCanvas, clampMark).filter((op) => op.op === 'arc')
  check('zoom stops at the 8x upper bound', maxZoomArcs.length > 0 && maxZoomArcs[0].r <= T.nodeRadius(6) * T.nodeScaleFor(8) + 0.01, String(maxZoomArcs[0]?.r))
  const clampMark2 = panCanvas.ops.length
  for (let step = 0; step < 40; step += 1) panCanvas.props.onWheel({ clientX: CANVAS.width / 2, clientY: CANVAS.height / 2, deltaY: 240, preventDefault() {} })
  const minZoomArcs = frameOps(panCanvas, clampMark2).filter((op) => op.op === 'arc')
  check('zoom stops at the 1/128 lower bound', minZoomArcs.length > 0 && minZoomArcs[0].r > 60, String(minZoomArcs[0]?.r))

  /* ------------------------------------------------------------------ */
  /* D3: container resize and a 2x device pixel ratio                    */
  /* ------------------------------------------------------------------ */
  HOST_BOX.width = 900
  HOST_BOX.height = 500
  globalThis.devicePixelRatio = 2
  fireResize()
  tree = await paint()
  canvas = canvasOf(tree)
  check('container resize re-sizes the bitmap', canvas.width === 1800 && canvas.height === 1000, `${canvas.width}x${canvas.height}`)
  check('container resize updates the CSS size', canvas.style.width === '900px' && canvas.style.height === '500px', `${canvas.style.width} / ${canvas.style.height}`)
  check('resize repaints with a 2x transform', canvas.ops.some((op) => op.op === 'setTransform' && op.a === 2 && op.d === 2), '')
  const center = T.toScreen({ zoom: 1, panX: 0, panY: 0 }, { x: 450, y: 250 }, { width: 900, height: 500 })
  check('CSS viewport centre maps inside the 2x bitmap', center.x * 2 === 900 && center.y * 2 === 500 && center.x * 2 <= canvas.width && center.y * 2 <= canvas.height, JSON.stringify(center))
  check('drawScene at the viewport centre stays inside the bitmap', (() => {
    const ops = []
    const layout = { nodes: [{ id: 'center.md', title: 'center', folder: '', tags: [], degree: 2, x: 450, y: 250, fade: 1, fadeTarget: 1, ghost: false }], links: [] }
    T.drawScene(makeContext(ops), layout, { zoom: 1, panX: 0, panY: 0 }, { width: 900, height: 500 }, {})
    const arc = ops.find((op) => op.op === 'arc')
    return arc !== undefined && arc.x * 2 === 900 && arc.y * 2 === 500 && arc.x * 2 <= canvas.width && arc.y * 2 <= canvas.height
  })(), '')

  /* ------------------------------------------------------------------ */
  /* Pure functions                                                      */
  /* ------------------------------------------------------------------ */
  check('node radius has an 8px floor', T.nodeRadius(0) === 8 && T.nodeRadius(1) === 8 && T.nodeRadius(5) === 8, String(T.nodeRadius(5)))
  check('node radius grows with degree and caps at 30', T.nodeRadius(24) > 8 && T.nodeRadius(24) < 30 && T.nodeRadius(1000) === 30, String(T.nodeRadius(24)))
  check('node scale is sqrt(1/zoom)', Math.abs(T.nodeScaleFor(1) - 1) < 1e-9 && Math.abs(T.nodeScaleFor(4) - 0.5) < 1e-9)
  check('text alpha fades below 1x zoom', T.textAlphaFor(1) === 1 && T.textAlphaFor(2) === 1 && T.textAlphaFor(0.25) === 0 && Math.abs(T.textAlphaFor(0.5) - 0) < 1e-9)
  check('label font is 14 + radius/4', T.labelFontFor(8) === 16 && T.labelFontFor(24) === 20)
  check('zoom clamps to Obsidian bounds', T.clampZoom(0.0001) === T.MIN_ZOOM && T.clampZoom(1000) === T.MAX_ZOOM && T.clampZoom(2) === 2 && Math.abs(T.MIN_ZOOM - 1 / 128) < 1e-12)
  check('fit view frames the settled layout', (() => {
    const size = { width: 640, height: 420 }
    const layout = T.createLayout(FIXTURE.nodes, FIXTURE.links, size)
    for (const node of layout.nodes) {
      node.x *= 3
      node.y *= 3
    }
    const view = T.fitView(layout, size)
    const xs = layout.nodes.map((node) => T.toScreen(view, node, size).x)
    const ys = layout.nodes.map((node) => T.toScreen(view, node, size).y)
    return view.zoom > T.MIN_ZOOM && view.zoom <= 1.2
      && Math.min(...xs) >= 0 && Math.max(...xs) <= size.width
      && Math.min(...ys) >= 0 && Math.max(...ys) <= size.height
  })())
  check('fit view is identity for an empty layout', (() => {
    const view = T.fitView({ nodes: [], links: [] }, { width: 640, height: 420 })
    return view.zoom === 1 && view.panX === 0 && view.panY === 0
  })())
  check('screen and scene coordinates invert', (() => {
    const view = { zoom: 1.7, panX: 23, panY: -11 }
    const size = { width: 640, height: 420 }
    const point = { x: 123.5, y: 77.25 }
    const back = T.toScene(view, T.toScreen(view, point, size), size)
    return Math.abs(back.x - point.x) < 1e-9 && Math.abs(back.y - point.y) < 1e-9
  })())
  check('zoom keeps the cursor anchor fixed', (() => {
    const size = { width: 640, height: 420 }
    const view = { zoom: 1, panX: 0, panY: 0 }
    const cursor = { x: 120, y: 90 }
    const before = T.toScene(view, cursor, size)
    const next = T.zoomAround(view, cursor, 1.5, size)
    const after = T.toScene(next, cursor, size)
    return Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9
  })())
  check('folder colours are stable and grouped', T.colorForFolder('notes/a') === T.colorForFolder('notes/b') && T.PALETTE.includes(T.colorForFolder('media/x')) && T.paletteIndex('notes') === T.paletteIndex('notes'))
  check('ghost ids are prefixed with ?', T.ghostNodeId('missing-note') === '?missing-note')
  check('orphans are removed when hidden', T.removeOrphans({ nodes: FIXTURE.nodes, links: FIXTURE.links }).nodes.length === 7)
  check('tag filter keeps matching notes and their links', (() => {
    const filtered = T.filterByTag({ nodes: FIXTURE.nodes, links: FIXTURE.links }, 'hub')
    return filtered.nodes.length === 2 && filtered.links.length === 1
  })())
  check('attachment targets are detected by extension', T.isAttachmentTarget('photo.png') && T.isAttachmentTarget('sub/clip.MP3') && T.isAttachmentTarget('docs/file.pdf') && !T.isAttachmentTarget('missing-note') && !T.isAttachmentTarget('missing-note.md') && !T.isAttachmentTarget('photo.png.md'))
  check('attachments are hidden by default and counted', (() => {
    const view = T.buildGraphView(FIXTURE, { showUnresolved: true, showOrphans: true })
    return view.nodes.length === 10 && view.links.length === 11 && view.hiddenAttachments === 1
      && !view.nodes.some((node) => node.id === '?picture.png')
      && view.nodes.some((node) => node.id === '?missing-note')
  })())
  check('attachments can be shown again', (() => {
    const view = T.buildGraphView(FIXTURE, { showUnresolved: true, showOrphans: true, showAttachments: true })
    return view.nodes.length === 11 && view.links.length === 13 && view.hiddenAttachments === 0 && view.nodes.some((node) => node.id === '?picture.png')
  })())
  check('attachment filtering never touches resolved note links', (() => {
    const view = T.buildGraphView(FIXTURE, { showUnresolved: true, showOrphans: true })
    return view.links.some((link) => link.source === 'index.md' && link.target === 'alpha.md')
  })())
  check('graph view can hide unresolved ghosts', T.buildGraphView(FIXTURE, { showUnresolved: false, showOrphans: true }).nodes.length === 8)
  check('local graph drops intra-layer links', (() => {
    const view = T.localGraph(FIXTURE, 'index.md', 1)
    const keys = view.links.map((link) => `${link.source}→${link.target}`)
    return keys.length === 6 && !keys.includes('alpha.md→Beta Note.md') && !keys.includes('alpha.md→sub/delta.md')
  })())
  check('local graph weights decrease by layer', (() => {
    const view = T.localGraph(FIXTURE, 'index.md', 2)
    const weight = (id) => view.nodes.find((node) => node.id === id)?.weight
    return weight('index.md') === 30 && weight('alpha.md') === 15 && weight('notes/deep.md') === 10
  })())
  check('local depth 2 reaches the second ring', T.localGraph(FIXTURE, 'index.md', 2).nodes.length === 7 && T.localGraph(FIXTURE, 'index.md', 1).nodes.length === 6)
  check('truncation keeps the highest-degree nodes', (() => {
    const capped = T.truncateGraph({ nodes: FIXTURE.nodes, links: FIXTURE.links }, 3)
    return capped.nodes.length === 3 && capped.nodes.some((node) => node.id === 'index.md') && capped.links.length > 0
  })())
  check('search matches title, path and tags', T.matchesQuery({ id: 'notes/a.md', title: 'a', tags: ['deep'] }, 'deep') && T.matchesQuery({ id: 'notes/a.md', title: 'a', tags: [] }, 'notes') && !T.matchesQuery({ id: 'notes/a.md', title: 'a', tags: [] }, 'zzz'))
  check('layout is deterministic', (() => {
    const size = { width: 640, height: 420 }
    const one = T.createLayout(FIXTURE.nodes, FIXTURE.links, size)
    const two = T.createLayout(FIXTURE.nodes, FIXTURE.links, size)
    return JSON.stringify(one.nodes.map((node) => [node.x, node.y])) === JSON.stringify(two.nodes.map((node) => [node.x, node.y]))
      && one.links.length === FIXTURE.links.length && one.nodes.every((node) => Number.isFinite(node.x) && node.fade === 1)
  })())
  check('alpha decays from 1 to 0.001 over 300 ticks', (() => {
    const layout = T.createLayout(FIXTURE.nodes, FIXTURE.links, { width: 640, height: 420 })
    for (let step = 0; step < 300; step += 1) T.stepLayout(layout, { width: 640, height: 420 })
    return layout.alpha > 0.0009 && layout.alpha < 0.002
  })())
  check('link springs pull toward the 250px link distance', (() => {
    const layout = { nodes: [
      { id: 'a.md', x: 0, y: 0, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: null, fy: null },
      { id: 'b.md', x: 600, y: 0, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: null, fy: null },
    ], links: [{ s: 0, t: 1, kind: 'link' }], alpha: 1 }
    for (let step = 0; step < 400; step += 1) T.stepLayout(layout, { width: 640, height: 420 })
    const distance = Math.hypot(layout.nodes[1].x - layout.nodes[0].x, layout.nodes[1].y - layout.nodes[0].y)
    return distance > 180 && distance < 420
  })(), '')
  check('coincident nodes repel each other', (() => {
    const layout = { nodes: [
      { id: 'a.md', x: 320, y: 210, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: null, fy: null },
      { id: 'b.md', x: 320, y: 210, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: null, fy: null },
    ], links: [], alpha: 1 }
    for (let step = 0; step < 30; step += 1) T.stepLayout(layout, { width: 640, height: 420 })
    return Math.hypot(layout.nodes[1].x - layout.nodes[0].x, layout.nodes[1].y - layout.nodes[0].y) > 5
  })())
  check('pinned nodes do not move', (() => {
    const layout = { nodes: [{ id: 'a.md', x: 50, y: 60, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: 50, fy: 60 }], links: [], alpha: 1 }
    for (let step = 0; step < 20; step += 1) T.stepLayout(layout, { width: 640, height: 420 })
    return layout.nodes[0].x === 50 && layout.nodes[0].y === 60
  })())
  check('center strength pulls a lone node to the middle', (() => {
    const layout = { nodes: [{ id: 'a.md', x: 620, y: 400, vx: 0, vy: 0, fade: 1, fadeTarget: 1, fx: null, fy: null }], links: [], alpha: 1 }
    for (let step = 0; step < 300; step += 1) T.stepLayout(layout, { width: 640, height: 420 })
    return Math.hypot(layout.nodes[0].x - 320, layout.nodes[0].y - 210) < 40
  })())
  check('highlight easing uses the 0.9 factor', (() => {
    const layout = { nodes: [{ id: 'a.md', x: 0, y: 0, fade: 1, fadeTarget: 0.2 }, { id: 'b.md', x: 0, y: 0, fade: 1, fadeTarget: 1 }] }
    T.advanceFades(layout)
    const first = layout.nodes[0].fade
    for (let step = 0; step < 120; step += 1) T.advanceFades(layout)
    return Math.abs(first - 0.92) < 1e-9 && Math.abs(layout.nodes[0].fade - 0.2) < 0.01 && layout.nodes[1].fade === 1
  })())
  check('neighbours of the focused node stay bright', (() => {
    const layout = T.createLayout(FIXTURE.nodes, FIXTURE.links, { width: 640, height: 420 })
    const ids = T.neighbourIds(layout, 'index.md')
    return ids.has('index.md') && ids.has('alpha.md') && !ids.has('notes/orphan.md')
  })())
  check('links are trimmed to the node edges', (() => {
    const segment = T.trimSegment({ x: 0, y: 0 }, { x: 200, y: 0 }, 10, 20)
    return segment !== null && Math.abs(segment.ax - 10) < 1e-9 && Math.abs(segment.bx - 180) < 1e-9 && Math.abs(segment.angle) < 1e-9
  })())
  check('links closer than their radii are skipped', T.trimSegment({ x: 0, y: 0 }, { x: 10, y: 0 }, 8, 8) === null)
  check('link width follows 2/scale with a half-pixel floor', Math.abs(T.linkWidth(1) - 2) < 1e-9 && Math.abs(T.linkWidth(2) - 1) < 1e-9 && T.linkWidth(64) === 0.5)
  check('labels follow zoom, degree, hover and selection', (() => {
    const view = { zoom: 1 }
    return T.shouldDrawLabel({ id: 'a', degree: 6 }, view, null, null) === true
      && T.shouldDrawLabel({ id: 'a', degree: 1 }, view, null, null) === false
      && T.shouldDrawLabel({ id: 'a', degree: 1 }, view, 'a', null) === true
      && T.shouldDrawLabel({ id: 'a', degree: 1 }, { zoom: 1.2 }, null, null) === true
      && T.shouldDrawLabel({ id: 'a', degree: 1 }, { zoom: 0.4 }, null, 'a') === true
  })())
  check('drawScene reports and dims the right nodes', (() => {
    const layout = T.createLayout(FIXTURE.nodes, FIXTURE.links, { width: 640, height: 420 })
    const ops = []
    const context = makeContext(ops)
    const result = T.drawScene(context, layout, { zoom: 1, panX: 0, panY: 0 }, { width: 640, height: 420 }, {
      matched: new Set(['alpha.md']),
      selectedId: 'alpha.md',
      hoveredId: null,
      showArrows: false,
      theme: T.readTheme(null),
    })
    const targets = layout.nodes.map((node) => node.fadeTarget)
    return result.nodes === 8 && result.links === FIXTURE.links.length
      && targets.filter((value) => value === 0.2).length > 0
      && layout.nodes.find((node) => node.id === 'alpha.md').fadeTarget === 1
  })())
  check('wikilinks parse aliases, embeds and skip code', (() => {
    const targets = T.parseWikiLinks('[[a]] ![[b.png]] [[c|alias]] [[d#head]] [[e\\|table alias]]\n```\n[[fenced]]\n```\n`[[inline]]`')
    return JSON.stringify(targets) === JSON.stringify(['a', 'b.png', 'c', 'd', 'e'])
  })())
  check('label text is truncated', T.labelText({ title: 'x'.repeat(40) }).length === T.LABEL_MAX_CHARS)

  /* ------------------------------------------------------------------ */
  /* D5: no session props → the workspace shortcut is disabled           */
  /* ------------------------------------------------------------------ */
  byClass(tree, 'dsh-gv-root-toggle')[0].props.onClick()
  tree = await paint()
  const bareTree = render(React.createElement(Panel))
  const bareButton = byClass(bareTree, 'dsh-gv-workspace')[0]
  check('workspace shortcut is unavailable without session props', bareTree?.props?.['data-workspace'] === 'unavailable' && bareButton?.props?.disabled === true, JSON.stringify({ state: bareTree?.props?.['data-workspace'], disabled: bareButton?.props?.disabled }))
  check('workspace shortcut explains why it is disabled', bareButton?.props?.title === '当前会话没有工作区目录' && labelOf(bareTree).includes('当前会话没有工作区目录'), String(bareButton?.props?.title))

  /* ------------------------------------------------------------------ */
  /* Summary                                                             */
  /* ------------------------------------------------------------------ */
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
