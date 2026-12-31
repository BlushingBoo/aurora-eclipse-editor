import { settings } from '../store/settings'

export const RES = import.meta.env.BASE_URL + 'res/'
const cache = new Map<string, HTMLImageElement>()
const listeners = new Set<() => void>()
export const onSprite = (fn: () => void) => void listeners.add(fn)

const ready = (i: HTMLImageElement) => (i.complete && i.naturalWidth ? i : undefined)
/** Loads on first use; returns nothing until the picture is there. */
export const image = (path: string) => {
    let i = cache.get(path)
    if (!i) {
        i = new Image()
        i.onload = () => listeners.forEach((l) => l())
        i.src = path.startsWith('blob:') ? path : RES + path
        cache.set(path, i)
    }
    return ready(i)
}

const halves = new WeakMap<HTMLImageElement, CanvasImageSource[]>()
const half = (from: CanvasImageSource, w: number, h: number): CanvasImageSource => {
    const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h })
    const ctx = c.getContext('2d') as CanvasRenderingContext2D | null
    ctx?.drawImage(from, 0, 0, w, h)
    return 'transferToImageBitmap' in c ? c.transferToImageBitmap() : c
}
/**
 * The picture for drawing it `px` wide. Below half its size browsers skip pixels, which
 * makes edges jagged, so then it is one that was halved cleanly, as often as needed.
 */
export const fitted = (img: HTMLImageElement, px: number): CanvasImageSource => {
    let [w, h] = [img.naturalWidth, img.naturalHeight]
    if (w / 2 < px || w < 16) return img
    let made = halves.get(img)
    if (!made) halves.set(img, (made = []))
    let out: CanvasImageSource = img
    for (let i = 0; w / 2 >= px && w >= 16; i++) {
        w = Math.round(w / 2)
        h = Math.max(1, Math.round(h / 2))
        out = made[i] ??= half(out, w, h)
    }
    return out
}

export const NOTESKINS = ['Aurora', 'Legacy', 'Transparence', 'TranspARROWS', 'TRIsparence', 'WhiteVoidA', 'WhiteVoidB', 'WhiteVoidC', 'WhiteVoidD']
/** Legacy is from when the timeline could not draw balls, and the game has nothing like it. */
export const PREVIEW_NOTESKINS = NOTESKINS.filter((n) => n !== 'Legacy')
export const STAGESKINS = ['Aurora', 'Eclipse']

const SHARED = /^(SFX_|early_|hitbox_|note_|simline_|timeline_(mistake|question|info|speed_addition|opacity|timeskip))/
export const sprite = (name: string, skin = settings.noteskin) =>
    image(`textures/timeline/${SHARED.test(name) ? '' : skin + '/'}${name}.png`)

export const loaded = async (paths: string[]) => {
    await Promise.all(
        paths.map(
            (p) =>
                new Promise<void>((done) => {
                    if (image(p)) return done()
                    const i = cache.get(p)!
                    i.addEventListener('load', () => done(), { once: true })
                    i.addEventListener('error', () => done(), { once: true })
                }),
        ),
    )
}
