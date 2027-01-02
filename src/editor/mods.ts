import { Flick, Note, Obj, Sfx, Shorten, simlineDefault } from '../model/types'
import { settings } from '../store/settings'
import { Draft } from './draft'

/** What the buttons add or take away. Unlike the keys, which follow MMW4A, 0.01 is 1% of opacity. */
export const AMOUNTS = [0.01, 0.05, 0.1, 1] as const
type Amount = (typeof AMOUNTS)[number]
export const STEP_MODS = AMOUNTS.flatMap((a): Mod[] => [`by-${a}`, `by+${a}`])

/** Everything a held desktop key or a touch manifold can do to an object. */
export type Mod =
    | 'flick-up' | 'flick-left' | 'flick-down' | 'flick-right' | 'flick-none'
    | 'win-perfect' | 'win-great' | 'win-good' | 'win-none'
    | 'skip' | 'hidden' | 'tick-none'
    | 'sfx-1' | 'sfx-2' | 'sfx-3' | 'sfx-4' | 'sfx-0'
    | 'conn-1' | 'conn-2' | 'conn-3' | 'conn-4' | 'conn-0'
    | 'ease' | 'sub' | 'plain-none'
    /** Z in halves, for buttons: the simline of notes, and what kind of speed, skip or hider a modifier is. */
    | 'sim' | 'type'
    | `by+${Amount}` | `by-${Amount}`
    | 'big+' | 'big-' | 'small+' | 'small-'
    | 'mark' | 'unmark' | 'reset'
    | 'sel-add' | 'sel-toggle' | 'sel-remove' | 'sel-group' | 'sel-group-toggle' | 'delete'

export const SELECT_MODS: ReadonlySet<Mod> = new Set<Mod>(['sel-add', 'sel-toggle', 'sel-remove', 'sel-group', 'sel-group-toggle'])
/** Everything on the selection button. These only act on what is already there, so a miss must not place anything. */
export const PICK_MODS: ReadonlySet<Mod> = new Set<Mod>([...SELECT_MODS, 'delete', 'reset'])
/** The resets of the other buttons. */
export const RESET_MODS: ReadonlySet<Mod> = new Set<Mod>(['win-none', 'flick-none', 'tick-none', 'plain-none', 'sfx-0', 'conn-0'])
/** Repeating these changes the value again, so they must fire once per press. */
export const STEPPING_MODS: ReadonlySet<Mod> = new Set<Mod>(['big+', 'big-', 'small+', 'small-', 'mark', ...STEP_MODS])

const round3 = (v: number) => {
    const r = Math.round(v * 1000) / 1000
    return Math.abs(r) < 1e-6 ? 0 : r
}
const STEP: Partial<Record<Mod, number>> = { 'big+': 1, 'big-': -1, 'small+': 0.1, 'small-': -0.1 }

/** Applies one modifier to one object with MMW4A's rules. */
export const applyMod = (d: Draft, id: number, mod: Mod): void => {
    const o = d.objs.get(id)
    if (!o) return
    if (mod === 'delete') return d.remove(id)
    if (o.kind === 'bpm' || o.kind === 'sig' || o.kind === 'wp') return
    if (mod === 'mark') return void d.patch<Obj>(o, { marker: (o.marker % 3) + 1 })
    if (mod === 'unmark') return void d.patch<Obj>(o, { marker: 0, comment: '' })

    const exact = mod.startsWith('by') ? +mod.slice(2) : 0
    const step = exact || STEP[mod]
    // The reset of the values fan takes back what sits there with the steps: the easing and the type
    const reset = mod === 'reset' || mod === 'plain-none'
    if (o.kind === 'speed') {
        if (mod === 'ease') d.patch(o, { ease: true })
        else if (mod === 'sub' || mod === 'type') d.patch(o, { add: true })
        else if (reset) d.patch(o, { ease: false, add: false })
        else if (step) d.patch(o, { speed: round3(o.speed + step) })
        return
    }
    if (o.kind === 'skip') {
        if (mod === 'ease') d.patch(o, { product: true })
        else if (mod === 'sub' || mod === 'type') d.patch(o, { late: true })
        else if (reset) d.patch(o, { product: false, late: false })
        else if (step) d.patch(o, { skip: round3(o.skip + step) })
        return
    }
    if (o.kind === 'hider') {
        if (mod === 'ease') d.patch(o, { ease: true })
        else if (mod === 'sub' || mod === 'type') d.patch(o, { mult: true })
        else if (reset) d.patch(o, { ease: false, mult: false })
        else if (step) d.patch(o, { opacity: Math.min(100, Math.max(-100, o.opacity + Math.round(step * (exact ? 100 : 10)))) })
        return
    }

    const [family, arg] = mod.split('-')
    switch (family) {
        case 'flick':
            if (arg === 'none') d.patch(o, { flick: 'none' })
            else d.patch(o, { flick: arg as Flick, step: o.step === 'hidden' ? 'normal' : o.step })
            break
        case 'win': {
            if (o.step === 'hidden') break
            const shorten = ({ none: 0, perfect: 1, great: 2, good: 3 } as Record<string, Shorten>)[arg]
            // Plain ticks already end at the Good window
            if (shorten === 3 && o.flick === 'none' && (o.role === 'mid' || o.role === 'end')) break
            d.patch(o, { shorten })
            break
        }
        case 'skip':
            if (o.role === 'mid') d.patch(o, { step: 'skip' })
            break
        case 'hidden':
            if (o.role !== 'tap') d.patch(o, { step: 'hidden', flick: 'none', sfx: 0, shorten: 0 })
            break
        case 'tick':
            d.patch(o, { step: 'normal', invertSim: false })
            break
        case 'sfx':
            // F5 puts both sounds back to the chosen defaults on desktop
            if (arg === '0') d.patch(o, defaultSounds(o))
            else if (o.step !== 'hidden') d.patch(o, { sfx: +arg as Sfx })
            break
        case 'conn':
            if (o.role === 'mid' || o.role === 'end') d.patch(o, { connSfx: arg === '0' ? settings.sfxDefaults.conn : (+arg as Sfx) })
            break
        case 'sub':
        case 'sim':
            d.patch(o, { invertSim: true })
            break
        case 'reset':
            d.patch(o, { flick: 'none', step: 'normal', shorten: 0, invertSim: false })
            break
    }
}

/** The sounds a note of this kind starts with. */
export const defaultSounds = (o: Pick<Note, 'role' | 'flick' | 'step'>): Pick<Note, 'sfx' | 'connSfx'> => {
    const { tap, flick, hold, tick, conn } = settings.sfxDefaults
    return {
        sfx: o.step === 'hidden' ? 0 : o.flick !== 'none' ? flick : o.role === 'tap' ? tap : o.role === 'start' ? hold : tick,
        connSfx: o.role === 'mid' || o.role === 'end' ? conn : 0,
    }
}
/** Gives a new note its default sounds, except where a held modifier already picked one. */
export const giveSounds = (d: Pick<Draft, 'note' | 'patch'>, id: number, mods: Mod[]) => {
    const o = d.note(id)!
    const { sfx, connSfx } = defaultSounds(o)
    const picked = (family: string) => mods.some((m) => m.startsWith(family) && !m.endsWith('0'))
    d.patch(o, { ...(picked('sfx-') ? {} : { sfx }), ...(picked('conn-') ? {} : { connSfx }) })
}

/** What the simline icon should say, or nothing when the note is on its default. */
export const simlineIcon = (o: Obj) =>
    o.kind === 'note' && o.invertSim ? (simlineDefault(o) ? 'simline_disabled' : 'simline_enabled') : undefined
