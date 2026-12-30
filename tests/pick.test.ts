import { expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'
import { scaleFor } from '../src/ui/scale'

test('every way of picking does one thing', () => {
    const e = new Editor()
    for (const lane of [-2, -1, 1, 2]) e.placeTap(480, lane, [])
    const [a, b, c, d] = [...e.score.objs.values()].filter((o) => o.kind === 'note').map((o) => o.id)
    const after = (mode: Parameters<Editor['picked']>[1]) => [...e.picked([b, c], mode)].sort((x, y) => x - y)
    e.select([a, b])
    expect(after('replace')).toEqual([b, c])
    expect(after('add')).toEqual([a, b, c])
    expect(after('toggle')).toEqual([a, c])
    expect(after('remove')).toEqual([a])
    expect(e.sel).toEqual(new Set([a, b]))
    e.edit('group', (x) => [c, d].forEach((id) => x.patch(x.objs.get(id)! as never, { sub: 1 } as never)))
    e.select([a])
    expect(after('families')).toEqual([b, c, d])
    expect(after('toggle-families')).toEqual([a, b, c, d])
    e.select([a, c, d])
    expect(after('toggle-families')).toEqual([a, b])
})
test('controls only shrink on small screens', () => {
    expect(scaleFor(384, 700, true)).toBe(1)
    expect(scaleFor(844, 390, false)).toBe(1)
    expect(scaleFor(1300, 800, false)).toBe(1)
    expect(scaleFor(320, 568, true)).toBe(0.83)
    expect(scaleFor(200, 300, true)).toBe(0.66)
})
