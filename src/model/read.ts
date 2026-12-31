import { DataItem, Entity, flag, item, LevelData, num, ref } from './entities'
import { Timing } from './tempo'
import {
    byTickLane,
    DEFAULT_LANE,
    DEFAULT_LIFE,
    Flick,
    Hold,
    Layer,
    Note,
    Obj,
    OTHER_ID_BASE,
    Score,
    Sfx,
    Shorten,
    Step,
    TICKS_PER_BEAT,
} from './types'

export const NOTE_ARCHETYPES: ReadonlySet<string> = new Set(['TapNote', 'FlickNote', 'HoldStartNote', 'HoldTickNote', 'IgnoredNote'])
const FLICKS: Flick[] = ['left', 'right', 'up', 'down']
/** Old files stored `customSoundEffect` with a different numbering. */
const LEGACY_SFX: Sfx[] = [0, 2, 3, 4, 1]

const firstInt = (s: string) => {
    const m = /-?\d+/.exec(s)
    return m ? parseInt(m[0]) : NaN
}

/**
 * Rebuilds the editor chart from a saved file: a counterpart to MMW4A's
 * deserializeScore. Baked playback entities are dropped, original values win.
 * Unlike MMW4A (5.0.2), beats are rounded to the nearest tick, not truncated.
 */
export const readLevel = (level: LevelData): Score => {
    if (!level || !Array.isArray(level.entities)) throw new Error('This file does not contain a chart')
    const entities = level.entities.filter((e) => e && typeof e.archetype === 'string')

    const objs = new Map<number, Obj>()
    const holds = new Map<number, Hold>()
    const layers: Layer[] = []
    let life = DEFAULT_LIFE
    let nextOther = OTHER_ID_BASE
    const addOther = (o: { kind: string } & Record<string, unknown>) => {
        const id = nextOther++
        objs.set(id, { ...o, id } as unknown as Obj)
    }

    // Groups first: 'g...' are layers, 's<id>' are sublayers.
    const layerByGroup = new Map<string, number>()
    const parentOf = new Map<string, string>()
    const nextOf = new Map<string, string>()
    const chainLayer = new Map<string, number>()
    const heads: [number, string][] = []
    for (const e of entities) {
        const name = String(e.name ?? '')
        const next = ref(e, 'next')
        if (name && next) nextOf.set(name, next)
        if (e.archetype !== 'TimeScaleGroup') continue
        if (name.startsWith('g')) {
            const raw = name.slice(1) || name
            let unique = raw
            for (let i = 1; layers.some((l) => l.name === unique); i++) unique = `${raw} (${i})`
            const speed = num(e, 'noteSpeed', -1)
            layers.push({ key: 'l' + layers.length, name: unique, speed: speed === -1 ? '' : String(+speed.toFixed(1)), hidden: false })
            if (!layerByGroup.has(name)) layerByGroup.set(name, layers.length - 1)
            for (const h of ['head', 'headNoteHider', 'headConnectorHider'])
                if (ref(e, h)) heads.push([layers.length - 1, ref(e, h)])
        } else if (name.startsWith('s')) {
            const parent = (e.parent_layer as string | undefined) || ref(e, 'parent_layer')
            if (parent) parentOf.set(name, parent)
        }
    }
    if (!layers.length) layers.push({ key: 'l0', name: 'default', speed: '', hidden: false })
    for (const [layer, head] of heads)
        for (let c: string | undefined = head; c && !chainLayer.has(c); c = nextOf.get(c)) chainLayer.set(c, layer)

    const layerIndex = (group: string) =>
        layerByGroup.get(group) ?? Math.max(0, layers.findIndex((l) => l.name === group.replace(/^g/, '')))
    const subId = (s: string) => {
        const m = /^s(\d+)/.exec(s)
        return m ? parseInt(m[1]) : 0
    }
    const place = (e: Entity, explicitSub: boolean) => {
        const group = ref(e, 'group')
        const sub = subId(group) || (explicitSub ? subId(String(e.name)) : 0)
        const parent = parentOf.get('s' + sub) ?? ''
        return { layer: sub ? layerIndex(parent) : layerIndex(group), sub }
    }
    const tickOf = (e: Entity) => Math.max(0, Math.round(num(e, '#BEAT', 0) * TICKS_PER_BEAT))
    const notes = (e: Entity) => ({
        marker: typeof e.marker === 'number' ? e.marker : 0,
        comment: typeof e.comment === 'string' ? e.comment : '',
    })

    const connectors = new Map<number, Entity>()
    const starts: number[] = []
    let nextNote = 1

    for (const e of entities) {
        const name = String(e.name ?? '')
        const base = /^(t|\d)/.test(name)
        switch (e.archetype) {
            case 'Initialization':
                life = Math.round(num(e, 'life', DEFAULT_LIFE))
                break
            case 'TimeSignature':
                addOther({
                    kind: 'sig',
                    tick: 0,
                    lane: num(e, 'lane', DEFAULT_LANE.sig),
                    measure: Math.round(num(e, 'measure', 0)),
                    num: num(e, 'numerator', 4),
                    den: num(e, 'denominator', 4),
                })
                break
            case '#BPM_CHANGE':
                addOther({ kind: 'bpm', tick: tickOf(e), lane: num(e, 'lane', DEFAULT_LANE.bpm), bpm: num(e, '#BPM', 160) })
                break
            case 'Waypoint':
                addOther({
                    kind: 'wp',
                    tick: Math.max(0, Math.round(Number(e.tick) || 0)),
                    lane: typeof e.lane === 'number' ? e.lane : DEFAULT_LANE.wp,
                    name: String(e.waypoint_name ?? ''),
                })
                break
            case 'TimeScaleChange': {
                const explicitSub = name.includes('e')
                if (!explicitSub && !base) break
                const at = place(e, explicitSub)
                addOther({
                    kind: 'speed',
                    tick: tickOf(e),
                    // MMW4A parks lane-less speed changes to the right, except at the very start
                    lane: num(e, 'lane', tickOf(e) === 0 ? 0 : 5),
                    ...at,
                    sub: explicitSub ? at.sub : 0,
                    speed: explicitSub ? num(e, 'original_timescale', num(e, '#TIMESCALE', 1)) : num(e, '#TIMESCALE', 1),
                    ease: flag(e, 'ease') || flag(e, 'interpolation'),
                    add: flag(e, 'speed_addition'),
                    width: num(e, 'width', 1),
                    ...notes(e),
                })
                break
            }
            case 'TimeSkip': {
                const explicitSub = !base && name.includes('e')
                if (!explicitSub && !base) break
                const at = place(e, explicitSub)
                const product = !!item(e, 'originalSkip') || !!item(e, 'speed_product')
                addOther({
                    kind: 'skip',
                    tick: tickOf(e),
                    lane: num(e, 'lane', 0),
                    ...at,
                    sub: explicitSub ? at.sub : 0,
                    skip: product ? num(e, 'originalSkip', num(e, 'skip', 1)) : num(e, 'skip', 1),
                    product,
                    late: num(e, 'mode', 0) === 1 || flag(e, 'late'),
                    width: num(e, 'width', 1),
                    ...notes(e),
                })
                break
            }
            case 'NoteHider':
            case 'ConnectorHider': {
                const baseHider = /^(h|nh|ch|\d)/.test(name)
                const original = item(e, 'originalOpacity')
                if (!baseHider && !(name.startsWith('s') && (original || name.includes('e')))) break
                const at = place(e, !baseHider)
                const def = baseHider ? 1 : 0
                addOther({
                    kind: 'hider',
                    connector: e.archetype === 'ConnectorHider',
                    tick: tickOf(e),
                    lane: num(e, 'lane', 0),
                    layer: baseHider ? (chainLayer.get(name) ?? at.layer) : at.layer,
                    sub: baseHider ? 0 : at.sub,
                    opacity: Math.round(num(e, 'originalOpacity', num(e, 'opacity', num(e, 'percentage', def))) * 100),
                    ease: flag(e, 'ease') || flag(e, 'interpolation'),
                    mult: flag(e, 'opacity_multiplication'),
                    width: num(e, 'width', 1),
                    ...notes(e),
                })
                break
            }
            case 'HoldConnector': {
                const head = firstInt(ref(e, 'head'))
                if (Number.isNaN(head)) break
                connectors.set(head, e)
                if (!item(e, 'prev')) starts.push(head)
                break
            }
            default: {
                if (!NOTE_ARCHETYPES.has(e.archetype)) break
                let id = firstInt(name)
                if (!(id > 0) || id >= OTHER_ID_BASE || objs.has(id)) id = nextNote
                nextNote = Math.max(nextNote, id + 1)

                const skip = item(e, 'skip')?.value
                const step: Step =
                    e.archetype === 'IgnoredNote'
                        ? 'hidden'
                        : typeof skip === 'number' && (e.archetype === 'HoldTickNote' || e.archetype === 'FlickNote')
                          ? 'skip'
                          : 'normal'
                const sfx = num(e, 'sfx', -1)
                const inverted = num(e, 'invert_simline_behaviour', -1)
                const hasLine = num(e, 'has_line', -1)
                const note: Note = {
                    id,
                    kind: 'note',
                    role: e.archetype === 'HoldStartNote' ? 'start' : e.archetype === 'HoldTickNote' || step === 'hidden' ? 'mid' : 'tap',
                    flick: e.archetype === 'FlickNote' ? (FLICKS[num(e, 'direction', 3)] ?? 'down') : 'none',
                    step,
                    hold: 0,
                    tick: tickOf(e),
                    lane: step === 'skip' ? (skip as number) : num(e, 'lane', 0),
                    ...place(e, false),
                    shorten: clampInt(num(e, 'shortenEarlyWindow', 0), 3) as Shorten,
                    sfx: sfx >= 0 ? (clampInt(sfx, 4) as Sfx) : (LEGACY_SFX[num(e, 'customSoundEffect', 0)] ?? 0),
                    connSfx: clampInt(num(e, 'holdSfx', 0), 4) as Sfx,
                    invertSim: inverted >= 0 ? inverted !== 0 : hasLine === 0,
                    ...notes(e),
                }
                objs.set(id, note)
            }
        }
    }

    linkHolds(objs, holds, connectors, starts)

    const score: Score = { life, musicOffset: -(Number(level.bgmOffset) || 0) * 1000, layers, objs, holds }
    if (![...objs.values()].some((o) => o.kind === 'bpm')) addOther({ kind: 'bpm', tick: 0, lane: DEFAULT_LANE.bpm, bpm: 160 })
    if (![...objs.values()].some((o) => o.kind === 'sig' && o.measure === 0))
        addOther({ kind: 'sig', tick: 0, lane: DEFAULT_LANE.sig, measure: 0, num: 4, den: 4 })
    const timing = new Timing(score)
    for (const o of objs.values()) if (o.kind === 'sig') objs.set(o.id, { ...o, tick: timing.measureToTick(o.measure) })
    return score
}

const clampInt = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)))

const linkHolds = (objs: Map<number, Obj>, holds: Map<number, Hold>, connectors: Map<number, Entity>, starts: number[]) => {
    const get = (id: number) => {
        const o = objs.get(id)
        return o?.kind === 'note' ? o : undefined
    }
    for (const start of starts) {
        if (!get(start)) continue
        const chain = [start]
        const seen = new Set(chain)
        let closed = false
        for (let c = connectors.get(start); c; ) {
            const tail = firstInt(ref(c, 'tail'))
            if (!get(tail) || seen.has(tail)) break
            chain.push(tail)
            seen.add(tail)
            if (!item(c, 'next')) {
                closed = true
                break
            }
            c = connectors.get(tail)
        }
        if (!closed) continue
        // The file keeps a connector's sound on its head; the editor keeps it on its tail.
        const sounds = chain.map((id) => get(id)!.connSfx)
        const mids = chain.slice(1, -1).sort((a, b) => byTickLane(get(a)!, get(b)!))
        const ordered = [start, ...mids, chain[chain.length - 1]]
        ordered.forEach((id, i) => {
            const n = get(id)!
            const role = i === 0 ? 'start' : i === ordered.length - 1 ? 'end' : 'mid'
            objs.set(id, {
                ...n,
                role,
                hold: start,
                step: role !== 'mid' && n.step === 'skip' ? 'normal' : n.step,
                connSfx: i === 0 ? 0 : sounds[chain.indexOf(ordered[i - 1])],
            })
        })
        holds.set(start, { start, mids, end: ordered[ordered.length - 1] })
    }
    // Pieces that belong to no hold: a visible start becomes a tap, the rest is unusable.
    for (const n of [...objs.values()]) {
        if (n.kind !== 'note' || n.hold) continue
        if (n.step === 'hidden' || (n.role === 'mid' && n.flick === 'none')) objs.delete(n.id)
        else objs.set(n.id, { ...n, role: 'tap', step: 'normal', connSfx: 0 })
    }
}

export type { DataItem }
