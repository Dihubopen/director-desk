import type { AppContext } from '../app-context.ts';
import { importBlender } from '../import/blender-import.ts';
import { saveConvertedProject } from '../host/export-adapter.ts';

/** The user-facing conversion tool. Blender CLI itself stays hidden. */
export async function openBlenderConvert(ctx: AppContext): Promise<void> {
    if (!ctx.showModal('转换工具', `<label class="field"><span>.blend 文件</span><input id="convert-path" placeholder="/path/to/scene.blend" aria-label=".blend 路径"/></label>
        <label class="field"><span>加入方式</span><select id="convert-mode"><option value="scene">新建独立戏段</option><option value="merge">加入当前戏段</option><option value="open">作为新工程打开</option></select></label>
        <label class="check"><input id="convert-animations" type="checkbox" checked/>导入动画</label>
        <p class="panel-help">转换结果会加入当前导演台，并保存到 .blend 同目录的 <code>.converted/</code> 文件夹。</p>
        <progress id="convert-progress" max="1" value="0" hidden style="width:100%"></progress>
        <p id="convert-status" role="status"></p>`,
        '<button id="convert-cancel">取消</button><button id="convert-run" class="primary">转换</button>')) return;
    const modal = document.querySelector<HTMLElement>('.modal')!;
    const el = <T extends HTMLElement = HTMLElement>(id: string) => modal.querySelector<T>(`#convert-${id}`)!;
    let aborter: AbortController | null = null;
    el('cancel').onclick = () => { if (aborter !== null) aborter.abort(); else ctx.closeModal(); };
    el('run').onclick = async () => {
        if (aborter !== null || ctx.busy) return;
        const path = el<HTMLInputElement>('path').value.trim();
        if (!path.startsWith('/') || !/\.blend$/iu.test(path)) { el('status').textContent = '请填写 .blend 绝对路径'; return; }
        aborter = new AbortController();
        el<HTMLButtonElement>('run').disabled = true;
        el<HTMLProgressElement>('progress').hidden = false;
        el('status').textContent = '正在转换…';
        try {
            const result = await importBlender(ctx, {
                path,
                mode: el<HTMLSelectElement>('mode').value as 'scene' | 'open' | 'merge',
                animations: el<HTMLInputElement>('animations').checked,
            }, aborter.signal, () => undefined, value => { el<HTMLProgressElement>('progress').value = value; });
            const ids = (result as { entityIds?: unknown }).entityIds;
            const document = ctx.scenes.document();
            const savedPath = await saveConvertedProject(path, document) ?? '';
            el('status').textContent = `转换完成${Array.isArray(ids) ? `，${String(ids.length)} 个对象` : ''}。${savedPath ? `工程已保存：${savedPath}` : '转换结果已加入导演台；独立桌面版未写回 .director。'}`;
            el<HTMLButtonElement>('run').disabled = true;
        } catch (error) {
            el('status').textContent = aborter.signal.aborted ? '已取消' : (error as Error).message;
            el<HTMLButtonElement>('run').disabled = false;
        } finally { aborter = null; }
    };
    el('status').textContent = '填写本机 .blend 绝对路径，转换由内部 Blender 完成。';
}
