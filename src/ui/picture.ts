/**
 * Pictures on buttons, as canvases. Browsers may drop the pixels of an <img> whenever they
 * like and decode it again later; Firefox on phones does so all the time, and shows
 * nothing until it is done. What is drawn on a canvas stays.
 */
import { fitted } from '../timeline/sprites'

interface Kept {
    pixels?: HTMLCanvasElement
    /** Those that were asked for before the picture was there. */
    waiting: Set<HTMLCanvasElement>
}
const kept = new Map<string, Kept>()
/** Pixels on the longer side; buttons show them at 34 at most. */
const SIZE = Math.max(96, Math.ceil(34 * Math.min(4, devicePixelRatio)))

// Meant for canvases that are read often, this also keeps them out of the graphics memory, which phones may clear in the background
const paint = (canvas: HTMLCanvasElement, from: CanvasImageSource, w: number, h: number) => {
    Object.assign(canvas, { width: w, height: h })
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(from, 0, 0, w, h)
}

/** Fetches a picture ahead of its first use. */
export const keepPicture = (src: string): Kept => {
    const old = kept.get(src)
    if (old) return old
    const k: Kept = { waiting: new Set() }
    kept.set(src, k)
    const i = new Image()
    i.onload = () => {
        const s = SIZE / Math.max(i.naturalWidth, i.naturalHeight)
        const pixels = document.createElement('canvas')
        paint(pixels, fitted(i, Math.round(i.naturalWidth * s)), Math.round(i.naturalWidth * s), Math.round(i.naturalHeight * s))
        k.pixels = pixels
        for (const c of k.waiting) paint(c, pixels, pixels.width, pixels.height)
        k.waiting.clear()
    }
    // Forgotten, so that the next use tries again
    i.onerror = () => kept.delete(src)
    i.src = src
    return k
}

export const picture = (src: string) => {
    const c = document.createElement('canvas')
    c.className = 'pic'
    c.setAttribute('aria-hidden', 'true')
    const { pixels, waiting } = keepPicture(src)
    if (pixels) paint(c, pixels, pixels.width, pixels.height)
    else {
        Object.assign(c, { width: 1, height: 1 })
        waiting.add(c)
    }
    return c
}
