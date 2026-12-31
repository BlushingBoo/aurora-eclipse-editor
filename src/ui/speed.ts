const [SLOW, FAST] = [0.25, 2]
/** The stretch of a slider that means normal speed, much wider than that of any other speed, so that it is easy to get back to. */
const HOLD = 0.16
const START = ((1 - SLOW) / (FAST - SLOW)) * (1 - HOLD)

export const nearSpeed = (v: number) => Math.min(FAST, Math.max(SLOW, Math.round(v * 20) / 20))
/** Always with both decimals, so that the text keeps still while the slider moves. */
export const times = (v: number) => v.toFixed(2) + '×'

/** Playback speeds on a slider from 0 to 1. */
export const speedToPart = (v: number) => (v === 1 ? START + HOLD / 2 : ((v - SLOW) / (FAST - SLOW)) * (1 - HOLD) + (v > 1 ? HOLD : 0))
export const partToSpeed = (p: number) => {
    if (p >= START && p <= START + HOLD) return 1
    const v = SLOW + ((p > START ? p - HOLD : p) / (1 - HOLD)) * (FAST - SLOW)
    return nearSpeed(v)
}
