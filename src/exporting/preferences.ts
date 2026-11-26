import { FRAME_RATES } from '../model.ts';
export interface ExportPreferences { size: string; format: string; fps: string; directory: string }
const defaults: ExportPreferences = { size: '1280', format: 'mp4', fps: 'scene', directory: '' };
/** New key: the old key stored 1080p as its default, so drop that one value once. */
const STORAGE_KEY = 'director-export-preferences-v2';
const LEGACY_KEY = 'director-export-preferences';
export function readExportPreferences(): ExportPreferences {
    try {
        const current = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as Partial<ExportPreferences> | null;
        const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || '{}') as Partial<ExportPreferences>;
        const value = current ?? { ...legacy, size: defaults.size };
        return { size: ['640','1280','1920'].includes(String(value.size)) ? String(value.size) : defaults.size,
            format: ['mp4','webm'].includes(String(value.format)) ? String(value.format) : defaults.format,
            fps: ['scene', ...FRAME_RATES.map(String)].includes(String(value.fps)) ? String(value.fps) : defaults.fps,
            directory: typeof value.directory === 'string' ? value.directory : '' };
    } catch { return { ...defaults }; }
}
export function saveExportPreferences(value: ExportPreferences) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); localStorage.removeItem(LEGACY_KEY); } catch { /* Export still works without local storage. */ }
}
