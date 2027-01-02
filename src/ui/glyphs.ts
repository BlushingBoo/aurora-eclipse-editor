/**
 * Pictures for what has no texture of its own, drawn on 32 units to sit next to those that do.
 * Lines take the text color; b(lue) stands for notes, g(old) and r(ed) pick out the part that matters.
 */
const NOTE = (x: number, y: number, r: number) => `<circle class="b" cx="${x}" cy="${y}" r="${r}"/>`
const RING = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}"/>`
const line = (d: string, cls = '') => `<path ${cls && `class="${cls}" `}d="${d}"/>`
const CLIPBOARD = '<rect x="4" y="6" width="24" height="23" rx="3"/><rect class="g" x="10.5" y="2.5" width="11" height="7" rx="2"/>'
const BRACKETS = 'M9 5H4v22h5M23 5h5v22h-5'
const CURSOR = (x: number, y: number) => `<path class="w" d="M${x} ${y}v13l3.3-3 2.2 4.8 2.7-1.2-2.2-4.800h4.500z"/>`
const STACK = (y: number, cls = '') => line(`M16 ${y}l12 6-12 6-12-6z`, cls)

const GLYPHS = {
    cut: line('M10 3l9.5 17M22 3l-9.5 17') + '<circle class="r" cx="8.5" cy="24" r="4.5"/><circle class="r" cx="23.5" cy="24" r="4.5"/>',
    copy: line('M10 22H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v3') + '<rect class="b" x="11" y="9" width="17" height="20" rx="2"/>' + line('M15.5 16h8M15.5 22h8'),
    paste: CLIPBOARD + line('M16 13v12M10.5 19.5 16 25l5.5-5.5', 'bl'),
    duplicate: RING(11, 11, 8) + NOTE(20, 20, 9) + line('M20 15.500v9M15.5 20h9'),
    flip: line('M4 10h22M20 4l6 6-6 6', 'bl') + line('M28 22H6M12 16l-6 6 6 6'),
    flip_paste: CLIPBOARD + line('M9 15h13M18.5 11.5 22 15l-3.5 3.5', 'bl') + line('M23 23H10M13.5 19.5 10 23l3.5 3.5'),
    flip_duplicate: RING(8, 21, 6) + NOTE(24, 21, 6) + line('M7 10C10 3 21 3 24.5 9.500M25.5 3.500v6.500H19', 'gl'),
    mirror: line('M16 3v3.500M16 11v3.500M16 19v3.500M16 27v2', 'gl') + line('M11 8v16L2.5 24z', 'b') + line('M21 8v16l8.5 0z'),
    clamp: line('M2 16h7M5.5 11.5 10 16l-4.5 4.500M30 16h-7M26.5 11.5 22 16l4.5 4.5') + NOTE(16, 16, 3.5) + line('M12 5h8M12 27h8', 'gl'),
    spread: line('M10 16H3M7 11.5 2.5 16 7 20.500M22 16h7M25 11.500l4.5 4.5-4.5 4.5') + NOTE(16, 16, 3.5) + line('M3 5h26M3 27h26', 'gl'),
    align: line('M4 28 28 4', 'gl') + NOTE(7, 25, 4) + NOTE(16, 16, 4) + NOTE(25, 7, 4),
    quantize: line('M3 6h26M3 26h26') + line('M3 16h26', 'gl') + NOTE(16, 16, 6),
    undo: line('M11 4 4 11l7 7M4 11h15a8.5 8.5 0 0 1 0 17h-8'),
    redo: line('M21 4l7 7-7 7M28 11H13a8.5 8.5 0 0 0 0 17h8'),
    presets: '<rect x="3" y="3" width="11" height="11" rx="2"/><rect x="18" y="3" width="11" height="11" rx="2"/><rect x="3" y="18" width="11" height="11" rx="2"/>' + line('M19 17h9v12l-4.500-3.500L19 29z', 'g'),
    select_all: '<rect class="dash" x="3" y="3" width="26" height="26" rx="1"/>' + NOTE(11, 11, 3.5) + NOTE(21, 11, 3.5) + NOTE(11, 21, 3.5) + NOTE(21, 21, 3.5),
    estimate: line('M12 3h8l5.5 26h-19zM8.5 21h15') + line('M16 21 26 7', 'gl') + '<circle class="g" cx="22.5" cy="12" r="2.5"/>',
    layer: STACK(2) + STACK(16, 'b') + line('M4 14v3M28 14v3'),
    group: line(BRACKETS, 'gl') + NOTE(11.5, 16, 4) + NOTE(20.5, 16, 4),
    ungroup: line(BRACKETS) + NOTE(11.5, 16, 4) + NOTE(20.5, 16, 4) + line('M7 28 25 4', 'rl'),
    next: STACK(2) + line('M16 17v12M10 23.500l6 6 6-6', 'bl'),
    prev: STACK(18) + line('M16 15V3M10 8.500l6-6 6 6', 'bl'),
    all: line('M2 16s5-9.5 14-9.500S30 16 30 16s-5 9.5-14 9.500S2 16 2 16z') + RING(16, 16, 4.5),
    all_on: line('M2 16s5-9.5 14-9.500S30 16 30 16s-5 9.5-14 9.500S2 16 2 16z') + NOTE(16, 16, 5),
    menu: line('M13 7h16M13 16h16M13 25h16') + [7, 16, 25].map((y) => `<rect class="b" x="3" y="${y - 2.5}" width="5" height="5" rx="1"/>`).join(''),
    'sel-add': CURSOR(4, 8) + line('M23 7v12M17 13h12', 'gr'),
    'sel-toggle': CURSOR(4, 8) + line('M23.5 5v9M19 9.5h9', 'gl') + line('M19 23h9', 'gl'),
    'sel-remove': CURSOR(4, 8) + line('M17.5 13h11', 'rl'),
    'sel-box': '<rect class="dash" x="3" y="3" width="23" height="21" rx="1"/>' + NOTE(11, 11, 3.5) + CURSOR(17, 14),
    'sel-group': line(BRACKETS, 'gl') + CURSOR(12, 8),
    'sel-group-toggle': line(BRACKETS, 'gl') + line('M16 7v9M11.5 11.500h9M11.5 22.500h9'),
    'win-none': line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19') + line('M16 22V11.5M12.5 15 16 11.5l3.5 3.5', 'rl'),
    'flick-none': line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19') + '<path class="p" d="M16 10.5c3 3 4 5 4 7a4 4 0 0 1-8 0c0-2 1-4 4-7z"/>',
    'tick-none': line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19') + '<circle class="gr" cx="16" cy="16.5" r="4"/>',
    'plain-none': line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19') + line('M16 12v9M11.5 16.5h9', 'gr'),
    'sfx-0': line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19') + '<path class="o" d="M11 14.5h2.5l3.5-3v10l-3.5-3H11z"/>' + line('M20 14.5v4', 'gl'),
    'sfx-edit': '<path class="o" d="M2 9h4.5L13 3.5v17L6.5 15H2z"/>' + line('M17 8.5a5 5 0 0 1 0 7', 'gl') + line('M14 29l1-4.5L25.5 14l3.5 3.5L18.5 28z'),
    reset: line('M27 5v8h-8M26.5 13A11.5 11.5 0 1 0 27.5 19'),
    delete: line('M4 8h24M12 8V4h8v4M7 8l1.5 20h15L25 8M13 13.500v9M19 13.500v9', 'rl'),
    unmark: '<path class="g" d="M5 4h22a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H16l-7 7v-7H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/>' + line('M11.5 8.500l9 9M20.5 8.500l-9 9', 'd'),
    wp: line('M8 3v26') + line('M8 4h18l-5 6.5 5 6.500H8z', 'g'),
} as const
export type GlyphName = keyof typeof GLYPHS

export const glyph = (name: GlyphName) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', '0 0 32 32')
    s.setAttribute('class', 'glyph')
    s.setAttribute('aria-hidden', 'true')
    s.innerHTML = GLYPHS[name]
    return s
}
