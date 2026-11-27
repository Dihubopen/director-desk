/**
 * Native mount entry for the MaoJu director plugin.
 *
 * The standalone page still boots through `src/startup.ts`. A plugin imports
 * this module instead: it creates a scoped root before the editor module runs,
 * so the existing layout, Inspector, and timeline mount into a normal DOM
 * container without an iframe.
 */
import { mountLocalization } from '../i18n/dom.ts';
import { setMountConfig, type EmbedConfig } from './host.ts'
import { installBlenderBridge } from './blender-bridge.ts'

/** One editor mount request from the plugin host. */
export interface DirectorMountOptions extends EmbedConfig {}

/** One live mount returned to the plugin. */
export interface DirectorMountInstance {
    dispose(): void
}

let root: HTMLDivElement | null = null
let boot: Promise<void> | null = null
let current: DirectorMountOptions | null = null
let assetButton: HTMLButtonElement | null = null
let mountSequence = 0
let rootOwner = 0

/** Wait for the editor module to expose its embed API. */
async function waitForEditor(): Promise<void> {
    const api = (window as unknown as { __directorEmbed?: { ready?: Promise<void> } }).__directorEmbed
    if (api?.ready !== undefined) await api.ready
}

/** Switch the already mounted editor to another beat. */
function installAssetButton(): void {
    if (assetButton !== null || root === null) return
    const tools = document.createElement('button')
    tools.type = 'button'
    tools.id = 'embed-tools-toggle'
    tools.className = 'embed-assets-toggle subtle'
    tools.textContent = '工具'
    tools.onclick = () => {
        document.querySelector('.embed-tools-menu')?.remove()
        const rect = tools.getBoundingClientRect()
        const menu = document.createElement('div')
        menu.className = 'embed-tools-menu'
        menu.style.left = `${String(Math.max(8, rect.left))}px`
        menu.style.top = `${String(rect.bottom + 5)}px`
        const item = document.createElement('button')
        item.type = 'button'; item.textContent = '转换工具'
        item.onclick = () => { menu.remove(); (window as unknown as { __directorEmbed?: { openBlenderConvert?: () => void } }).__directorEmbed?.openBlenderConvert?.() }
        menu.append(item)
        // The embed stylesheet is scoped to `.director-root`, so a menu appended
        // to <body> loses its `position: fixed` and lands under the shell's
        // clipped viewport, invisible. Keep it inside the root.
        ;(root ?? document.body).append(menu)
        const close = (event: PointerEvent): void => {
            if (!menu.contains(event.target as Node) && event.target !== tools) { menu.remove(); document.removeEventListener('pointerdown', close) }
        }
        setTimeout(() => { document.addEventListener('pointerdown', close) }, 0)
    }
    const button = document.createElement('button')
    button.id = 'embed-assets-toggle'
    button.type = 'button'
    button.className = 'embed-assets-toggle subtle'
    button.textContent = '本切片资产'
    button.onclick = () => {
        const api = (window as unknown as { __directorEmbed?: { openAssets?: () => void } }).__directorEmbed
        api?.openAssets?.()
    }
    const prompt = root.querySelector('#scene-prompt-toggle')
    if (prompt !== null) prompt.after(tools, button)
    else root.append(tools, button)
    assetButton = button
}

/** Switch the already mounted editor to another beat. */
async function switchTo(options: DirectorMountOptions): Promise<void> {
    const api = (window as unknown as { __directorEmbed?: { load?: (next: EmbedConfig) => Promise<void> } }).__directorEmbed
    if (api?.load !== undefined) await api.load(options)
}

/**
 * Mount the editor into one host container.
 * @param container - the framed plugin area owned by the core.
 * @param options - session and beat identity.
 * @returns a disposer that detaches the editor root.
 */
/** Wait until React has inserted the host container into the document. */
async function waitConnected(container: HTMLElement): Promise<void> {
    if (container.isConnected) return
    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            observer.disconnect()
            reject(Error('导演台容器没有挂载到页面'))
        }, 5000)
        const observer = new MutationObserver(() => {
            if (!container.isConnected) return
            window.clearTimeout(timer)
            observer.disconnect()
            resolve()
        })
        observer.observe(document.documentElement, { childList: true, subtree: true })
    })
}

/** Wait until one node is attached to the document. */
async function waitNodeConnected(node: Node): Promise<void> {
    if (node.isConnected) return
    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            observer.disconnect()
            reject(Error('导演台根节点没有挂载到页面'))
        }, 10_000)
        const observer = new MutationObserver(() => {
            if (!node.isConnected) return
            window.clearTimeout(timer)
            observer.disconnect()
            resolve()
        })
        observer.observe(document.documentElement, { childList: true, subtree: true })
    })
}

export async function mount(container: HTMLElement, options: DirectorMountOptions): Promise<DirectorMountInstance> {
    const sequence = ++mountSequence
    await waitConnected(container)
    if (sequence !== mountSequence) return { dispose() {} }
    const same = current !== null && current.sessionId === options.sessionId && current.beatId === options.beatId
    const existing = root !== null
    if (root === null) {
        setMountConfig(options)
        installBlenderBridge(options)
        current = options
        root = document.createElement('div')
        rootOwner = sequence
        root.className = 'director-root'
        root.dataset.embed = '1'
        root.dataset.theme = options.theme === 'light' ? 'light' : 'dark'
        const app = document.createElement('div')
        app.id = 'app'
        root.append(app)
        container.append(root)
        await waitNodeConnected(root)
        if (sequence !== mountSequence) return { dispose() {} }
        ;(window as unknown as Record<string, unknown>).__directorMountHost = root
        mountLocalization()
        root.lang = document.documentElement.lang || 'zh-CN'
        boot = import('../main.ts').then(waitForEditor)
    } else {
        rootOwner = sequence
        container.append(root)
        await waitNodeConnected(root)
        if (sequence !== mountSequence) return { dispose() {} }
        if (!same) {
            setMountConfig(options)
            current = options
            await boot
            await switchTo(options)
        }
    }
    await boot
    if (sequence !== mountSequence) return { dispose() {} }
    if (existing) (window as unknown as { __directorEmbed?: { resume?: () => void } }).__directorEmbed?.resume?.()
    installAssetButton()
    return {
        dispose() {
            if (rootOwner !== sequence) return
            ;(window as unknown as { __directorEmbed?: { suspend?: () => void } }).__directorEmbed?.suspend?.()
            root?.remove()
        },
    }
}

/** The export shape the plugin client dynamically imports. */
export default { mount }

// The plugin client loads this module with a module script and calls this
// global; it cannot rely on a bundler-level dynamic import for a separately
// served artifact.
;(window as unknown as Record<string, unknown>).__maojuDirectorMount = { mount }
