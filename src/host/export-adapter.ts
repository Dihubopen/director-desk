/**
 * Host adapter for finished exports.
 *
 * The editor produces bytes; it does not know whether the host is MaoJu, a
 * parent window, or a standalone desktop app. All endpoint/transport choices
 * live here, not in the export dialog.
 */
import { openOutput } from '../files/desktop-output.ts'
import { jsonBlob } from '../files/json-blob.ts'

interface NativeConfig { sessionId: string; beatId: string; projectRoot?: string }

/** Read the native mount identity, if this page is mounted directly. */
export function embeddedConfig(): NativeConfig | null {
    const value = (window as unknown as { __directorMountConfig?: Partial<NativeConfig> }).__directorMountConfig
    if (value === undefined) return null
    if (typeof value.sessionId !== 'string' || typeof value.beatId !== 'string') return null
    if (value.sessionId === '' || value.beatId === '') return null
    return { sessionId: value.sessionId, beatId: value.beatId, ...(typeof value.projectRoot === 'string' ? { projectRoot: value.projectRoot } : {}) }
}

/** Whether a host can receive a finished export without a browser download. */
export function hostBridgeAvailable(): boolean {
    if (embeddedConfig() !== null) return true
    try { return window.parent !== null && window.parent !== window } catch { return false }
}

interface HostSaveAck { ok: boolean; path?: string; message?: string }

/** Send one finished file to the host and return its stored path. */
export async function saveToHost(blob: Blob, name: string): Promise<string> {
    const native = embeddedConfig()
    if (native !== null) {
        const query = new URLSearchParams({ sessionId: native.sessionId, beatId: native.beatId, name })
        const response = await fetch(`/maoju/director/export?${query.toString()}`, { method: 'POST', body: blob })
        const result = await response.json().catch(() => null) as { ok?: boolean; path?: string; message?: string } | null
        if (response.ok && result?.ok === true && typeof result.path === 'string') return result.path
        throw Error(result?.message || '猫剧没有保存这个文件')
    }
    const bytes = await blob.arrayBuffer()
    const id = Math.random().toString(36).slice(2)
    const parent = window.parent
    const ack = await new Promise<HostSaveAck>((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener('message', onMessage)
            reject(Error('猫剧没有响应保存请求'))
        }, 180000)
        function onMessage(event: MessageEvent) {
            const data = event.data as { type?: string; id?: string; ok?: boolean; path?: string; message?: string } | null
            if (!data || data.type !== 'maoju-save-ack' || data.id !== id) return
            clearTimeout(timer)
            window.removeEventListener('message', onMessage)
            resolve({ ok: data.ok === true, path: data.path, message: data.message })
        }
        window.addEventListener('message', onMessage)
        parent.postMessage({ type: 'maoju-save', id, name, mime: blob.type, bytes }, '*', [bytes])
    })
    if (!ack.ok) throw Error(ack.message || '猫剧没有保存这个文件')
    return ack.path ?? name
}

/** Whether the current host supports the background reference export. */
export function canBackgroundExport(): boolean {
    return embeddedConfig() !== null
}

/** Submit one single-MP4 reference export to the host's background worker. */
export async function submitBackgroundExport(request: {
    start: number
    end: number
    size: number
    filename: string
    kind?: 'video' | 'depth-video'
}): Promise<boolean> {
    const native = embeddedConfig()
    if (native === null) return false
    const response = await fetch('/maoju/director/export-job', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            sessionId: native.sessionId,
            beatId: native.beatId,
            ...(native.projectRoot === undefined ? {} : { projectRoot: native.projectRoot }),
            ...(request.kind === undefined ? {} : { kind: request.kind }),
            start: request.start,
            end: request.end,
            size: request.size,
            filename: request.filename,
        }),
    })
    const result = await response.json().catch(() => null) as { ok?: boolean; jobId?: string; message?: string } | null
    return response.ok && result?.ok === true
}

/**
 * Report where the converted project lives, or write one beside the .blend.
 *
 * Inside MaoJu there is no second copy to write: every file lives under the
 * project, and the slice's own project file (`3D导演台/<beatId>.director`) is
 * already where the editor saves. Only the desktop app writes beside the source.
 */
export async function saveConvertedProject(blendPath: string, document: unknown): Promise<string | null> {
    const native = embeddedConfig()
    if (native !== null) return `3D导演台/${native.beatId}.director`
    if (window.directorDesktop?.files === undefined) return null
    const target = blendPath.replace(/\.blend$/iu, '.director')
    const output = await openOutput({ path: target }, target.split('/').at(-1) ?? 'scene.director', 'project')
    try { await output.blob(jsonBlob(document), new AbortController().signal) }
    finally { await output.abort() }
    return output.output.path
}
