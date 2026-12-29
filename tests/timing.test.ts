import { describe, expect, it } from 'vitest'
import { Editor } from '../src/editor/editor'
import { Timing } from '../src/model/tempo'
import { ofKind } from '../src/model/types'
import * as T from '../src/timing/draft'
import { findSong, findTempo, onsets } from '../src/timing/spectrum'

const base = (): T.TimingDraft => ({
    offset: 0.1,
    sections: [{ id: 1, beat: 0, bpm: 120 }, { id: 2, beat: 8, bpm: 150 }, { id: 3, beat: 24, bpm: 90 }],
    sigs: [{ id: 9, measure: 0, num: 4, den: 4 }],
})
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 8))

describe('timing draft', () => {
    it('holds later sections in time, or on their beats', () => {
        const d = base()
        const held = T.setBpm(d, 0, 60, true)!
        near(T.times(held), T.times(d))
        expect(held.sections.map((s) => s.beat)).toEqual([0, 4, 20])
        const free = T.setBpm(d, 0, 60, false)!
        expect(free.sections.map((s) => s.beat)).toEqual([0, 8, 24])
        expect(T.times(free)[1]).toBeCloseTo(8.1)
    })
    it('puts a dragged bar line where it was dropped', () => {
        for (const hold of [true, false]) {
            const next = T.dragBar(base(), 1, 12, 5.5, hold)!
            expect(T.toTime(next, 12)).toBeCloseTo(5.5)
            expect(T.times(next)[1]).toBeCloseTo(4.1)
            if (hold) near(T.times(next), T.times(base()))
        }
    })
    it('moves a section by time without moving its neighbours', () => {
        const next = T.setTime(base(), 1, 4.3, true)!
        near(T.times(next), [0.1, 4.3, T.times(base())[2]])
        expect(next.sections.map((s) => s.beat)).toEqual([0, 8, 24])
        expect(T.setTime(base(), 1, 0.05, true)).toBeUndefined()
    })
    it('moves a change along the grid with both tempos kept', () => {
        const next = T.setBeat(base(), 1, 10, true)!
        expect(next.sections.map((s) => s.bpm)).toEqual([120, 150, 90])
        expect(T.times(next)[1]).toBeCloseTo(5.1)
        expect(T.times(next)[2]).toBeCloseTo(T.times(base())[2])
        expect(T.setBeat(base(), 1, 30, false)).toBeUndefined()
    })
    it('adds, removes and brings a bar line here', () => {
        const added = T.addSection(base(), 4)!
        near(T.times(added), [0.1, 2.1, 4.1, T.times(base())[2]])
        expect(T.addSection(base(), 8)).toBeUndefined()
        expect(T.removeSection(added, 1, true)!.sections.map((s) => s.beat)).toEqual([0, 8, 24])
        const gone = T.removeSection(base(), 1, true)!
        expect(T.times(gone)[1]).toBeCloseTo(T.times(base())[2])
        expect(T.removeSection(base(), 0, true)).toBeUndefined()
        const here = T.barHere(base(), 2.2, false)!
        expect(here.offset).toBeCloseTo(0.2)
    })
    it('counts bars across time signatures and draws the grid', () => {
        let d = base()
        d = T.setMeter(d, 1, 3, 4)!
        expect(d.sigs.map((s) => [s.measure, s.num])).toEqual([[0, 4], [2, 3]])
        expect(T.barAt(d, 11).measure).toBe(3)
        const bars = T.lines(d, 0, 6, 1, 'bar')
        expect(bars.map((l) => l.beat).slice(0, 4)).toEqual([0, 4, 8, 11])
        // The time signature goes along when its section changes beats
        const moved = T.setBpm(d, 0, 60, true)!
        expect(moved.sigs.map((s) => [s.measure, s.num])).toEqual([[0, 4], [1, 3]])
        expect(T.setMeter(T.addSection(base(), 5)!, 1, 3, 4)).toBeUndefined()
        expect(T.lines(base(), 0, 1.2, 2).map((l) => l.kind)).toEqual(['bar', 'sub', 'beat', 'sub', 'beat'])
    })
    it('writes ticks that never drift from the song', () => {
        let d: T.TimingDraft = { offset: -1.382, sections: [{ id: 1, beat: 0, bpm: 130 }], sigs: [{ id: 2, measure: 0, num: 4, den: 4 }] }
        for (let i = 1; i < 40; i++) d = T.addSection(d, i * 3.37)!
        for (let i = 0; i < 40; i++) d = T.setBpm(d, i, 100 + ((i * 37) % 90) + 0.137, true)!
        const e = new Editor()
        e.edit('Timing', (x) => T.applyTiming(d, x))
        expect(e.score.musicOffset).toBeCloseTo(1382)
        const timing = new Timing(e.score)
        const want = T.times(d)
        const got = ofKind(e.score, 'bpm').sort((a, b) => a.tick - b.tick).map((b) => timing.toSec(b.tick) + d.offset)
        expect(got.length).toBe(40)
        got.forEach((t, i) => expect(Math.abs(t - want[i])).toBeLessThan(0.0007))
    })
    it('leaves a chart alone when nothing changed, and is one undo step', () => {
        const e = new Editor()
        const d = T.fromScore(e.score)
        expect(e.edit('Timing', (x) => T.applyTiming(d, x))).toBe(false)
        e.placeTap(960, 0)
        const before = e.score
        const next = T.setMeter(T.setBpm(d, 0, 175.5, true)!, 0, 7, 8)!
        expect(T.drift(e.score, d, next).count).toBe(1)
        e.edit('Timing', (x) => T.applyTiming(next, x))
        expect(ofKind(e.score, 'note')[0].tick).toBe(960)
        expect(T.sameTiming(T.fromScore(e.score), next)).toBe(true)
        e.undo()
        expect(e.score).toBe(before)
    })
    it('hears a tempo in taps with a skipped beat', () => {
        const taps = [0, 1, 2, 3, 5, 6, 7, 8, 9].map((i) => i * (60 / 174) + Math.sin(i * 9) * 0.01)
        expect(T.tapTempo(taps)).toBe(174)
        expect(T.tapTempo([0, 0.5])).toBeUndefined()
    })
})

/** Drums over a pad: kick on 1 and 3, snare on 2 and 4, hats on eighths. */
const song = (bpm: number, offset: number, seconds: number, rate = 44100) => {
    const pcm = new Float32Array(seconds * rate)
    let seed = 7
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i * 0.031) * 0.05 + Math.sin(i * 0.047) * 0.04
    const hit = (t: number, gain: number, kind: string) => {
        const s = Math.round(t * rate)
        for (let i = 0; i < rate * 0.09; i++) {
            if (s + i < 0 || s + i >= pcm.length) continue
            const env = Math.exp(-i / (rate * (kind === 'hat' ? 0.012 : 0.035)))
            pcm[s + i] += gain * env * (kind === 'kick' ? Math.sin((2 * Math.PI * 70 * i) / rate + 1) : noise())
        }
    }
    for (let k = 0; offset + (k * 30) / bpm < seconds; k++) {
        const t = offset + (k * 30) / bpm
        hit(t, 0.12, 'hat')
        if (k % 8 === 0) hit(t, 0.8, 'kick')
        if (k % 8 === 4) hit(t, 0.45, 'kick')
        if (k % 4 === 2) hit(t, 0.4, 'snare')
    }
    return pcm
}
describe('tempo detection', () => {
    for (const [bpm, offset] of [[130, 0.483], [174, 1.21], [98.5, 0.05], [200, 2.0]] as const)
        it(`finds ${bpm} BPM`, () => {
            const heard = onsets(song(bpm, offset, 40), 44100)
            const r = findTempo(heard, 0, 40)!
            expect(r.bpm).toBeCloseTo(bpm, 1)
            const bar = 240 / bpm
            const err = (((r.bar - offset) % bar) + bar * 1.5) % bar - bar / 2
            expect(Math.abs(err)).toBeLessThan(0.0015)
            expect(r.steady).toBeGreaterThan(0.9)
            expect(findTempo(heard, 5, 30, 4, bpm * 1.02)!.bpm).toBeCloseTo(bpm, 1)
        })
    it('says nothing about silence, and notices a tempo change', () => {
        expect(findTempo(onsets(new Float32Array(44100 * 5), 44100), 0, 5)).toBeUndefined()
        const [a, b] = [song(120, 0, 30), song(141, 0, 30)]
        const both = new Float32Array(a.length * 2)
        both.set(a)
        both.set(b, a.length)
        const heard = onsets(both, 44100)
        expect(findTempo(heard, 0, 60)!.steady).toBeLessThan(0.75)
        expect(findTempo(heard, 30, 60)!.bpm).toBeCloseTo(141, 1)
        const parts = findSong(heard, 60)
        expect(parts.map((p) => +p.bpm.toFixed(1))).toEqual([120, 141])
        expect(Math.abs(parts[1].start - 30)).toBeLessThan(0.02)
        const d = T.fromParts(T.fromScore(new Editor().score), parts, 0)!
        expect(d.sections.map((s) => [s.beat, s.bpm])).toEqual([[0, 120], [60, 141]])
        expect(Math.abs(d.offset)).toBeLessThan(0.002)
        expect(findSong(onsets(a, 44100), 30).length).toBe(1)
    })
})
