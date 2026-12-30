import { settings } from '../store/settings'
import { Timing } from './tempo'
import { isGrouped, isModifier, Note, ofKind, Score } from './types'

/** Same formula as MMW4A, which follows how Sonolus charts are rated. */
export const difficulty = (npm: number) => (npm > 0 && Number.isFinite(npm) ? Math.max(0, -44 + 12.2 * Math.log(npm)) : 0)

/** A level as it is written: in thirds, the middle one with a plus. */
export const levelName = (difficulty: number) => {
    if (difficulty < 1) return '1'
    const hundredths = Math.round(difficulty * 100)
    const [whole, rest] = [Math.floor(hundredths / 100), hundredths % 100]
    return rest <= 33 ? `${whole}` : rest <= 66 ? `${whole}+` : `${whole + 1}`
}

/** `midWeight` only goes into the difficulty; the counts and notes per minute take ticks as they are. */
export const stats = (score: Score, timing: Timing, midWeight = settings.midWeight) => {
    const notes = ofKind(score, 'note')
    const visible = notes.filter((n) => n.step !== 'hidden')
    const last = notes.reduce((m, n) => Math.max(m, n.tick), 0)
    const minutes = timing.toSec(last) / 60
    const npm = minutes ? visible.length / minutes : 0
    const isTick = (n: Note) => n.role === 'mid' && n.flick === 'none'
    const weigh = (list: Note[]) => list.reduce((sum, n) => sum + (isTick(n) ? midWeight : 1), 0)
    const cuts = [...new Set([0, ...ofKind(score, 'wp').map((w) => w.tick), last])].filter((t) => t <= last).sort((a, b) => a - b)
    const parts: number[] = []
    for (let i = 0; i + 1 < cuts.length; i++) {
        const n = weigh(visible.filter((v) => v.tick >= cuts[i] && v.tick < cuts[i + 1]))
        if (n) parts.push(difficulty((n / (timing.toSec(cuts[i + 1]) - timing.toSec(cuts[i]))) * 60))
    }
    const hiders = ofKind(score, 'hider')
    return {
        taps: notes.filter((n) => n.role === 'tap' && n.flick === 'none').length,
        flicks: notes.filter((n) => n.flick !== 'none').length,
        holds: score.holds.size,
        steps: visible.filter(isTick).length,
        hidden: notes.length - visible.length,
        total: notes.length,
        combo: visible.length,
        npm,
        nps: npm / 60,
        difficulty: difficulty(minutes ? weigh(visible) / minutes : 0),
        hardest: parts.length ? Math.max(...parts) : 0,
        easiest: parts.length ? Math.min(...parts) : 0,
        speeds: ofKind(score, 'speed').length,
        skips: ofKind(score, 'skip').length,
        noteHiders: hiders.filter((h) => !h.connector).length,
        connectorHiders: hiders.filter((h) => h.connector).length,
        sublayers: new Set([...score.objs.values()].filter((o) => isGrouped(o) && o.sub).map((o) => isGrouped(o) && o.sub)).size,
        minutes,
    }
}

export const suggestedLife = (score: Score, timing: Timing) => {
    const s = stats(score, timing)
    return s.minutes ? Math.min(1000, Math.ceil((8 + s.npm / 60) * s.minutes)) : score.life
}

export interface Problem {
    key: string
    ids: number[]
}
/** Things worth a look before a chart gets submitted. */
export const checks = (score: Score, timing: Timing, songEnd?: number): Problem[] => {
    const notes = ofKind(score, 'note')
    const out: Problem[] = []
    const report = (key: string, ids: number[]) => ids.length && out.push({ key, ids })

    const spots = new Map<string, number>()
    const stacked: number[] = []
    for (const n of notes) {
        if (n.step !== 'normal') continue
        const key = `${n.tick}/${n.lane}`
        if (spots.has(key)) stacked.push(n.id)
        else spots.set(key, n.id)
    }
    report('web_chk_overlap', stacked)
    report(
        'web_chk_outline',
        notes.filter((n) => {
            const h = n.step === 'skip' && score.holds.get(n.hold)
            if (!h) return false
            return (score.objs.get(h.start) as Note).tick === (score.objs.get(h.end) as Note).tick
        }).map((n) => n.id),
    )
    const subs = new Map<number, { ids: number[]; note: boolean; mod: boolean }>()
    for (const o of score.objs.values()) {
        if (!isGrouped(o) || !o.sub) continue
        const s = subs.get(o.sub) ?? { ids: [], note: false, mod: false }
        s.ids.push(o.id)
        if (isModifier(o)) s.mod = true
        else s.note = true
        subs.set(o.sub, s)
    }
    report('web_chk_sub', [...subs.values()].filter((s) => !s.note || !s.mod).flatMap((s) => s.ids))
    report('web_chk_lane', notes.filter((n) => Math.abs(n.lane) > 4 && n.step === 'normal').map((n) => n.id))
    if (songEnd) report('web_chk_end', notes.filter((n) => timing.toSec(n.tick) > songEnd).map((n) => n.id))
    return out
}
