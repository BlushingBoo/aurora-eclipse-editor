/**
 * Writes the chart the way MMW4A does: playable baked entities plus the fields
 * needed to reopen the file. Translated from serializeScore in MMW4A's
 * Score.cpp (MIT, Copyright (c) 2022 Crash5b and MMW4A contributors).
 */
import { Baked, compose, Point, rightLimit } from './bake'
import { DataItem, Entity, LevelData } from './entities'
import { Timing } from './tempo'
import {
    byTickLane,
    Hider,
    Modifier,
    Note,
    ofKind,
    outlineNeighbours,
    Score,
    simlineActive,
    SpeedChange,
    TICKS_PER_BEAT,
    TimeSkip,
} from './types'

export const DEFAULT_DENSITY = 30
/** MMW4A reads note ids into 16 bits. */
const MAX_NOTE_ID = 65_000

const r6 = (v: number) => {
    const r = Math.round(v * 1e6) / 1e6
    return Math.abs(r) < 1e-7 ? 0 : r
}
const val = (name: string, value: unknown): DataItem => ({ name, value })
const to = (name: string, ref: string): DataItem => ({ name, ref })
const beat = (tick: number) => val('#BEAT', tick / TICKS_PER_BEAT)
/** MMW4A's implicit points sit on editor lane 0. */
const IMPLICIT_LANE = -4

const speedPoint = (o: SpeedChange): Point<Modifier> => ({ tick: o.tick, lane: o.lane, value: o.speed, ease: o.ease, source: o })
const hiderPoint = (o: Hider): Point<Modifier> => ({ tick: o.tick, lane: o.lane, value: o.opacity / 100, ease: o.ease, source: o })

const withComment = (e: Entity, o: { marker: number; comment: string }) => {
    if (o.marker > 0) {
        e.marker = o.marker
        e.comment = o.comment
    }
    return e
}

interface ChainItem {
    tick: number
    order: number
    name: string
    explicit: boolean
    speed?: Baked<Modifier>
    skip?: TimeSkip
}

export const writeLevel = (score: Score, density = DEFAULT_DENSITY): LevelData => {
    const entities: Entity[] = [
        { archetype: 'Initialization', data: [val('life', score.life), val('scoreSystem', 1)] },
        { archetype: 'Stage', data: [] },
    ]
    const push = (e: Entity) => entities.push(e)

    for (const s of ofKind(score, 'sig').sort((a, b) => a.measure - b.measure))
        push({
            archetype: 'TimeSignature',
            data: [val('measure', s.measure), val('numerator', s.num), val('denominator', s.den), val('lane', s.lane)],
        })
    for (const b of ofKind(score, 'bpm').sort(byTickLane))
        push({ archetype: '#BPM_CHANGE', data: [beat(b.tick), val('#BPM', b.bpm), val('lane', b.lane)] })

    const speeds = ofKind(score, 'speed').sort(byTickLane)
    const skips = ofKind(score, 'skip').sort(byTickLane)
    const hiders = ofKind(score, 'hider').sort(byTickLane)
    const notes = ofKind(score, 'note').sort((a, b) => a.id - b.id)

    const subLayer = new Map<number, number>()
    for (const o of [...notes, ...speeds, ...skips, ...hiders]) if (o.sub && !subLayer.has(o.sub)) subLayer.set(o.sub, o.layer)
    const subs = [...subLayer.keys()].sort((a, b) => a - b)
    const groups = new Map<string, Entity>()
    const layerGroup = (i: number) => 'g' + (score.layers[i] ?? score.layers[0]).name

    const writeChain = (group: string, chain: ChainItem[], sub: number, speedAt: (s: TimeSkip) => number) => {
        chain.forEach((c, i) => {
            const data: DataItem[] = [to('group', group), beat(c.tick)]
            const next = chain[i + 1]
            let e: Entity
            if (c.speed) {
                const src = c.speed.source as SpeedChange | undefined
                if (!sub) data.push(val('lane', src!.lane))
                data.push(val('#TIMESCALE', r6(c.speed.value)))
                if (sub && src) data.push(val('original_timescale', r6(src.speed)), val('lane', src.lane))
                if (src && src.width !== 1) data.push(val('width', src.width))
                if (c.speed.ease) data.push(val('ease', 1))
                if (src?.add) data.push(val('speed_addition', 1))
                if (next) data.push(to('next', next.name))
                e = { name: c.name, archetype: 'TimeScaleChange', data }
                if (src) withComment(e, src)
            } else {
                const s = c.skip!
                data.push(val('lane', s.lane), val('skip', r6(s.product ? s.skip * speedAt(s) : s.skip)))
                if (s.product) data.push(val('originalSkip', r6(s.skip)))
                if (s.width !== 1) data.push(val('width', s.width))
                if (s.late) data.push(val('mode', 1))
                if (next) data.push(to('next', next.name))
                const prevSpeed = chain.slice(0, i).findLast((x) => x.speed)
                const nextSpeed = chain.slice(i + 1).find((x) => x.speed)
                if (prevSpeed) data.push(to('prevTimeScaleChange', prevSpeed.name))
                if (nextSpeed) data.push(to('nextTimeScaleChange', nextSpeed.name))
                e = withComment({ name: c.name, archetype: 'TimeSkip', data }, s)
            }
            push(e)
        })
    }
    const orderChain = (chain: ChainItem[]) =>
        chain.sort((a, b) => a.tick - b.tick || a.order - b.order || +!!a.skip - +!!b.skip)

    let baseIndex = 0
    score.layers.forEach((layer, li) => {
        const group = 'g' + layer.name
        const noteSpeed = parseFloat(layer.speed)
        const speedData = noteSpeed > 0 ? [val('noteSpeed', noteSpeed)] : []
        const parent = speeds.filter((s) => s.layer === li && !s.sub)
        const parentSkips = skips.filter((s) => s.layer === li && !s.sub)
        const parentPoints = parent.map(speedPoint)
        const baseSpeedAt = (s: TimeSkip) => {
            if (!parentPoints.length) return 1
            return rightLimit(parentPoints, s.tick)
        }

        const chain = orderChain([
            ...parent.map((o): ChainItem => ({ tick: o.tick, order: o.lane, name: '', explicit: true, speed: { tick: o.tick, order: 0, value: o.speed, ease: o.ease, source: o } })),
            ...parentSkips.map((o): ChainItem => ({ tick: o.tick, order: o.lane, name: '', explicit: true, skip: o })),
        ])
        for (const c of chain) c.name = 't' + baseIndex++
        const e: Entity = { name: group, archetype: 'TimeScaleGroup', data: [...(chain[0] ? [to('head', chain[0].name)] : []), ...speedData] }
        push(e)
        groups.set(group, e)
        writeChain(group, chain, 0, baseSpeedAt)

        for (const sub of subs) {
            if (subLayer.get(sub) !== li) continue
            const mine = speeds.filter((s) => s.sub === sub)
            const baked = compose<Modifier>(
                parentPoints,
                mine.filter((s) => !s.add).map(speedPoint),
                mine.filter((s) => s.add).map(speedPoint),
                density,
            )
            const bakedPoints = baked.map((b): Point<Modifier> => ({ tick: b.tick, lane: b.order, value: b.value, ease: b.ease }))
            const subChain = orderChain([
                ...baked.map((b): ChainItem => ({ tick: b.tick, order: b.order, name: '', explicit: !!b.source, speed: b })),
                ...[...skips.filter((s) => s.sub === sub), ...parentSkips].map(
                    (o): ChainItem => ({ tick: o.tick, order: o.lane, name: '', explicit: o.sub === sub, skip: o }),
                ),
            ])
            subChain.forEach((c, i) => (c.name = `s${sub}${c.explicit ? 'e' : 'i'}${i}`))
            const g: Entity = {
                name: 's' + sub,
                parent_layer: group,
                archetype: 'TimeScaleGroup',
                data: [to('head', subChain[0].name), ...speedData],
            }
            push(g)
            groups.set('s' + sub, g)
            writeChain('s' + sub, subChain, sub, (s) => (s.sub ? rightLimit(bakedPoints, s.tick) : baseSpeedAt(s)))
        }
    })

    for (const w of ofKind(score, 'wp').sort(byTickLane))
        push({ archetype: 'Waypoint', waypoint_name: w.name, tick: w.tick, lane: w.lane, data: [] })

    let hiderIndex = 0
    let baseHiderIndex = 0
    score.layers.forEach((_, li) => {
        for (const connector of [false, true]) {
            const channel = hiders.filter((h) => h.connector === connector)
            const parent = channel.filter((h) => h.layer === li && !h.sub)
            for (const sub of [0, ...subs.filter((s) => subLayer.get(s) === li)]) {
                const group = sub ? 's' + sub : layerGroup(li)
                const mine = channel.filter((h) => h.sub === sub)
                const baked: Baked<Modifier>[] = sub
                    ? compose<Modifier>(
                          parent.map(hiderPoint),
                          mine.filter((h) => h.mult).map(hiderPoint),
                          mine.filter((h) => !h.mult).map(hiderPoint),
                          density,
                      )
                    : parent.map((h) => ({ tick: h.tick, order: 0, value: h.opacity / 100, ease: h.ease, source: h }))
                const c = connector ? 'c' : 'n'
                const names = baked.map((b) =>
                    sub ? `s${sub}${c}${b.source ? 'e' : 'i'}${hiderIndex++}` : `${c}h${baseHiderIndex++}`,
                )
                baked.forEach((b, i) => {
                    const src = b.source as Hider | undefined
                    const data = [beat(b.tick), val('opacity', r6(b.value)), val('lane', src ? src.lane : IMPLICIT_LANE)]
                    if (src && src.width !== 1) data.push(val('width', src.width))
                    if (b.ease) data.push(val('ease', 1))
                    if (src) data.push(val('originalOpacity', r6(src.opacity / 100)))
                    if (src?.mult) data.push(val('opacity_multiplication', 1))
                    data.push(to('group', group))
                    if (names[i + 1]) data.push(to('next', names[i + 1]))
                    const e: Entity = { name: names[i], archetype: connector ? 'ConnectorHider' : 'NoteHider', data }
                    push(src ? withComment(e, src) : e)
                })
                if (names[0]) (groups.get(group)!.data as DataItem[]).push(to(connector ? 'headConnectorHider' : 'headNoteHider', names[0]))
            }
        }
    })

    writeNotes(score, notes, push, layerGroup)
    return { bgmOffset: score.musicOffset ? -score.musicOffset / 1000 : 0, entities }
}

const writeNotes = (score: Score, notes: Note[], push: (e: Entity) => void, layerGroup: (i: number) => string) => {
    const timing = new Timing(score)
    const compact = notes.length > 0 && notes[notes.length - 1].id > MAX_NOTE_ID
    const ids = new Map(notes.map((n, i) => [n.id, String(compact ? i + 1 : n.id)]))
    const noteAt = (id: number) => score.objs.get(id) as Note
    const DIRECTION = { none: 0, left: 0, right: 1, up: 2, down: 3 }

    /** Sound of the connector that starts at each hold piece. */
    const headSound = new Map<number, number>()
    for (const h of score.holds.values()) {
        const chain = [h.start, ...h.mids, h.end]
        chain.forEach((id, i) => headSound.set(id, i + 1 < chain.length ? noteAt(chain[i + 1]).connSfx : 0))
    }

    for (const n of notes) {
        let lane = n.lane
        if (n.step === 'skip') {
            const around = outlineNeighbours(score, n)
            if (around) {
                const [a, b] = around
                const ta = timing.toSec(a.tick)
                const tb = timing.toSec(b.tick)
                lane = tb === ta ? a.lane : a.lane + ((b.lane - a.lane) * (timing.toSec(n.tick) - ta)) / (tb - ta)
            }
        }
        const data: DataItem[] = [
            beat(n.tick),
            val('lane', r6(lane)),
            to('group', n.sub ? 's' + n.sub : layerGroup(n.layer)),
            val('shortenEarlyWindow', n.shorten),
        ]
        if (n.invertSim) data.push(val('invert_simline_behaviour', 1))
        if (n.step !== 'hidden') data.push(val('sfx', n.sfx))
        if (n.hold) data.push(val('holdSfx', headSound.get(n.id) ?? 0))
        if (n.flick !== 'none') data.push(val('direction', DIRECTION[n.flick]))
        if (n.step === 'skip') data.push(val('skip', n.lane))
        const archetype =
            n.step === 'hidden'
                ? 'IgnoredNote'
                : n.flick !== 'none'
                  ? 'FlickNote'
                  : n.role === 'tap'
                    ? 'TapNote'
                    : n.role === 'start'
                      ? 'HoldStartNote'
                      : 'HoldTickNote'
        push(withComment({ name: ids.get(n.id)!, archetype, data }, n))
    }

    for (const h of score.holds.values()) {
        const chain = [h.start, ...h.mids, h.end].map((id) => ids.get(id)!)
        for (let i = 0; i + 1 < chain.length; i++) {
            const data: DataItem[] = []
            if (i) data.push(to('prev', 'h' + chain[i - 1]))
            data.push(to('head', chain[i]), to('tail', chain[i + 1]))
            if (i + 2 < chain.length) data.push(to('next', 'h' + chain[i + 1]))
            push({ name: 'h' + chain[i], archetype: 'HoldConnector', data })
        }
    }

    for (const [l, r] of simlines(notes))
        push({ archetype: 'SimLine', data: [to('l', ids.get(l.id)!), to('r', ids.get(r.id)!)] })
}

/** Pairs of neighbouring notes on the same tick and group. */
export const simlines = (notes: Note[]): [Note, Note][] => {
    const rows = new Map<string, Note[]>()
    for (const n of notes) {
        if (!simlineActive(n)) continue
        const key = `${n.tick}/${n.layer}/${n.sub}`
        const row = rows.get(key)
        if (row) row.push(n)
        else rows.set(key, [n])
    }
    const out: [Note, Note][] = []
    for (const row of rows.values()) {
        row.sort((a, b) => a.lane - b.lane)
        for (const a of row) {
            const b = row.find((x) => x.lane > a.lane)
            if (b) out.push([a, b])
        }
    }
    return out
}
