/** Reads a number the way people type it, with a comma or a real minus sign too. */
export const readNumber = (s: string) => {
    const v = s.trim().replace(',', '.').replace(/[−–]/, '-')
    return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(v) ? +v : NaN
}
