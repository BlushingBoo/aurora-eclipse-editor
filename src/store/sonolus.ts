/** "Load from Sonolus". What it accepts and which files it takes follow MMW4A's SonolusImporter.cpp. */
import { gunzip } from '../model/entities'
import { NOTE_ARCHETYPES } from '../model/read'

export interface LevelLink {
    /** Address of the server, without a slash at the end. */
    base: string
    name: string
    /** Where the server describes the level. */
    info: string
}
interface Srl {
    url?: string
}
interface BackgroundItem {
    name?: string
    source?: string
    image?: Srl
    configuration?: Srl
}
interface LevelItem {
    title?: string
    artists?: string
    author?: string
    rating?: number | string
    cover?: Srl
    bgm?: Srl
    data?: Srl
    useBackground?: { useDefault?: boolean; item?: BackgroundItem }
}
export interface LevelInfo {
    title: string
    artists: string
    author: string
    rating: string
    data: string
    bgm: string
    cover?: string
    background?: BackgroundItem & { base: string }
}

/** Where levels for Aurora Eclipse are published. */
const HOME = 'https://coconut.sonolus.com/aurora-eclipse'
const HOME_NAME = 'coconut-aurora-eclipse-'

/** A link to the editor that opens the level right away. For levels on the usual server the number is enough. */
export const editorLink = (link: LevelLink, page: string) => {
    const number = link.base === HOME && link.name.startsWith(HOME_NAME) ? link.name.slice(HOME_NAME.length) : ''
    const level = /^\d+$/.test(number) ? number : `${link.base}/levels/${link.name}`
    // Slashes and colons may stay as they are there, which keeps the link readable
    return new URL('?level=' + encodeURIComponent(level).replace(/%2F/g, '/').replace(/%3A/g, ':'), page).href
}

/** Takes links from open.sonolus.com, sonolus:// links, addresses on the server itself and the numbers of levels on the usual one. */
export const parseLink = (text: string): LevelLink | undefined => {
    let s = text.trim().replace(/[?#].*$/s, '').replace(/\/+$/, '')
    if (/^\d+$/.test(s)) s = `${HOME}/levels/${HOME_NAME}${s}`
    let scheme = /^http:\/\//i.test(s) ? 'http' : 'https'
    s = s.replace(/^(https?|sonolus):\/\//i, '')
    if (/^open\.sonolus\.com\//i.test(s)) {
        s = s.replace(/^open\.sonolus\.com\//i, '')
        scheme = 'https'
    }
    const m = /^([^/\s]+)(\/.*?)?(?:\/sonolus)?\/levels\/([^/\s]+)/i.exec(s)
    if (!m) return
    const base = `${scheme}://${m[1]}${m[2] ?? ''}`
    try {
        new URL(base)
    } catch {
        return
    }
    return { base, name: m[3], info: `${base}/sonolus/levels/${m[3]}` }
}
/** Files are named by full address, from the root of the host, or from the server's address. */
const resolve = (url: string | undefined, base: string) => {
    if (!url) return
    try {
        return new URL(url.startsWith('/') || /^https?:/i.test(url) ? url : `./${url}`, base + '/').href
    } catch {
        return
    }
}
/** Names carry markup, such as "##:" before what is not to be translated, and user numbers. */
const plain = (s: unknown) => (typeof s === 'string' ? s.replace(/^##:?/, '').trim() : '')

export const readInfo = (text: string, link: LevelLink): LevelInfo => {
    let item: LevelItem | undefined
    try {
        item = JSON.parse(text).item
    } catch {
        // handled below
    }
    const [data, bgm] = [resolve(item?.data?.url, link.base), resolve(item?.bgm?.url, link.base)]
    if (!item || !data || !bgm) throw new SonolusError('info')
    const own = item.useBackground?.useDefault === false ? item.useBackground.item : undefined
    const rating = typeof item.rating === 'number' ? String(Math.round(item.rating)) : plain(item.rating)
    return {
        title: plain(item.title) || link.name, artists: plain(item.artists), author: plain(item.author).replace(/#\d+$/, ''), rating, data, bgm,
        cover: resolve(item.cover?.url, link.base),
        background: own && { ...own, base: /^https?:/.test(own.source ?? '') ? own.source!.replace(/\/+$/, '') : link.base },
    }
}

export class SonolusError extends Error {
    constructor(
        /** `blocked`: the browser may not read the server and there is no relay for it. */
        readonly why: 'blocked' | 'info' | 'missing' | 'chart',
        detail = '',
    ) {
        super(detail || why)
    }
}
const read = async (url: string, signal: AbortSignal): Promise<Blob> => {
    let r: Response | undefined
    try {
        r = await fetch('./api/sonolus?url=' + encodeURIComponent(url), { signal })
    } catch (e) {
        if (signal.aborted) throw e
    }
    // Without the relay's mark this is just the host's "not found" page. A 400 means a server the relay does not serve
    if (!r?.headers.has('x-sonolus-relay') || r.status === 400)
        try {
            r = await fetch(url, { signal })
        } catch (e) {
            if (signal.aborted) throw e
            throw new SonolusError('blocked')
        }
    if (!r.ok) throw new SonolusError('missing', `${r.status}`)
    return r.blob()
}

export interface Loaded {
    info: LevelInfo
    chart: Blob
    song: Blob
    cover?: Blob
    background?: { image: Blob; blur?: number; mask?: { color: string; alpha: number } }
}
export type Part = 'info' | 'chart' | 'song' | 'pictures'

export const loadLevel = async (link: LevelLink, signal: AbortSignal, onPart: (p: Part) => void): Promise<Loaded> => {
    onPart('info')
    const info = readInfo(await (await read(link.info, signal)).text(), link)
    onPart('chart')
    const chart = await read(info.data, signal)
    await checkChart(chart)
    onPart('song')
    const song = await read(info.bgm, signal)
    onPart('pictures')
    // Pictures are extras, so the level opens without them if need be
    const extra = async <T>(load: Promise<T>) => {
        try {
            return await load
        } catch (e) {
            if (signal.aborted) throw e
        }
    }
    return { info, chart, song, cover: info.cover ? await extra(read(info.cover, signal)) : undefined, background: info.background && (await extra(loadBackground(info.background, signal))) }
}
/** A level of another engine would open as an empty chart. */
export const checkChart = async (chart: Blob) => {
    let entities: { archetype?: string }[] | undefined
    try {
        entities = JSON.parse(await gunzip(chart)).entities
    } catch {
        // handled below
    }
    if (!Array.isArray(entities) || !entities.some((e) => NOTE_ARCHETYPES.has(e?.archetype ?? ''))) throw new SonolusError('chart')
}
const loadBackground = async (b: NonNullable<LevelInfo['background']>, signal: AbortSignal) => {
    let item: BackgroundItem = b
    if ((!b.image?.url || !b.configuration?.url) && b.name)
        item = JSON.parse(await (await read(`${b.base}/sonolus/backgrounds/${b.name}`, signal)).text()).item ?? b
    const [picture, setup] = [resolve(item.image?.url, b.base), resolve(item.configuration?.url, b.base)]
    if (!picture) return
    const image = await read(picture, signal)
    let look: { blur?: unknown; mask?: unknown } = {}
    try {
        if (setup) look = JSON.parse(await gunzip(await read(setup, signal)))
    } catch (e) {
        if (signal.aborted) throw e
    }
    return { image, blur: typeof look.blur === 'number' ? Math.min(1, Math.max(0, look.blur)) : undefined, mask: typeof look.mask === 'string' ? parseMask(look.mask) : undefined }
}
export const parseMask = (s: string) => {
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s.trim())?.[1]
    if (hex) {
        const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
        return { color: '#' + full.slice(0, 6).toLowerCase(), alpha: full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1 }
    }
    const v = /^rgba?\(([^)]+)\)$/i.exec(s.trim())?.[1].split(',').map(Number)
    if (!v || v.length < 3 || v.some((x) => !Number.isFinite(x))) return
    return { color: '#' + v.slice(0, 3).map((x) => Math.min(255, Math.max(0, Math.round(x))).toString(16).padStart(2, '0')).join(''), alpha: Math.min(1, Math.max(0, v[3] ?? 1)) }
}
