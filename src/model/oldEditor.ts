import { Entity, item, LevelData, num, ref } from './entities'
import { NOTE_ARCHETYPES } from './read'
import { TICKS_PER_BEAT } from './types'

/**
 * Charts of the first web editor, https://github.com/gorenganhunter/sonolus-aurora-editor.
 *
 * To it, names are plain labels that only tie entities together. Until May 2026 it counted
 * them up in hexadecimal and left them out where nothing referred to them. MMW4A and
 * this editor read meaning into names, so there "4c0" and "4d1" would both be note 4.
 */
export const isOldEditor = (level: LevelData) =>
    Array.isArray(level?.entities) &&
    level.entities.some(
        (e) =>
            // Written with every note since March 2026, and by nothing else
            (NOTE_ARCHETYPES.has(e?.archetype) && (!!item(e, 'isAttached') || !!item(e, 'connectorEase'))) ||
            // MMW4A starts these with a g or, for sublayers, an s. Hexadecimal has neither
            (e?.archetype === 'TimeScaleGroup' && !/^[gs]/.test(e.name ?? '')),
    )

/** The same chart with the names and fields that the reader expects. */
export const fromOldEditor = (level: LevelData): LevelData => {
    const names = new Map<string, string>()
    const taken = new Set<string>()
    let nextNote = 1
    let nextSpeed = 1
    const renamed = level.entities.map((e): string | undefined => {
        let name: string | undefined
        if (NOTE_ARCHETYPES.has(e.archetype)) name = String(nextNote++)
        else if (e.archetype === 'TimeScaleChange') name = 't' + nextSpeed++
        else if (e.archetype === 'TimeScaleGroup') {
            const own = ref(e, 'editorName') || (e.name?.startsWith('g') ? e.name.slice(1) : '')
            name = own || (taken.size ? '#' + taken.size : 'default')
            for (let i = 1; taken.has(name); i++) name = `${own || '#' + taken.size} (${i})`
            taken.add(name)
            name = 'g' + name
        }
        if (name && e.name !== undefined) names.set(e.name, name)
        return name
    })
    const entities = level.entities.map((e, i): Entity => {
        const data = ((e.data ?? []) as { name: string; value?: unknown; ref?: string }[]).map((d) => (d?.ref !== undefined && names.has(d.ref) ? { ...d, ref: names.get(d.ref) } : d))
        const out: Entity = { ...e, data }
        if (renamed[i]) out.name = renamed[i]
        if (e.archetype === 'TimeScaleChange' && item(e, '#lane')) data.push({ name: 'lane', value: num(e, '#lane', 0) })
        if (e.archetype === 'Waypoint') {
            out.tick = e.tick ?? num(e, '#BEAT', 0) * TICKS_PER_BEAT
            out.waypoint_name = e.waypoint_name ?? e.wp_name
        }
        return out
    })
    keepJumps(entities)
    return { ...level, entities }
}

/**
 * Holds could jump sideways through several notes of one moment, in any order. Now those
 * are always taken from left to right, here as in MMW4A, which would bend other jumps.
 * So their hidden notes step aside by a tick each, which nobody can see.
 */
const keepJumps = (entities: Entity[]) => {
    const notes = new Map(entities.filter((e) => NOTE_ARCHETYPES.has(e.archetype)).map((e) => [e.name!, e]))
    const after = new Map(entities.filter((e) => e.archetype === 'HoldConnector').map((e) => [ref(e, 'head'), ref(e, 'tail')]))
    const tails = new Set(after.values())
    const tick = (e: Entity) => Math.round(num(e, '#BEAT', 0) * TICKS_PER_BEAT)
    const hidden = (e: Entity) => e.archetype === 'IgnoredNote'
    for (const start of after.keys()) {
        if (tails.has(start)) continue
        const chain: Entity[] = []
        for (let n: string | undefined = start; n && notes.has(n) && !chain.includes(notes.get(n)!); n = after.get(n)) chain.push(notes.get(n)!)
        for (let from = 0, to; from < chain.length; from = to) {
            const now = tick(chain[from])
            for (to = from + 1; to < chain.length && tick(chain[to]) === now; ) to++
            const run = chain.slice(from, to)
            if (run.every((e, i) => !i || num(e, 'lane', 0) >= num(run[i - 1], 'lane', 0))) continue
            // Notes that are played stay where they are
            const first = Math.max(0, run.findIndex((e) => !hidden(e)))
            const last = run.findLastIndex((e) => !hidden(e))
            const room = Math.min(from ? now - tick(chain[from - 1]) : Infinity, to < chain.length ? tick(chain[to]) - now : Infinity)
            if (room <= run.length) continue
            run.forEach((e, i) => {
                const by = i < first ? i - first : i > Math.max(first, last) ? i - Math.max(first, last) : 0
                if (by) e.data = (e.data as { name: string }[]).map((d) => (d.name === '#BEAT' ? { ...d, value: (now + by) / TICKS_PER_BEAT } : d))
            })
        }
    }
}
