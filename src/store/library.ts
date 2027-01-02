import type { Clip } from '../editor/clip'
import type { ChatLine, Entry } from '../live/doc'
import type { Kept } from '../live/session'
import { db } from './db'

export interface SavedFile {
    name: string
    time: number
    chart: Blob
    musicId?: string
    musicName?: string
    /** Has changes that are in no file yet. */
    dirty?: boolean
}
export interface Session extends SavedFile {
    dirty: boolean
    cursor: number
    /** The song as it was before it got cut. */
    originalId?: string
    originalName?: string
    cut?: [number, number]
    /** How far the cut moved the music offset, in ms. */
    originalShift?: number
    /** The shared chart this is, with the edits that the server has not confirmed. */
    live?: { room: string; unsent: Entry[]; chat?: ChatLine[]; chart?: string }
}
export interface Preset {
    id: string
    name: string
    clip: Clip
}
export interface HistoryClip {
    time: number
    pinned: boolean
    clip: Clip
    /** What it looked like in the chart. */
    picture?: Blob
}

const MAX_RECENT = 10
const MAX_AUTOSAVES = 20
const MAX_CLIPS = 25
const MAX_ON_DEVICE = 200

const newest = <T extends { time: number }>(a: T[]) => a.sort((x, y) => y.time - x.time)
const trim = async (store: 'recent' | 'autosaves', max: number) => {
    const items = await Promise.all((await db.keys(store)).map(async (k) => [k, (await db.get<SavedFile>(store, k))!] as const))
    for (const [k] of items.sort((a, b) => b[1].time - a[1].time).slice(max)) await db.del(store, k)
}

export const library = {
    session: () => db.get<Session>('kv', 'session'),
    saveSession: (s: Session) => db.set('kv', 'session', s),

    recent: async () => newest(await db.all<SavedFile>('recent')),
    addRecent: async (f: SavedFile) => {
        await db.set('recent', f.name, f)
        await trim('recent', MAX_RECENT)
        await library.dropUnusedMusic()
    },
    clearRecent: async () => {
        for (const k of await db.keys('recent')) await db.del('recent', k)
        await library.dropUnusedMusic()
    },
    autosaves: async () => newest(await db.all<SavedFile>('autosaves')),
    addAutosave: async (f: SavedFile) => {
        await db.set('autosaves', String(f.time), f)
        await trim('autosaves', MAX_AUTOSAVES)
    },

    music: (id: string) => db.get<Blob>('music', id),
    addMusic: async (file: Blob, name: string) => {
        const id = `${name}/${file.size}/${await digest(file)}`
        await db.set('music', id, file)
        return id
    },
    /** Songs are big, so those no chart refers to are let go. */
    dropUnusedMusic: async () => {
        const used = new Set<string | undefined>()
        const session = await library.session()
        used.add(session?.musicId).add(session?.originalId)
        for (const f of [...(await db.all<SavedFile>('recent')), ...(await db.all<SavedFile>('autosaves'))]) used.add(f.musicId)
        for (const k of await db.keys('music')) if (!used.has(k)) await db.del('music', k)
    },

    /** Songs that are files on this device, because they were opened from one or downloaded. Only their ids. */
    onDevice: async () => (await db.get<string[]>('kv', 'onDevice')) ?? [],
    addOnDevice: async (id: string) => db.set('kv', 'onDevice', [id, ...(await library.onDevice()).filter((x) => x !== id)].slice(0, MAX_ON_DEVICE)),

    /** What the shared chart was like before each of the others came. */
    visits: async (room: string) => {
        const v = await db.get<Kept & { room: string }>('kv', 'visits')
        return v?.room === room ? v : undefined
    },
    keepVisits: (room: string, kept: Kept) => db.set('kv', 'visits', { room, ...kept }),

    presets: async () => (await db.get<Preset[]>('kv', 'presets')) ?? [],
    setPresets: (p: Preset[]) => db.set('kv', 'presets', p),
    addPreset: async (name: string, clip: Clip) => library.setPresets([...(await library.presets()), { id: String(Date.now()), name, clip }]),
    /** Pinned ones first, then the latest. */
    clips: async () => newest((await db.get<HistoryClip[]>('kv', 'clips')) ?? []).sort((a, b) => +b.pinned - +a.pinned),
    setClips: (c: HistoryClip[]) => db.set('kv', 'clips', c),
    addClip: async (clip: Clip, picture?: Blob) => {
        const all = [{ time: Date.now(), pinned: false, clip, picture }, ...(await library.clips())]
        let free = MAX_CLIPS
        await library.setClips(all.filter((c) => c.pinned || free-- > 0))
    },
}

const digest = async (b: Blob) => {
    const bytes = new Uint8Array(await b.slice(0, 65536).arrayBuffer())
    let h = 2166136261
    for (const x of bytes) h = Math.imul(h ^ x, 16777619)
    return (h >>> 0).toString(36)
}

/** A file name for a song. Those from Sonolus only have a title, so the file itself has to say what it is. */
export const songFileName = async (song: Blob, name: string) => {
    if (/\.(mp3|ogg|opus|wav|flac|m4a|aac)$/i.test(name)) return name
    const b = new Uint8Array(await song.slice(0, 12).arrayBuffer())
    const head = String.fromCharCode(...b)
    const type = head.startsWith('OggS') ? 'ogg' : head.startsWith('RIFF') ? 'wav' : head.startsWith('fLaC') ? 'flac' : head.slice(4, 8) === 'ftyp' ? 'm4a' : b[0] === 0xff && (b[1] & 0xf6) === 0xf0 ? 'aac' : 'mp3'
    return `${name || 'song'}.${type}`
}

export const download = (blob: Blob, name: string) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
}
