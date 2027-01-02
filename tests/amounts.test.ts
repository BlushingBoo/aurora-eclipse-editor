import { expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'
import { Mod, STEP_MODS } from '../src/editor/mods'

test('the value buttons change speeds and opacity by what they say', () => {
    const e = new Editor()
    e.placeModifier('speed', 480, 2, [])
    e.placeModifier('nhider', 960, 2, [])
    const find = (kind: string) => [...e.score.objs.values()].find((o) => o.kind === kind) as unknown as { id: number; speed: number; opacity: number }
    e.edit('x', (d) => d.patch(d.objs.get(find('hider').id)!, { opacity: 50 }))
    for (const m of STEP_MODS.filter((m) => m !== 'by-1' && m !== 'by+1')) {
        const [speed, opacity] = [find('speed').speed, find('hider').opacity]
        e.apply([find('speed').id, find('hider').id], [m])
        expect(find('speed').speed).toBeCloseTo(speed + +m.slice(2), 6)
        expect(find('hider').opacity).toBe(opacity + Math.round(+m.slice(2) * 100))
    }
})

test('hiders go from -100 to 100, whether they are in a group or not', () => {
    const e = new Editor()
    e.placeModifier('nhider', 960, 2, [])
    const hider = () => [...e.score.objs.values()].find((o) => o.kind === 'hider') as unknown as { id: number; opacity: number }
    const seen = ['by-1', 'by-1', 'by-1', 'by+0.05', 'by+1', 'by+1'].map((m) => (e.apply([hider().id], [m as Mod]), hider().opacity))
    expect(seen).toEqual([0, -100, -100, -95, 5, 100])
})
