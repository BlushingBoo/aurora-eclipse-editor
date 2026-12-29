import { settings } from '../store/settings'

type Picture = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
const size = (p: Picture) =>
    p instanceof HTMLVideoElement ? [p.videoWidth, p.videoHeight] : p instanceof HTMLImageElement ? [p.naturalWidth, p.naturalHeight] : [p.width, p.height]

const small = document.createElement('canvas')
let key: unknown[] = []

/**
 * Fills the frame with a blurred, masked picture. Blur is a shrink and a smooth
 * enlarge, because canvas filters do not exist on every phone.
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
                const target = Math.max(6, Math.round(320 * (1 - pvBlur) ** 2.2))
                const now = [picture, target]
                if (moving || now.some((v, i) => v !== key[i])) {
                    small.width = target
                    small.height = Math.max(4, Math.round((target * ph) / pw))
                    const c = small.getContext('2d')!
                    c.imageSmoothingQuality = 'high'
                    c.drawImage(picture, 0, 0, small.width, small.height)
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
