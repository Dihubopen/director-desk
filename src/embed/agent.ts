/**
 * Browser half of the director Agent command bus.
 *
 * The Host tools enqueue commands; this poller executes them against the live
 * editor and posts the result. It is the low-latency path: no Blender, no
 * page reload, no second scene store.
 */
import type { AppContext } from '../app-context.ts'
import type { EmbedConfig } from './host.ts'
import { importAssetFromLibrary, listDirectorAssets } from './assets.ts'

/** The tool service the editor already exposes. */
interface ToolService {
  call(name: string, args?: Record<string, unknown>): Promise<unknown>
}

/** One command from the host. */
interface Command {
  id: string
  name: string
  args: Record<string, unknown>
}

/** Tool result envelope. */
interface ToolResult {
  ok: boolean
  data?: unknown
  error?: string
}

let started = false
const seen = new Set<string>()

/** Unwrap the editor's `{ok,data,error}` envelope. */
async function callTool(tools: ToolService, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await tools.call(name, args) as ToolResult
  if (!result.ok) throw Error(result.error || `${name} 失败`)
  return result.data
}

/** Execute one Agent command. */
async function execute(ctx: AppContext, tools: ToolService, config: EmbedConfig, command: Command): Promise<unknown> {
  if (command.name === 'director_assets') {
    const assets = await listDirectorAssets(config.sessionId, config.beatId)
    const query = typeof command.args.query === 'string' ? command.args.query.trim().toLocaleLowerCase() : ''
    const kind = typeof command.args.kind === 'string' ? command.args.kind : ''
    const filtered = assets.filter(asset => (kind === '' || asset.kind === kind)
      && (query === '' || `${asset.name} ${asset.summary}`.toLocaleLowerCase().includes(query)))
    return { assets: filtered }
  }
  if (command.name === 'director_import_asset') {
    const assetId = typeof command.args.assetId === 'string' ? command.args.assetId : ''
    if (assetId === '') throw Error('assetId is required')
    const position = Array.isArray(command.args.position) && command.args.position.length === 3
      ? command.args.position.map(Number) as [number, number, number] : undefined
    return importAssetFromLibrary(ctx, config.sessionId, config.beatId, assetId, position)
  }
  return callTool(tools, command.name, command.args)
}

/** Poll the host for commands while the editor is mounted. */
export function startDirectorAgent(
  ctx: AppContext,
  tools: ToolService,
  config: () => EmbedConfig | null,
): void {
  if (started) return
  started = true
  let busy = false
  const tick = async (): Promise<void> => {
    if (busy) return
    const current = config()
    if (current === null) return
    busy = true
    try {
      const query = new URLSearchParams({ sessionId: current.sessionId, beatId: current.beatId })
      const response = await fetch(`/maoju/director/commands?${query.toString()}`, { cache: 'no-store' })
      if (!response.ok) return
      const data = await response.json().catch(() => null) as { ok?: boolean; commands?: Command[] } | null
      if (data?.ok !== true || !Array.isArray(data.commands)) return
      for (const command of data.commands) {
        if (seen.has(command.id)) continue
        seen.add(command.id)
        if (seen.size > 400) seen.delete(seen.values().next().value!)
        let ok = true
        let value: unknown
        let error: string | undefined
        try {
          value = await execute(ctx, tools, current, command)
        } catch (reason) {
          ok = false
          error = reason instanceof Error ? reason.message : String(reason)
        }
        await fetch('/maoju/director/result', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: command.id, ok, result: value, error }),
        }).catch(() => undefined)
      }
    } catch {
      // A transient polling failure is retried on the next tick.
    } finally {
      busy = false
    }
  }
  const timer = window.setInterval(() => { void tick() }, 300)
  void tick()
  window.addEventListener('pagehide', () => { window.clearInterval(timer) }, { once: true })
}
