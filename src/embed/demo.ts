/**
 * Default director demo based on the focused slice.
 *
 * The original editor opens on the "light-stage" demo: two people, a stage,
 * three lights, and two cameras. This bootstrap keeps that layout but swaps
 * the built-in people for the slice's linked MaoJu characters, and uses the
 * linked scene GLB when one exists. It only runs on an empty/manual project;
 * an already imported scene is left untouched.
 */
import { createScene } from '../scenes.ts'
import { entity, type Project, type Vec3 } from '../model.ts'
import { projectForScene, readSceneDocument, type SceneDocument } from '../scenes/sequence-project.ts'
import { listDirectorAssets, loadAssetResource, type DirectorAsset } from './assets.ts'
import { workingElevation } from '../building/floors.ts'

/** Default stage prop names the light-stage template creates. */
const STAGE_PROPS = new Set(['舞台地面', '圆形台座', '后景墙', '竖向背景板'])

/** Whether an existing project already contains imported/user content. */
function alreadyBuilt(project: Project): boolean {
    return (project.resources?.length ?? 0) > 0 || project.entities.some(item => item.external !== undefined)
}

/** Only the characters explicitly linked to this slice, in library order. */
function chooseCharacters(assets: readonly DirectorAsset[]): DirectorAsset[] {
    return assets.filter(asset => asset.kind === 'character' && asset.model !== null && asset.linked)
}

/** Put the demo cameras closer to the performers on entry. */
function frameDemoCameras(project: Project): void {
    const cameras = project.entities.filter(item => item.kind === 'camera')
    const a = cameras[0]
    if (a !== undefined) {
        a.position = [3.0, 2.0, 5.2]
        a.camera!.target = [0, 1.05, 0]
        a.camera!.focal = 36
        a.path = null
    }
    const b = cameras[1]
    if (b !== undefined) {
        b.position = [-0.6, 1.6, 5.4]
        b.camera!.target = [0, 1.15, 0]
        b.camera!.focal = 38
        b.path = null
    }
}

/** Remove external actors/scenes that are no longer linked to the slice. */
export function pruneUnlinkedAssets(project: Project, assets: readonly DirectorAsset[]): { project: Project; changed: boolean } {
    const linkedCharacters = new Set(assets.filter(asset => asset.kind === 'character' && asset.linked).map(asset => asset.name))
    const linkedScene = assets.find(asset => asset.kind === 'scene' && asset.linked)?.name ?? null
    const byId = new Map((project.resources ?? []).map(resource => [resource.id, resource]))
    const keep = new Set<string>()
    const removed = new Set<string>()
    let changed = false
    project.entities = project.entities.filter((item) => {
        if (item.external === undefined) return true
        const resource = byId.get(item.external.resourceId)
        if (resource === undefined) { changed = true; return true }
        if (item.kind === 'actor') {
            if (linkedCharacters.has(resource.name)) { keep.add(resource.id); return true }
            changed = true
            removed.add(item.id)
            return false
        }
        if (item.kind === 'prop' && resource.name === linkedScene) { keep.add(resource.id); return true }
        if (item.kind === 'prop' && resource.name !== linkedScene) {
            // Keep non-scene external props the user imported manually.
            const isSceneAsset = assets.some(asset => asset.kind === 'scene' && asset.name === resource.name)
            if (!isSceneAsset) { keep.add(resource.id); return true }
            changed = true
            removed.add(item.id)
            return false
        }
        keep.add(resource.id)
        return true
    })
    if (removed.size > 0) {
        for (const item of project.entities) {
            if (item.kind !== 'camera' || item.camera === null || item.camera === undefined) continue
            if (removed.has(item.camera.targetId)) item.camera.targetId = ''
            const effects = item.camera.effects
            if (effects?.focusTargetId !== undefined && removed.has(effects.focusTargetId)) delete effects.focusTargetId
            if (item.camera.hiddenEntityIds !== undefined) {
                item.camera.hiddenEntityIds = item.camera.hiddenEntityIds.filter(id => !removed.has(id))
            }
        }
        for (const note of project.production?.notes ?? []) {
            if (removed.has(note.actorId)) note.actorId = ''
        }
    }
    const resources = (project.resources ?? []).filter((resource) => {
        const used = project.entities.some(item => item.external?.resourceId === resource.id)
        if (!used) changed = true
        return used
    })
    project.resources = resources
    if (project.entities.some(item => item.external !== undefined)) {
        frameDemoCameras(project)
        changed = true
    }
    return { project, changed }
}

/** Build the default demo from the slice's linked assets. */
export async function createDemoProject(
    sessionId: string,
    beatId: string,
    existing: Project,
    provided?: readonly DirectorAsset[],
): Promise<SceneDocument | null> {
    if (alreadyBuilt(existing)) return null
    const assets = provided ?? await listDirectorAssets(sessionId, beatId)
    const characters = chooseCharacters(assets)
    const scene = assets.find(asset => asset.kind === 'scene' && asset.model !== null && asset.linked)
    if (characters.length === 0 && scene === undefined) return null

    const project = createScene('light-stage')
    project.version = 2
    project.name = existing.name || '光影舞台'
    const actors = project.entities.filter(item => item.kind === 'actor')
    const resources = []

    for (const [index, asset] of characters.entries()) {
        const loaded = await loadAssetResource(asset)
        resources.push(loaded.resource)
        const actor = actors[index] ?? entity('actor', 'external-model', asset.name, [index * 1.4, 0, 1] as Vec3)
        if (actors[index] === undefined) project.entities.push(actor)
        actor.name = asset.name.slice(0, 80)
        actor.asset = 'external-model'
        actor.clips = []
        actor.pose = {}
        actor.path = null
        actor.height = 1.7
        actor.external = { resourceId: loaded.resource.id, appearance: 'white', unitScale: 1, orientation: [0, 0, 0] }
    }
    // Remove built-in actors beyond the linked character count.
    for (const actor of actors.slice(characters.length)) {
        project.entities = project.entities.filter(item => item !== actor)
    }

    if (scene !== undefined) {
        const loaded = await loadAssetResource(scene)
        resources.push(loaded.resource)
        project.entities = project.entities.filter(item => !(item.kind === 'prop' && STAGE_PROPS.has(item.name)))
        const prop = entity('prop', 'external-model', scene.name, [0, workingElevation(project), 0])
        prop.external = { resourceId: loaded.resource.id, appearance: 'original', unitScale: 1, orientation: [0, 0, 0] }
        project.entities.push(prop)
    }

    project.resources = resources
    frameDemoCameras(project)
    return readSceneDocument(project)
}

/** Re-export the active project used by the demo bootstrap. */
export function activeProject(document: SceneDocument): Project {
    return projectForScene(document)
}
