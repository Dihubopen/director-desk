import type { AppContext } from '../app-context.ts';
import { blenderCall, importBlender } from '../import/blender-import.ts';
import { saveConvertedProject } from '../host/export-adapter.ts';

/** Show only the tail of a path; the full value stays in the tooltip. */
function shortenPath(path: string): string {
    const parts = path.split('/').filter(part => part !== '');
    return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`;
}

/** Human-readable size for the upload line. */
function sizeLabel(bytes: number): string {
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The user-facing conversion tool. Blender CLI itself stays hidden. */
export async function openBlenderConvert(ctx: AppContext): Promise<void> {
    // The desktop build can hand Blender a real filesystem path. A browser
    // cannot: a file input yields bytes and a fake path, so the embed uploads
    // the chosen file and converts it from the host's temp directory.
    const desktop = window.directorDesktop?.blender !== undefined;
    const picker = desktop
        ? '<label class="field"><span>.blend 文件</span><input id="convert-path" placeholder="/path/to/scene.blend" aria-label=".blend 路径"/></label>'
        : '<label class="field"><span>.blend 文件</span><input id="convert-file" type="file" accept=".blend" aria-label="选择 .blend 文件"/></label>';
    if (!ctx.showModal('转换工具', `${picker}
        <label class="field"><span>加入方式</span><select id="convert-mode"><option value="scene">新建独立戏段</option><option value="merge">加入当前戏段</option><option value="open">作为新工程打开</option></select></label>
        <label class="check"><input id="convert-animations" type="checkbox" checked/>导入动画</label>
        <p class="panel-help">${desktop ? '转换结果会加入当前导演台，并保存到 .blend 同目录的 <code>.converted/</code> 文件夹。' : '转换结果会加入当前导演台，由导演台自动保存到本切片的 <code>.director</code>。'}</p>
        <progress id="convert-progress" max="1" value="0" hidden style="width:100%"></progress>
        <p id="convert-status" role="status"></p>`,
        '<button id="convert-cancel">取消</button><button id="convert-run" class="primary">转换</button>')) return;
    const modal = document.querySelector<HTMLElement>('.modal')!;
    const el = <T extends HTMLElement = HTMLElement>(id: string) => modal.querySelector<T>(`#convert-${id}`)!;
    const status = el('status');
    let aborter: AbortController | null = null;
    el('cancel').onclick = () => { if (aborter !== null) aborter.abort(); else ctx.closeModal(); };
    el('run').onclick = async () => {
        if (aborter !== null || ctx.busy) return;
        let path = '';
        let file: File | null = null;
        if (desktop) {
            path = el<HTMLInputElement>('path').value.trim();
            if (!path.startsWith('/') || !/\.blend$/iu.test(path)) { status.textContent = '请填写 .blend 绝对路径'; return; }
        } else {
            file = el<HTMLInputElement>('file').files?.[0] ?? null;
            if (file === null || !/\.blend$/iu.test(file.name)) { status.textContent = '请选择 .blend 文件'; return; }
        }
        aborter = new AbortController();
        el<HTMLButtonElement>('run').disabled = true;
        el<HTMLProgressElement>('progress').hidden = false;
        status.removeAttribute('title');
        status.textContent = file === null ? '正在转换…' : `正在上传 ${file.name}（${sizeLabel(file.size)}）…`;
        try {
            if (file !== null) {
                const uploaded = await blenderCall('upload', { file }) as { path?: unknown };
                if (typeof uploaded?.path !== 'string') throw Error('上传失败：没有拿到转换路径');
                path = uploaded.path;
                status.textContent = '正在转换…';
            }
            const result = await importBlender(ctx, {
                path,
                mode: el<HTMLSelectElement>('mode').value as 'scene' | 'open' | 'merge',
                animations: el<HTMLInputElement>('animations').checked,
            }, aborter.signal, () => undefined, value => { el<HTMLProgressElement>('progress').value = value; });
            const ids = (result as { entityIds?: unknown }).entityIds;
            const count = Array.isArray(ids) ? `，${String(ids.length)} 个对象` : '';
            if (file === null) {
                // A real path: keep writing a portable .director beside the source.
                const savedPath = await saveConvertedProject(path, ctx.scenes.document()) ?? '';
                status.textContent = `转换完成${count}。${savedPath === '' ? '转换结果已加入导演台；独立桌面版未写回 .director。' : `工程已保存：${shortenPath(savedPath)}`}`;
                if (savedPath !== '') status.title = savedPath;
            } else {
                const where = (result as { outputDir?: unknown }).outputDir;
                const saved = typeof where === 'string' ? where : '';
                status.textContent = `转换完成${count}。已加入导演台${saved === '' ? '' : `，产物保存在 ${shortenPath(saved)}`}。`;
                if (saved !== '') status.title = saved;
            }
            el<HTMLButtonElement>('run').disabled = true;
        } catch (error) {
            status.textContent = aborter.signal.aborted ? '已取消' : (error as Error).message;
            el<HTMLButtonElement>('run').disabled = false;
        } finally { aborter = null; }
    };
    status.textContent = desktop ? '填写本机 .blend 绝对路径，转换由内部 Blender 完成。' : '选择 .blend 文件，转换由内部 Blender 完成。';
}
