/**
 * Browser-side bridge to the host's hidden Blender runtime.
 *
 * The editor's importer already talks to `window.directorDesktop.blender` in
 * the desktop app. In MaoJu the same contract is served by the host routes;
 * installing it under a separate global keeps desktop-only features disabled.
 */
import type { EmbedConfig } from './host.ts'

export type BlenderBridge = (action: string, data?: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; error?: string }>

declare global {
    interface Window { __directorBlenderHost?: BlenderBridge }
}

/** Install the host-backed bridge once; a real desktop bridge wins. */
export function installBlenderBridge(config: EmbedConfig): void {
    if (window.directorDesktop?.blender !== undefined || window.__directorBlenderHost !== undefined) return
    let current = ''
    const query = (id: string): string => `id=${encodeURIComponent(id)}`
    const bridge: BlenderBridge = async (action, data = {}) => {
        try {
            if (action === 'convert') {
                const path = typeof data.path === 'string' ? data.path : ''
                const started = await fetch('/maoju/director/blender/import', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ sessionId: config.sessionId, beatId: config.beatId, path, animations: data.animations !== false }),
                })
                const start = await started.json().catch(() => null) as { ok?: boolean; jobId?: string; error?: string } | null
                if (!started.ok || start?.ok !== true || typeof start.jobId !== 'string') throw Error(start?.error || 'Blender 导入提交失败')
                current = start.jobId
                for (;;) {
                    await new Promise(resolve => setTimeout(resolve, 500))
                    const state = await (await fetch(`/maoju/director/blender/status?${query(current)}`)).json() as { ok?: boolean; status?: string; error?: string; scene?: unknown; outputDir?: string }
                    // The host writes the converted package to a directory of its choosing; the
                    // editor only needs to name it in the result.
                    if (state.status === 'completed') return { ok: true, data: { ...(state.scene as Record<string, unknown>), outputDir: state.outputDir } }
                    if (state.status === 'failed' || state.status === 'canceled') throw Error(state.error || 'Blender 导入已取消')
                }
            }
            if (action === 'upload') {
                // A browser file input only yields bytes, so the .blend travels
                // to the host, which converts it from its own temp directory.
                const file = data.file
                if (!(file instanceof File)) throw Error('缺少 .blend 文件')
                const response = await fetch(`/maoju/director/blender/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })
                const result = await response.json().catch(() => null) as { ok?: boolean; path?: string; error?: string } | null
                if (!response.ok || result?.ok !== true || typeof result.path !== 'string') throw Error(result?.error ?? '上传失败')
                return { ok: true, data: { path: result.path } }
            }
            if (action === 'load') {
                const id = typeof data.id === 'string' ? data.id : ''
                if (id === '') throw Error('缺少导入任务 ID')
                const state = await (await fetch(`/maoju/director/blender/status?${query(id)}`)).json() as { ok?: boolean; status?: string; error?: string; scene?: unknown }
                if (state.status !== 'completed' && state.scene == null) throw Error(state.error || 'Blender 导入尚未完成')
                current = id
                return { ok: true, data: state.scene }
            }
            if (action === 'state') {
                if (current === '') return { ok: true, data: { blender: { path: '猫剧 Host', version: '' }, job: null } }
                const state = await (await fetch(`/maoju/director/blender/status?${query(current)}`)).json() as { ok?: boolean; status?: string; progress?: number; stage?: string; error?: string }
                return { ok: true, data: { blender: { path: '猫剧 Host', version: '' }, job: { id: current, status: state.status, progress: state.progress, stage: state.stage, error: state.error } } }
            }
            if (action === 'model') {
                const index = Number(data.index ?? -1)
                const response = await fetch(`/maoju/director/blender/model?${query(current)}&index=${String(index)}`)
                if (!response.ok) throw Error('模型读取失败')
                const bytes = new Uint8Array(await response.arrayBuffer())
                let binary = ''
                for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768))
                const entry = `model-${String(index)}.glb`
                return { ok: true, data: { version: 1, format: 'gltf', entry, files: [{ path: entry, data: btoa(binary) }] } }
            }
            if (action === 'cancel') {
                if (current !== '') await fetch(`/maoju/director/blender/cancel?${query(current)}`, { method: 'POST' }).catch(() => undefined)
                return { ok: true, data: {} }
            }
            if (action === 'release') { current = ''; return { ok: true, data: {} } }
            throw Error('网页版请直接填写 .blend 路径；选择文件仅桌面版支持')
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    }
    window.__directorBlenderHost = bridge
}
