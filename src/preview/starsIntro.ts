/**
 * The "Ensemble Stars" intro slide of the video export: black stage, spotlight,
 * jacket over a colored triangle, difficulty pill, title and credits. Times,
 * proportions and colors are those of MMW4A's ScorePreviewWindow.cpp.
 */
import type { Intro } from './video'

export const TIERS = ['', 'Easy', 'Normal', 'Hard', 'Expert', 'Special'] as const
const FONT = '"Noto Sans", "Noto Sans JP", "Noto Sans KR", system-ui, sans-serif'

type Stop = [at: number, color: string]
const LOOKS: Record<string, { fill: Stop[]; across?: boolean; border: string; stroke: string; spark: string }> = {
    Easy: { fill: [[0, '#6ad8ff'], [0.5, '#47c2f8'], [1, '#2ba8e8']], border: 'rgba(135,195,225,.9)', stroke: 'rgba(26,110,168,.92)', spark: 'rgba(255,255,255,.85)' },
    Normal: { fill: [[0, '#ffd452'], [0.5, '#ffb31c'], [1, '#f0900e']], border: 'rgba(218,178,108,.9)', stroke: 'rgba(168,92,0,.92)', spark: 'rgba(255,252,230,.88)' },
    Hard: { fill: [[0, '#ff5274'], [0.5, '#f22752'], [1, '#d9123e']], border: 'rgba(210,128,148,.9)', stroke: 'rgba(142,11,44,.92)', spark: 'rgba(255,238,242,.85)' },
    Expert: { fill: [[0, '#fff4b8'], [0.28, '#d8faf2'], [0.56, '#f4f1ff'], [0.82, '#f5ccf0'], [1, '#ffbdd8']], across: true, border: 'rgba(145,152,178,.88)', stroke: 'rgba(72,102,148,.92)', spark: 'rgba(255,255,255,.88)' },
    Special: { fill: [[0, '#ffc478'], [0.28, '#ff96ae'], [0.55, '#ffedf1'], [0.8, '#ffa3c4'], [1, '#ff8aa8']], across: true, border: 'rgba(212,138,154,.9)', stroke: 'rgba(184,56,88,.92)', spark: 'rgba(255,248,225,.92)' },
}

const clamp = (v: number) => Math.min(1, Math.max(0, v))
const outCubic = (v: number) => 1 - (1 - v) ** 3
const inOut = (v: number) => (v < 0.5 ? 2 * v * v : 1 - (2 - 2 * v) ** 2 / 2)

const phases = (length: number) => {
    const fadeOut = Math.min(0.45, length * 0.18)
    const slide = Math.min(0.58, length * 0.2)
    return { fadeIn: Math.min(0.42, length * 0.16), slide, slideFor: Math.min(0.9, length * 0.3), fadeOut, end: Math.max(slide + 0.15, length - fadeOut) }
}
/** Whether the slide has begun to clear, so that the stage shows through. */
export const starsLift = (o: Intro, t: number) => t > phases(o.seconds).end

let light: HTMLCanvasElement | undefined
/** Soft light from the top center: a wide cone, a wash around the jacket and a bright core. */
const spotlight = () => {
    if (light) return light
    const [w, h] = [480, 270]
    light = document.createElement('canvas')
    light.width = w
    light.height = h
    const c = light.getContext('2d')!
    const img = c.createImageData(w, h)
    const along = (stops: [number, number][]) => (u: number) => {
        const i = stops.findIndex((s) => s[0] >= u)
        if (i < 0) return 0
        if (!i) return stops[0][1]
        const [[a, x], [b, y]] = [stops[i - 1], stops[i]]
        return x + ((y - x) * (u - a)) / (b - a)
    }
    const cone = along([[0, 0.42], [0.22, 0.24], [0.5, 0.1], [0.76, 0.03], [1, 0]])
    const wash = along([[0, 0.28], [0.35, 0.12], [0.7, 0.03], [1, 0]])
    const core = along([[0, 0.62], [0.35, 0.22], [0.72, 0.04], [1, 0]])
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const [dx, py] = [x + 0.5 - w / 2, y + 0.5]
            const layers: [number, number[]][] = [
                [cone(Math.hypot(dx, (py + h * 0.04) / 1.38 - h * 0.14) / (w * 0.34)), [0.92, 0.94, 0.97]],
                [wash(Math.hypot(dx / 1.18, (py - h * 0.04) / 0.92 - h * 0.12) / (h * 0.48)), [0.95, 0.96, 0.99]],
                [core(Math.hypot(dx, py) / (w * 0.17)), [1, 1, 1]],
            ]
            let alpha = 0
            const sum = [0, 0, 0]
            for (const [a, color] of layers) {
                color.forEach((v, i) => (sum[i] = v * a + sum[i] * (1 - a)))
                alpha = a + alpha * (1 - a)
            }
            const o = (y * w + x) * 4
            if (alpha > 0.0005) img.data.set([...sum.map((v) => (v / alpha) * 255), alpha * 255], o)
        }
    c.putImageData(img, 0, 0)
    return light
}

const sparkle = (c: CanvasRenderingContext2D, x: number, y: number, r: number) => {
    c.beginPath()
    c.moveTo(x, y - r)
    for (const [ex, ey] of [[r, 0], [0, r], [-r, 0], [0, -r]]) c.quadraticCurveTo(x, y, x + ex, y + ey)
    c.fill()
}
const drawPill = (c: CanvasRenderingContext2D, cx: number, cy: number, h: number, tier: string, level: string) => {
    const look = LOOKS[tier]
    const [, base, plus] = /^(.*?)(\+?)$/.exec(level.trim())!
    const size = Math.max(12, h * 0.56)
    c.font = `700 ${size}px ${FONT}`
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    const text = 'Level ' + (base || '-')
    const wide = c.measureText(text).width
    const w = Math.max(h * 3.35, wide + h * 1.42)
    const [x, y] = [cx - w / 2, cy - h / 2]
    if (look) {
        const g = look.across ? c.createLinearGradient(x, y, x + w * 0.98, y + h * 0.62) : c.createLinearGradient(0, y, 0, y + h)
        for (const [at, color] of look.fill) g.addColorStop(at, color)
        c.save()
        c.beginPath()
        c.roundRect(x, y, w, h, h / 2)
        c.fillStyle = g
        c.fill()
        c.clip()
        c.fillStyle = 'rgba(255,255,255,.22)'
        c.fillRect(x, y, w, h * 0.44)
        c.fillStyle = look.spark
        sparkle(c, x + h * 0.42, cy - h * 0.04, h * 0.22)
        sparkle(c, x + h * 0.62, cy + h * 0.16, h * 0.11)
        c.restore()
        c.beginPath()
        c.roundRect(x, y, w, h, h / 2)
        c.strokeStyle = look.border
        c.lineWidth = Math.max(1.6, h * 0.062)
        c.stroke()
    }
    const left = cx - wide / 2 + h * 0.04
    // The plus hangs at the top right without pushing the text aside
    const cross = () => {
        const arm = size * 0.26
        const [px, py] = [left + wide + size * 0.27, cy - size * 0.42]
        c.beginPath()
        c.moveTo(px - arm, py)
        c.lineTo(px + arm, py)
        c.moveTo(px, py - arm)
        c.lineTo(px, py + arm)
        c.stroke()
    }
    c.lineCap = 'round'
    if (look) {
        c.strokeStyle = look.stroke
        c.lineWidth = Math.max(3, size * 0.2)
        c.strokeText(text, left, cy + size * 0.05)
        if (plus) {
            c.lineWidth = size * 0.29
            cross()
        }
    }
    c.fillStyle = c.strokeStyle = '#fff'
    c.fillText(text, left, cy + size * 0.05)
    if (plus) {
        c.lineWidth = size * 0.125
        cross()
    }
}

let layer: HTMLCanvasElement | undefined
export const drawStars = (ctx: CanvasRenderingContext2D, w: number, h: number, o: Intro, t: number) => {
    const p = phases(o.seconds)
    const shown = inOut(clamp(t / p.fadeIn))
    const leaving = clamp((t - p.end) / p.fadeOut)
    const black = 1 - clamp((t - p.end) / Math.max(0.05, p.fadeOut * 0.44))
    const front = shown * (1 - inOut(leaving))
    ctx.save()
    ctx.globalAlpha = black
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = shown * black
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(spotlight(), 0, 0, w, h)

    const side = h * 0.412
    const [x, y] = [(w - side) / 2, h * 0.158]
    const triangle = (c: CanvasRenderingContext2D, ...pts: [number, number][]) => {
        c.beginPath()
        for (const q of pts) c.lineTo(...q)
        c.fill()
    }
    if (t >= p.slide) {
        const shift = side * 0.066 * outCubic(clamp((t - p.slide) / p.slideFor))
        ctx.globalAlpha = 1 - clamp((t - p.end) / Math.max(0.04, p.fadeOut * 0.27))
        ctx.fillStyle = o.accent
        triangle(ctx, [x - shift, y - shift + side], [x - shift, y - shift], [x - shift + side, y - shift])
    }

    // The rest fades as one picture, or overlaps would show through each other
    layer ??= document.createElement('canvas')
    if (layer.width !== w || layer.height !== h) Object.assign(layer, { width: w, height: h })
    const c = layer.getContext('2d')!
    c.clearRect(0, 0, w, h)
    if (o.cover) {
        const cut = Math.min(o.cover.width, o.cover.height)
        c.imageSmoothingQuality = 'high'
        c.drawImage(o.cover, (o.cover.width - cut) / 2, (o.cover.height - cut) / 2, cut, cut, x, y, side, side)
    } else {
        c.fillStyle = '#181e2e'
        c.fillRect(x, y, side, side)
        c.globalAlpha = 0.45
        c.fillStyle = o.accent
        triangle(c, [x, y + side], [x + side, y + side], [x + side, y + side * 0.35])
        c.globalAlpha = 1
    }
    if (leaving > 0) {
        c.fillStyle = `rgba(255,255,255,${outCubic(clamp(leaving * 1.4)) * 0.72})`
        c.fillRect(x, y, side, side)
    }
    const pill = !!(LOOKS[o.tier] || o.level.trim())
    if (pill) drawPill(c, w / 2, h * 0.646, h * 0.056, o.tier, o.level)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillStyle = '#fff'
    c.font = `700 ${h * 0.055}px ${FONT}`
    c.fillText(o.title || 'Untitled', w / 2, h * (pill ? 0.722 : 0.676), w * 0.86)
    c.fillStyle = 'rgba(245,245,250,.95)'
    c.font = `600 ${h * 0.032}px ${FONT}`
    o.credits.split('\n').forEach((line, i) => {
        const at = h * (pill ? 0.794 : 0.748) + h * 0.043 * (i + 0.5)
        if (at < h * 0.95) c.fillText(line, w / 2, at, w * 0.86)
    })
    ctx.globalAlpha = front
    if (front > 0.002) ctx.drawImage(layer, 0, 0)
    ctx.restore()
}
