// dsh-graph-view — Host half.
// Serves the same-origin graph API the right-sidebar panel uses. The client sends the
// vault root it wants; every path is contained to that root.
import { registerRoutes } from './lib/routes.js'

export const name = 'dsh-graph-view'

/** The browser carrier must exist for the graph API. */
export const inject = ['webServer']

export function apply(ctx) {
  ctx.effect(() => registerRoutes(ctx), 'dsh-graph-view: graph routes')
}
