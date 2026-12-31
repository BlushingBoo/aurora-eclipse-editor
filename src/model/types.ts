/**
 * The editor's chart model.
 *
 * Every lane in this app is a Sonolus lane: 0 is the center, -4..4 are the nine
 * real lanes, half steps are sublanes, and +-5 / +-6 hold modifier objects.
 * (MMW4A counts half steps from 0 internally: editorLane = sonolusLane * 2 + 8.)
 */

export const TICKS_PER_BEAT = 480
export const DEFAULT_LIFE = 20

export type Kind = 'note' | 'speed' | 'skip' | 'hider' | 'bpm' | 'sig' | 'wp'
export type Flick = 'none' | 'left' | 'right' | 'up' | 'down'
export type Role = 'tap' | 'start' | 'mid' | 'end'
export type Step = 'normal' | 'hidden' | 'skip'
/** 0 none, 1 perfect, 2 great, 3 good. Same numbers as the save file. */
export type Shorten = 0 | 1 | 2 | 3
/** 0 default, 1 mute, 2-4 alternates. Same numbers as the save file. */
export type Sfx = 0 | 1 | 2 | 3 | 4

interface Base {
    id: number
    tick: number
    lane: number
}

interface Grouped extends Base {
    /** Index into Score.layers. */
    layer: number
    /** 0 means the object sits directly on its layer. */
    sub: number
    /** 0 none, 1 mistake, 2 question, 3 info. */
    marker: number
    comment: string
}

export interface Note extends Grouped {
    kind: 'note'
    role: Role
    flick: Flick
    step: Step
    /** Id of the hold (its start note), or 0 for standalone notes. */
    hold: number
    shorten: Shorten
    sfx: Sfx
    /** Sound of the connector that leads up to this note. */
    connSfx: Sfx
    /** True when the note flips its default simline behavior. */
    invertSim: boolean
}

export interface SpeedChange extends Grouped {
    kind: 'speed'
    speed: number
    ease: boolean
    add: boolean
    width: number
}

export interface TimeSkip extends Grouped {
    kind: 'skip'
    /** Distance in beats. */
    skip: number
    /** Multiply the distance by the speed at that point. */
    product: boolean
    late: boolean
    width: number
}

export interface Hider extends Grouped {
    kind: 'hider'
    connector: boolean
    /** Percent. May leave 0..100 for additive sublayer hiders. */
    opacity: number
    ease: boolean
    mult: boolean
    width: number
}

export interface Bpm extends Base {
    kind: 'bpm'
    bpm: number
}

export interface TimeSig extends Base {
    kind: 'sig'
    measure: number
    num: number
    den: number
}

export interface Waypoint extends Base {
    kind: 'wp'
    name: string
}

export type Modifier = SpeedChange | TimeSkip | Hider
export type GroupedObj = Note | Modifier
export type Obj = GroupedObj | Bpm | TimeSig | Waypoint

/** An object that has not been given an id yet. */
export type NewObj = Obj extends infer O ? (O extends Obj ? Omit<O, 'id'> : never) : never

export interface Hold {
    start: number
    mids: number[]
    end: number
}

export interface Layer {
    /** Tells layers apart while others rename or move them. Never saved. */
    key: string
    name: string
    /** Player speed override, empty when unset. */
    speed: string
    /** View flag, never saved. */
    hidden: boolean
}

/** Treated as immutable: edits copy the containers they touch. */
export interface Score {
    life: number
    /** Milliseconds. The song starts this long after the chart does. */
    musicOffset: number
    layers: Layer[]
    objs: Map<number, Obj>
    holds: Map<number, Hold>
}

export const DEFAULT_LANE = { wp: -6, sig: 5, bpm: 6 } as const

/** Notes keep their file ids, so everything else is numbered far above them. */
export const OTHER_ID_BASE = 1_000_000

export const isGrouped = (o: Obj): o is GroupedObj =>
    o.kind === 'note' || o.kind === 'speed' || o.kind === 'skip' || o.kind === 'hider'
export const isModifier = (o: Obj): o is Modifier =>
    o.kind === 'speed' || o.kind === 'skip' || o.kind === 'hider'
export const isTiming = (o: Obj): o is Bpm | TimeSig | Waypoint =>
    o.kind === 'bpm' || o.kind === 'sig' || o.kind === 'wp'

export const ofKind = <K extends Kind>(s: Score, kind: K): Extract<Obj, { kind: K }>[] => {
    const out: Obj[] = []
    for (const o of s.objs.values()) if (o.kind === kind) out.push(o)
    return out as Extract<Obj, { kind: K }>[]
}

export const byTickLane = (a: Base, b: Base) => a.tick - b.tick || a.lane - b.lane

/** Whether a note gets a simultaneous line when nobody touched the flag. */
export const simlineDefault = (n: Note) =>
    n.step !== 'hidden' && (n.flick !== 'none' || n.role === 'tap' || n.role === 'start')
export const simlineActive = (n: Note) => simlineDefault(n) !== n.invertSim

export const newScore = (): Score => {
    const objs = new Map<number, Obj>()
    const a = OTHER_ID_BASE
    objs.set(a, { id: a, kind: 'bpm', tick: 0, lane: DEFAULT_LANE.bpm, bpm: 160 })
    objs.set(a + 1, { id: a + 1, kind: 'sig', tick: 0, lane: DEFAULT_LANE.sig, measure: 0, num: 4, den: 4 })
    return {
        life: DEFAULT_LIFE,
        musicOffset: 0,
        layers: [{ key: 'l0', name: 'default', speed: '', hidden: false }],
        objs,
        holds: new Map(),
    }
}

/** All pieces of a hold from early to late. Some charts let a hold run backwards for effect, so its start need not come first. */
export const holdInTime = (s: Score, h: Hold) => [h.start, ...h.mids, h.end].map((id) => s.objs.get(id) as Note).sort(byTickLane)

/** The non-skip hold pieces around a mid, which define the outline there. */
export const outlineNeighbours = (s: Score, n: Note): [Note, Note] | undefined => {
    const h = s.holds.get(n.hold)
    if (!h) return
    const i = h.mids.indexOf(n.id)
    if (i < 0) return
    const get = (id: number) => s.objs.get(id) as Note
    let below = get(h.start)
    let above = get(h.end)
    for (let j = i - 1; j >= 0; j--)
        if (get(h.mids[j]).step !== 'skip') {
            below = get(h.mids[j])
            break
        }
    for (let j = i + 1; j < h.mids.length; j++)
        if (get(h.mids[j]).step !== 'skip') {
            above = get(h.mids[j])
            break
        }
    return [below, above]
}
