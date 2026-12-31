const [SLOW, FAST] = [0.25, 2]

export const nearSpeed = (v: number) => Math.min(FAST, Math.max(SLOW, Math.round(v * 20) / 20))
/** Always with both decimals, so that the text keeps still while the slider moves. */
export const times = (v: number) => v.toFixed(2) + '×'

/** Playback speeds on a slider from 0 to 1. */
export const speedToPart = (v: number) => (v - SLOW) / (FAST - SLOW)
export const partToSpeed = (p: number) => nearSpeed(SLOW + p * (FAST - SLOW))
