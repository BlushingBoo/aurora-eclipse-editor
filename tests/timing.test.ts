import { describe, expect, it } from 'vitest'
import { Editor } from '../src/editor/editor'
import { Timing } from '../src/model/tempo'
import { ofKind } from '../src/model/types'
import * as T from '../src/timing/draft'
import { fitBeat, Heard } from '../src/timing/detect'
import { onsets } from '../src/timing/spectrum'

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

describe('detected tempos', () => {
    const plain = () => T.fromScore(new Editor().score)
    const bars = (d: T.TimingDraft, to: number) => T.lines(d, -10, to, 1, 'bar').map((l) => +l.time.toFixed(3))

    it('starts a bar at every change', () => {
        // 10 beats of 120, so the third bar has only two left
        const d = T.fromParts(plain(), [{ time: 0.5, bpm: 120, meter: 4 }, { time: 5.5, bpm: 150, meter: 3 }])!
        expect(d.sections.map((s) => [s.beat, s.bpm])).toEqual([[0, 120], [10, 150]])
        expect(d.sigs.map((s) => [s.measure, s.num, s.den])).toEqual([[0, 4, 4], [2, 2, 4], [3, 3, 4]])
        expect(bars(d, 8)).toEqual([0.5, 2.5, 4.5, 5.5, 6.7, 7.9])
        const e = new Editor()
        e.edit('Timing', (x) => T.applyTiming(d, x))
        expect(e.timing.toSec(e.timing.measureToTick(4)) + d.offset).toBeCloseTo(6.7, 3)
    })
    it('makes up for a change off the beat', () => {
        const d = T.fromParts(plain(), [{ time: 0, bpm: 120, meter: 4 }, { time: 4.13, bpm: 90, meter: 4 }])!
        expect(d.sections.map((s) => s.beat)).toEqual([0, 7, 8])
        expect(T.times(d)[2]).toBeCloseTo(4.13)
        expect(d.sigs.length).toBe(1)
    })
    it('leaves out what changes nothing', () => {
        const d = T.fromParts(plain(), [{ time: -1, bpm: 120, meter: 4 }, { time: 7, bpm: 120, meter: 4 }])!
        expect([d.sections.length, d.sigs.length, d.offset]).toEqual([1, 1, -1])
    })
    it('fits a section to its beats', () => {
        const beats = Float64Array.from({ length: 90 }, (_, i) => (i < 40 ? 0.31 + (i * 60) / 128 : 19.06 + ((i - 40) * 60) / 171) + Math.sin(i * 7) * 0.004)
        const heard: Heard = { parts: [], beats, weights: new Float64Array(90).fill(0.95), unsure: false }
        const a = fitBeat(heard, 0, 19)!
        expect(a.bpm).toBeCloseTo(128, 3)
        expect(Math.abs(((a.beat - 0.31 + 0.2) % (60 / 128)) - 0.2)).toBeLessThan(0.003)
        expect(fitBeat(heard, 19.06, 40, 165)!.bpm).toBeCloseTo(171, 3)
        // Half and double follow the tempo that is there
        expect(fitBeat(heard, 0, 19, 66)!.bpm).toBeCloseTo(64, 3)
        expect(fitBeat(heard, 0, 19, 250)!.bpm).toBeCloseTo(256, 3)
        expect(fitBeat(heard, 100, 120)).toBeUndefined()
    })
})

describe('hits', () => {
    it('are placed within a few milliseconds', () => {
        const rate = 44100
        const pcm = new Float32Array(rate * 6)
        const want = [0.5, 1.13, 2.4, 3.777, 5.1]
        let seed = 7
        for (const t of want) for (let i = 0; i < 4000; i++) pcm[Math.round(t * rate) + i] = (((seed = (seed * 16807) % 2147483647) / 1073741824) - 1) * Math.exp(-i / 900) * 0.6
        const { hits } = onsets(pcm, rate)
        // Noise may ring on for one more, but every hit is there
        expect(hits.length).toBeLessThan(want.length + 3)
        for (const w of want) expect(Math.min(...Array.from(hits, (h) => Math.abs(h - w)))).toBeLessThan(0.004)
    })
})
