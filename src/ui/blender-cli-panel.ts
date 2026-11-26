import type { AppContext } from '../app-context.ts';
import { blenderCall } from '../import/blender-import.ts';

/** Host mount identity, set by MaoJu before the editor starts. */
function mountIdentity(): { sessionId: string; beatId: string } | null {
    const value = (window as unknown as { __directorMountConfig?: { sessionId?: unknown; beatId?: unknown } }).__directorMountConfig;
    if (value === undefined || typeof value.sessionId !== 'string' || typeof value.beatId !== 'string') return null;
    if (value.sessionId === '' || value.beatId === '') return null;
    return { sessionId: value.sessionId, beatId: value.beatId };
}

/** Open the Blender CLI compile panel; the host assistant owns the actual work. */
export async function openBlenderCli(ctx: AppContext): Promise<void> {
    const identity = mountIdentity();
    if (identity === null) { ctx.toast('Blender CLI 需要猫剧宿主环境', true); return; }
    if (!ctx.showModal('Blender CLI 编译', `<label class="field"><span>资产名称</span><input id="blender-cli-name" maxlength="120" placeholder="例如 卡洛茜绑骨"/></label>
        <label class="field"><span>资产类型</span><select id="blender-cli-kind"><option value="character">角色</option><option value="scene">场景</option><option value="action">演技胶囊</option></select></label>
        <label class="field"><span>.blend 绝对路径</span><div class="resource-row"><input id="blender-cli-path" aria-label=".blend 路径" placeholder="/path/to/model.blend"/><button type="button" id="blender-cli-choose">选择文件</button></div></label>
        <p class="panel-help">编译产物会作为本切片资产登记，并写入工程缓存。</p>
        <progress id="blender-cli-progress" max="1" value="0" hidden style="width:100%"></progress>
        <p id="blender-cli-status" role="status"></p>
        <pre id="blender-cli-log" class="panel-log" style="max-height:220px;overflow:auto;white-space:pre-wrap"></pre>`,
        '<button id="blender-cli-cancel">取消</button><button id="blender-cli-run" class="primary">开始编译</button>')) return;
    const modal = document.querySelector<HTMLElement>('.modal')!;
    const el = <T extends HTMLElement = HTMLElement>(id: string) => modal.querySelector<T>(`#blender-cli-${id}`)!;
    let jobId: string | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let finished = false;
    const stop = (): void => { if (timer !== null) clearInterval(timer); timer = null; };
    const fail = (message: string): void => { el('status').textContent = message; };
    el('choose').onclick = async () => {
        try {
            const result = await blenderCall('choose-file');
            if (result.path) el<HTMLInputElement>('path').value = result.path;
        } catch (error) { fail((error as Error).message); }
    };
    const cancel = (): void => {
        if (jobId !== null) void fetch(`/maoju/director/blender/cancel?jobId=${encodeURIComponent(jobId)}`, { method: 'POST' }).catch(() => undefined);
        stop(); el('status').textContent = '已取消'; finished = true; el<HTMLButtonElement>('run').disabled = true;
    };
    el('cancel').onclick = () => { if (jobId === null || finished) ctx.closeModal(); else cancel(); };
    el('run').onclick = async () => {
        const path = el<HTMLInputElement>('path').value.trim();
        const name = el<HTMLInputElement>('name').value.trim() || 'Blender 资产';
        if (path === '') { fail('请填写 .blend 路径'); return; }
        el<HTMLButtonElement>('run').disabled = true; el<HTMLButtonElement>('choose').disabled = true;
        el('status').textContent = '正在提交编译…'; el<HTMLProgressElement>('progress').hidden = false;
        try {
            const response = await fetch('/maoju/director/blender/compile', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ sessionId: identity.sessionId, beatId: identity.beatId, blendPath: path, name, kind: el<HTMLSelectElement>('kind').value }),
            });
            const data = await response.json().catch(() => null) as { ok?: boolean; jobId?: string; message?: string } | null;
            if (!response.ok || data?.ok !== true || typeof data.jobId !== 'string') throw Error(data?.message || '提交失败');
            jobId = data.jobId;
            timer = setInterval(async () => {
                try {
                    const status = await (await fetch(`/maoju/director/blender/status?jobId=${encodeURIComponent(jobId!)}`)).json() as { state?: string; progress?: number; phase?: string; logs?: string[]; error?: string; result?: { assetId?: string; modelPath?: string } };
                    el<HTMLProgressElement>('progress').value = status.progress ?? 0;
                    el('log').textContent = (status.logs ?? []).slice(-30).join('\n');
                    el('status').textContent = status.state === 'completed' ? `已完成：${status.result?.assetId ?? ''}` : status.state === 'failed' ? (status.error ?? '编译失败') : `正在编译 ${Math.round((status.progress ?? 0) * 100)}%${status.phase ? ' · ' + status.phase : ''}`;
                    if (status.state === 'completed' || status.state === 'failed' || status.state === 'canceled') {
                        stop(); finished = true; el<HTMLButtonElement>('run').disabled = true;
                        if (status.state === 'completed') ctx.toast(`已登记资产 ${status.result?.assetId ?? ''}`);
                    }
                } catch { /* next poll */ }
            }, 800);
        } catch (error) {
            fail((error as Error).message); el<HTMLButtonElement>('run').disabled = false; el<HTMLButtonElement>('choose').disabled = false;
        }
    };
    el('status').textContent = '等待选择 .blend 文件';
}
