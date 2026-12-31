import { Hider, newScore, Note, Obj, OTHER_ID_BASE, Score, Sfx, Shorten } from '../src/model/types'

/** Deterministic random charts that use every feature of the format. */
export const randomChart = (seed: number): Score => {
    let x = seed * 7919 + 1
    const rnd = () => ((x = (x * 48271) % 2147483647) - 1) / 2147483646
    const int = (n: number) => Math.floor(rnd() * n)
    const pick = <T>(a: T[]) => a[int(a.length)]
    const yes = (p: number) => rnd() < p

    const s = newScore()
    s.life = 10 + int(50)
    s.musicOffset = int(2000) - 1000
    s.layers = [
        { key: 'l0', name: 'default', speed: '', hidden: false },
        { key: 'l1', name: 'fast', speed: '12.5', hidden: false },
        { key: 'l2', name: 'third', speed: '', hidden: false },
    ]
    let other = OTHER_ID_BASE + 10
    const used = new Set<string>()
    const spot = (key: string) => {
        for (;;) {
            const tick = int(400) * 40
            const lane = int(25) / 2 - 6
            if (!used.has(key + tick)) {
                used.add(key + tick)
                return { tick, lane }
            }
        }
    }
    const comment = () => (yes(0.1) ? { marker: 1 + int(3), comment: 'c' + int(99) } : { marker: 0, comment: '' })
    const add = (o: Record<string, unknown>) => {
        const id = other++
        s.objs.set(id, { ...o, id } as unknown as Obj)
    }
    for (let i = 0; i < 4; i++) add({ kind: 'bpm', ...spot('b'), tick: 1920 * (i + 1) + 480 * int(3), bpm: 90 + int(150) })
    add({ kind: 'sig', lane: 5, measure: 3, num: 3, den: 4, tick: 5760 })
    for (let i = 0; i < 5; i++) add({ kind: 'wp', ...spot('w'), name: 'Part ' + i })

    const groups = [
        { layer: 0, sub: 0 }, { layer: 1, sub: 0 }, { layer: 2, sub: 0 },
        { layer: 0, sub: 1 }, { layer: 0, sub: 2 }, { layer: 1, sub: 5 }, { layer: 1, sub: 7 },
    ]
    for (const g of groups) {
        const key = `${g.layer}/${g.sub}/`
        for (let i = 0; i < 5; i++)
            add({ kind: 'speed', ...spot(key + 's'), ...g, speed: Math.round((rnd() * 6 - 2) * 100) / 100, ease: yes(0.6), add: !!g.sub && yes(0.4), width: 1, ...comment() })
        for (let i = 0; i < 3; i++)
            add({ kind: 'skip', ...spot(key + 's'), ...g, skip: Math.round((rnd() * 4 - 2) * 100) / 100, product: yes(0.5), late: yes(0.4), width: 1, ...comment() })
        for (const connector of [false, true])
            for (let i = 0; i < 4; i++)
                add({ kind: 'hider', ...spot(key + connector), ...g, connector, opacity: int(101), ease: yes(0.6), mult: !!g.sub && yes(0.5), width: 1, ...comment() } satisfies Omit<Hider, 'id'>)
    }

    let id = 1
    const note = (o: Partial<Note>): Note => {
        const n: Note = {
            id: id++, kind: 'note', role: 'tap', flick: yes(0.3) ? pick(['left', 'right', 'up', 'down'] as const) : 'none', step: 'normal',
            hold: 0, tick: 0, lane: int(17) / 2 - 4, ...pick(groups), shorten: int(4) as Shorten, sfx: int(5) as Sfx, connSfx: 0,
            invertSim: yes(0.15), ...comment(), ...o,
        }
        s.objs.set(n.id, n)
        return n
    }
    for (let i = 0; i < 80; i++) note({ tick: int(130) * 120 })
    for (let i = 0; i < 30; i++) {
        const start = int(130) * 120
        const hidden = () => (yes(0.2) ? { step: 'hidden' as const, flick: 'none' as const, sfx: 0 as Sfx, shorten: 0 as Shorten } : {})
        const first = note({ tick: start, role: 'start', ...hidden() })
        s.objs.set(first.id, { ...first, hold: first.id })
        const count = int(4)
        const mids = Array.from({ length: count }, (_, k) =>
            note({ tick: start + (k + 1) * 120, role: 'mid', hold: first.id, connSfx: int(5) as Sfx, ...(yes(0.3) ? { step: 'skip' as const } : hidden()) }),
        )
        const end = note({ tick: start + (count + 1) * 120, role: 'end', hold: first.id, connSfx: int(5) as Sfx, ...hidden() })
        s.holds.set(first.id, { start: first.id, mids: mids.map((m) => m.id), end: end.id })
    }
    return s
}
