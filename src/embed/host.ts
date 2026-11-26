/**
 * Host bridge for DirectorDesk embedded in MaoJu.
 *
 * The app is served from the host origin under `/maoju/director/app/`, so the
 * project file is read and written through the host's own routes instead of a
 * browser download. Only `embed=1` enables this path; the standalone app keeps
 * its normal file and recovery behaviour.
 */

/** Session and beat the embedded app is editing. */
export interface EmbedConfig {
    readonly sessionId: string;
    readonly beatId: string;
    /** Project root relative to the host workspace, when known. */
    readonly projectRoot?: string;
    readonly theme: string;
}

/** One project read from the host. */
export interface EmbedProjectRead {
    readonly version: string | null;
    readonly document: unknown;
}

/** One project write result. */
export interface EmbedProjectWrite {
    readonly ok: boolean;
    readonly version?: string;
    readonly conflict?: boolean;
    readonly message?: string;
}

/** Read the mount configuration a native host set before importing the app. */
function mountConfig(): EmbedConfig | null {
    const value = (window as unknown as { __directorMountConfig?: EmbedConfig }).__directorMountConfig;
    if (value === undefined) return null;
    if (value.sessionId === '' || value.beatId === '') return null;
    return { sessionId: value.sessionId, beatId: value.beatId, ...(typeof value.projectRoot === 'string' ? { projectRoot: value.projectRoot } : {}), theme: value.theme === 'light' ? 'light' : 'dark' };
}

/** Set the mount configuration before the editor module is imported. */
export function setMountConfig(config: EmbedConfig | null): void {
    (window as unknown as { __directorMountConfig?: EmbedConfig | null }).__directorMountConfig = config;
}

/** Parse the embed query, or return null for the standalone app. */
export function embedConfig(): EmbedConfig | null {
    const mounted = mountConfig();
    if (mounted !== null) return mounted;
    try {
        const query = new URLSearchParams(window.location.search);
        if (query.get('embed') !== '1') return null;
        const sessionId = query.get('sessionId') ?? '';
        const beatId = query.get('beatId') ?? '';
        if (sessionId === '' || beatId === '') return null;
        return { sessionId, beatId, theme: query.get('theme') === 'light' ? 'light' : 'dark' };
    } catch {
        return null;
    }
}

/** Read the current beat's project, or null when it does not exist yet. */
export async function fetchEmbedProject(config: EmbedConfig): Promise<EmbedProjectRead | null> {
    const query = new URLSearchParams({ sessionId: config.sessionId, beatId: config.beatId });
    const response = await fetch(`/maoju/director/project?${query.toString()}`, {
        cache: 'no-store',
        headers: { accept: 'application/json' },
    });
    if (response.status === 404) return null;
    const data = await response.json().catch(() => null) as { ok?: unknown; version?: unknown; document?: unknown; message?: unknown } | null;
    if (!response.ok || data === null || data.ok !== true) {
        throw Error(typeof data?.message === 'string' ? data.message : `读取导演台工程失败（${String(response.status)}）`);
    }
    return {
        version: typeof data.version === 'string' ? data.version : null,
        document: data.document ?? null,
    };
}

/** Write the current beat's project with the version last read. */
export async function saveEmbedProject(
    config: EmbedConfig,
    document: unknown,
    version: string | null,
): Promise<EmbedProjectWrite> {
    const query = new URLSearchParams({ sessionId: config.sessionId, beatId: config.beatId });
    const response = await fetch(`/maoju/director/project?${query.toString()}`, {
        method: 'PUT',
        headers: {
            'content-type': 'application/json',
            ...(version === null ? {} : { 'if-match': version }),
        },
        body: JSON.stringify(document),
    });
    const data = await response.json().catch(() => null) as { ok?: unknown; version?: unknown; message?: unknown; code?: unknown } | null;
    if (response.status === 409) return { ok: false, conflict: true, message: '工程已在别处更新' };
    if (!response.ok || data === null || data.ok !== true) {
        return { ok: false, message: typeof data?.message === 'string' ? data.message : `保存导演台工程失败（${String(response.status)}）` };
    }
    return { ok: true, version: typeof data.version === 'string' ? data.version : undefined };
}

/** Report a short save state to the parent frame; the host may ignore it. */
export function reportEmbedState(state: 'loading' | 'ready' | 'saving' | 'saved' | 'error' | 'conflict', message?: string): void {
    try {
        window.parent.postMessage({ type: 'maoju-director-status', state, ...(message === undefined ? {} : { message }) }, window.location.origin);
    } catch {
        // A parent on another origin is not this bridge's concern.
    }
}
