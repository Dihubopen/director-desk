/**
 * The MaoJu asset bridge for the native director mount.
 *
 * The shell lists the project's assets; the editor fetches the GLB and turns it
 * into a normal model resource. Character/scene assets become entities; an
 * action asset ("演技胶囊") becomes a reusable user motion applied to the
 * selected actor.
 */
import type { AppContext } from '../app-context.ts'
import { entity, type Vec3 } from '../model.ts'
import { workingElevation } from '../building/floors.ts'
import { escape } from '../ui/common.ts'
import { packModelFilesAsync } from '../resources/model-import-worker.ts'
import { modelResourceId, type ModelResource } from '../resources/project-resources.ts'
import { loadModelPackage } from '../resources/model-loader.ts'
import { motionFromSource } from '../animation/import-user-motion.ts'
import { saveUserMotion } from '../animation/user-motion-store.ts'
import { addLibraryMotion } from '../ui/motion-insertion.ts'
import '../ui/embed-assets.css'

/** One asset as returned by the director host route. */
export interface DirectorAsset {
    id: string
    kind: 'character' | 'scene' | 'action' | 'audio'
    name: string
    summary: string
    linked: boolean
    model: { path: string; name: string; mime: string; size: number; url: string } | null
}

/** List the project's assets for the active beat. */
export async function listDirectorAssets(sessionId: string, beatId: string): Promise<DirectorAsset[]> {
    const query = new URLSearchParams({ sessionId, beatId })
    const response = await fetch(`/maoju/director/assets?${query.toString()}`, { cache: 'no-store' })
    const data = await response.json().catch(() => null) as { ok?: boolean; assets?: unknown; message?: string } | null
    if (!response.ok || data?.ok !== true || !Array.isArray(data.assets)) {
        throw Error(data?.message || '读取本切片资产失败')
    }
    return data.assets as DirectorAsset[]
}

/** Fetch one asset's GLB bytes. */
async function fetchAsset(asset: DirectorAsset): Promise<File> {
    if (asset.model === null) throw Error(`${asset.name} 没有 GLB 模型`)
    const response = await fetch(asset.model.url, { cache: 'force-cache' })
    if (!response.ok) throw Error(`${asset.name} 读取失败（${String(response.status)}）`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    return new File([bytes], asset.model.name || `${asset.name}.glb`, { type: asset.model.mime || 'model/gltf-binary' })
}

/** Pack one fetched file and register it as a project model resource. */
async function packAsset(asset: DirectorAsset, file: File): Promise<{ resource: ModelResource; appearance: 'original' | 'white' }> {
    const data = await packModelFilesAsync(file.name, [{ path: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }])
    const id = await modelResourceId(data)
    return {
        resource: { id, name: asset.name.slice(0, 200), package: data, copyright: '', license: '', source: 'MaoJu 资产库' },
        appearance: asset.kind === 'character' ? 'white' : 'original',
    }
}

/** Load one asset resource for the demo bootstrap without adding an entity. */
export async function loadAssetResource(asset: DirectorAsset): Promise<{ resource: ModelResource; appearance: 'original' | 'white' }> {
    const file = await fetchAsset(asset)
    return packAsset(asset, file)
}

/** Import a character or scene asset as a new entity. */
async function importModel(ctx: AppContext, asset: DirectorAsset, at?: [number, number, number]): Promise<{ entityId: string; revision: number; kind: 'actor' | 'prop' }> {
    if (ctx.busy || ctx.draft || ctx.history.pending) throw Error('请等待当前操作完成')
    ctx.busy = true
    try {
        const file = await fetchAsset(asset)
        const { resource, appearance } = await packAsset(asset, file)
        const next = {
            ...ctx.project,
            version: 2 as const,
            resources: [...(ctx.project.resources ?? []).filter(item => item.id !== resource.id), resource],
        }
        await ctx.engine.externalModels.prepare(next)
        const info = ctx.engine.externalModels.inspection(resource)
        if (!info.meshes) throw Error(`${asset.name} 没有可放置网格`)
        const actors = ctx.project.entities.filter(item => item.kind === 'actor').length
        const position: Vec3 = at ?? (asset.kind === 'scene' ? [0, workingElevation(ctx.project), 0] : [actors * 1.4, workingElevation(ctx.project), 1])
        const target = entity(asset.kind === 'character' ? 'actor' : 'prop', 'external-model', asset.name.slice(0, 80), position)
        target.external = { resourceId: resource.id, appearance, unitScale: 1, orientation: [0, 0, 0] }
        if (target.kind === 'actor') target.height = Math.max(0.2, info.bounds.max[1] - info.bounds.min[1])
        ctx.busy = false
        if (!ctx.change(() => {
            ctx.project.version = 2
            ctx.project.resources ??= []
            if (!ctx.project.resources.some(item => item.id === resource.id)) ctx.project.resources.push(resource)
            ctx.project.entities.push(target)
            ctx.selected = target.id
            ctx.inspectorTab = 'base'
            ctx.sidebarTab = 'scene'
        })) throw Error('导入没有提交')
        ctx.engine.focus(target.id)
        ctx.toast(`${asset.name} 已加入场景`)
        return { entityId: target.id, revision: ctx.revision, kind: target.kind === 'actor' ? 'actor' : 'prop' }
    } finally {
        ctx.busy = false
    }
}

/** Import an action asset and apply it to the selected actor. */
async function importAction(ctx: AppContext, asset: DirectorAsset): Promise<{ entityId: string; motionId: string }> {
    const actor = ctx.current()
    if (actor === undefined || actor.kind !== 'actor') throw Error('请先选中一个人物')
    if (ctx.busy || ctx.draft || ctx.history.pending) throw Error('请等待当前操作完成')
    ctx.busy = true
    try {
        const file = await fetchAsset(asset)
        const { resource } = await packAsset(asset, file)
        const loaded = await loadModelPackage(resource.package)
        try {
            if (!loaded.inspection.bones.length || !loaded.inspection.animations.some(item => item.duration > 0 && item.tracks > 0)) {
                throw Error('演技胶囊没有可用的骨骼动作')
            }
            const motion = motionFromSource(resource, loaded.inspection, loaded.inspection.animations[0]!.index)
            await saveUserMotion(motion, resource)
            ctx.busy = false
            await addLibraryMotion(ctx, motion.id, actor.id, ctx.time)
            ctx.toast(`${asset.name} 已应用到「${actor.name}」`)
            return { entityId: actor.id, motionId: motion.id }
        } finally {
            loaded.dispose()
        }
    } finally {
        ctx.busy = false
    }
}

/** Import one asset by id, used by the Agent bridge. */
export async function importAssetFromLibrary(
    ctx: AppContext,
    sessionId: string,
    beatId: string,
    assetId: string,
    position?: [number, number, number],
): Promise<{ entityId: string; revision: number; kind: 'actor' | 'prop' } | { entityId: string; motionId: string }> {
    const assets = await listDirectorAssets(sessionId, beatId)
    const asset = assets.find(item => item.id === assetId)
    if (asset === undefined) throw Error(`资产 ${assetId} 不在本切片资产库`)
    return asset.kind === 'action' ? importAction(ctx, asset) : importModel(ctx, asset, position)
}

/** Whether this asset's model is already used by an entity in the scene. */
function assetInScene(ctx: AppContext, asset: DirectorAsset): boolean {
    if (asset.kind === 'action') return false
    const resource = (ctx.project.resources ?? []).find(item => item.name === asset.name)
    if (resource === undefined) return false
    return ctx.project.entities.some(item => item.external?.resourceId === resource.id)
}

/** Open the native asset panel; the host lists the project's current assets. */
export async function openDirectorAssets(ctx: AppContext, sessionId: string, beatId: string): Promise<void> {
    if (ctx.busy) return
    const assets = await listDirectorAssets(sessionId, beatId).catch(error => { ctx.toast((error as Error).message, true); return [] })
    if (assets.length === 0) return
    const card = (asset: DirectorAsset) => {
        const model = asset.model !== null
        const action = asset.kind === 'action'
        const imported = assetInScene(ctx, asset)
        const label = action ? '应用到选中人物' : !model ? '缺少 GLB' : imported ? '已在场景 · 再导入' : asset.kind === 'character' ? '导入角色' : '导入场景'
        const tone = action || imported || !model ? 'subtle' : 'primary'
        return `<article class="embed-asset-card" data-kind="${asset.kind}"><div><strong>${escape(asset.name)}</strong><small>${escape(asset.kind)}${asset.linked ? ' · 本切片' : ''}</small></div><p>${escape(asset.summary || (model ? asset.model!.name : '没有 GLB 模型'))}</p><button type="button" class="${tone}" data-embed-asset="${escape(asset.id)}" data-embed-kind="${asset.kind}" ${model ? '' : 'disabled'}>${label}</button></article>`
    }
    const body = `<div class="embed-asset-panel"><p class="panel-help">来自猫剧资产库的本切片资产。角色/场景导入为 GLB；演技胶囊会作为动作应用到当前选中人物。</p><div class="embed-asset-grid">${assets.map(card).join('')}</div><p id="embed-asset-status" class="panel-help" role="status"></p></div>`
    if (!ctx.showModal('本切片资产', body, '<button data-act="close-modal" class="subtle">关闭</button>')) return
    const modal = document.querySelector('.modal')!
    const status = modal.querySelector<HTMLElement>('#embed-asset-status')!
    modal.addEventListener('click', event => {
        const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-embed-asset]')
        if (!button || button.disabled) return
        const asset = assets.find(item => item.id === button.dataset.embedAsset)
        if (asset === undefined) return
        button.disabled = true
        status.textContent = `正在处理 ${asset.name}…`
        void (asset.kind === 'action' ? importAction(ctx, asset) : importModel(ctx, asset))
            .then(() => {
                status.textContent = `${asset.name} 已处理`
                if (asset.kind !== 'action') {
                    button.textContent = '已在场景 · 再导入'
                    button.classList.remove('primary')
                    button.classList.add('subtle')
                }
            })
            .catch(error => { status.textContent = (error as Error).message; button.disabled = false })
    })
}
