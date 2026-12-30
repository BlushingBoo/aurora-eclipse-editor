/**
 * A clock for pictures. The audio clock moves in jumps of a whole buffer, which on
 * phones is longer than a frame, so whatever is drawn by it stutters however fast the
 * drawing is. This one runs with the frames and lets the audio clock correct it slowly.
 */
export class SteadyClock {
    private last?: { at: number; time: number }
    reset() {
        this.last = undefined
    }
    /** `at` is the time of the frame in ms, `heard` what the audio clock says, in seconds. */
    read(at: number, heard: number, rate: number) {
        const { last } = this
        let time = heard
        if (last && at >= last.at) {
            const passed = (at - last.at) / 1000
            const guess = last.time + passed * rate
            const off = heard - guess
            // Far off means that something happened: a seek, or a page that was in the background
            if (Math.abs(off) < 0.08 * Math.max(1, rate)) time = Math.max(last.time, guess + off * (1 - Math.exp(-passed / 0.25)))
        }
        this.last = { at, time }
        return time
    }
}
