import { expect, test, vi } from 'vitest'

vi.stubGlobal('document', { createElement: () => ({}), addEventListener: () => {} })
const { soften } = await import('../src/preview/backdrop')

test('the blur keeps plain areas and spreads a dot evenly to all sides', () => {
    const [w, h] = [41, 31]
    const px = new Uint8ClampedArray(w * h * 4).fill(100)
    soften(px, w, h, 4)
    expect(new Set(px)).toEqual(new Set([100]))
    for (let c = 0; c < 3; c++) for (let y = 14; y < 17; y++) for (let x = 19; x < 22; x++) px[(y * w + x) * 4 + c] = 255
    soften(px, w, h, 2)
    const at = (x: number, y: number) => px[(y * w + x) * 4]
    expect(at(20, 15)).toBeGreaterThan(at(23, 15))
    expect(at(23, 15)).toBeGreaterThan(100)
    expect(Math.abs(at(17, 15) - at(23, 15))).toBeLessThanOrEqual(1)
    expect(Math.abs(at(20, 12) - at(23, 15))).toBeLessThanOrEqual(2)
})
