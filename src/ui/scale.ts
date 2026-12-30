/** Sizes are drawn for a phone of 384 × 680. On smaller screens the controls shrink along, down to this. */
const LEAST = 0.66

let scale = 1
/** How much smaller buttons and fans are than designed. The style sheet knows it as --u. */
export const uiScale = () => scale

export const scaleFor = (width: number, height: number, docksBelow: boolean) => {
    const [w, h] = docksBelow ? [384, 680] : [640, 384]
    return Math.round(Math.max(LEAST, Math.min(1, width / w, height / h)) * 100) / 100
}
export const fitControls = (docksBelow: boolean) => {
    scale = scaleFor(innerWidth, innerHeight, docksBelow)
    document.documentElement.style.setProperty('--u', String(scale))
}
