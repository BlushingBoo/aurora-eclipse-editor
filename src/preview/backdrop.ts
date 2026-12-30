import { settings } from '../store/settings'

type Picture = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
const size = (p: Picture) =>
    p instanceof HTMLVideoElement ? [p.videoWidth, p.videoHeight] : p instanceof HTMLImageElement ? [p.naturalWidth, p.naturalHeight] : [p.width, p.height]

const small = document.createElement('canvas')
let key: unknown[] = []

/** Three passes of averaging over 2r + 1 pixels each way, as MMW4A blurs. */
export const soften = (px: Uint8ClampedArray, w: number, h: number, r: number) => {
    const line = (at: number, step: number, n: number) => {
        const get = (i: number) => px[at + Math.min(n - 1, Math.max(0, i)) * step]
        for (let i = 0; i < n; i++) row[i] = get(i)
        let sum = 0
        for (let k = -r; k <= r; k++) sum += row[Math.min(n - 1, Math.max(0, k))]
        for (let i = 0; i < n; i++) {
            px[at + i * step] = sum / (2 * r + 1)
            sum += row[Math.min(n - 1, i + r + 1)] - row[Math.max(0, i - r)]
        }
    }
    const row = new Uint8Array(Math.max(w, h))
    for (let pass = 0; pass < 3; pass++)
        for (let c = 0; c < 3; c++) {
            for (let y = 0; y < h; y++) line(y * w * 4 + c, 4, w)
            for (let x = 0; x < w; x++) line(x * 4 + c, w * 4, h)
        }
}

/**
 * Fills the frame with a blurred, masked picture. Canvas filters do not exist on every
 * phone, so the blur is done by hand, on a copy just large enough for what the blur leaves.
 */
export const drawBackdrop = (ctx: CanvasRenderingContext2D, w: number, h: number, picture?: Picture, moving = false) => {
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    if (picture) {
        const [pw, ph] = size(picture)
        if (pw && ph) {
            const s = Math.max(w / pw, h / ph)
            const at = [(w - pw * s) / 2, (h - ph * s) / 2, pw * s, ph * s] as const
            const { pvBlur } = settings
            ctx.imageSmoothingQuality = 'high'
            if (pvBlur <= 0.01) ctx.drawImage(picture, ...at)
            else {
                // MMW4A's radius, in pixels of the picture
                const radius = Math.max(1, Math.round(pvBlur * Math.min(pw, ph) * 0.1))
                const shrink = Math.max(1, radius / 4, pw / 1280)
                const now = [picture, pvBlur]
                if (moving || now.some((v, i) => v !== key[i])) {
                    small.width = Math.max(4, Math.round(pw / shrink))
                    small.height = Math.max(4, Math.round(ph / shrink))
                    const c = small.getContext('2d', { willReadFrequently: true })!
                    c.imageSmoothingQuality = 'high'
                    c.fillRect(0, 0, small.width, small.height)
                    c.drawImage(picture, 0, 0, small.width, small.height)
                    const pixels = c.getImageData(0, 0, small.width, small.height)
                    soften(pixels.data, small.width, small.height, Math.max(1, Math.round(radius / shrink)))
                    c.putImageData(pixels, 0, 0)
                    key = moving ? [] : now
                }
                ctx.drawImage(small, ...at)
            }
        }
    }
    ctx.globalAlpha = settings.pvMaskAlpha
    ctx.fillStyle = settings.pvMask
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = 1
}
