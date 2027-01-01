import type { Sfx } from '../model/types'

export type SnapMode = 'absolute' | 'relative' | 'individual'

export type SfxDefaults = Record<'tap' | 'flick' | 'hold' | 'tick' | 'conn', Sfx>

export interface Colors {
    lane: string
    sublane: string
    mainLane: string
    side1: string
    side2: string
    beat: string
    divider: string
    waveform: string
}

/** Defaults are MMW4A's. */
const defaults = {
    language: '',
    division: 8,
    snapMode: 'absolute' as SnapMode,
    zoom: 1,
    /** Whole lanes shown on each side of the nine real ones, 2 to 4. */
    laneExtension: 2,
    /** Where the strip beside the lanes is that scrolls and holds the cursor's arrow. */
    gutters: 'both' as 'left' | 'right' | 'both',
    density: 30,
    /** Whether half lanes are drawn. Unset follows the screen: off in portrait. */
    sublanesChoice: 'auto' as 'auto' | 'on' | 'off',
    layout: 'auto' as 'auto' | 'rails' | 'bottom',
    /** How long a modifier picked from a fan lasts: until tapped again, for the next note, or only while held. */
    modLasts: 'next' as 'always' | 'next' | 'held',
    /** Which way of picking a modifier changes the selection: letting go on it after a slide, or tapping it in a fan left open. */
    modApplies: 'tap' as 'both' | 'swipe' | 'tap' | 'none',
    /** Which way leaves a modifier on afterwards, unless it just changed the selection. */
    modSticks: 'both' as 'both' | 'swipe' | 'tap',
    /** Whether a selection box goes by the modifiers that are active when it ends, as in MMW4A, or when it starts. */
    boxMods: 'end' as 'end' | 'start',
    /** Sounds that new notes start with, as in MMW4A's defaults window. */
    sfxDefaults: { tap: 0, flick: 0, hold: 0, tick: 0, conn: 0 } as SfxDefaults,
    /** Whether a note that was just placed becomes the selection, as in MMW4A. */
    selectPlaced: true,
    pinchZoom: true,
    noteSize: 1,
    waveform: true,
    stepOutlines: true,
    hitboxes: false,
    overlapGlow: true,
    simlines: true,
    background: true,
    backgroundBrightness: 0.5,
    laneOpacity: 1,
    waveformOpacity: 0.5,
    noteskin: 'Aurora',
    colors: {
        lane: '#323232',
        sublane: '#2a2a2a',
        mainLane: '#3a3a3a',
        side1: '#462a2a',
        side2: '#503232',
        beat: '#cccccc',
        divider: '#777777',
        waveform: '#646464',
    } as Colors,
    followCursor: true,
    returnOnPause: false,
    metronome: false,
    volMaster: 0.8,
    volMusic: 1,
    volSe: 1,
    volMetronome: 0.8,
    /** Whether tapping the timeline lets the song be heard there, and for how many milliseconds. */
    hearSong: true,
    hearMs: 500,
    /** Whether the picture waits for sound that arrives late, as with Bluetooth, and by how many ms more than the browser knows of. */
    delayPicture: false,
    soundDelay: 0,
    mp3Kbps: 192,
    autosaveMinutes: 2,
    /** What others see when editing together. */
    liveName: '',
    /** How often to ask for what the others did, in ms, while something happens. */
    liveEvery: 1000,
    /** Whether new messages show over the timeline while the chat is closed. */
    chatPopups: true,
    /** How solid the background of chat messages is. */
    chatOpacity: 0.6,
    /** How much of a full note a tick in the middle of a hold counts for the difficulty. */
    midWeight: 0.5,
    pvSpeed: 10,
    pvNoteSize: 1,
    pvConnectorOpacity: 0.5,
    pvNoteskin: 'Aurora',
    pvStage: 'Aurora',
    pvBackground: true,
    pvBlur: 0.2,
    pvMask: '#000000',
    pvMaskAlpha: 0.31,
    /** The user's own blur and mask, while those of an opened level stand in for them. */
    pvOwn: null as null | { blur: number; mask: string; alpha: number },
    pvParticleSize: 1,
    pvBallSize: 1,
    pvSpray: 1,
    pvLock: false,
    pvFloating: false,
    pvOpacity: 0.85,
    pvBox: [0.5, 0.04, 0.46] as [number, number, number],
}
export type Settings = typeof defaults

const KEY = 'aurora-webedit-settings'
const stored = (): Partial<Settings> => {
    try {
        const { stickyMods, ...s } = JSON.parse(localStorage.getItem(KEY) ?? '{}')
        // This used to be a checkbox
        return stickyMods ? { modLasts: 'always', ...s } : s
    } catch {
        return {}
    }
}
const listeners = new Set<() => void>()
let portrait = false

const values: Settings = { ...defaults, ...stored() }
values.sfxDefaults = { ...defaults.sfxDefaults, ...values.sfxDefaults }
values.colors = { ...defaults.colors, ...values.colors }
// It used to count half lanes, up to 12
values.laneExtension = Math.min(4, Math.max(2, Math.round(values.laneExtension) || 2))
// The preview once offered this one too
if (values.pvNoteskin === 'Legacy') values.pvNoteskin = defaults.pvNoteskin

let timer: ReturnType<typeof setTimeout> | undefined
const write = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    try {
        localStorage.setItem(KEY, JSON.stringify(values))
    } catch {
        // Private windows may refuse storage; the setting still holds for this visit
    }
}
/** Pinching changes the zoom with every move of a finger, so writing waits for a pause, or for the page to go away. */
const save = () => {
    clearTimeout(timer)
    timer = setTimeout(write, 250)
    for (const l of listeners) l()
}
if (typeof addEventListener === 'function') {
    addEventListener('pagehide', write)
    document.addEventListener('visibilitychange', write)
}

/** Live settings. Assign to a key to change and remember it. */
export const settings = {} as Settings & { readonly sublanes: boolean; readonly portrait: boolean }
// Accessors rather than a proxy: drawing reads settings thousands of times per frame
for (const k of Object.keys(defaults) as (keyof Settings)[])
    Object.defineProperty(settings, k, {
        enumerable: true,
        get: () => values[k],
        set: (v) => {
            ;(values as Record<string, unknown>)[k] = v
            save()
        },
    })
Object.defineProperty(settings, 'sublanes', { get: () => (values.sublanesChoice === 'auto' ? !portrait : values.sublanesChoice === 'on') })
Object.defineProperty(settings, 'portrait', { get: () => portrait })

export const setPortrait = (v: boolean) => {
    if (v === portrait) return
    portrait = v
    for (const l of listeners) l()
}
export const onSettings = (fn: () => void) => void listeners.add(fn)
export const defaultColors = defaults.colors
/** A level's picture comes with its own blur and mask, which must not outlive it. */
export const borrowLook = (blur?: number, mask?: { color: string; alpha: number }) => {
    settings.pvOwn ??= { blur: settings.pvBlur, mask: settings.pvMask, alpha: settings.pvMaskAlpha }
    if (blur !== undefined) settings.pvBlur = blur
    if (mask) [settings.pvMask, settings.pvMaskAlpha] = [mask.color, mask.alpha]
}
export const returnLook = () => {
    const own = settings.pvOwn
    if (!own) return false
    ;[settings.pvBlur, settings.pvMask, settings.pvMaskAlpha, settings.pvOwn] = [own.blur, own.mask, own.alpha, null]
    return true
}
export const defaultLook = () => {
    ;[settings.pvBlur, settings.pvMask, settings.pvMaskAlpha, settings.pvOwn] = [defaults.pvBlur, defaults.pvMask, defaults.pvMaskAlpha, null]
}
// The picture itself is gone after a reload
returnLook()
export const resetModifiers = () => {
    for (const k of ['modLasts', 'modApplies', 'modSticks', 'boxMods'] as const) (settings as Record<typeof k, string>)[k] = defaults[k]
}
