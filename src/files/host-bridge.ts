/**
 * Hand a finished export to the embedding host (猫剧) instead of the browser's
 * download folder.
 *
 * DirectorDesk renders on its own origin, so it cannot write the project the
 * host owns. It posts the finished bytes to its parent, which commits them into
 * the project's `3D导演台/` folder and answers with the saved path. Opened in
 * its own window the parent is the window itself, so the bridge stays off and
 * exports keep going through the normal download path.
 */
export function hostBridgeAvailable(): boolean {
    if (nativeConfig() !== null) return true;
    try {
        return window.parent !== null && window.parent !== window;
    } catch {
        return false;
    }
}

/** Native mount identity, set by the plugin loader before the editor starts. */
interface NativeConfig { sessionId: string; beatId: string }

/** Read the native mount identity, if this page is mounted directly. */
function nativeConfig(): NativeConfig | null {
    const value = (window as unknown as { __directorMountConfig?: Partial<NativeConfig> }).__directorMountConfig;
    if (value === undefined) return null;
    if (typeof value.sessionId !== 'string' || typeof value.beatId !== 'string') return null;
    if (value.sessionId === '' || value.beatId === '') return null;
    return { sessionId: value.sessionId, beatId: value.beatId };
}

interface HostSaveAck {
    ok: boolean;
    path?: string;
    message?: string;
}

/** Send one finished file to the host and wait for the path it stored it under. */
export async function saveToHost(blob: Blob, name: string): Promise<string> {
    const native = nativeConfig();
    if (native !== null) {
        const query = new URLSearchParams({ sessionId: native.sessionId, beatId: native.beatId, name });
        const response = await fetch(`/maoju/director/export?${query.toString()}`, { method: 'POST', body: blob });
        const result = await response.json().catch(() => null) as { ok?: boolean; path?: string; message?: string } | null;
        if (response.ok && result?.ok === true && typeof result.path === 'string') return result.path;
        throw Error(result?.message || '猫剧没有保存这个文件');
    }
    const bytes = await blob.arrayBuffer();
    const id = Math.random().toString(36).slice(2);
    const parent = window.parent;
    const ack = await new Promise<HostSaveAck>((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener('message', onMessage);
            reject(Error('猫剧没有响应保存请求'));
        }, 180000);
        function onMessage(event: MessageEvent) {
            const data = event.data as { type?: string; id?: string; ok?: boolean; path?: string; message?: string } | null;
            if (!data || data.type !== 'maoju-save-ack' || data.id !== id) return;
            clearTimeout(timer);
            window.removeEventListener('message', onMessage);
            resolve({ ok: data.ok === true, path: data.path, message: data.message });
        }
        window.addEventListener('message', onMessage);
        parent.postMessage({ type: 'maoju-save', id, name, mime: blob.type, bytes }, '*', [bytes]);
    });
    if (!ack.ok) throw Error(ack.message || '猫剧没有保存这个文件');
    return ack.path ?? name;
}
