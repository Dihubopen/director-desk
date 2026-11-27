import { bindNumericDials } from './ui/numeric-dial.ts';
import { updateTimelinePlayhead } from './ui/timeline-playhead.ts';
import {refreshTimelineActions} from './ui/timeline-actions.ts';
import { extensionHost } from './plugins/extension-host.ts';
import { connectDesktopSkill } from './automation/desktop-skill.ts';
import { t, onLanguageChange } from './i18n/locale.ts';
import './plugins/extension-panels.css';
import { renderDepthControls } from './ui/depth-controls.ts';
import { setSelectedEntities, selectedEntities } from './editor/timeline-selection.ts';
import { beginGroupDrag } from './editor/group-transform-drag.ts';
import { mountApplicationMenu } from './ui/application-menu.ts';
import { mountWorkbenchChrome } from './ui/workbench-chrome.ts';
import { mountAppStatus } from './ui/app-status.ts';
import { bindEditorShellInput } from './ui/editor-shell-input.ts';
import { saveProjectFile } from './ui/project-save.ts';
import { mountFileLocations } from './ui/file-locations.ts';
import { mountSettings } from './ui/settings-panel.ts';
import { mountCompositionGuides } from './ui/composition-guides.ts';
import { bindLiveFields } from './ui/live-fields.ts';
import { selectClip } from './ui/clip-controls.ts';
import { captureStructureEdits, syncStructureLinks } from './building/structure-links.ts';
import { syncFloorElevations } from './building/floors.ts';
import { editBoundTransform } from './animation/hand-binding.ts';
import { createToolService } from './automation/service.ts';
import { mountAI } from './ui/ai-panel.ts';
import { mountUpdates } from './ui/update-panel.ts';
import { recordPositionKey } from './editor/position-keys.ts';
import * as T from 'three';
import { extendTimelineView } from './ui/timeline-zoom.ts';
import { assertLockedEntitiesUnchanged } from './editor/invariants.ts';
import { freezeCamera } from './editor/camera-editing.ts';
import { bindNavigation } from './editor/navigation.ts';
import { mountModelControl } from './ui/model-control.ts';
import { bindResizableLayout } from './ui/resizable-layout.ts';
import { createScene, type SceneTemplate } from './scenes.ts';
import { createEditingTools } from './editor/operations.ts';
import { Engine } from './engine.ts';
import type { Action, Entity, Project, Vec3 } from './model.ts';
import { assertProject, clone } from './model.ts';
import { autosave, recoverSession } from './storage.ts';
import { embedConfig, fetchEmbedProject, saveEmbedProject, reportEmbedState } from './embed/host.ts';
import { listDirectorAssets, openDirectorAssets } from './embed/assets.ts';
import { openBlenderConvert } from './ui/blender-convert-panel.ts';
import { createDemoProject, pruneUnlinkedAssets } from './embed/demo.ts';
import { startDirectorAgent } from './embed/agent.ts';
import type { EmbedConfig } from './embed/host.ts';
import './embed/embed.css';
import { SceneWorkspace } from './scenes/scene-workspace.ts';
import { RecoveryAutosave } from './editor/recovery-autosave.ts';
import { readSceneDocument, projectForScene, type SceneDocument } from './scenes/sequence-project.ts';
import type { SceneContext } from './scenes/sequence-session.ts';
import { prepareDocumentModels } from './scenes/document-models.ts';
import { renderSceneSwitcher } from './ui/scene-sequence-panel.ts';
import { cameraMonitor } from './ui/camera-monitor.ts';
import './style.css';
import './ui/responsive-panels.css';
import './ui/asset-browser.css';
import './ui/workspace-shell.css';
import './ui/fixed-zones.css';
import './ui/dialog-shell.css';
import './ui/video-panel.css';
import './ui/workbench.css';
import { entityPosition, shiftPath } from './timeline.ts';
import { createCommands } from './ui/commands.ts';
import type { AppContext } from './app-context.ts';
import { createDialogs } from './ui/dialogs.ts';
import { bindEvents } from './ui/events.ts';
import { createInspector } from './ui/inspector.ts';
import { mountLayout } from './ui/layout.ts';
import { createSidebar } from './ui/sidebar.ts';
import { createTimeline } from './ui/timeline.ts';
import { createVideoPanel } from './ui/video-panel.ts';
import { $, escape, icon } from './ui/common.ts';
let embed = embedConfig();
let project = createScene('light-stage'), selected = project.entities[0].id, inspectorTab = 'base', sidebarTab = 'scene', assetFilter = '全部', query = '';
let time = 0, playing = false, loop = false, mode = embed ? 'stage' : 'split', preview = 'program', revision = 0, dirty = false, busy = false;
let inspectorRenderedFor = '';
let draft: {
    id: string;
} | null = null;
const history = new SceneWorkspace(project, () => ({ time, selected, preview }));
const recoverySave = new RecoveryAutosave(force => autosave(() =>
    history.pending || draft || engine.dragging || engine.exporting || busy && !force ? null : history.document(),
    () => ({ path: history.filePath, dirty })),
    () => { $('#save-status').textContent = dirty ? '自动备份已保存' : '项目已保存'; },
    () => { $('#save-status').textContent = '请手动保存项目'; toast('自动恢复保存失败，请导出项目文件备份', true); });
let inspectorSeekTimer: ReturnType<typeof setTimeout> | undefined;
let aborter: AbortController | null = null;
let embedVersion: string | null = null;
let embedSaving = false;
let embedBlocked = false;
let embeddingSwitch = false;
/**
 * Ticket of the newest embedded switch.
 *
 * Switching beats is not serialized: a slow load of a heavy slice can finish
 * after a later, lighter one and paint the wrong project. Only the newest
 * ticket may apply its document.
 */
let embedSwitchTicket = 0;
let embedSavedRevision = -1;
let embedReadyResolve: (() => void) | null = null;
const embedReady = new Promise<void>(resolve => { embedReadyResolve = resolve; });
let transformError: Error | undefined;
let transformActive = false;
let groupDrag: ReturnType<typeof beginGroupDrag> | undefined;
/** The app element in the native host, or the standalone page. */
function appRootOf(): HTMLElement | null {
    const host = (window as unknown as { __directorMountHost?: HTMLElement }).__directorMountHost;
    const app = host?.querySelector<HTMLElement>('#app') ?? (host === undefined ? document.querySelector<HTMLElement>('#app') : null);
    return app !== null && app.isConnected && (host === undefined || host.isConnected) ? app : null;
}

/** Wait until the native host and its app element are attached to the document. */
async function waitForAppRoot(): Promise<void> {
    if (appRootOf() !== null) return;
    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            observer.disconnect();
            reject(Error('导演台 #app 容器没有挂载到页面'));
        }, 10_000);
        const observer = new MutationObserver(() => {
            if (appRootOf() === null) return;
            window.clearTimeout(timer);
            observer.disconnect();
            resolve();
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    });
}

await waitForAppRoot();
mountLayout(project, (window as unknown as { __directorMountHost?: HTMLElement }).__directorMountHost);
await waitForAppRoot();
const engine = new Engine(project, $('#stage-canvas'), $('#shot-canvas'), {
    selection: selectedEntities,
    select: selectEntity, point: i => { engine.select(selected, i); inspectorTab = 'path'; renderInspector(); }, ground: addGroundPoint, stroke: points => editingTools.addFreehandStroke(points),
    joint: () => { inspectorTab='pose'; renderInspector(); },
    transformStart: () => {
        transformActive = false;
        if (busy || engine.exporting || history.pending || draft) return;
        transformActive = true;
        transformError=undefined; groupDrag=undefined; playing = false; history.begin(project);
        if (engine.selectionIds.length > 1 && engine.selectedPoint < 0 && !engine.selectedJoint) {
            try { groupDrag = beginGroupDrag(project, engine.selectionIds, engine.proxy.position.toArray()); } catch (error) { transformError = error as Error; }
        } else { const e = current(); if (e?.camera && e.camera.mode !== 'free') freezeCamera(engine, e); }
    },
    transform: (p, r, s) => {
        if (busy || engine.exporting || !transformActive || !history.pending) return;
        const e = current();
        if (!e || transformError)
            return;
        if(engine.selectedJoint){const angles=engine.jointRotation(r);if(angles)setJointRotation(e,engine.selectedJoint,angles,time,project.fps);engine.sample(time);return;}
        if (groupDrag) {
            try { groupDrag.apply(engine.gizmo.getMode(), p, r); engine.sample(time); engine.refreshHelpers(); }
            catch (error) { transformError = error as Error; }
            return;
        }
        const beforeTransform = captureStructureEdits(project);
        if (e.handBinding && engine.gizmo.getMode() !== 'scale') {
            editBoundTransform(e, engine.handFrame(e.handBinding), engine.gizmo.getMode() === 'translate' ? p : undefined, engine.gizmo.getMode() === 'rotate' ? r : undefined);
        }
        else if (!e.structureLink && engine.positionKeying && engine.gizmo.getMode() === 'translate') {
            try { recordPositionKey(e,time,p,project.fps); extendDuration(); } catch(error) {transformError=error as Error;engine.syncProxy();return;}
            engine.proxy.position.fromArray(p);
        }
        else if (engine.selectedPoint >= 0 && e.path)
            e.path.points[engine.selectedPoint].position = p;
        else if (engine.gizmo.getMode() === 'translate') {
            const snapped = engine.snapObjectPosition(e.id, p, engine.gizmo.axis ?? 'XYZ');
            const physicalRoot = project.physics?.enabled && e.physics?.enabled ? engine.models.get(e.id) : undefined;
            const origin = physicalRoot ? physicalRoot.getWorldPosition(new T.Vector3()) : entityPosition(e, time);
            shiftPath(e, new T.Vector3(...snapped).sub(origin));
            engine.proxy.position.fromArray(snapped);
        }
        else if (engine.gizmo.getMode() === 'rotate')
            e.rotation = r;
        else {
            e.scale = s.map(v => Math.max(.05, v)) as Vec3;
        }
        try { syncStructureLinks(project, beforeTransform); } catch (error) { transformError = error as Error; return; }
        engine.sample(time);
        engine.refreshHelpers();
    }, transformEnd: (cancel=false) => {
        if (!transformActive) { engine.syncProxy(); return; }
        transformActive = false;
        try {
            if(cancel || transformError)throw transformError ?? new Error('已取消拖动');
            assertLockedEntitiesUnchanged(history.pending!,project);assertProject(project);
            history.commit(project);changed(false);
        }catch(error){
            project=history.rollback()??project;selected=history.restoredSelection??selected;
            engine.selected=selected;engine.rebuild(project);renderPanels();
            if(!cancel)toast((error as Error).message,true);
        }
        transformError=undefined; groupDrag=undefined;
    },
});
function current() { return project.entities.find(e => e.id === selected); }
function toast(message: string, error = false) { const host = document.getElementById('toasts'); if (host === null) return; const el = document.createElement('div'); el.className = 'toast' + (error ? ' error' : ''); el.textContent = message; host.append(el); while (host.children.length > 3) host.firstElementChild!.remove(); setTimeout(() => el.remove(), 5000); }
function changed(rebuild = true) { revision++; dirty = history.dirty; time = Math.max(0, time); if (!current()) selected = project.entities.find(e => e.kind === 'actor')?.id ?? project.entities[0].id; engine.selected = selected; $('#save-status').textContent = dirty ? '正在自动备份…' : '项目已保存'; if (rebuild)
    engine.rebuild(project);
else {
    engine.project = project;
    engine.sample(time);
    engine.refreshHelpers();
} engine.select(selected, engine.selectedPoint); renderPanels(); engine.externalModels.retain([project, ...history.undoStack, ...history.redoStack]); recoverySave.request(); }
function change(fn: () => void, rebuild = true): boolean { if (busy)
    return false; if (draft || history.pending) { toast('请先完成或取消当前绘制／拖动操作'); return false; } playing = false; const original = project; history.begin(project); try {
    fn();
    if (project === original) { syncFloorElevations(project, history.pending!); syncStructureLinks(project, history.pending!); }
    if (project === original) assertLockedEntitiesUnchanged(history.pending!, project);
    assertProject(project);
    engine.externalModels.assertReady(project);
    history.commit(project);
    changed(rebuild);
    return true;
}
catch (error) {
    project = history.rollback() ?? project;
    selected = history.restoredSelection || selected;
    engine.selected = selected;
    engine.rebuild(project);
    renderPanels();
    selectClip(null);
    toast((error as Error).message, true);
    return false;
} }
function extendDuration() { for (const e of project.entities) {
    project.duration = Math.max(project.duration, ...e.clips.map(c => c.end), ...(e.path?.sections?.map(s => s.end) ?? e.path?.points.map(p => p.time) ?? []), ...e.poseKeys.map(k => k.time), ...(e.camera?.targetPath?.points.map(p => p.time) ?? []));
} }
function selectEntity(id: string, preserveTimelineSelection = false) { if(!preserveTimelineSelection)setSelectedEntities([id]); if (draft)
    finishPath(); selected = id; const e = current(); if (!e)
    return; if (e.light) inspectorTab = 'light';
else if (e.kind === 'camera')
    inspectorTab = 'camera';
else if (!['base', 'path', 'actions', 'pose', 'structure'].includes(inspectorTab) || e.kind === 'prop' && ['actions', 'pose'].includes(inspectorTab))
    inspectorTab = 'base'; engine.select(id); renderPanels(); }
function updateWindowTitle() { document.title = `${project.name} · ${t('导演台')}${import.meta.env.DEV ? ' · ' + t('开发测试版') : ''}`; }
function renderPanels() {
    renderDepthControls(project);
    updateWindowTitle();
    renderSceneSwitcher(uiContext);
    $('#aspect').value = project.aspect;
    document.querySelectorAll<HTMLElement>('[data-creation-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.creationMode === (project.creationMode ?? 'full'))));
    $<HTMLInputElement>('#reference-labels').checked = project.referenceLabels ?? false;
    $('#fps').value = String(project.fps);
    $('#duration').value = String(project.duration);
    $('#duration-label').textContent = `${project.duration.toFixed(1)} s`;
    $('#room-badge').textContent = project.room.enabled ? `${project.room.width} × ${project.room.depth} m / 层高 ${project.room.height} m` : '';
    $('#scene-status').textContent = `${t('对象')} ${project.entities.length}`;
    renderSidebar();
    renderInspector();
    renderTimeline();
    renderCameras();
    updateTimeUI();
}
function renderCameras() {
    const cameras = project.entities.filter(e => e.kind === 'camera');
    if (preview !== 'program' && !cameras.some(c => c.id === preview))
        preview = 'program';
    engine.previewId = preview;
    $('#camera-buttons').innerHTML = cameraMonitor(cameras, preview);
    document.querySelector<HTMLButtonElement>('[data-act="insert-cut"]')!.disabled = preview === 'program';
}
function timeCode(t: number) { const frames = Math.round(t * project.fps), f = frames % project.fps, s = Math.floor(frames / project.fps); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, f].map(x => String(x).padStart(2, '0')).join(':'); }
function updateTimeUI() {
    if (!document.getElementById('timecode')) return;
    refreshTimelineActions(uiContext);
    const text = timeCode(time);
    for (const id of ['timecode','shot-time']) { const node = $('#'+id);if(node.textContent!==text)node.textContent=text; }
    updateTimelinePlayhead(time);
    const play = $<HTMLButtonElement>('[data-act="play"]');
    const label = t(playing ? '暂停' : '播放');
    // Preserve the pointer target between press and release, including a slow click.
    if (play.getAttribute('aria-label') !== label) {
        play.innerHTML = icon(playing ? 'pause' : 'play');
        play.setAttribute('aria-label', label);
    }
}
const labelNodes = new Map<string, HTMLButtonElement>();
const frameFields = new Map(['object-snap-status','shot-name','shot-lens','shot-warning'].map(id => [id,$('#'+id)]));
function frameText(id: string, value: string) { const node=frameFields.get(id)!; if(node.textContent!==value)node.textContent=value; }
engine.onFrame = () => {
    frameText('object-snap-status', engine.objectSnapEnabled && engine.objectSnapTarget ? `已吸附：${engine.objectSnapTarget}` : '');
    const camera = engine.cameraEntity();
    frameText('shot-name', camera.name);
    frameText('shot-lens', `${Number(engine.getShotCamera().getFocalLength().toFixed(1))} mm`);
    const p = engine.getShotCamera().position, r = project.room;
    const outside = r.enabled && (Math.abs(p.x) > r.width / 2 || Math.abs(p.z) > r.depth / 2 || p.y > r.height || p.y < 0);
    const hiddenObjects = camera.camera!.hiddenEntityIds?.length ?? 0;
    frameText('shot-warning', hiddenObjects ? `本机位隐藏 ${hiddenObjects} 个对象${camera.camera!.hideWalls.length ? `、${camera.camera!.hideWalls.length} 面房间墙体` : ''}` : outside && !camera.camera!.hideWalls.length ? '机位在房间外 · 墙体保留' : camera.camera!.hideWalls.length ? `已移除 ${camera.camera!.hideWalls.length} 面拍摄墙体` : '');
    if (mode === 'shot') return;
    const labels = engine.getProjectedLabels(), ids = new Set(labels.map(l => l.id));
    for (const [id, node] of labelNodes)
        if (!ids.has(id)) {
            node.remove();
            labelNodes.delete(id);
        }
    for (const l of labels) {
        let node = labelNodes.get(l.id);
        if (!node) {
            node = document.createElement('button');
            node.dataset.select = l.id;
            $('#object-labels').append(node);
            labelNodes.set(l.id, node);
        }
        const className='object-label' + (l.id === selected ? ' active' : '');
        if(node.className!==className)node.className=className;
        if(node.style.left!==l.x+'px')node.style.left=l.x+'px';
        if(node.style.top!==l.y+'px')node.style.top=l.y+'px';
        if(node.hidden===l.visible)node.hidden=!l.visible;
        if (node.dataset.name !== l.name || node.dataset.color !== l.color) {
            node.innerHTML = `<i style="background:${l.color}"></i>${escape(l.name)}`;
            node.dataset.name = l.name;
            node.dataset.color = l.color;
        }
    }
};
let interactiveSeekUntil = 0;
function seek(t: number, deferSample = false) { if (busy)
    return; const next = Math.max(0, Number.isFinite(t) ? t : 0), changedTime = next !== time;time = next; if(changedTime)extendTimelineView(uiContext, time); if(!deferSample)engine.sample(time); updateTimeUI();
    if (deferSample) interactiveSeekUntil = performance.now() + 120;
    clearTimeout(inspectorSeekTimer);
    inspectorSeekTimer = setTimeout(() => { if (!draft && !busy && !engine.dragging && !document.documentElement.dataset.timelineDrag && !document.activeElement?.closest('#inspector-content input,#inspector-content select,#timeline-curves')) renderInspector(); }, 80);
}
function setView(value: string) { if (!['stage', 'split', 'shot'].includes(value)) return; mode = value; $('#viewports').className = 'viewports ' + value; document.querySelectorAll('.view-modes button[data-view]').forEach(el => el.classList.toggle('active', (el as HTMLElement).dataset.view === value)); engine.requestResize(); }
async function saveProject(saveAs = false) { return saveProjectFile(uiContext, saveAs); }
function applyDocument(document: SceneDocument, context: SceneContext, label: string, resetViews = false) {
    if (draft || history.pending || engine.exporting) throw Error('请先完成当前编辑或导出');
    for (const scene of document.scenes) engine.externalModels.assertReady(projectForScene(document, scene.id));
    project = history.replace(document, context, label, resetViews);
    restoreSceneView();
}
function switchScene(id: string, context: SceneContext) {
    if (draft || history.pending || engine.exporting) throw Error('请先完成当前编辑或导出');
    engine.externalModels.assertReady(history.projectFor(id));
    project = history.switchScene(id, context);
    restoreSceneView();
}
function restoreSceneView() {
    const view = history.restoredView!; time = view.time; selected = view.selected; preview = view.preview;
    playing = false; selectClip(null); engine.selectedPoint = -1; inspectorTab = 'base';
    changed(); extendTimelineView(uiContext, time); $('#timeline-center').click();
}
function createNew(template: SceneTemplate = 'bedroom') {
    if (draft) cancelPath();
    closeModal();
    try {
        applyDocument(readSceneDocument(createScene(template)), history.context, '新建工程', true);
        history.setFile(); dirty = true;
        sidebarTab = 'scene'; query = ''; engine.viewHome(); setView(embed ? 'stage' : 'split'); renderPanels();
        toast('已新建' + project.name + '；可撤销返回上个项目');
    } catch (error) { toast((error as Error).message, true); }
}
let previousFrame = performance.now(), lastUI = 0;
let embedSuspended = false, embedClosed = false, embedFrameHandle = 0, embedAutosaveTimer = 0;
/** Schedule the next editor frame unless the embed is suspended or closed. */
function scheduleFrame() { if (!embedSuspended && !embedClosed) embedFrameHandle = requestAnimationFrame(frame); }
function frame(now: number) {
    if (embedSuspended || embedClosed) return;
    const host = appRootOf()
    if (embed && (host === null || !host.isConnected || host.clientWidth === 0 || host.clientHeight === 0)) { scheduleFrame(); return }
    const delta = Math.min((now - previousFrame) / 1000, .1); previousFrame = now;
    const gesture = document.documentElement.dataset.timelineDrag;
    engine.updateInteractionPreview(!busy && !engine.exporting && (playing || engine.viewInteracting || engine.dragging || gesture === 'seek' || gesture === 'resize' || gesture === 'move' || now < interactiveSeekUntil), playing);
    if (!busy && !engine.exporting) {
    if (playing) {
        time += delta;
        if (time >= project.duration) {
            if (loop)
                time %= project.duration;
            else {
                time = project.duration;
                playing = false;
            }
        }
    }
    engine.flushTransform();
    navigation.update(delta);
    extensionHost(uiContext).poll();
    if (playing || time !== engine.time || engine.needsSample || (history.pending && !engine.dragging && !document.documentElement.dataset.timelineDrag) || draft) engine.sample(time);
    engine.render(false);
    if (now - lastUI > 50) {
        updateTimeUI();
        lastUI = now;
    }
} scheduleFrame(); }
const uiContext: AppContext = {
    get project() { return project; }, set project(value) { project = value; },
    get selected() { return selected; }, set selected(value) { selected = value; },
    get inspectorTab() { return inspectorTab; }, set inspectorTab(value) { inspectorTab = value; },
    get sidebarTab() { return sidebarTab; }, set sidebarTab(value) { sidebarTab = value; },
    get assetFilter() { return assetFilter; }, set assetFilter(value) { assetFilter = value; },
    get query() { return query; }, set query(value) { query = value; },
    get time() { return time; }, set time(value) { time = value; },
    get playing() { return playing; }, set playing(value) { playing = value; },
    get loop() { return loop; }, set loop(value) { loop = value; },
    get mode() { return mode; }, set mode(value) { mode = value; },
    get preview() { return preview; }, set preview(value) { preview = value; },
    get dirty() { return dirty; }, set dirty(value) { dirty = value; if (!value) history.markSaved(); recoverySave.request(); },
    flushRecovery: () => recoverySave.flush(),
    get revision() { return revision; },
    get busy() { return busy; }, set busy(value) { busy = value; engine.gizmo.enabled = !value; refreshTimelineActions(uiContext); },
    get draft() { return draft; }, set draft(value) { draft = value; },
    get aborter() { return aborter; }, set aborter(value) { aborter = value; },
    get engine() { return engine; }, history, scenes: history, applyDocument, switchScene, current, toast, change, changed, extendDuration, selectEntity, renderPanels, renderSidebar, renderInspector, renderTimeline, renderCameras, updateTimeUI, seek, saveProject, showModal, closeModal, projectDialog, sceneDialog, createNew, makeCamera, startPath, finishPath, cancelPath, replaceAction, deleteDialog, deleteEntity, seatDialog, seatApply, snapshot, exportDialog, startExport, helpDialog, updateExportSummary, setView, addAsset, addGroundPoint, retimePath, applyField, applyMotion, applyFraming, act
};
const editingTools = createEditingTools(uiContext);
bindEvents(uiContext);
const navigation = bindNavigation(uiContext);
mountModelControl(uiContext);
bindResizableLayout();
const sidebarUI = createSidebar(uiContext);
const inspectorUI = createInspector(uiContext);
const timelineUI = createTimeline(uiContext);
const dialogsUI = createDialogs(uiContext);
const videopanelUI = createVideoPanel(uiContext);
const commandsUI = createCommands(uiContext, inspectorUI);
const toolService = createToolService(uiContext);
if (embed) startDirectorAgent(uiContext, toolService, () => embed);
mountAI(uiContext);
mountFileLocations(uiContext);
mountSettings(uiContext);
mountCompositionGuides(engine.shotRenderer.domElement);
bindLiveFields(uiContext, editingTools.mutateField);
bindNumericDials();
mountUpdates(async run => {
    if (busy || history.pending || draft || document.querySelector('#ai-panel')?.getAttribute('data-running') === 'true') throw Error('请先完成当前编辑、导出或 AI 任务');
    uiContext.busy = true; playing = false;
    try { await recoverySave.flush(); await run(); } finally { uiContext.busy = false; }
});
mountApplicationMenu();
mountWorkbenchChrome();
mountAppStatus();
bindEditorShellInput(toast);
renderPanels();
onLanguageChange(updateWindowTitle); updateWindowTitle();
engine.select(selected);
scheduleFrame();
if (embed) {
    (window as unknown as Record<string, unknown>).__directorEmbed = {
        ready: embedReady,
        load: switchEmbedded,
        suspend: suspendEmbedded,
        resume: resumeEmbedded,
        export: exportEmbedded,
        openAssets: () => { if (embed) void openDirectorAssets(uiContext, embed.sessionId, embed.beatId); },
        openBlenderConvert: () => { void openBlenderConvert(uiContext); },
    };
    void startEmbedded();
}
if (!embed) void recoverSession().then(async restored => { const p = restored?.document; if (p && restored && revision === 0) {
    await prepareDocumentModels(engine.externalModels, p);
    if (revision !== 0 || busy || history.pending || draft) {
        // An overlapping import owns its prepared sources until its own commit/cleanup.
        if (!busy && !history.pending && !draft) engine.externalModels.retain([project, ...history.undoStack, ...history.redoStack]);
        return;
    }
    selectClip(null);project = history.reset(p);
    selected = history.restoredSelection!; time = 0; preview = 'program';
    engine.selected = selected; engine.rebuild(project);
    renderPanels();
    history.setFile(restored.file.path, !restored.file.dirty); dirty = history.dirty;
    $('#save-status').textContent = dirty ? '自动备份已保存' : '项目已保存'; toast('已恢复上次工作');
} }).catch(() => toast('未能读取自动恢复或模型资源，可以打开手动保存的项目文件'))
    .finally(async () => { await connectDesktopSkill().catch(error=>toast(error.message,true)); await extensionHost(uiContext).start().catch(error=>toast(error.message,true)); window.directorDesktop?.onTool((name, args) => toolService.call(name, args)); });
window.addEventListener('beforeunload', event => { if (embed) { void saveEmbedded(true); return; }
    if (window.directorDesktop?.closingState || dirty || busy || history.pending || draft) {
    window.directorDesktop?.closingState?.({ busy: !!(busy || history.pending || draft), dirty });
    event.preventDefault();
    event.returnValue = '';
} });
if (import.meta.env.DEV) {
    updateWindowTitle();
    Object.assign(window, { __director: { callTool: (name: string, args: Record<string, unknown> = {}) => toolService.call(name, args), getProject: () => clone(project), getDocument: () => history.document(), getEngine: () => engine, setTime: (t: number) => { playing = false; seek(t); }, setPreview: (id: string) => { preview = id; renderCameras(); }, replaceProject: (p: Project | SceneDocument) => { selectClip(null);project = history.reset(p); revision++; selected = project.entities[0].id; time = 0; engine.rebuild(project); renderPanels(); }, signature: () => engine.projectionSignature(), exportForTest: async (opts: Parameters<typeof import('./export.ts')['exportVideo']>[1]) => { const { exportVideo } = await import('./export.ts'); const blob = await exportVideo(engine, opts, new AbortController().signal, () => { }); return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : []; } } });
}
/** Put the editor camera close enough to read the demo on entry. */
function frameStageView(): void {
    if (!embed) return
    const actors = project.entities.filter(item => item.kind === 'actor')
    const x = actors.length === 0 ? 0 : actors.reduce((sum, item) => sum + item.position[0], 0) / actors.length
    const y = 1.0
    engine.orbit.target.set(x, y, 0)
    engine.editorCamera.position.set(x, y + 0.8, 6.0)
    engine.orbit.update()
}

/** Run one export through the editor's own tool service, for a headless host worker. */
async function exportEmbedded(args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const started = await toolService.call('director_export', { kind: 'video', ...args });
    if (started.ok !== true) throw Error(started.error);
    let current = started.data as Record<string, unknown>;
    const report = (value: Record<string, unknown>): void => {
        (window as unknown as Record<string, unknown>).__directorExportState = value;
    };
    report(current);
    while (current.status === 'running' || current.status === 'stopping') {
        await new Promise(resolve => setTimeout(resolve, 300));
        const next = await toolService.call('director_job', { id: current.jobId ?? current.id });
        if (next.ok !== true) throw Error(next.error);
        current = next.data as Record<string, unknown>;
        report(current);
    }
    return current;
}

async function startEmbedded() {
    if (!embed) return;
    reportEmbedState('loading');
    try {
        const loaded = await fetchEmbedProject(embed);
        let document = loaded?.document ? readSceneDocument(loaded.document) : readSceneDocument(createScene('blank'));
        const assets = await listDirectorAssets(embed.sessionId, embed.beatId);
        const pruned = pruneUnlinkedAssets(projectForScene(document), assets);
        if (pruned.changed) document = readSceneDocument(pruned.project);
        const demo = await createDemoProject(embed.sessionId, embed.beatId, projectForScene(document), assets);
        if (demo !== null) document = demo;
        await prepareDocumentModels(engine.externalModels, document);
        applyDocument(document, history.context, demo !== null ? '载入演示布景' : loaded?.document ? '载入工程' : '新建工程', true);
        embedVersion = loaded?.version ?? null;
        uiContext.dirty = demo !== null || pruned.changed;
        embedSavedRevision = demo !== null || pruned.changed ? -1 : revision;
        $('#save-status').textContent = '已保存';
        setView('stage');
        frameStageView();
        renderPanels();
        reportEmbedState('ready');
        window.clearInterval(embedAutosaveTimer);
        embedAutosaveTimer = window.setInterval(() => { void saveEmbedded(false); }, 2500);
    } catch (error) {
        console.error('director embedded start failed', error)
        reportEmbedState('error', (error as Error).message);
        toast((error as Error).message, true);
    } finally {
        embedReadyResolve?.();
        embedReadyResolve = null;
    }
}

async function switchEmbedded(next: EmbedConfig) {
    // Bump first: even a mount that turns out to be a no-op cancels whatever
    // switch is still in flight, so a slow earlier beat can never paint last.
    const ticket = ++embedSwitchTicket;
    if (embed !== null && embed.sessionId === next.sessionId && embed.beatId === next.beatId) return;
    if (embed !== null) {
        await saveEmbedded(true);
        if (embedBlocked) throw Error('工程已在别处更新，请刷新导演台');
    }
    // A newer switch took over while this one was saving.
    if (ticket !== embedSwitchTicket) return;
    embeddingSwitch = true;
    reportEmbedState('loading');
    try {
        const loaded = await fetchEmbedProject(next);
        if (ticket !== embedSwitchTicket) return;
        let document = loaded?.document ? readSceneDocument(loaded.document) : readSceneDocument(createScene('blank'));
        const assets = await listDirectorAssets(next.sessionId, next.beatId);
        if (ticket !== embedSwitchTicket) return;
        const pruned = pruneUnlinkedAssets(projectForScene(document), assets);
        if (pruned.changed) document = readSceneDocument(pruned.project);
        const demo = await createDemoProject(next.sessionId, next.beatId, projectForScene(document), assets);
        if (demo !== null) document = demo;
        await prepareDocumentModels(engine.externalModels, document);
        // The heavy step: a superseded switch must not overwrite a newer scene.
        if (ticket !== embedSwitchTicket) return;
        applyDocument(document, history.context, demo !== null ? '载入演示布景' : loaded?.document ? '载入工程' : '新建工程', true);
        embed = next;
        embedVersion = loaded?.version ?? null;
        uiContext.dirty = demo !== null || pruned.changed;
        embedSavedRevision = demo !== null || pruned.changed ? -1 : revision;
        $('#save-status').textContent = '已保存';
        setView('stage');
        frameStageView();
        renderPanels();
        reportEmbedState('ready');
    } catch (error) {
        console.error('director embedded switch failed', error)
        reportEmbedState('error', (error as Error).message);
        throw error;
    } finally {
        if (ticket === embedSwitchTicket) embeddingSwitch = false;
    }
}

async function saveEmbedded(force = false) {
    if (!embed || embedSaving || embedBlocked || embeddingSwitch) return;
    if (!dirty && revision === embedSavedRevision) return;
    if (!force && (!dirty || busy || history.pending || draft || engine.exporting)) return;
    if (!force && revision === embedSavedRevision) { uiContext.dirty = false; return; }
    embedSaving = true;
    reportEmbedState('saving');
    const revisionAtSave = revision;
    try {
        const result = await saveEmbedProject(embed, history.document(), embedVersion);
        if (!result.ok) {
            if (result.conflict) {
                embedBlocked = true;
                reportEmbedState('conflict');
                toast('工程已在别处更新，请刷新导演台', true);
            } else {
                reportEmbedState('error', result.message);
                toast(result.message ?? '保存失败', true);
            }
            return;
        }
        embedVersion = result.version ?? embedVersion;
        if (revision === revisionAtSave) {
            uiContext.dirty = false;
            embedSavedRevision = revisionAtSave;
            const status = document.getElementById('save-status'); if (status !== null) status.textContent = '已保存';
        }
        reportEmbedState('saved');
    } catch (error) {
        reportEmbedState('error', (error as Error).message);
    } finally {
        embedSaving = false;
    }
}

document.addEventListener('visibilitychange', () => {
    if (embed && document.visibilityState === 'hidden') void saveEmbedded(true);
});
window.addEventListener('pagehide', event => {
    if (!embed) return;
    void saveEmbedded(true);
    embedSuspended = true;
    cancelAnimationFrame(embedFrameHandle);
    window.clearInterval(embedAutosaveTimer);
    if (!event.persisted) {
        embedClosed = true;
        engine.dispose();
    }
});
window.addEventListener('pageshow', event => {
    if (event.persisted) resumeEmbedded();
});

/** Stop rendering and autosave while the host keeps the editor mounted elsewhere. */
async function suspendEmbedded(): Promise<void> {
    if (!embed || embedSuspended) return;
    embedSuspended = true;
    cancelAnimationFrame(embedFrameHandle);
    window.clearInterval(embedAutosaveTimer);
    embedAutosaveTimer = 0;
    await saveEmbedded(true);
}

/** Resume the same mounted editor after the host reattaches its root. */
function resumeEmbedded(): void {
    if (!embed || embedClosed) return;
    embedSuspended = false;
    previousFrame = performance.now();
    scheduleFrame();
    if (!embedAutosaveTimer) embedAutosaveTimer = window.setInterval(() => { void saveEmbedded(false); }, 2500);
}

function renderSidebar() { sidebarUI.renderSidebar(); }
function renderInspector() { clearTimeout(inspectorSeekTimer); const key = selected + ':' + inspectorTab; const scroll = key === inspectorRenderedFor ? $('#inspector-content').scrollTop : 0; inspectorUI.renderInspector(); inspectorRenderedFor = key; $('#inspector-content').scrollTop = scroll; }
function renderTimeline() { timelineUI.renderTimeline(); }
function showModal(title: string, body: string, footer = '', child = false) { return dialogsUI.showModal(title, body, footer, child); }
function closeModal() { dialogsUI.closeModal(); }
function sceneDialog() { dialogsUI.sceneDialog(); }
function projectDialog() { dialogsUI.projectDialog(); }
function deleteDialog(e: Entity) { dialogsUI.deleteDialog(e); }
function seatDialog() { dialogsUI.seatDialog(); }
function helpDialog() { dialogsUI.helpDialog(); }
async function snapshot() { await videopanelUI.snapshot(); }
function exportDialog() { videopanelUI.exportDialog(); }
function updateExportSummary() { videopanelUI.updateExportSummary(); }
async function startExport() { await videopanelUI.startExport(); }
async function act(action: string, el: HTMLElement) { await commandsUI.act(action, el); }
function addAsset(id: string, position?: Vec3) { editingTools.addAsset(id, position); }
function makeCamera(fromView = false) { editingTools.makeCamera(fromView); }
function startPath() { editingTools.startPath(); }
function addGroundPoint(position: Vec3) { editingTools.addGroundPoint(position); }
function finishPath() { editingTools.finishPath(); }
function cancelPath() { editingTools.cancelPath(); }
function replaceAction(e: Entity, action: Action, start: number, end: number) { editingTools.replaceAction(e, action, start, end); }
function retimePath(e: Entity, start: number, end: number) { editingTools.retimePath(e, start, end); }
function applyField(key: string, value: string) { editingTools.applyField(key, value); }
function deleteEntity(id: string, replacement?: string) { editingTools.deleteEntity(id, replacement); }
function seatApply() { editingTools.seatApply(); }
function applyMotion(name: string) { editingTools.applyMotion(name); }
function applyFraming(name: string) { editingTools.applyFraming(name); }
import { setJointRotation } from './editor/joint-editing.ts';
