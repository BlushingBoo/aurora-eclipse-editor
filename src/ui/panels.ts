import { readNumber } from './parse'
import { livePanel } from './livePanel'
import { marked } from './dialButton'
import { delaySlider, openSoundDelay } from './soundDelay'
import { partToSpeed, speedToPart, times } from './speed'
import { colorField } from './color'
import { Clip, clipRange } from '../editor/clip'
import { item, num } from '../model/entities'
import { checks, stats, suggestedLife } from '../model/stats'
import { Bpm, Hider, isGrouped, Note, Obj, ofKind, SpeedChange, TimeSig, TimeSkip, Waypoint } from '../model/types'
import { writeLevel } from '../model/write'
import { LANGUAGES, loadLanguage, t } from '../i18n'
import { HistoryClip, library } from '../store/library'
import { defaultColors, resetModifiers, Settings, settings } from '../store/settings'
import { NOTESKINS, PREVIEW_NOTESKINS, RES, STAGESKINS } from '../timeline/sprites'
import type { App } from './app'
import { picture } from './picture'
import { clipPicture, PICTURE_HEIGHT, PICTURE_WIDTH } from './clipPicture'
import { ask, askText, button, entry, h, iconButton, pickFile, toast } from './dom'
import { exportPanel } from './exportPanel'
import { openSfxDefaults } from './sfxDefaults'
import { sonolusPanel } from './sonolusPanel'

export type PanelId =
    | 'menu' | 'chartMenu' | 'chart' | 'properties' | 'layers' | 'moveLayer' | 'waypoints' | 'presets' | 'stats' | 'comments'
    | 'settings' | 'preview' | 'files' | 'sonolus' | 'live' | 'export' | 'bpm' | 'playback'

export interface Panel {
    title: () => string
    body: (app: App) => (Node | string | false | null | undefined)[]
    /** What makes the content outdated. */
    refresh?: ('score' | 'select' | 'view' | 'file')[]
}

// ---- fields ---------------------------------------------------------------

export const field = (label: string, control: Node, wide = false) => h('label', { className: 'field' + (wide ? ' wide' : '') }, h('span', {}, label), control)

export const check = (label: string, value: boolean, set: (v: boolean) => void) => {
    const i = h('input', { type: 'checkbox', checked: value })
    i.onchange = () => set(i.checked)
    return h('label', { className: 'field check' }, h('span', {}, label), i)
}
export const number = (value: number | undefined, set: (v: number) => void, o: { min?: number; max?: number; step?: number } = {}) => {
    const show = (v: number) => String(+v.toFixed(4))
    let shown = value === undefined ? '' : show(value)
    const i = entry({ inputMode: 'decimal', value: shown })
    const commit = () => {
        const v = readNumber(i.value)
        if (i.value === shown) return
        if (!Number.isFinite(v)) return void (i.value = shown)
        const next = Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v))
        i.value = shown = show(next)
        set(next)
    }
    i.onchange = i.onblur = commit
    i.onkeydown = (e) => {
        const by = { ArrowUp: 1, ArrowDown: -1 }[e.key]
        if (!by) return
        e.preventDefault()
        i.value = show((readNumber(i.value) || 0) + by * (o.step ?? 1))
        commit()
    }
    return i
}
/** Many phones leave the minus off their number keys, so fields that go below zero bring their own. */
export const withSign = (i: HTMLInputElement) => {
    const flip = button('±', () => {
        i.value = /^\s*[-−–]/.test(i.value) ? i.value.replace(/^\s*[-−–]\s*/, '') : '-' + (i.value.trim() === '0' ? '' : i.value.trim())
        if (document.activeElement === i) i.setSelectionRange(i.value.length, i.value.length)
        else if (Number.isFinite(readNumber(i.value))) i.dispatchEvent(new Event('change'))
        else i.focus()
    })
    flip.setAttribute('aria-label', '+/−')
    // The keyboard stays up
    flip.onpointerdown = flip.onmousedown = (e) => e.preventDefault()
    return h('div', { className: 'signed' }, i, flip)
}
export const text = (value: string, set: (v: string) => void, placeholder = '') => {
    const i = entry({ value, placeholder })
    i.onchange = () => set(i.value)
    return i
}
export const select = <T extends string | number>(options: readonly (readonly [T, string])[], value: T | undefined, set: (v: T) => void) => {
    const s = h('select', {}, ...options.map(([v, label]) => h('option', { value: String(v), selected: v === value }, label)))
    if (value === undefined) s.selectedIndex = -1
    s.onchange = () => set(options[s.selectedIndex][0])
    return s
}
export const slider = (value: number, min: number, max: number, step: number, set: (v: number) => void, show = (v: number) => String(+v.toFixed(2)), mark?: number) => {
    const out = h('output', {}, show(value))
    const i = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) })
    i.oninput = () => {
        out.textContent = show(+i.value)
        set(+i.value)
    }
    return h('div', { className: 'ranged' }, mark === undefined ? i : marked(i, (mark - min) / (max - min)), out)
}
export const percent = (v: number) => Math.round(v * 100) + '%'
export const heading = (s: string) => h('h3', {}, s)
const hint = (s: string) => h('p', { className: 'hint' }, s)
const setting = <K extends keyof Settings>(k: K) => (v: Settings[K]) => void ((settings as Settings)[k] = v)

const jump = (app: App, tick: number, name: string, sub: string, img?: string, onclick?: () => void) =>
    h(
        'button',
        { type: 'button', className: 'item', onclick: () => (app.seek(tick), app.hear(tick), app.view.reveal(tick), onclick?.()) },
        img ? picture(RES + img) : false,
        h('span', { className: 'main', style: 'line-height:36px' }, name),
        h('small', {}, sub),
    )
const beatOf = (app: App, tick: number) => {
    const m = app.editor.timing.measureAt(tick)
    return `${m}:${+((tick - app.editor.timing.measureToTick(m)) / 480 + 1).toFixed(2)}`
}

const tile = (app: App, id: PanelId, label: string) => button(label, () => app.openPanel(id))
/** A setting as a small button. What it does in full is in its tooltip. */
const toggle = (k: 'waveform' | 'hearSong' | 'simlines' | 'hitboxes' | 'overlapGlow', label: string, full: string) => {
    const b = button(label, () => {
        settings[k] = !settings[k]
        show()
    }, 'toggle')
    b.title = full
    const show = () => b.setAttribute('aria-pressed', String(settings[k]))
    show()
    return b
}
const pasteClip = (app: App) => (clip: Clip) => {
    app.editor.startPaste(false, clip)
    if (settings.portrait) app.closePanel()
}
/** What was copied or cut lately, to paste again or to keep as a preset. */
const copyHistory = (app: App, kept: () => void) => {
    const list = h('div', { className: 'list clips' })
    const urls: string[] = []
    const forget = () => urls.splice(0).forEach((u) => URL.revokeObjectURL(u))
    app.onPanelClose(forget)
    const show = (c: HistoryClip) => {
        const img = h('img', { alt: '', width: PICTURE_WIDTH, height: PICTURE_HEIGHT })
        // Those from before there were pictures get one now
        void Promise.resolve(c.picture ?? clipPicture(c.clip)).then((b) => {
            if (!b) return
            urls.push((img.src = URL.createObjectURL(b)))
        }, () => undefined)
        return img
    }
    const keep = async (clip: Clip) => {
        const name = (await askText(t('web_preset_name'), t('name'), t('create_preset'), t('cancel'))).trim()
        if (!name) return
        await library.addPreset(name, clip)
        toast(t('web_preset_made'))
        kept()
    }
    const fill = async () => {
        const clips = await library.clips()
        forget()
        list.replaceChildren(
            ...clips.map((c) => {
                const [from, to] = clipRange(c.clip)
                const paste = () => pasteClip(app)(c.clip)
                return h('div', { className: 'clip' },
                    h('button', { type: 'button', className: 'shot', title: t('paste'), aria: { label: t('paste') }, onclick: paste }, show(c)),
                    h('span', { className: 'main' }, `${c.clip.objs.length} (${from} … ${to})`),
                    h('small', {}, new Date(c.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
                    iconButton('preset', t('create_preset'), () => void keep(c.clip)),
                    iconButton('pin', t('web_pin'), () => void library.setClips(clips.map((x) => (x === c ? { ...x, pinned: !x.pinned } : x))).then(fill), c.pinned ? 'on' : ''),
                    iconButton('trash', t('remove'), () => void library.setClips(clips.filter((x) => x !== c)).then(fill)))
            }),
            ...(clips.length ? [] : [hint(t('web_no_history'))]),
        )
    }
    void fill()
    return list
}

// ---- properties -------------------------------------------------------------

const FLICKS = ['none', 'up', 'left', 'down', 'right'] as const
export const sfxOptions = (): [Note['sfx'], string][] => [[0, t('web_default')], [1, t('web_mute')], [2, 'Alt 2'], [3, 'Alt 3'], [4, 'Alt 4']]

/** The value every object agrees on, or nothing when they differ. */
export const shared = <T, V>(all: T[], get: (o: T) => V): V | undefined => (all.every((o) => get(o) === get(all[0])) ? get(all[0]) : undefined)

const properties = (app: App) => {
    const { editor } = app
    const all = editor.selected
    if (!all.length) return [hint(t('web_nothing_selected'))]
    const patch = <T extends Obj>(objs: T[], change: (o: T) => Partial<T>) =>
        editor.edit('Properties', (d) => {
            for (const o of objs) d.patch<Obj>(d.objs.get(o.id)!, change(o) as Partial<Obj>)
        })
    const every = <K extends Obj['kind']>(k: K) => (all.every((o) => o.kind === k) ? (all as Extract<Obj, { kind: K }>[]) : undefined)
    const out: Node[] = []
    if (all.length > 1) out.push(hint(`${all.length} ${t('web_selected')}`))

    const bpm = every('bpm') as Bpm[] | undefined
    if (bpm) {
        const input = number(shared(bpm, (o) => o.bpm), (v) => patch(bpm, () => ({ bpm: v })), { min: 10, max: 10000 })
        out.push(field(t('bpm'), input))
        if (bpm.length === 1)
            out.push(h('div', { className: 'row' }, button('BPM ×2', () => editor.scaleBpm(bpm[0].id, 2)), button('BPM ÷2', () => editor.scaleBpm(bpm[0].id, 0.5))))
    }
    const sig = every('sig') as TimeSig[] | undefined
    if (sig)
        out.push(
            field(
                t('time_signature'),
                h('div', { className: 'row', style: 'flex-wrap:nowrap' },
                    number(shared(sig, (o) => o.num), (v) => patch(sig, () => ({ num: Math.round(v) })), { min: 1, max: 32, step: 1 }), '/',
                    number(shared(sig, (o) => o.den), (v) => patch(sig, () => ({ den: Math.round(v) })), { min: 1, max: 64, step: 1 })),
            ),
        )
    const wp = every('wp') as Waypoint[] | undefined
    if (wp?.length === 1) out.push(field(t('name'), text(wp[0].name, (v) => patch(wp, () => ({ name: v })))))

    const speed = every('speed') as SpeedChange[] | undefined
    if (speed) {
        out.push(field(t('speed_change_speed'), withSign(number(shared(speed, (o) => o.speed), (v) => patch(speed, () => ({ speed: v }))))))
        out.push(check(t('interpolation'), !!shared(speed, (o) => o.ease), (v) => patch(speed, () => ({ ease: v }))))
        out.push(check(t('speed_addition'), !!shared(speed, (o) => o.add), (v) => patch(speed, () => ({ add: v }))))
    }
    const skip = every('skip') as TimeSkip[] | undefined
    if (skip) {
        out.push(field(t('time_skip_value'), withSign(number(shared(skip, (o) => o.skip), (v) => patch(skip, () => ({ skip: v }))))))
        out.push(check(t('speed_product'), !!shared(skip, (o) => o.product), (v) => patch(skip, () => ({ product: v }))))
        out.push(check(t('late'), !!shared(skip, (o) => o.late), (v) => patch(skip, () => ({ late: v }))))
    }
    const hider = every('hider') as Hider[] | undefined
    if (hider) {
        out.push(field(t('opacity') + ' %', withSign(number(shared(hider, (o) => o.opacity), (v) => patch(hider, () => ({ opacity: Math.round(v) })), { min: -100, max: 100, step: 1 }))))
        out.push(check(t('interpolation'), !!shared(hider, (o) => o.ease), (v) => patch(hider, () => ({ ease: v }))))
        out.push(check(t('opacity_multiplication'), !!shared(hider, (o) => o.mult), (v) => patch(hider, () => ({ mult: v }))))
    }
    if (all.length === 1 && (speed || skip || hider)) {
        const composed = composedValue(app, all[0])
        if (composed) out.push(field(t('web_composed'), h('output', {}, composed)))
    }

    const notes = every('note') as Note[] | undefined
    if (notes) {
        const apply = (mod: string) => editor.apply(notes.map((n) => n.id), [mod as never])
        out.push(
            field(
                t('flick_type'),
                select(FLICKS.map((f) => [f, t(f)] as const), shared(notes, (n) => n.flick), (f) => (f === 'none' ? patch(notes, () => ({ flick: 'none' as const })) : apply('flick-' + f))),
            ),
        )
        if (notes.every((n) => n.hold)) {
            const mids = notes.every((n) => n.role === 'mid')
            const kinds = (mids ? ['normal', 'hidden', 'skip'] : ['normal', 'hidden']) as Note['step'][]
            out.push(field(t('hold_type'), select(kinds.map((k) => [k, t(k)] as const), shared(notes, (n) => n.step), (k) => (k === 'normal' ? patch(notes, () => ({ step: 'normal' as const })) : apply(k)))))
        }
        out.push(
            field(
                t('shorten_early_window'),
                select([[0, t('none')], [1, t('perfect')], [2, t('great')], [3, t('good')]] as [Note['shorten'], string][], shared(notes, (n) => n.shorten), (v) =>
                    v ? apply('win-' + ['', 'perfect', 'great', 'good'][v]) : patch(notes, () => ({ shorten: 0 as const }))),
            ),
            field(t('web_sfx'), select(sfxOptions(), shared(notes, (n) => n.sfx), (v) => patch(notes, () => ({ sfx: v })))),
        )
        if (notes.every((n) => n.role === 'mid' || n.role === 'end'))
            out.push(field(t('web_connector'), select(sfxOptions(), shared(notes, (n) => n.connSfx), (v) => patch(notes, () => ({ connSfx: v })))))
        out.push(check(t('inverted_simline_behaviour'), !!shared(notes, (n) => n.invertSim), (v) => patch(notes, () => ({ invertSim: v }))))
    }

    const grouped = all.filter(isGrouped)
    if (!sig) out.push(field(t('beat'), number(shared(all, (o) => o.tick / 480), (v) => patch(all.filter((o) => o.kind !== 'sig' && !(o.kind === 'bpm' && !o.tick)), () => ({ tick: Math.round(v * 480) })), { min: 0 })))
    out.push(field(t('lane'), withSign(number(shared(all, (o) => o.lane), (v) => patch(all, () => ({ lane: v })), { min: -editor.maxLane, max: editor.maxLane, step: 0.5 }))))
    if (grouped.length === all.length) {
        out.push(field(t('layer'), select(editor.score.layers.map((l, i) => [i, l.name] as const), shared(grouped, (o) => o.layer), (i) => editor.moveToLayer(i))))
        const sub = shared(grouped, (o) => o.sub)
        if (sub) out.push(field(t('group'), h('div', { className: 'row' }, 's' + sub, button(t('ungroup'), () => editor.ungroup()))))
        out.push(
            field(
                t('note_comment'),
                select([[0, t('none')], [1, t('web_mistake')], [2, t('web_question')], [3, t('web_info')]] as [number, string][], shared(grouped, (o) => o.marker), (v) =>
                    patch(grouped, (o) => ({ marker: v, comment: v ? o.comment : '' }))),
            ),
        )
        if (shared(grouped, (o) => o.marker)) {
            const area = h('textarea', { rows: 2, value: shared(grouped, (o) => o.comment) ?? '' })
            area.onchange = () => patch(grouped, () => ({ comment: area.value }))
            out.push(field(t('note_comment'), area, true))
        }
    }
    out.push(h('div', { className: 'row end' }, button(t('delete'), () => {
        editor.remove()
        // The first tempo and time signature stay, and so does the panel then
        if (!all.some((o) => editor.score.objs.has(o.id))) app.closePanel()
    })))
    return out
}

/** What the game will actually use for a modifier inside a group. */
const composedValue = (app: App, o: Obj) => {
    if (!isGrouped(o) || (!o.sub && o.kind !== 'skip')) return
    const level = writeLevel(app.editor.score, settings.density)
    const name = o.sub ? 's' + o.sub : 'g' + app.editor.score.layers[o.layer].name
    const archetype = o.kind === 'speed' ? 'TimeScaleChange' : o.kind === 'skip' ? 'TimeSkip' : o.kind === 'hider' && o.connector ? 'ConnectorHider' : 'NoteHider'
    const e = level.entities.find((x) => x.archetype === archetype && item(x, 'group')?.ref === name && num(x, '#BEAT', -1) === o.tick / 480 && num(x, 'lane', 99) === o.lane)
    if (!e) return
    return o.kind === 'hider' ? Math.round(num(e, 'opacity', 1) * 100) + '%' : String(num(e, o.kind === 'speed' ? '#TIMESCALE' : 'skip', 0))
}

// ---- all panels -------------------------------------------------------------

export const PANELS: Record<PanelId, Panel> = {
    // Sessions, files and what stays set from one chart to the next
    menu: {
        title: () => t('web_menu'),
        refresh: ['file'],
        body: (app) => [
            h('div', { className: 'tiles' },
                button(t('new'), () => void app.newChart()),
                button(t('open'), () => void app.openChart()),
                button(t('web_save_chart'), () => void app.saveChart(), 'primary'),
                button(t('web_open_music'), () => void app.openMusic()),
                tile(app, 'files', t('open_recent')),
                tile(app, 'sonolus', t('web_sonolus')),
                tile(app, 'live', t('web_live')),
                button(`${t('web_cut_tab')}/${t('web_timing')}`, () => app.openSong()),
                ...(app.songToDownload ? [button(t('web_save_song'), () => void app.downloadSong())] : [])),
            h('div', { className: 'tiles' },
                tile(app, 'playback', t('web_playback')),
                tile(app, 'preview', t('game_preview')),
                tile(app, 'settings', t('settings'))),
            // The license asks for this link wherever the editor is hosted
            h('a', { className: 'hint', href: 'https://github.com/BlushingBoo/aurora-eclipse-editor', target: '_blank', rel: 'noopener' }, t('web_source')),
        ],
    },
    // Only what belongs to the open chart
    chartMenu: {
        title: () => t('web_chart'),
        body: (app) => [
            h('div', { className: 'tiles' },
                tile(app, 'chart', t('chart_properties')),
                tile(app, 'properties', t('note_properties')),
                tile(app, 'layers', t('layers')),
                tile(app, 'waypoints', t('waypoints')),
                tile(app, 'presets', t('presets')),
                tile(app, 'stats', t('statistics')),
                tile(app, 'comments', t('web_comments')),
                tile(app, 'export', t('web_export_video')),
                button(t('web_screenshot'), () => void app.screenshot())),
            heading(t('timeline')),
            h('div', { className: 'toggles' },
                toggle('waveform', t('web_tg_waveform'), t('draw_waveform')),
                toggle('simlines', t('web_tg_simlines'), t('web_simlines')),
                toggle('overlapGlow', t('web_tg_overlaps'), t('draw_note_overlap_glow')),
                toggle('hitboxes', t('web_tg_hitboxes'), t('draw_hitboxes')),
                toggle('hearSong', t('web_tg_hear'), t('web_hear'))),
        ],
    },
    chart: {
        title: () => t('chart_properties'),
        refresh: ['score', 'file'],
        body: (app) => {
            const { editor, session } = app
            return [
                field(t('name'), text(editor.fileName, (v) => app.rename(v))),
                field(
                    t('life'),
                    h('div', { className: 'row', style: 'flex-wrap:nowrap' },
                        number(editor.score.life, (v) => editor.edit('Hitpoints', (d) => (d.life = Math.round(v))), { min: 1, max: 1000, step: 1 }),
                        iconButton('refresh', t('recalculate_hitpoints'), () => editor.edit('Hitpoints', (d) => (d.life = suggestedLife(editor.score, editor.timing))))),
                ),
                heading(t('audio')),
                field(t('music_file'), button(session.musicName ?? t('web_open_music'), () => void app.openMusic())),
                field(t('music_offset') + ' (ms)', withSign(number(editor.score.musicOffset, (v) => editor.edit('Music offset', (d) => (d.musicOffset = v))))),
                h('div', { className: 'row' }, button(`${t('web_cut_tab')}/${t('web_timing')}`, () => app.openSong())),
            ]
        },
    },
    properties: { title: () => t('note_properties'), refresh: ['score', 'select'], body: properties },
    layers: {
        title: () => t('layers'),
        refresh: ['score', 'view'],
        body: (app) => {
            const { editor } = app
            const { layers } = editor.score
            const cur = layers[editor.layer]
            const last = layers.length - 1
            return [
                h('div', { className: 'list' },
                    ...layers.map((l, i) =>
                        h('div', { className: 'item' + (i === editor.layer ? ' on' : '') },
                            h('button', { type: 'button', className: 'main', onclick: () => editor.setLayer(i) }, l.name),
                            h('small', {}, l.speed),
                            iconButton(l.hidden ? 'eyeoff' : 'eye', t(l.hidden ? 'layer_show' : 'layer_hide'), () => editor.patchLayer(i, { hidden: !l.hidden })))),
                ),
                h('div', { className: 'row' },
                    iconButton('plus', t('create_layer'), () => editor.setLayer(editor.addLayer('layer ' + (layers.length + 1)))),
                    iconButton('up', t('layer_up'), () => editor.moveLayer(editor.layer, -1), editor.layer ? '' : 'off'),
                    iconButton('down', t('layer_down'), () => editor.moveLayer(editor.layer, 1), editor.layer < last ? '' : 'off'),
                    iconButton('merge', t('layer_merge'), () => editor.dropLayer(editor.layer, true), editor.layer ? '' : 'off'),
                    iconButton('trash', t('layer_delete'), () => {
                        if (last) void ask(t('web_delete_layer_ask'), t('delete'), t('cancel')).then((ok) => ok && editor.dropLayer(editor.layer, false))
                    }, last ? '' : 'off')),
                heading(t('layer_properties')),
                field(t('name'), text(cur.name, (v) => editor.patchLayer(editor.layer, { name: v }))),
                field(t('player_speed_override'), (() => {
                    const i = text(cur.speed, (v) => {
                        const n = parseFloat(v)
                        editor.patchLayer(editor.layer, { speed: n > 0 ? String(Math.min(20, Math.max(1, n))) : '' })
                    }, '–')
                    i.inputMode = 'decimal'
                    return i
                })()),
                check(t('show_all_layers'), editor.showAll, () => editor.toggleShowAll()),
            ]
        },
    },
    moveLayer: {
        title: () => t('layer'),
        refresh: ['score'],
        body: (app) => {
            const { editor } = app
            const move = (i: number) => {
                editor.moveToLayer(i)
                app.closePanel()
            }
            return [
                h('div', { className: 'list' }, ...editor.score.layers.map((l, i) => h('button', { type: 'button', className: 'item', onclick: () => move(i) }, l.name))),
                button(t('create_layer'), () => move(editor.addLayer('layer ' + (editor.score.layers.length + 1)))),
            ]
        },
    },
    waypoints: {
        title: () => t('waypoints'),
        refresh: ['score'],
        body: (app) => {
            const all = ofKind(app.editor.score, 'wp').sort((a, b) => a.tick - b.tick)
            return [
                h('div', { className: 'list' }, ...all.map((w) => jump(app, w.tick, w.name || '—', beatOf(app, w.tick)))),
                button(t('create_waypoint'), () => app.editObject(app.editor.placeTiming('wp', app.editor.cursor, -6))),
            ]
        },
    },
    presets: {
        title: () => t('presets'),
        body: (app) => {
            const box = h('div', { className: 'list' })
            const find = entry({ placeholder: t('search'), aria: { label: t('search') }, oninput: () => void fill() })
            const paste = pasteClip(app)
            const fill = async () => {
                const presets = await library.presets()
                const wanted = find.value.trim().toLowerCase()
                const found = presets.filter((p) => p.name.toLowerCase().includes(wanted))
                find.hidden = !presets.length
                box.replaceChildren(
                    ...found.map((p) =>
                        h('div', { className: 'item' },
                            h('button', { type: 'button', className: 'main', onclick: () => paste(p.clip) }, p.name),
                            h('small', {}, String(p.clip.objs.length)),
                            iconButton('trash', t('remove'), () => void library.setPresets(presets.filter((x) => x !== p)).then(fill)))),
                    ...(found.length ? [] : [hint(t(presets.length ? 'web_no_match' : 'no_presets'))]),
                )
            }
            void fill()
            const name = entry({ placeholder: t('name') })
            const save = async () => {
                const clip = app.editor.copy()
                if (!clip) return toast(t('web_nothing_selected'))
                await library.addPreset(name.value.trim() || t('presets'), clip)
                name.value = find.value = ''
                await fill()
            }
            const again = () => {
                find.value = ''
                void fill()
            }
            return [find, box, h('div', { className: 'row' }, name, button(t('create_preset'), () => void save())), heading(t('copy_history')), copyHistory(app, again)]
        },
    },
    stats: {
        title: () => t('statistics'),
        refresh: ['score'],
        body: (app) => {
            const { editor } = app
            const s = stats(editor.score, editor.timing)
            const row = (label: string, v: string | number) => h('tr', {}, h('td', {}, label), h('td', {}, String(v)))
            const end = app.audio.music && app.audio.music.duration + editor.score.musicOffset / 1000
            const found = checks(editor.score, editor.timing, end)
            return [
                h('table', {}, h('tbody', {},
                    row(t('taps'), s.taps), row(t('flicks'), s.flicks), row(t('holds'), s.holds), row(t('steps'), s.steps), row(t('hidden'), s.hidden),
                    row(t('total'), s.total), row(t('combo'), s.combo), row(t('notes_per_minute'), s.npm.toFixed(1)), row(t('notes_per_second'), s.nps.toFixed(2)),
                    row(t('average_difficulty'), s.difficulty.toFixed(1)), row(t('hardest_segment'), s.hardest.toFixed(1)), row(t('easiest_segment'), s.easiest.toFixed(1)),
                    row(t('speed_change'), s.speeds), row(t('time_skip'), s.skips), row(t('hider'), s.noteHiders), row(t('connector_hider'), s.connectorHiders), row(t('group'), s.sublayers))),
                heading(t('web_checks')),
                ...(found.length
                    ? found.map((p) => {
                          const first = p.ids.map((id) => editor.score.objs.get(id)!).reduce((a, b) => (b.tick < a.tick ? b : a))
                          return jump(app, first.tick, t(p.key), String(p.ids.length), undefined, () => {
                              if (!editor.showAll) editor.toggleShowAll()
                              editor.select(p.ids)
                          })
                      })
                    : [hint(t('web_all_good'))]),
            ]
        },
    },
    comments: {
        title: () => t('web_comments'),
        refresh: ['score'],
        body: (app) => {
            const all = [...app.editor.score.objs.values()].filter(isGrouped).filter((o) => o.marker).sort((a, b) => a.tick - b.tick)
            const names = ['', 'mistake', 'question', 'info']
            return all.length
                ? [h('div', { className: 'list' }, ...all.map((o) =>
                      jump(app, o.tick, o.comment || t('web_' + names[o.marker]), beatOf(app, o.tick), `textures/timeline/timeline_${names[o.marker]}_comment.png`, () => app.editor.select([o.id]))))]
                : [hint(t('web_no_comments'))]
        },
    },
    playback: {
        title: () => t('web_playback'),
        body: (app) => {
            const vol = (k: 'volMaster' | 'volMusic' | 'volSe' | 'volMetronome') => slider(settings[k], 0, 1, 0.01, (v) => (setting(k)(v), app.audio.applyVolumes()), percent)
            const late = check(t('web_delay_on'), settings.delayPicture, setting('delayPicture'))
            return [
                field(t('web_speed'), slider(speedToPart(app.rate), 0, 1, 0.001, (p) => partToSpeed(p) !== app.rate && app.setRate(partToSpeed(p)), (p) => times(partToSpeed(p)), speedToPart(1))),
                check(t('metronome'), settings.metronome, (v) => (setting('metronome')(v), app.audio.applyVolumes(), app.refreshBar())),
                check(t('web_follow'), settings.followCursor, setting('followCursor')),
                check(t('return_to_last_tick'), settings.returnOnPause, setting('returnOnPause')),
                check(t('web_hear'), settings.hearSong, setting('hearSong')),
                field(t('web_hear_length'), slider(settings.hearMs, 100, 1000, 50, setting('hearMs'), (v) => (v / 1000).toFixed(2) + ' s')),
                field(t('volume_master'), vol('volMaster')),
                field(t('volume_bgm'), vol('volMusic')),
                field(t('volume_se'), vol('volSe')),
                field(t('volume_metronome'), vol('volMetronome')),
                heading(t('web_delay_title')),
                late,
                field(t('web_sound_delay'), delaySlider(() => (late.querySelector('input')!.checked = true))),
                button(t('web_delay_find') + '…', () => void openSoundDelay(app, () => app.openPanel('playback'))),
                hint(t('web_delay_hint')),
            ]
        },
    },
    preview: {
        title: () => t('game_preview'),
        body: (app) => [
            field(t('preview_note_speed'), slider(settings.pvSpeed, 1, 20, 0.1, setting('pvSpeed'))),
            field(t('preview_note_size'), slider(settings.pvNoteSize, 0.5, 2, 0.05, setting('pvNoteSize'))),
            field(t('preview_connector_opacity'), slider(settings.pvConnectorOpacity, 0, 1, 0.05, setting('pvConnectorOpacity'), percent)),
            field(t('noteskin'), select(PREVIEW_NOTESKINS.map((n) => [n, n] as const), settings.pvNoteskin, setting('pvNoteskin'))),
            field(t('web_stage'), select(STAGESKINS.map((n) => [n, n] as const), settings.pvStage, setting('pvStage'))),
            check(t('web_floating'), settings.pvFloating, (v) => (setting('pvFloating')(v), app.layoutStage())),
            field(t('opacity'), slider(settings.pvOpacity, 0.15, 1, 0.05, (v) => (setting('pvOpacity')(v), app.layoutStage()), percent)),
            check(t('web_lock'), settings.pvLock, (v) => (setting('pvLock')(v), app.refreshBar())),
            heading(t('background')),
            check(t('draw_background'), settings.pvBackground, setting('pvBackground')),
            field(t('background_image'), button(t('web_choose_file'), () => void pickFile('image/*').then((f) => f && app.setBackground('preview', f)))),
            field(t('web_blur'), slider(settings.pvBlur, 0, 1, 0.05, setting('pvBlur'), percent)),
            colorField(t('web_mask'), settings.pvMask, setting('pvMask')),
            field(t('opacity'), slider(settings.pvMaskAlpha, 0, 1, 0.05, setting('pvMaskAlpha'), percent)),
            button(t('web_reset_background'), () => (app.resetBackground(), app.openPanel('preview'))),
            heading(t('web_particles')),
            field(t('web_particles'), slider(settings.pvParticleSize, 0.25, 2, 0.05, setting('pvParticleSize'))),
            field(t('web_balls'), slider(settings.pvBallSize, 0.25, 2, 0.05, setting('pvBallSize'))),
            field(t('web_spray'), slider(settings.pvSpray, 0.25, 2, 0.05, setting('pvSpray'))),
        ],
    },
    settings: {
        title: () => t('settings'),
        body: (app) => {
            const colors: [keyof typeof defaultColors, string][] = [
                ['mainLane', t('web_main_lanes')], ['lane', t('lane')], ['sublane', t('web_sublanes')], ['side1', t('speed_changes') + ' 1'], ['side2', t('speed_changes') + ' 2'],
                ['beat', t('beat')], ['divider', t('select_divider_color')], ['waveform', t('draw_waveform')],
            ]
            return [
                field(t('language'), select(LANGUAGES, LANGUAGES.find(([c]) => c === document.documentElement.lang)?.[0], (l) => {
                    settings.language = l
                    void loadLanguage().then(() => app.rebuild('settings'))
                })),
                field(t('web_layout'), select([['auto', t('auto')], ['rails', t('web_layout_rails')], ['bottom', t('web_layout_bottom')]] as const, settings.layout, (v) => (setting('layout')(v), app.layout()))),
                field(t('web_mods_last'), select([['held', t('web_mods_held')], ['next', t('web_mods_next')], ['always', t('web_mods_always')]] as const, settings.modLasts, (v) => (setting('modLasts')(v), app.editor.clearMods()))),
                field(t('web_mods_apply'), select([['both', t('web_mods_both')], ['swipe', t('web_mods_swipe')], ['tap', t('web_mods_tap')], ['none', t('web_mods_none')]] as const, settings.modApplies, setting('modApplies'))),
                field(t('web_mods_stick'), select([['both', t('web_mods_both')], ['swipe', t('web_mods_swipe')], ['tap', t('web_mods_tap')]] as const, settings.modSticks, (v) => (setting('modSticks')(v), app.editor.clearMods()))),
                field(t('web_box_mods'), select([['end', t('web_box_end')], ['start', t('web_box_start')]] as const, settings.boxMods, setting('boxMods'))),
                button(t('web_mods_reset'), () => (resetModifiers(), app.editor.clearMods(), app.openPanel('settings'), toast(t('web_mods_reset_done')))),
                button(t('web_sfx_defaults') + '…', () => openSfxDefaults(app)),
                check(t('web_select_placed'), settings.selectPlaced, setting('selectPlaced')),
                check(t('web_pinch'), settings.pinchZoom, setting('pinchZoom')),
                heading(t('timeline')),
                field(t('web_sublanes'), select([['auto', t('auto')], ['on', t('web_on')], ['off', t('web_off')]] as const, settings.sublanesChoice, setting('sublanesChoice'))),
                field(t('timeline_noteskin'), select(NOTESKINS.map((n) => [n, n] as const), settings.noteskin, setting('noteskin'))),
                field(t('notes_height'), slider(settings.noteSize, 0.6, 1.8, 0.05, setting('noteSize'))),
                field(t('web_lane_extension'), number(settings.laneExtension, (v) => (setting('laneExtension')(Math.round(v)), app.layout()), { min: 2, max: 4, step: 1 })),
                field(t('web_gutter'), select([['left', t('left')], ['right', t('right')], ['both', t('web_both')]] as const, settings.gutters, (v) => (setting('gutters')(v), app.layout()))),
                heading(t('background')),
                check(t('draw_background'), settings.background, setting('background')),
                field(t('background_image'), button(t('web_choose_file'), () => void pickFile('image/*').then((f) => f && app.setBackground('timeline', f)))),
                field(t('background_brightnes'), slider(settings.backgroundBrightness, 0, 1, 0.05, setting('backgroundBrightness'), percent)),
                field(t('lanes_opacity'), slider(settings.laneOpacity, 0, 1, 0.05, setting('laneOpacity'), percent)),
                field(t('waveform_opacity'), slider(settings.waveformOpacity, 0, 1, 0.05, setting('waveformOpacity'), percent)),
                heading(t('custom_color')),
                ...colors.map(([k, label]) => colorField(label, settings.colors[k], (v) => setting('colors')({ ...settings.colors, [k]: v }))),
                button(t('web_reset'), () => (setting('colors')({ ...defaultColors }), app.openPanel('settings'))),
                heading(t('advanced')),
                field(t('web_density'), number(settings.density, (v) => setting('density')(Math.round(v)), { min: 1, max: 1000, step: 1 })),
                field(t('hold_mid_npm_weight'), slider(settings.midWeight, 0, 1, 0.05, setting('midWeight'), percent)),
                field(t('auto_save_interval'), number(settings.autosaveMinutes, setting('autosaveMinutes'), { min: 1, max: 60 })),
            ]
        },
    },
    files: {
        title: () => t('open_recent'),
        body: (app) => {
            const recent = h('div', { className: 'list' })
            const autos = h('div', { className: 'list' })
            const row = (f: Awaited<ReturnType<typeof library.recent>>[number]) =>
                h('button', { type: 'button', className: 'item', onclick: () => void app.openSaved(f) },
                    h('span', { className: 'main', style: 'line-height:36px' }, f.name),
                    h('small', {}, new Date(f.time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })))
            void library.recent().then((r) => recent.replaceChildren(...r.map(row)))
            void library.autosaves().then((r) => autos.replaceChildren(...r.map(row)))
            return [recent, button(t('clear'), () => void library.clearRecent().then(() => recent.replaceChildren())), heading(t('web_autosaves')), autos]
        },
    },
    live: { title: () => t('web_live'), body: livePanel },
    sonolus: { title: () => t('web_sonolus'), body: sonolusPanel },
    export: { title: () => t('web_export_video'), body: exportPanel },
    bpm: {
        title: () => t('web_estimate'),
        refresh: ['select'],
        body: (app) => {
            const { editor } = app
            const ticks = editor.selected.map((o) => o.tick)
            const [a, b] = [Math.min(...ticks), Math.max(...ticks)]
            if (!ticks.length || a === b) return [hint(t('web_estimate_hint'))]
            let beats = Math.max(1, Math.round((b - a) / 480))
            const out = h('output')
            const show = () => (out.textContent = editor.estimateBpm(a, b, beats).toFixed(3))
            show()
            const input = number(beats, () => {}, { min: 1, step: 1 })
            input.oninput = () => {
                beats = Math.max(1, Math.round(+input.value) || 1)
                show()
            }
            return [
                hint(t('web_estimate_hint')),
                field(t('web_beats'), input),
                field(t('bpm'), out),
                button(t('confirm'), () => (editor.applyBpm(a, b, beats), app.closePanel()), 'primary'),
            ]
        },
    },
}
