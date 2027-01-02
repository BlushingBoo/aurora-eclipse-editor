import { AudioEngine } from '../audio/engine'
import { Editor, Tool, Topic } from '../editor/editor'
import { AMOUNTS, Mod, SELECT_MODS, STEP_MODS, STEPPING_MODS } from '../editor/mods'
import { glyph, GlyphName } from './glyphs'
import { t } from '../i18n'
import { writeLevel } from '../model/write'
import { gzip } from '../model/entities'
import { isGrouped, newScore, ofKind, Score } from '../model/types'
import { drawBackdrop } from '../preview/backdrop'
import { PREVIEW_ASSETS, forgetTints, Stage } from '../preview/stage'
import { download, library, SavedFile, Session, songFileName } from '../store/library'
import { borrowLook, defaultLook, onSettings, returnLook, setPortrait, settings } from '../store/settings'
import { image, loaded, onSprite, RES } from '../timeline/sprites'
import { keyTargets, TimelineInput } from '../timeline/input'
import { MAX_ZOOM, MIN_ZOOM, TimelineView, zoomStep } from '../timeline/view'
import { IconName, ask, askText, button, compact, h, icon, iconButton, pickFile, toast } from './dom'
import { Chat } from './chat'
import { clipPicture } from './clipPicture'
import { Choice, closeFans, Fan, FanOptions } from './fan'
import type { Song } from '../live/change'
import { COLORS, LiveError, LiveHooks, LiveSession, LiveState, liveTexts, Person } from '../live/session'
import { levelLink } from './levelLink'
import { PanelId, PANELS } from './panels'
import { openSfxDefaults } from './sfxDefaults'
import { watchKeyboard } from './keyboard'
import { allowSecondFinger } from './secondFinger'
import { picture } from './picture'
import { fitControls, uiScale } from './scale'
import { SongEditor } from './songEditor'
import { dialButton } from './dialButton'
import { nearSpeed, partToSpeed, speedToPart, times } from './speed'
import { presetIntro } from './exportPanel'
import type { Loaded } from '../store/sonolus'

const tl = (n: string) => `${RES}textures/timeline/${n}.png`
const skin = (n: string) => `${RES}textures/timeline/${settings.noteskin}/${n}.png`
const bar = (n: string) => `${RES}textures/toolbar/toolbar_${n}.png`

const DIVISIONS = [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192]
/** Only one of each can be on an object, so arming one drops the other. */
const FAMILIES: Mod[][] = [
    ['flick-up', 'flick-left', 'flick-down', 'flick-right', 'flick-none', 'hidden'],
    ['win-perfect', 'win-great', 'win-good', 'win-none'],
    ['skip', 'hidden', 'tick-none'],
    // What the reset of the same fan covers
    ['tick-none', 'sim'], ['tick-none', 'sub'], ['plain-none', 'ease'], ['plain-none', 'type'], ['plain-none', 'sub'],
    ['sfx-0', 'sfx-1', 'sfx-2', 'sfx-3', 'sfx-4'],
    ['conn-0', 'conn-1', 'conn-2', 'conn-3', 'conn-4'],
    ['big+', 'big-', 'small+', 'small-', ...STEP_MODS],
    ['mark', 'unmark'],
    ['sel-add', 'sel-toggle', 'sel-remove', 'sel-group', 'sel-group-toggle', 'delete', 'reset'],
]
const DEFAULT_BG = 'textures/preview/default_bg.jpg'
const AUDIO_TYPES = 'audio/*,.mp3,.ogg,.opus,.wav,.flac,.m4a'

interface ModFan {
    fan: Fan
    mods: Mod[]
}
interface Action {
    id: string
    label: string
    keys?: string
    icon?: IconName
    glyph?: GlyphName
    enabled?: boolean
    run: () => void
}

const NO_SONG: Partial<Session> = { musicId: undefined, musicName: undefined, originalId: undefined, originalName: undefined, originalShift: undefined, cut: undefined }
/** A text with someone's name in it. */
const named = (key: string, name: string) => t(key).replace('{name}', () => name)
/** Puts something into the page's address, or takes it out. */
const setAddress = (key: string, value?: string) => {
    const url = new URL(location.href)
    if (value) url.searchParams.set(key, value)
    else url.searchParams.delete(key)
    if (url.href !== location.href) history.replaceState(null, '', url)
}

export class App {
    readonly editor = new Editor()
    readonly audio = new AudioEngine(this.editor)
    readonly view: TimelineView
    readonly input: TimelineInput
    session: Session = { name: '', time: 0, chart: new Blob(), dirty: false, cursor: 0 }

    private canvas = h('canvas')
    private pvCanvas = h('canvas')
    private stageEl!: HTMLElement
    private mid!: HTMLElement
    private statusEl!: HTMLElement
    private pasteBar!: HTMLElement
    private fullBtn!: HTMLElement
    private nameEl!: HTMLElement
    private timeEl!: HTMLElement
    private playBtn!: HTMLButtonElement
    private metroBtn!: HTMLButtonElement
    private undoBtn!: HTMLButtonElement
    private redoBtn!: HTMLButtonElement
    private zoom?: ReturnType<typeof dialButton>
    /** Playback speed. The audio takes a moment to follow. */
    rate = 1
    private speed!: ReturnType<typeof dialButton>
    live?: LiveSession
    liveState: LiveState = 'off'
    private liveBtn!: HTMLButtonElement
    /** How often each person was asked for the song without success. */
    private songAsked = new Map<string, number>()
    /** The song has arrived and is being opened. */
    private songOpening = false
    private seekEl!: HTMLElement
    private fillEl!: HTMLElement
    private knobEl!: HTMLElement
    private sheet?: { id: PanelId; el: HTMLElement; body: HTMLElement }
    private onClose: (() => void)[] = []
    private modFans: ModFan[] = []
    private toolFan!: Fan
    private showing: 'timeline' | 'preview' = 'timeline'
    private stage?: Stage
    private stageScore?: unknown
    private lastPreview = ''
    /** The preview's still parts. They are painted again whenever `lastPreview` is emptied. */
    private readonly pvBoard = document.createElement('canvas')
    private pvSize?: { width: number; height: number }
    private seekWidth = 0
    private stageAgain = 0
    private heldKeys = new Map<string, Mod[]>()
    private used = false
    private sliding = false
    private pressTick = 0
    private rebuildTimer = 0
    private saveTimer = 0
    private lastAuto = Date.now()
    private pvImage?: string

    constructor(private root: HTMLElement) {
        this.view = new TimelineView(this.canvas, this.editor)
        for (const c of [this.pvCanvas, this.pvBoard])
            c.addEventListener('contextrestored', () => {
                forgetTints()
                this.stage?.forget()
                this.lastPreview = ''
            })
        new ResizeObserver(() => (this.pvSize = undefined)).observe(this.pvCanvas)
        document.addEventListener('fullscreenchange', () => {
            const now = document.fullscreenElement
            this.fullBtn.replaceChildren(icon(now ? 'unfull' : 'full'))
            // Nothing outside of the preview is seen while that has the screen for itself
            ;(now === this.stageEl ? this.stageEl : this.mid).append(this.chat.el)
            if (now === this.stageEl) this.closePanel()
            else this.placeSheet()
            this.stageEl.querySelector('.tools .full')?.replaceChildren(icon(now === this.stageEl ? 'unfull' : 'full'))
        })
        this.input = new TimelineInput(this.view, this.editor, {
            editObject: (id) => this.editObject(id),
            contextMenu: (x, y) => this.contextMenu(x, y),
            seek: (tick) => this.seek(tick),
            hear: (tick) => this.hear(tick),
            modUsed: (keep) => this.modUsed(keep),
            message: (key) => toast(t(key)),
        })
    }

    start() {
        this.build()
        this.editor.on((topic) => this.changed(topic))
        let skin = settings.noteskin
        onSettings(() => {
            this.lastPreview = ''
            if (skin !== settings.noteskin) {
                skin = settings.noteskin
                this.loadFans()
            }
            this.view.invalidate()
            this.refreshBar()
        })
        onSprite(() => {
            this.lastPreview = ''
            this.view.invalidate()
        })
        // Where the keyboard makes the page shorter, that is not the phone being turned
        let wide = innerWidth
        addEventListener('resize', () => {
            if (innerWidth !== wide || !/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) this.layout()
            wide = innerWidth
        })
        watchKeyboard()
        new ResizeObserver(() => this.resizeView()).observe(this.canvas)
        addEventListener('keydown', (e) => this.key(e))
        addEventListener('keyup', (e) => this.keyUp(e))
        addEventListener('blur', () => this.dropKeys())
        addEventListener('pointerdown', () => void this.audio.unlock(), { capture: true, once: true })
        addEventListener('pagehide', () => void this.persist())
        document.addEventListener('visibilitychange', () => document.hidden && void this.persist())
        // Safari still zooms the page on a pinch unless its own event is refused
        document.addEventListener('gesturestart', (e) => e.preventDefault())
        // So does Firefox where it is told to allow zooming on all websites
        document.addEventListener('touchmove', (e) => {
            if (e.touches.length > 1 && e.cancelable) e.preventDefault()
        }, { passive: false })
        addEventListener('dragover', (e) => e.preventDefault())
        addEventListener('drop', (e) => {
            e.preventDefault()
            for (const f of e.dataTransfer?.files ?? []) {
                if (f.type.startsWith('audio') || /\.(mp3|ogg|opus|wav|flac|m4a)$/i.test(f.name)) void this.dropMusic(f)
                // Charts may come without an extension, so whatever is not a picture gets a try
                else if (!/^(image|video)\//.test(f.type)) void this.loadChart(f, f.name)
            }
        })
        void this.restore().then(() => this.openLink())
        const frame = (at: number) => {
            this.tick(at)
            requestAnimationFrame(frame)
        }
        frame(performance.now())
    }

    // ---- building the page ------------------------------------------------

    private build() {
        this.modFans = []
        this.lastTime = -1
        this.nameEl = h('div', { className: 'name' })
        this.liveBtn = h('button', { type: 'button', className: 'live-btn', hidden: true, title: t('web_live'), onclick: () => this.togglePanel('live') })
        this.undoBtn = iconButton('undo', t('undo'), () => this.editor.undo())
        this.redoBtn = iconButton('redo', t('redo'), () => this.editor.redo())
        const tab = (id: 'timeline' | 'preview') => h('button', { type: 'button', data: { tab: id }, onclick: () => this.show(id) }, t(id))
        const top = h('div', { className: 'top' },
            iconButton('menu', t('web_menu'), () => this.togglePanel('menu')), this.nameEl, this.liveBtn, this.undoBtn, this.redoBtn,
            h('div', { className: 'switch' }, tab('timeline'), tab('preview')))

        this.statusEl = h('div', { className: 'status' })
        this.pasteBar = h('div', { className: 'paste-bar', hidden: true },
            h('span', { className: 'hint' }, t('web_paste_hint')),
            button(t('web_place_here'), () => this.editor.confirmPaste(this.input.pasteTick, this.input.pasteLane), 'primary'),
            iconButton('close', t('cancel'), () => this.editor.cancelPaste()))
        this.stageEl = this.buildStage()
        // All of the editor, so nothing is out of reach; what goes are the bars of the browser and the phone
        this.fullBtn = iconButton('full', t('web_fullscreen'), () => {
            if (document.fullscreenElement) void document.exitFullscreen()
            else void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
        }, 'full')
        if (document.fullscreenElement) this.fullBtn.replaceChildren(icon('unfull'))
        this.fullBtn.hidden = !document.fullscreenEnabled
        this.chat = new Chat(this)
        this.mid = h('div', { className: 'mid' }, this.canvas, this.statusEl, this.fullBtn, this.pasteBar, this.stageEl, this.chat.el)
        this.chat.start(this.live?.doc.lines ?? [])

        const bar = this.buildBar()
        allowSecondFinger(top)
        allowSecondFinger(bar)
        this.root.replaceChildren(top, this.buildLeft(), this.mid, this.buildRight(), bar)
        this.loadFans()
        this.layout()
        this.show(this.showing)
        this.refresh()
        this.showLive()
    }

    /** Fetches the pictures of every fan before one is opened. */
    private loadFans() {
        for (const fan of [...this.modFans.map((m) => m.fan), this.toolFan]) {
            fan.preload()
            fan.refresh()
        }
    }

    private buildLeft() {
        const label = (s: string) => document.createTextNode(s)
        const c = (id: Mod, text: string, o: Partial<Choice> = {}): Choice => ({ id, label: text, ...o })
        const left = h('div', { className: 'dock left' })
        const add = (name: string, face: () => Node, rows: () => Choice[][], mods: Mod[], more: Partial<FanOptions> = {}) => {
            let armed = false
            const fan: Fan = new Fan({
                label: () => t(name),
                face: () => {
                    const on = mods.filter((m) => this.editor.mods.has(m))
                    const choice = on.length === 1 && rows().flat().find((x) => x.id === on[0])
                    return choice ? (choice.img ? picture(choice.img) : choice.glyph ? glyph(choice.glyph) : label(choice.text ?? choice.label)) : face()
                },
                rows,
                side: 'left',
                hover: (id) => this.fanHover(mods, id as Mod | undefined),
                choose: (id, tapped) => this.fanChoose(mods, id as Mod, tapped),
                press: () => (armed = mods.some((m) => this.editor.mods.has(m))),
                tap: () => {
                    if (armed) for (const m of mods) this.editor.setMod(m, false)
                    return armed && settings.modLasts !== 'always'
                },
                ...more,
            })
            this.modFans.push({ fan, mods })
            left.append(fan.el)
        }
        add('web_early', () => picture(tl('early_great')), () => [[
            c('win-perfect', t('perfect'), { img: tl('early_perfect') }),
            c('win-great', t('great'), { img: tl('early_great'), color: '#ff4d88' }),
            c('win-good', t('good'), { img: tl('early_good'), color: '#e0a010' }),
            c('win-none', t('web_reset'), { glyph: 'win-none' }),
        ]], ['win-perfect', 'win-great', 'win-good', 'win-none'])
        add('flick', () => picture(skin('timeline_flick_up')), () => [[
            c('flick-up', t('up'), { img: skin('timeline_flick_up'), color: '#ff5fd0' }),
            c('flick-left', t('left'), { img: skin('timeline_flick_left'), color: '#ff4040' }),
            c('flick-down', t('down'), { img: skin('timeline_flick_down'), color: '#9a4dff' }),
            c('flick-right', t('right'), { img: skin('timeline_flick_right'), color: '#ff9a3a' }),
            c('flick-none', t('web_reset'), { glyph: 'flick-none' }),
        ]], ['flick-up', 'flick-left', 'flick-down', 'flick-right', 'flick-none'], { cross: true })
        add('web_subtyping', () => picture(skin('timeline_hold_step_normal')), () => [
            [
                c('hidden', t('hidden'), { img: skin('timeline_hold_step_hidden'), color: '#4de0ff' }),
                c('skip', t('skip'), { img: skin('timeline_hold_step_skipped'), color: '#ff4d4d' }),
                c('tick-none', t('web_reset'), { glyph: 'tick-none' }),
            ],
            [
                c('sim', t('web_simline'), { img: tl('simline_disabled') }), c('mark', t('web_mark'), { img: tl('timeline_question_comment') }),
                c('unmark', t('web_unmark'), { glyph: 'unmark' }),
            ],
        ], ['skip', 'hidden', 'tick-none', 'sim', 'mark', 'unmark', 'sub'], { lean: true })
        const sounds = (kind: 'sfx' | 'conn'): Choice[] =>
            [1, 2, 3, 4].map((n) => c(`${kind}-${n}` as Mod, (kind === 'conn' ? t('web_connector') + ' ' : '') + (n === 1 ? t('web_mute') : `${n}`), {
                img: tl(['', 'SFX_Mute', 'SFX_Alt2', 'SFX_Alt3', 'SFX_Alt4'][n]),
                color: kind === 'conn' ? '#53d06a' : '#dfe6ff',
            }))
        const all: Mod[] = ['sfx-0', 'sfx-1', 'sfx-2', 'sfx-3', 'sfx-4', 'conn-0', 'conn-1', 'conn-2', 'conn-3', 'conn-4']
        add('web_sfx', () => picture(tl('SFX_Alt2')), () => [
            sounds('sfx'),
            // The last one is MMW4A's F5: it puts the default sounds back, of connectors too
            [...sounds('conn'), { id: 'defaults', label: t('web_edit_defaults'), glyph: 'sfx-edit' }, c('sfx-0', t('web_reset'), { glyph: 'sfx-0' })],
        ], all, {
            own: () => c('sfx-0', t('web_default'), { glyph: 'sfx-0' }),
            used: () => this.used,
            choose: (id, tapped) => (id === 'defaults' ? openSfxDefaults(this) : this.fanChoose(all, id as Mod, tapped)),
        })
        add('web_selection', () => glyph('sel-box'), () => [
            [c('sel-add', t('web_add'), { glyph: 'sel-add', color: '#35d95a' }), c('sel-toggle', t('web_toggle'), { glyph: 'sel-toggle', color: '#ffc94d' }), c('sel-remove', t('web_remove'), { glyph: 'sel-remove', color: '#ff7d7d' }), c('reset', t('web_reset'), { glyph: 'reset' }), c('delete', t('delete'), { glyph: 'delete', color: '#ff6b6b' })],
            [c('sel-group', t('web_hold_group'), { glyph: 'sel-group' }), c('sel-group-toggle', t('web_hold_group_toggle'), { glyph: 'sel-group-toggle' })],
        ], ['sel-add', 'sel-toggle', 'sel-remove', 'sel-group', 'sel-group-toggle', 'delete', 'reset'], {
            half: true,
            hold: (on) => {
                if (on && !this.editor.selectHeld) this.editor.selectUsed = false
                this.editor.holdSelect(on)
            },
            used: () => this.editor.selectUsed,
        })
        add('web_values', () => picture(skin('speed_change_positive')), () => [
            // The pluses wind around the minuses, the finest steps first
            [
                c('ease', t('web_ease'), { img: skin('speed_change_positive_ease_start') }),
                ...AMOUNTS.map((a) => c(`by-${a}`, `−${a}`, { text: '−' + String(a).replace('0.', '.') })),
            ],
            [
                c('type', t('web_subtype'), { img: tl('timeline_speed_addition') }),
                c('plain-none', t('web_reset'), { glyph: 'plain-none' }),
                ...AMOUNTS.map((a) => c(`by+${a}`, `+${a}`, { text: '+' + String(a).replace('0.', '.') })),
            ],
        ], [...STEP_MODS, 'ease', 'type', 'plain-none'], { lean: true, wrap: true })
        return left
    }

    private readonly toolArt: Record<Tool, () => string> = {
        select: () => bar('select'), tap: () => skin('timeline_tap'), hold: () => skin('timeline_hold_start'), tick: () => skin('timeline_hold_step_normal'),
        speed: () => skin('speed_change_positive'), skip: () => skin('skip_pos_1x'), nhider: () => skin('hider_note'), chider: () => skin('hider_connector'),
        sig: () => bar('time_signature'), bpm: () => bar('bpm'), wp: () => '',
    }
    private toolName(x: Tool) {
        return t({ select: 'select', tap: 'tap', hold: 'hold_start', tick: 'web_tick', speed: 'speed_change', skip: 'time_skip', nhider: 'hider', chider: 'connector_hider', sig: 'time_signature', bpm: 'bpm', wp: 'waypoints' }[x])
    }
    private buildRight() {
        const right = h('div', { className: 'dock right' })
        const tools: Tool[][] = [['select', 'tap', 'hold', 'tick'], ['speed', 'skip', 'nhider', 'chider'], ['sig', 'bpm', 'wp']]
        const art = (x: Tool): Partial<Choice> => (this.toolArt[x]() ? { img: this.toolArt[x]() } : { glyph: 'wp', color: '#e8c95a' })
        this.toolFan = new Fan({
            label: () => this.toolName(this.editor.tool),
            face: () => {
                const a = art(this.editor.tool)
                return a.img ? picture(a.img) : glyph(a.glyph!)
            },
            rows: () => tools.map((row) => row.map((x) => ({ id: x, label: this.toolName(x), ...art(x) }))),
            side: 'right',
            choose: (id) => this.editor.setTool(id as Tool),
            twice: () => this.editor.setTool('select'),
        })
        const actions = new Fan({
            label: () => t('web_actions'),
            face: () => icon('bolt'),
            rows: () => {
                const all = this.actions()
                const pick = (...ids: string[]) => ids.map((id) => all.find((a) => a.id === id)!).map((a) => ({ id: a.id, label: a.label, glyph: a.glyph, disabled: a.enabled === false }))
                // Fans on the right run from right to left
                return [
                    pick('cut', 'copy', 'paste', 'duplicate').reverse(),
                    pick('clamp', 'spread', 'mirror', 'flip', 'flip_paste', 'flip_duplicate').reverse(),
                    pick('select_all', 'estimate', 'quantize', 'align', 'undo', 'redo', 'presets').reverse(),
                ]
            },
            side: 'right',
            choose: (id) => this.actions().find((a) => a.id === id)?.run(),
        })
        const layers = new Fan({
            label: () => t('layers'),
            face: () => icon('layers'),
            rows: () => {
                const all = this.actions()
                const act = (id: string): Choice => {
                    const a = all.find((x) => x.id === id)!
                    return { id, label: a.label, glyph: a.glyph, disabled: a.enabled === false }
                }
                // Fans on the right run from right to left
                return [
                    [{ id: 'next', label: t('web_next_layer'), glyph: 'next' }, { id: 'all', label: t('show_all_layers'), glyph: this.editor.showAll ? 'all_on' : 'all' }, act('group'), act('layer')],
                    [{ id: 'prev', label: t('web_prev_layer'), glyph: 'prev' }, { id: 'menu', label: t('web_layer_menu'), glyph: 'menu' }, act('ungroup'), undefined],
                ]
            },
            aligned: true,
            side: 'right',
            choose: (id) => {
                const action = this.actions().find((a) => a.id === id)
                if (action) return action.run()
                if (id === 'menu') this.openPanel('layers')
                else if (id === 'all') this.editor.toggleShowAll()
                else this.editor.setLayer(this.editor.layer + (id === 'next' ? 1 : -1))
            },
        })
        const menu = h('button', { type: 'button', className: 'fan-btn', onclick: () => this.togglePanel('chartMenu') }, h('span', { className: 'face' }, icon('grid')), h('span', { className: 'cap' }, t('web_chart')))
        right.append(this.toolFan.el, actions.el, layers.el, menu)
        return right
    }

    private buildBar() {
        this.playBtn = iconButton('play', t('toggle_playback'), () => this.togglePlay(), 'play')
        this.metroBtn = iconButton('metronome', t('metronome'), () => {
            settings.metronome = !settings.metronome
            this.audio.applyVolumes()
        }, 'metro')
        this.timeEl = h('span', { className: 'time' })
        const [low, range] = [MIN_ZOOM, Math.log(MAX_ZOOM / MIN_ZOOM)]
        this.zoom = dialButton({
            name: t('zoom'), icon: 'zoom', get: () => settings.zoom, set: (v) => this.input.zoomTo(v), show: (v) => Math.round(v * 100) + '%',
            toPart: (v) => Math.log(v / low) / range,
            toValue: (p) => {
                const zoom = low * Math.exp(p * range)
                // Easy to get back to
                return Math.abs(Math.log(zoom)) < 0.05 ? 1 : zoom
            },
            step: zoomStep,
        })
        this.speed = dialButton({
            name: t('web_speed'), icon: 'speed', get: () => this.rate, set: (v) => this.setRate(v), show: times,
            toPart: speedToPart, toValue: partToSpeed, step: (v, way) => nearSpeed(v + way * 0.05), normal: 1,
        })
        const division = h('select', { title: t('custom_division') }, ...[...new Set([...DIVISIONS, settings.division])].sort((a, b) => a - b).map((d) => h('option', { value: String(d), selected: d === settings.division }, '1/' + d)), h('option', { value: '0' }, t('custom').trim() + '…'))
        division.onchange = () => {
            let d = +division.value
            if (!d) {
                d = Math.min(1920, Math.max(1, Math.round(+(prompt(t('custom_division'), String(settings.division)) ?? 0)) || settings.division))
                if (![...division.options].some((o) => o.value === String(d))) division.prepend(h('option', { value: String(d) }, '1/' + d))
                division.value = String(d)
            }
            settings.division = d
            division.blur()
        }
        const snap = h('select', { title: t('snap_mode') }, ...(['absolute', 'relative', 'individual'] as const).map((m) => h('option', { value: m, selected: m === settings.snapMode }, t(m === 'individual' ? 'snap_mode_individual_absolute' : 'snap_mode_' + m))))
        snap.onchange = () => {
            settings.snapMode = snap.value as typeof settings.snapMode
            snap.blur()
        }
        this.seekEl = h('div', { className: 'seek' }, h('div', { className: 'track' }, (this.fillEl = h('div', { className: 'fill' }))), (this.knobEl = h('div', { className: 'knob' })))
        const sized = new ResizeObserver(() => {
            this.seekWidth = this.seekEl.clientWidth
            this.lastTime = -1
        })
        sized.observe(this.seekEl)
        const drag = (e: PointerEvent) => {
            if (settings.pvLock && this.showing === 'preview') return
            const r = this.seekEl.getBoundingClientRect()
            const p = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
            const { timing } = this.editor
            const tick = timing.snap(timing.toTick(p * this.audio.duration), settings.division)
            this.seek(tick)
            this.view.scrollTo(tick)
        }
        this.seekEl.onpointerdown = (e) => {
            this.seekEl.setPointerCapture(e.pointerId)
            this.seekEl.onpointermove = drag
            drag(e)
        }
        // Chrome moves touches to the button next door unless this takes clicks too
        this.seekEl.addEventListener('click', () => {})
        this.seekEl.onpointerup = this.seekEl.onpointercancel = () => (this.seekEl.onpointermove = null)
        return h('div', { className: 'bar' },
            h('div', { className: 'transport' }, this.timeEl, this.seekEl, this.playBtn, iconButton('stop', t('stop'), () => this.stop())),
            h('div', { className: 'line' },
                compact(division, () => '1/' + settings.division), compact(snap, () => ({ absolute: 'ABS', relative: 'REL', individual: 'IND' })[settings.snapMode]),
                this.zoom.el))
    }

    private buildStage() {
        const grab = h('div', { className: 'grab' })
        const size = h('div', { className: 'size' })
        const el = h('div', { className: 'stage', hidden: true }, this.pvCanvas, grab, size,
            h('div', { className: 'tools' },
                iconButton('unlock', t('web_lock'), () => {
                    settings.pvLock = !settings.pvLock
                    this.refreshBar()
                    if (this.sheet?.id === 'preview') this.renderPanel()
                }, 'lock'),
                iconButton('cog', t('web_preview_settings'), () => this.togglePanel('preview')),
                iconButton('full', t('web_fullscreen'), () => {
                    // On top of the editor's own full screen, and back to that
                    if (document.fullscreenElement === el) void document.exitFullscreen()
                    else void el.requestFullscreen?.()
                }, 'full')))
        // The pane keeps its place as fractions, so it survives a resize
        const move = (target: HTMLElement, change: (dx: number, dy: number, from: [number, number, number]) => [number, number, number]) => {
            target.onpointerdown = (e) => {
                target.setPointerCapture(e.pointerId)
                const from = [...settings.pvBox] as [number, number, number]
                const r = this.mid.getBoundingClientRect()
                target.onpointermove = (m) => {
                    settings.pvBox = change((m.clientX - e.clientX) / r.width, (m.clientY - e.clientY) / r.height, from)
                    this.layoutStage()
                }
            }
            target.onpointerup = target.onpointercancel = () => (target.onpointermove = null)
        }
        move(grab, (dx, dy, [x, y, w]) => [x + dx, y + dy, w])
        move(size, (dx, _, [x, y, w]) => [x, y, Math.min(1, Math.max(0.2, w + dx))])
        // Dragging or turning the wheel over the full preview scrubs through the song
        let scrub: { y: number; time: number; moved: boolean } | undefined
        this.pvCanvas.onpointerdown = (e) => {
            this.pvCanvas.setPointerCapture(e.pointerId)
            scrub = { y: e.clientX, time: this.now, moved: false }
        }
        this.pvCanvas.onpointermove = (e) => {
            if (!scrub || settings.pvLock) return
            const d = e.clientX - scrub.y
            if (Math.abs(d) > 8) scrub.moved = true
            if (scrub.moved) this.seekTime(scrub.time + d / 90)
        }
        this.pvCanvas.onpointerup = () => {
            if (scrub && !scrub.moved && !settings.pvLock) this.togglePlay()
            scrub = undefined
        }
        this.pvCanvas.onwheel = (e) => {
            e.preventDefault()
            if (!settings.pvLock) this.seekTime(this.now - Math.sign(e.deltaY) * (e.shiftKey ? 1 : 0.25))
        }
        return el
    }

    layout() {
        const portrait = innerHeight > innerWidth
        const bottom = settings.layout === 'bottom' || (settings.layout === 'auto' && portrait)
        setPortrait(portrait)
        this.root.className = bottom ? 'bottom' : 'rails'
        fitControls(bottom)
        this.placePlayback()
        closeFans()
        this.layoutStage()
        this.resizeView()
    }
    /**
     * Speed and metronome belong to playback, so they sit right of the progress. Where that
     * leaves too little of it, as on phones held upright, they join the row below.
     */
    private placePlayback() {
        const { el } = this.speed
        const beside = innerWidth >= 600
        if (el.isConnected && beside === (el.parentElement === this.playBtn.parentElement)) return
        if (beside) this.seekEl.after(el, this.metroBtn)
        else this.root.querySelector('.bar .line')!.append(el, this.metroBtn)
    }
    private resizeView() {
        this.view.resize()
        this.statusEl.style.left = this.view.left + 5 + 'px'
        const right = this.view.width - this.view.right + 6
        this.fullBtn.style.right = right + 'px'
        this.statusEl.style.right = right + (this.fullBtn.hidden ? 0 : 42 * uiScale()) + 'px'
    }
    layoutStage() {
        const float = settings.pvFloating && this.showing === 'timeline'
        this.stageEl.classList.toggle('float', float)
        this.stageEl.hidden = this.showing === 'timeline' && !float
        if (float) {
            const [x, y, w] = settings.pvBox
            const r = this.mid.getBoundingClientRect()
            const width = r.width * w
            const height = (width * 9) / 16
            Object.assign(this.stageEl.style, {
                width: width + 'px',
                left: Math.min(r.width - 40, Math.max(0, x * r.width)) + 'px',
                top: Math.min(r.height - Math.min(40, height), Math.max(0, y * r.height)) + 'px',
                opacity: String(settings.pvOpacity),
            })
        } else this.stageEl.style.cssText = ''
        this.lastPreview = ''
        this.pvSize = undefined
    }
    show(what: 'timeline' | 'preview') {
        this.showing = what
        for (const b of this.root.querySelectorAll<HTMLElement>('.switch button')) b.classList.toggle('on', b.dataset.tab === what)
        this.input.cancel()
        this.layoutStage()
        if (what === 'timeline') this.view.scrollTo(this.editor.cursor)
    }
    rebuild(reopen?: PanelId) {
        this.closePanel()
        this.build()
        if (reopen) this.openPanel(reopen)
    }

    // ---- keeping the page up to date ----------------------------------------

    private shownLanes = 0
    private changed(topic: Topic) {
        if (topic === 'score') {
            if (this.audio.playing) {
                clearTimeout(this.rebuildTimer)
                this.rebuildTimer = window.setTimeout(() => this.audio.playing && this.audio.rebuild(), 120)
            }
        }
        if (topic === 'score' && this.editor.maxLane !== this.shownLanes) {
            this.shownLanes = this.editor.maxLane
            this.resizeView()
        }
        if (topic === 'file') this.touchSession()
        if (topic === 'mods') for (const { fan, mods } of this.modFans) {
            fan.el.classList.toggle('armed', mods.some((m) => this.editor.mods.has(m)))
            fan.refresh()
        }
        if (topic === 'tool') this.toolFan.refresh()
        if (topic === 'clip') this.pasteBar.hidden = !this.editor.pasting
        this.view.invalidate()
        this.refresh()
        const panel = this.sheet && PANELS[this.sheet.id]
        if (panel?.refresh?.includes(topic as 'score') && !this.input.busy) this.renderPanel()
    }
    private refresh() {
        const { editor } = this
        this.nameEl.textContent = editor.fileName || t('new_chart')
        this.nameEl.classList.toggle('dirty', editor.dirty)
        this.undoBtn.disabled = !editor.undoLabel
        this.redoBtn.disabled = !editor.redoLabel
        const chips = [
            h('span', {}, this.toolName(editor.activeTool)),
            h('span', {}, editor.showAll ? t('show_all_layers') : editor.score.layers[editor.layer]?.name),
            ...[...editor.mods].map((m) => h('span', { className: 'armed' }, this.modName(m))),
            editor.sel.size ? h('span', { className: 'count' }, `${editor.sel.size} ${t('web_selected')}`) : '',
        ]
        this.statusEl.replaceChildren(...chips.filter((c) => c !== ''))
        this.refreshBar()
    }
    private modName(m: Mod) {
        const [family, arg] = m.split('-')
        const names: Partial<Record<Mod, string>> = {
            'sel-add': 'web_add', 'sel-toggle': 'web_toggle', 'sel-remove': 'web_remove', 'sel-group': 'web_hold_group', 'sel-group-toggle': 'web_hold_group_toggle',
            reset: 'web_reset', delete: 'delete', ease: 'web_ease', sub: 'web_sub', mark: 'web_mark', sim: 'web_simline', type: 'web_subtype', unmark: 'web_unmark', skip: 'skip', hidden: 'hidden',
        }
        if (names[m]) return t(names[m]!)
        if (m === 'flick-none' || m === 'tick-none') return `${t(m === 'flick-none' ? 'flick' : 'web_subtyping')}: ${t('web_reset')}`
        if (m === 'plain-none') return `${t('web_values')}: ${t('web_reset')}`
        if (m.startsWith('by')) return m.slice(2).replace('-', '−')
        if (family === 'flick') return t('flick_' + arg)
        if (family === 'win') return arg === 'none' ? `${t('web_early')}: ${t('web_reset')}` : t(arg)
        if (family === 'sfx' || family === 'conn') return `${t(family === 'sfx' ? 'web_sfx' : 'web_connector')}: ${arg === '0' ? t('web_default') : arg === '1' ? t('web_mute') : arg}`
        return ({ 'big+': '+1', 'big-': '−1', 'small+': '+0.1', 'small-': '−0.1' } as Record<string, string>)[m]
    }
    refreshBar() {
        if (!this.zoom) return
        this.zoom.refresh()
        this.speed.refresh()
        this.metroBtn.classList.toggle('on', settings.metronome)
        const lock = this.stageEl.querySelector<HTMLElement>('.lock')!
        lock.classList.toggle('on', settings.pvLock)
        lock.replaceChildren(icon(settings.pvLock ? 'lock' : 'unlock'))
        lock.title = t(settings.pvLock ? 'web_unlock' : 'web_lock')
        lock.setAttribute('aria-label', lock.title)
        const total = this.audio.duration
        this.seekEl.querySelectorAll('i').forEach((i) => i.remove())
        for (const w of ofKind(this.editor.score, 'wp')) this.seekEl.append(h('i', { style: `left:${(this.editor.timing.toSec(w.tick) / total) * 100}%` }))
        this.seekLength = total
    }
    private seekLength = 1

    get now() {
        return this.audio.playing ? this.audio.time : this.editor.timing.toSec(this.editor.cursor)
    }
    private lastTime = -1
    private lastText = 0
    private tick(at = performance.now()) {
        const { audio, editor, view } = this
        // Edits of others wait until no finger holds on to the chart
        this.live?.flush()
        const now = audio.playing ? audio.frameTime(at) : this.now
        if (audio.playing) {
            editor.cursor = editor.timing.toTick(now)
            view.playing = true
            if (this.showing === 'timeline') {
                // Like MMW4A, the cursor only pushes the view along, so one can scroll ahead of it
                if (settings.followCursor && !this.input.busy && editor.cursor > view.scroll) view.scroll = editor.cursor
                // In this very frame, or it would trail behind the preview
                view.invalidate()
                view.flush()
            }
            if (now > this.seekLength) this.pause()
        } else view.playing = false
        if (now !== this.lastTime) {
            this.lastTime = now
            // Nobody reads hundredths at full speed, and every new text is laid out again
            if (!audio.playing || Math.abs(at - this.lastText) > 60) {
                this.lastText = at
                const hundredths = Math.round(now * 100)
                this.timeEl.textContent = `${Math.floor(hundredths / 6000)}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')}`
            }
            const p = Math.min(1, now / this.seekLength)
            this.fillEl.style.transform = `translateX(${(p - 1) * 100}%)`
            this.knobEl.style.transform = `translateX(${p * this.seekWidth}px)`
        }
        if (!this.stageEl.hidden) this.drawPreview(now)
    }
    private drawPreview(now: number) {
        // Asking the page for a size in every frame makes it lay itself out in every frame
        const { width, height } = (this.pvSize ??= this.pvCanvas.getBoundingClientRect())
        const dpr = Math.min(2, devicePixelRatio || 1)
        const key = [now, width, height, this.editor.score === this.stageScore, this.pvImage].join()
        if (key === this.lastPreview || !width) return
        if (this.stageScore !== this.editor.score) {
            // Compiling a whole chart takes several frames on a phone, so a drag only gets a share of the time
            const start = performance.now()
            if (this.input.busy && start < this.stageAgain) return
            this.stage = new Stage(this.editor.score)
            this.stageScore = this.editor.score
            const end = performance.now()
            this.stageAgain = end + (end - start) * 6
        }
        const still = this.lastPreview
        this.lastPreview = [now, width, height, true, this.pvImage].join()
        const [w, hh] = [Math.round(width * dpr), Math.round(height * dpr)]
        if (this.pvCanvas.width !== w || this.pvCanvas.height !== hh) Object.assign(this.pvCanvas, { width: w, height: hh })
        const board = this.pvBoard
        if (!still || board.width !== w || board.height !== hh) {
            Object.assign(board, { width: w, height: hh })
            const b = board.getContext('2d', { alpha: false })!
            drawBackdrop(b, w, hh, this.pvPicture)
            Stage.drawBoard(b, w, hh)
        }
        const ctx = this.pvCanvas.getContext('2d', { alpha: false })!
        ctx.drawImage(board, 0, 0)
        this.stage!.draw(ctx, w, hh, now, { board: false })
    }

    // ---- panels -------------------------------------------------------------

    openPanel(id: PanelId) {
        this.closePanel()
        const body = h('div', { className: 'body' })
        const el = h('section', { className: 'sheet', aria: { label: PANELS[id].title() } },
            h('header', {}, h('h2', {}, PANELS[id].title()), iconButton('close', t('web_close'), () => this.closePanel())), body)
        this.sheet = { id, el, body }
        this.placeSheet()
        this.renderPanel(true)
    }
    private placeSheet() {
        if (!this.sheet) return
        // Nothing outside of the preview is seen while that has the screen for itself.
        // On a phone the sheet may cover the picture, so it hangs over the whole page there
        const over = document.fullscreenElement === this.stageEl ? this.stageEl : this.root.className === 'bottom' ? this.root : this.mid
        over.append(this.sheet.el)
    }
    /** The page for timing and cutting the song opens where it was last. */
    songTab: 'timing' | 'cut' = 'timing'
    openSong(tab = this.songTab) {
        if (!this.audio.music) return void this.openMusic().then(() => this.audio.music && this.openSong(tab))
        this.pause()
        this.closePanel()
        this.input.cancel()
        void this.audio.unlock()
        this.songEditor ??= new SongEditor(this, tab, () => (this.songEditor = undefined))
    }
    private songEditor?: SongEditor
    private chat!: Chat
    togglePanel(id: PanelId) {
        if (this.sheet?.id === id) this.closePanel()
        else this.openPanel(id)
    }
    closePanel() {
        for (const f of this.onClose.splice(0)) f()
        this.sheet?.el.remove()
        this.sheet = undefined
    }
    onPanelClose(fn: () => void) {
        this.onClose.push(fn)
    }
    private renderPanel(force = false) {
        if (!this.sheet) return
        const { id, body } = this.sheet
        const active = document.activeElement
        // Leave a field alone while someone is typing in it
        if (!force && active && body.contains(active) && /INPUT|TEXTAREA/.test(active.tagName) && (active as HTMLInputElement).type !== 'checkbox') {
            active.addEventListener('blur', () => setTimeout(() => this.renderPanel()), { once: true })
            return
        }
        for (const f of this.onClose.splice(0)) f()
        const { scrollTop } = body
        body.replaceChildren(...PANELS[id].body(this).filter((n): n is Node | string => !!n))
        body.scrollTop = scrollTop
    }
    editObject(id: number) {
        this.editor.select([id])
        this.openPanel('properties')
        const first = this.sheet?.body.querySelector<HTMLInputElement>('input[type=search]')
        if (matchMedia('(pointer: fine)').matches) first?.select()
    }

    // ---- modifiers from fans --------------------------------------------------

    private exclusive(mod: Mod) {
        for (const f of FAMILIES) if (f.includes(mod)) for (const m of f) if (m !== mod) this.editor.setMod(m, false)
    }
    /** While a finger rests on a choice it works like a held key. */
    private fanHover(mods: Mod[], id?: Mod) {
        if (settings.modLasts === 'always') return
        this.sliding = !!id
        if (!id) return void mods.forEach((m) => this.editor.setMod(m, false))
        this.used = this.oneShot = false
        for (const m of mods) this.editor.setMod(m, m === id)
    }
    private fanChoose(mods: Mod[], id: Mod, tapped: boolean) {
        const { editor } = this
        const editing = !SELECT_MODS.has(id)
        // Changing what is selected and getting ready for what comes next look alike, so the gesture tells them apart
        const way = tapped ? 'tap' : 'swipe'
        // While a box is being drawn, it is the box that the choice is for
        const apply = editing && !this.input.boxing && editor.sel.size > 0 && (settings.modApplies === 'both' || settings.modApplies === way)
        const stick = settings.modLasts !== 'held' && (settings.modSticks === 'both' || settings.modSticks === way)
        if (settings.modLasts === 'always') {
            const on = !editor.mods.has(id)
            if (on && apply) return void editor.apply([...editor.sel], [id])
            if (on && !stick) return tapped ? toast(t('web_mods_hold')) : undefined
            if (on) this.exclusive(id)
            return editor.setMod(id, on)
        }
        const used = this.used
        this.used = false
        if (used) return
        if (apply) return void editor.apply([...editor.sel], [id])
        if (!stick) {
            if (tapped) toast(t('web_mods_hold'))
            return
        }
        // Nothing was tapped yet: keep it ready. Edits last for one tap, selecting until switched off
        for (const m of mods) editor.setMod(m, false)
        for (const m of [...editor.mods]) editor.setMod(m, false)
        editor.setMod(id, true)
        this.oneShot = editing
    }
    private oneShot = false
    private modUsed(keep = false) {
        if (this.sliding) this.used = true
        if (keep || !this.oneShot || settings.modLasts === 'always') return
        this.oneShot = false
        queueMicrotask(() => this.editor.clearMods())
    }

    // ---- actions --------------------------------------------------------------

    private actions(): Action[] {
        const { editor } = this
        const any = editor.selected.some(isGrouped)
        const keep = (take: () => ReturnType<Editor['copy']>) => {
            const { score } = editor
            const clip = take()
            if (!clip) return
            const [first] = clip.objs
            void clipPicture(clip, score, score.objs.get(first.id)!.tick - first.tick).catch(() => undefined).then((picture) => library.addClip(clip, picture))
        }
        return [
            { id: 'undo', label: t('undo'), keys: 'Ctrl+Z', glyph: 'undo', enabled: !!editor.undoLabel, run: () => editor.undo() },
            { id: 'redo', label: t('redo'), keys: 'Ctrl+Y', glyph: 'redo', enabled: !!editor.redoLabel, run: () => editor.redo() },
            { id: 'select_all', label: t('select_all'), keys: 'Ctrl+A', glyph: 'select_all', run: () => editor.selectAll() },
            { id: 'cut', label: t('cut'), keys: 'Ctrl+X', glyph: 'cut', enabled: any, run: () => keep(() => editor.cut()) },
            { id: 'copy', label: t('copy'), keys: 'Ctrl+C', glyph: 'copy', enabled: any, run: () => keep(() => editor.copy()) },
            { id: 'paste', label: t('paste'), keys: 'Ctrl+V', glyph: 'paste', enabled: !!editor.clip, run: () => editor.startPaste() },
            { id: 'flip_paste', label: t('flip_paste'), keys: 'Ctrl+Shift+V', glyph: 'flip_paste', enabled: !!editor.clip, run: () => editor.startPaste(true) },
            { id: 'duplicate', label: t('duplicate'), keys: 'Ctrl+D', glyph: 'duplicate', enabled: any, run: () => editor.duplicate() },
            { id: 'flip_duplicate', label: t('flip_duplicate'), keys: 'Ctrl+Shift+D', glyph: 'flip_duplicate', enabled: any, run: () => editor.duplicate(true) },
            { id: 'flip', label: t('flip'), keys: 'Ctrl+F', glyph: 'flip', enabled: any, run: () => editor.flip() },
            { id: 'mirror', label: t('mirror'), keys: 'Ctrl+Shift+F', glyph: 'mirror', enabled: any, run: () => editor.mirror() },
            { id: 'clamp', label: t('clamp'), keys: 'X', glyph: 'clamp', enabled: any, run: () => editor.squeeze(-1) },
            { id: 'spread', label: t('spread'), keys: 'C', glyph: 'spread', enabled: any, run: () => editor.squeeze(1) },
            { id: 'align', label: t('align'), keys: 'Ctrl+Shift+A', glyph: 'align', enabled: any, run: () => editor.align() },
            { id: 'quantize', label: t('quantize'), keys: 'Ctrl+Q', glyph: 'quantize', enabled: any, run: () => editor.quantize() },
            { id: 'layer', label: t('web_change_layer'), glyph: 'layer', enabled: any, run: () => this.openPanel('moveLayer') },
            { id: 'group', label: t('group'), keys: 'Ctrl+G', glyph: 'group', enabled: any, run: () => editor.group() || toast(t('web_group_hint')) },
            { id: 'ungroup', label: t('ungroup'), keys: 'Ctrl+Shift+G', glyph: 'ungroup', enabled: editor.selected.some((o) => isGrouped(o) && o.sub), run: () => editor.ungroup() },
            { id: 'estimate', label: t('web_estimate'), glyph: 'estimate', run: () => this.openPanel('bpm') },
            { id: 'presets', label: t('presets'), glyph: 'presets', run: () => this.openPanel('presets') },
            { id: 'delete', label: t('delete'), keys: 'Del', enabled: editor.sel.size > 0, run: () => editor.remove() },
        ]
    }
    private contextMenu(x: number, y: number) {
        document.querySelector('.menu')?.remove()
        const all = this.actions()
        const menu = h('div', { className: 'menu', role: 'menu' }, ...all.filter((a) => a.id !== 'undo' && a.id !== 'redo').map((a) =>
            h('button', { type: 'button', disabled: a.enabled === false, onclick: () => (close(), a.run()) }, a.label, h('kbd', {}, a.keys ?? ''))))
        const close = () => {
            menu.remove()
            removeEventListener('pointerdown', outside, true)
        }
        const outside = (e: PointerEvent) => !menu.contains(e.target as Node) && close()
        document.body.append(menu)
        const r = menu.getBoundingClientRect()
        menu.style.left = Math.min(x, innerWidth - r.width - 6) + 'px'
        menu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 6)) + 'px'
        setTimeout(() => addEventListener('pointerdown', outside, true))
    }

    // ---- keyboard ---------------------------------------------------------------

    private keyMods(e: KeyboardEvent): Mod[] | undefined {
        if (e.ctrlKey || e.metaKey || e.altKey) return
        const f = /^F([1-5])$/.exec(e.key)
        if (f) return [`${e.shiftKey ? 'conn' : 'sfx'}-${+f[1] % 5}` as Mod]
        return ({
            KeyW: ['flick-up', 'big+'], KeyA: ['flick-left', 'small-'], KeyS: ['flick-down', 'big-'], KeyD: ['flick-right', 'small+'],
            KeyE: ['win-perfect'], KeyR: ['win-great'], KeyG: ['win-good'], KeyF: ['hidden'], KeyT: ['skip'],
            KeyQ: ['reset'], KeyY: ['ease'], KeyZ: ['sub'], KeyM: ['mark'], KeyN: ['unmark'],
        } as Record<string, Mod[]>)[this.letter(e)]
    }
    /** Letters follow the layout (Y and Z trade places on some), positions only where there is no Latin letter. */
    private letter(e: KeyboardEvent) {
        return /^[a-z]$/i.test(e.key) ? 'Key' + e.key.toUpperCase() : e.code
    }
    private key(e: KeyboardEvent) {
        if (e.defaultPrevented) return
        const target = e.target as HTMLElement
        if (/INPUT|TEXTAREA|SELECT/.test(target.tagName) && (target as HTMLInputElement).type !== 'checkbox' && (target as HTMLInputElement).type !== 'range') return
        // Nothing behind a popup or the song page may react
        if (document.querySelector('dialog[open]') || this.songEditor) return
        const { editor } = this
        const ctrl = e.ctrlKey || e.metaKey
        const letter = this.letter(e)
        const run = (id: string) => this.actions().find((a) => a.id === id && a.enabled !== false)?.run()

        const mods = this.keyMods(e)
        if (mods) {
            e.preventDefault()
            const steps = mods.filter((m) => STEPPING_MODS.has(m) && m !== 'mark')
            if (e.repeat && !steps.length) return
            if (!e.repeat) {
                this.oneShot = false
                this.heldKeys.set(e.code, mods)
                for (const m of mods) editor.setMod(m, true)
            }
            if (settings.modApplies === 'none') {
                // As in MMW4A the key only gets ready for a click. Values alone change while the mouse button is held on them
                const on = this.input.pressedOn()
                if (!e.repeat) this.stepKey = on && steps.length ? e.code : undefined
                if (!on || !steps.length || this.stepKey !== e.code) return
                const all = editor.sel.has(on.id) ? [...editor.sel] : [on.id]
                editor.apply(all, steps)
                for (const m of steps) this.input.stepped.add(m + on.id)
                return
            }
            const ids = keyTargets(editor, this.input.hovered())
            if (ids.length && !this.input.busy) {
                editor.apply(ids, e.repeat ? steps : mods)
                for (const id of ids) for (const m of mods) this.input.stepped.add(m + id)
            }
            return
        }
        const combo = (ctrl ? 'C+' : '') + (e.shiftKey ? 'S+' : '') + letter
        const map: Record<string, () => void> = {
            'C+KeyZ': () => editor.undo(), 'C+S+KeyZ': () => editor.redo(), 'C+KeyY': () => editor.redo(),
            'C+KeyC': () => run('copy'), 'C+KeyX': () => run('cut'), 'C+KeyV': () => run('paste'), 'C+S+KeyV': () => run('flip_paste'),
            'C+KeyD': () => run('duplicate'), 'C+S+KeyD': () => run('flip_duplicate'), 'C+KeyF': () => run('flip'), 'C+S+KeyF': () => run('mirror'),
            'C+S+KeyA': () => run('align'), 'C+KeyA': () => editor.selectAll(), 'C+KeyG': () => run('group'), 'C+S+KeyG': () => run('ungroup'), 'C+KeyQ': () => run('quantize'),
            KeyX: () => run('clamp'), KeyC: () => run('spread'),
            'C+KeyS': () => void this.saveChart(), 'C+S+KeyS': () => void this.saveChart(), 'C+KeyO': () => void this.openChart(), 'C+KeyN': () => void this.newChart(), 'C+Comma': () => this.togglePanel('settings'),
            Tab: () => editor.setLayer(editor.layer + 1), 'S+Tab': () => editor.setLayer(editor.layer - 1), 'C+Tab': () => editor.toggleShowAll(), Backquote: () => editor.toggleShowAll(),
            Space: () => this.togglePlay(), Backspace: () => this.stop(), Delete: () => editor.remove(),
            Escape: () => {
                if (editor.pasting) editor.cancelPaste()
                else if (this.input.busy) this.input.cancel()
                else if (this.sheet) this.closePanel()
                else {
                    editor.setTool('select')
                    editor.clearMods()
                }
            },
            ArrowUp: () => this.step(1), ArrowDown: () => this.step(-1), 'C+ArrowUp': () => this.jumpComment(1), 'C+ArrowDown': () => this.jumpComment(-1),
            PageUp: () => this.jumpWaypoint(1), PageDown: () => this.jumpWaypoint(-1),
            ArrowLeft: () => this.showing === 'preview' && this.seekTime(this.now - 1), ArrowRight: () => this.showing === 'preview' && this.seekTime(this.now + 1),
        }
        const tools: Tool[] = ['tap', 'hold', 'tick', 'speed', 'skip', 'nhider', 'chider', 'bpm', 'sig', 'wp']
        const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)
        const action = map[combo] ?? (digit && !ctrl && !e.shiftKey ? () => editor.setTool(tools[(+digit[1] + 9) % 10]) : undefined)
        if (!action) return
        // Buttons keep Space and Enter for themselves
        if (target.tagName === 'BUTTON' && letter === 'Space') target.blur()
        e.preventDefault()
        action()
    }
    /** The key that is changing the value under the held mouse button. */
    private stepKey?: string
    private keyUp(e: KeyboardEvent) {
        const mods = this.heldKeys.get(e.code)
        if (!mods) return
        this.heldKeys.delete(e.code)
        for (const m of mods) this.editor.setMod(m, false)
    }
    private dropKeys() {
        for (const mods of this.heldKeys.values()) for (const m of mods) this.editor.setMod(m, false)
        this.heldKeys.clear()
    }
    private step(by: 1 | -1) {
        const { timing, cursor } = this.editor
        this.seek(timing.snap(cursor + by * 1.01, settings.division, by > 0 ? 'ceil' : 'floor'))
        this.hear(this.editor.cursor)
        this.view.reveal(this.editor.cursor)
    }
    private jumpTo(ticks: number[], by: 1 | -1) {
        const { cursor } = this.editor
        const next = ticks.filter((x) => (by > 0 ? x > cursor : x < cursor)).sort((a, b) => (a - b) * by)[0]
        if (next === undefined) return
        this.seek(next)
        this.hear(next)
        this.view.scrollTo(next)
    }
    private jumpComment(by: 1 | -1) {
        this.jumpTo([...this.editor.score.objs.values()].filter((o) => isGrouped(o) && o.marker).map((o) => o.tick), by)
    }
    goTo(tick: number) {
        this.pause()
        this.seek(tick)
        this.view.scrollTo(tick)
    }
    private jumpWaypoint(by: 1 | -1) {
        this.jumpTo(ofKind(this.editor.score, 'wp').map((w) => w.tick), by)
    }

    // ---- playback -----------------------------------------------------------------

    seek(tick: number) {
        const playing = this.audio.playing || this.audio.starting
        this.editor.setCursor(tick)
        if (playing) void this.audio.play(this.editor.timing.toSec(this.editor.cursor), this.rate)
    }
    /** Plays a moment of the song at a tick, to find where notes belong. */
    hear(tick: number) {
        if (this.audio.playing || this.audio.starting || !settings.hearSong) return
        void this.audio.hear(this.editor.timing.toSec(tick), settings.hearMs / 1000)
    }
    private seekTime(sec: number) {
        this.seek(this.editor.timing.toTick(Math.min(this.seekLength, Math.max(0, sec))))
    }
    togglePlay() {
        if (this.audio.playing || this.audio.starting) return this.pause()
        this.pressTick = this.editor.cursor
        this.playBtn.replaceChildren(icon('pause'))
        if (settings.followCursor) this.view.reveal(this.pressTick)
        void this.audio.play(this.now, this.rate)
    }
    pause() {
        if (!this.audio.playing && !this.audio.starting) return
        this.audio.stop()
        this.lastTime = -1
        this.playBtn.replaceChildren(icon('play'))
        this.editor.setCursor(settings.returnOnPause ? this.pressTick : this.editor.timing.toTick(this.audio.time))
        if (settings.returnOnPause && this.showing === 'timeline') this.view.reveal(this.editor.cursor)
    }
    stop() {
        this.pause()
        this.seek(0)
        this.view.scrollTo(0)
    }
    setRate(rate: number) {
        this.rate = rate
        if (this.audio.playing || this.audio.starting) void this.audio.play(this.now, rate)
        else this.audio.rate = rate
        this.speed.refresh()
    }

    // ---- files ----------------------------------------------------------------------

    private async restore() {
        try {
            for (const id of await library.onDevice()) this.onDevice.add(id)
            const s = await library.session()
            if (!s) return this.editor.load(newScore(), '')
            this.session = s
            await this.editor.open(s.chart, s.name)
            this.editor.dirty = s.dirty
            this.editor.setCursor(s.cursor ?? 0)
            this.view.scrollTo(this.editor.cursor)
            const song = s.musicId && (await library.music(s.musicId))
            if (song) await this.setSong(song)
            this.refresh()
        } catch (e) {
            console.warn('Could not restore the last session', e)
            this.editor.load(newScore(), '')
        }
    }
    touchSession() {
        clearTimeout(this.saveTimer)
        this.saveTimer = window.setTimeout(() => void this.persist(), 1200)
    }
    /** Remembers the open chart, so a reload or a closed tab loses nothing. */
    private async persist() {
        clearTimeout(this.saveTimer)
        const { editor } = this
        if (this.input.busy) return this.touchSession()
        try {
            const chart = await gzip(JSON.stringify(writeLevel(editor.score, settings.density)))
            const live = this.live && { room: this.live.room, unsent: [...this.live.doc.waiting], chart: this.live.doc.chart, chat: this.live.doc.lines.filter((l) => !l.waiting) }
            this.session = { ...this.session, live: live ?? this.session.live, name: editor.fileName, time: Date.now(), chart, dirty: editor.dirty, cursor: Math.round(editor.cursor) }
            await library.saveSession(this.session)
            const visits = this.live?.visits
            if (visits && visits.stamp !== this.visitsKept) {
                this.visitsKept = visits.stamp
                await library.keepVisits(this.live!.room, visits.save())
            }
            if (editor.dirty && Date.now() - this.lastAuto > settings.autosaveMinutes * 60_000) {
                this.lastAuto = Date.now()
                await library.addAutosave({ ...this.saved(chart), name: this.base() + '_autosave.gz' })
            }
        } catch (e) {
            if ((e as Error)?.name === 'QuotaExceededError') toast(t('web_storage_full'), true)
        }
    }
    private visitsKept = ''
    private base() {
        return (this.editor.fileName || 'Chart').replace(/(_autosave)?\.gz$/i, '')
    }
    private saved(chart: Blob): SavedFile {
        return { name: this.base() + '.gz', time: Date.now(), chart, musicId: this.session.musicId, musicName: this.session.musicName }
    }
    rename(name: string) {
        this.editor.fileName = name.trim().replace(/\.gz$/i, '') + '.gz'
        this.editor.emit('file')
    }
    /** Keeps the chart that is about to be replaced. */
    private async shelve() {
        this.pause()
        // A host takes everyone along
        if (this.live && !this.live.host) {
            void this.leaveLive()
            toast(t('web_live_left'))
        }
        if (this.editor.score.objs.size > 2 || this.session.musicId) await library.addRecent({ ...this.saved(await this.editor.save()), dirty: this.editor.dirty }).catch(() => undefined)
    }
    /** From when a host begins to open another chart until the others get it, nothing of the old one may come in between. */
    private swapping = false
    /** The chart that was just opened becomes the one that everyone edits. */
    private shareChart() {
        const { live, editor, session } = this
        if (!live) return
        const { dirty, fileName } = editor
        editor.load(live.doc.replace(editor.score, this.base(), session.musicId ? { id: session.musicId, name: session.musicName ?? '' } : undefined), fileName)
        editor.live = live.doc
        editor.dirty = dirty
        if (live.people.length) toast(t('web_live_chart_all'))
        this.showLive()
    }
    async newChart() {
        const asked = !!this.live && !this.live.host
        if (!(await this.mayLeave())) return
        if (!asked && this.editor.dirty && !(await ask(t('web_unsaved_new'), t('new'), t('cancel')))) return
        await this.shelve()
        await this.setSong(undefined)
        this.session = { name: '', time: 0, chart: new Blob(), dirty: false, cursor: 0 }
        this.editor.load(newScore(), '')
        this.shareChart()
        this.view.scrollTo(0)
        this.closePanel()
    }
    async openChart() {
        // No filter: the earlier mobile editor exported charts without an extension, and a filter would hide them
        const f = await pickFile('')
        if (f) await this.loadChart(f, f.name)
    }
    private async loadChart(f: Blob, name: string, song?: SavedFile) {
        if (!(await this.mayLeave())) return false
        await this.shelve()
        this.swapping = true
        try {
            return await this.takeChart(f, name, song)
        } finally {
            this.swapping = false
        }
    }
    private async takeChart(f: Blob, name: string, song?: SavedFile) {
        try {
            if (await this.editor.open(f, name.trim().replace(/(_autosave)?\.gz$|\.json$/i, '') + '.gz')) toast(t('web_old_editor'))
        } catch (e) {
            toast(`${t('error_load_score_file')}: ${(e as Error).message}`, true)
            return false
        }
        this.editor.dirty = !!song?.dirty
        if (returnLook()) this.dropBackground()
        // The file does not name its song, but this browser may know it
        const known = song ?? (await library.recent()).find((r) => r.name === this.editor.fileName)
        this.session = { name: this.editor.fileName, time: 0, chart: f, dirty: this.editor.dirty, cursor: 0, musicId: known?.musicId, musicName: known?.musicName }
        const music = known?.musicId && (await library.music(known.musicId))
        if (!music) this.session.musicId = this.session.musicName = undefined
        this.shareChart()
        await this.setSong(music || undefined)
        this.view.scrollTo(0)
        this.closePanel()
        this.touchSession()
        this.refresh()
        return true
    }
    /** Opens a level that was downloaded from a Sonolus server, with its song and pictures. */
    async openLevel({ info, chart, song, cover, background }: Loaded) {
        const title = info.title.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').slice(0, 100)
        // Someone's changed copy of the same level must not be replaced by the original
        await this.shelve()
        const taken = new Set((await library.recent()).filter((f) => f.dirty).map((f) => f.name))
        let name = title
        for (let i = 2; taken.has(name + '.gz'); i++) name = `${title} (${i})`
        if (!(await this.loadChart(chart, name + '.gz'))) return
        await this.attachSong(song, name)
        await presetIntro(this.editor.fileName.replace(/\.gz$/, ''), { title: info.title, credits: [info.artists, info.author && `Chart: ${info.author}`].filter(Boolean).join('\n'), level: info.rating, cover })
        if (!background) return
        this.setBackground('preview', background.image)
        borrowLook(background.blur, background.mask)
    }
    openSaved(f: SavedFile) {
        return this.loadChart(f.chart, f.name, f)
    }
    async saveChart() {
        const chart = await this.editor.save()
        const name = this.base() + '.gz'
        this.editor.fileName = name
        download(chart, name)
        this.editor.markSaved()
        await library.addRecent(this.saved(chart)).catch(() => undefined)
        toast(t('web_saved'))
    }
    /** Songs that are files on this device already. The others are only in the storage of the browser. */
    private readonly onDevice = new Set<string>()
    private keepOnDevice(id: string) {
        this.onDevice.add(id)
        return library.addOnDevice(id).catch(() => undefined)
    }
    /** Whether the open song came from a level, another person or a cut, and was not downloaded yet. */
    get songToDownload() {
        const { musicId } = this.session
        return !!musicId && !this.onDevice.has(musicId)
    }
    async downloadSong() {
        const { musicId, musicName } = this.session
        const song = musicId && (await library.music(musicId).catch(() => undefined))
        if (!song) return toast(t('error_load_music_file'), true)
        download(song, await songFileName(song, musicName ?? ''))
        await this.keepOnDevice(musicId)
        toast(t('web_saved'))
        this.editor.emit('file')
    }
    async openMusic() {
        if (!(await this.maySong())) return
        const f = await pickFile(AUDIO_TYPES)
        if (f) await this.attachSong(f, f.name)
    }
    private async dropMusic(f: File) {
        if (await this.maySong()) await this.attachSong(f, f.name)
    }
    private async attachSong(f: Blob, name: string, original?: { id?: string; name?: string }) {
        try {
            await this.setSong(f)
        } catch {
            return toast(t('error_load_music_file'), true)
        }
        // Awaited first: autosaving puts a new object in `this.session`, and the old one must not get the song
        const id = await library.addMusic(f, name).catch(() => void toast(t('web_storage_full'), true))
        // Only what someone picked or dropped is a file. Levels and cuts come as plain data
        if (id && f instanceof File) await this.keepOnDevice(id)
        // With the shared song missing here, this is only one's own copy of it
        const mine = !!this.live && (!this.live.host || !!this.songMissing)
        this.session.musicId = id ?? undefined
        this.session.musicName = name
        if (mine) this.ownSong = true
        else if (id) {
            this.ownSong = false
            this.live?.doc.setSong({ id, name })
        }
        this.session.originalId = original?.id
        this.session.originalName = original?.name
        this.session.originalShift = undefined
        this.session.cut = undefined
        this.editor.emit('file')
    }
    private async setSong(f: Blob | undefined) {
        this.pause()
        await this.audio.setMusic(f)
        this.view.loudness = this.audio.loudness()
        this.view.invalidate()
        this.refreshBar()
    }
    /** `shift` is how much later the new file starts in the old one, in ms, when the notes should follow. */
    async replaceSong(f: Blob, name: string, shift = 0) {
        const { musicId, musicName, originalId, originalName, originalShift } = this.session
        await this.attachSong(f, name, { id: originalId ?? musicId, name: originalName ?? musicName })
        this.session.originalShift = (originalShift ?? 0) + shift
        this.shiftMusic(shift)
    }
    private shiftMusic(ms: number) {
        if (ms) this.editor.edit('Music offset', (d) => (d.musicOffset = +(d.musicOffset + ms).toFixed(3)))
    }
    /** Links such as `?level=131` open that level. */
    private async openLink() {
        const link = new URLSearchParams(location.search)
        const room = link.get('live')
        if (room) return this.openLive(room)
        const level = link.get('level')
        if (!level) return
        // Once dealt with it goes from the address, so that a reload brings back the chart as it was left
        const forget = () => setAddress('level')
        // On a no it waits in that panel
        levelLink.text = level
        if (this.editor.dirty && !(await ask(t('web_link_unsaved'), t('web_sonolus_load'), t('web_link_later')))) return forget()
        levelLink.atOnce = true
        this.openPanel('sonolus')
        this.onPanelClose(forget)
    }
    // ---- editing together ---------------------------------------------------

    async openLive(room: string) {
        if (this.live || this.liveState === 'joining') return
        const again = this.session.live?.room === room
        if (!again && this.editor.dirty && !(await ask(t('web_live_unsaved'), t('web_live_join'), t('web_link_later')))) return setAddress('live')
        if (!again && !settings.liveName) this.setLiveName(await askText(t('web_live_name_ask'), t('web_live_person'), t('web_live_join'), t('web_live_name_skip')))
        await this.joinLive(room)
    }
    /** It is kept for the next time as well. */
    setLiveName(name: string) {
        settings.liveName = name.trim().slice(0, 40)
        this.live?.tell()
        this.showLive()
    }
    /** Shares the open chart. */
    async startLive() {
        if (this.live || this.liveState === 'joining') return
        this.setLive('joining')
        try {
            const { musicId, musicName } = this.session
            const song = musicId ? { id: musicId, name: musicName ?? '' } : undefined
            const { score } = this.editor
            const live = await LiveSession.start(score, song, this.base(), this.liveHooks())
            // Edits from while the server was answering
            if (score !== this.editor.score) live.doc.local(score, this.editor.score)
            this.goLive(live)
        } catch (e) {
            this.setLive(e instanceof LiveError ? e.why : 'other')
        }
    }
    async joinLive(room: string, unsent = this.session.live?.room === room ? this.session.live.unsent : []) {
        const again = this.session.live?.room === room
        this.setLive('joining')
        if (!again) this.openPanel('live')
        try {
            const { session: live, name, score, other } = await LiveSession.join(room, unsent, this.liveHooks(), again ? await library.visits(room).catch(() => undefined) : undefined, again ? this.session.live?.chart : undefined)
            if (!again) {
                await this.shelve()
                await this.setSong(undefined)
                if (returnLook()) this.dropBackground()
                this.session = { name: '', time: 0, chart: new Blob(), dirty: true, cursor: 0 }
            }
            // It happened while this page was away
            const old = again && other ? this.openNow : undefined
            const { cursor } = this.editor
            this.editor.load(score, name.replace(/\.gz$/i, '') + '.gz')
            this.editor.dirty = true
            if (again && !old) this.editor.setCursor(cursor)
            else this.view.scrollTo(0)
            this.goLive(live)
            if (old) void this.offerOld(old, this.base())
            if (!again) this.closePanel()
            toast(t('web_live_joined'))
        } catch (e) {
            const why = e instanceof LiveError ? e.why : 'other'
            if (!(e instanceof LiveError)) console.error(e)
            this.setLive(why)
            if (this.sheet?.id !== 'live') this.openPanel('live')
            if (why === 'gone' || why === 'kicked') {
                this.session.live = undefined
                setAddress('live')
            }
        }
    }
    private goLive(live: LiveSession) {
        this.live = live
        this.editor.live = live.doc
        this.songAsked.clear()
        this.wasHost = live.host
        const before = this.session.live?.room === live.room ? this.session.live.chat : undefined
        if (before) live.doc.remember(before)
        this.chat.start(live.doc.lines, before && new Set(before.map((l) => l.id)))
        setAddress('live', live.room)
        this.setLive('on')
        live.run()
        this.touchSession()
    }
    /** The chart stays here as one's own copy. */
    async leaveLive() {
        const { live } = this
        if (!live) return
        this.live = this.editor.live = undefined
        this.session.live = undefined
        setAddress('live')
        this.setLive('off')
        this.touchSession()
        await live.leave()
    }
    /**
     * Only the host changes a shared song. Anyone else may leave for it, which this asks.
     * `own`: it is fine to open the file of a song that could not be sent here.
     */
    async maySong(own = true) {
        const { live } = this
        if (!live || live.host || (own && (this.songMissing || this.ownSong))) return true
        if (!(await ask(t('web_live_song_host'), t('web_live_go_on'), t('cancel')))) return false
        // Maybe one has become the host by now, or is out already
        if (this.live && !this.live.host) {
            void this.leaveLive()
            toast(t('web_live_left'))
        }
        return true
    }
    /** Opening another chart takes everyone along if the host does it. Anyone else leaves for that. */
    async mayLeave() {
        return !this.live || this.live.host || ask(t('web_live_leave_ask'), t('web_live_go_on'), t('cancel'))
    }
    /** The host has opened another chart. The one from before is kept, and can be downloaded as well. */
    private async offerOld(old: { score: Score; file: SavedFile; dirty: boolean }, name: string) {
        if (old.score.objs.size <= 2) return toast(named('web_live_chart_to', name))
        try {
            const file = { ...old.file, time: Date.now(), chart: await gzip(JSON.stringify(writeLevel(old.score, settings.density))) }
            await library.addRecent({ ...file, dirty: old.dirty }).catch(() => undefined)
            // One after the other, if the host opens several
            const text = named('web_live_chart_new', name).replace('{old}', () => file.name.replace(/\.gz$/, ''))
            await this.offer(text, file)
        } catch (e) {
            console.warn('The old chart', e)
        }
    }
    /** The host has changed the song, which someone may want to go on with in a copy of their own. */
    private async offerBefore(song: Song, score: Score) {
        const { musicId, musicName } = this.session
        if (!musicId || musicId === song.id || score.objs.size <= 2) return
        try {
            // Under a name of its own, by which the editor finds the old song again
            const title = (musicName ?? '').replace(/\.\w{2,4}$/, '').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').slice(0, 60)
            const file = { ...this.saved(new Blob()), name: `${this.base()} (${title || 'song'}).gz` }
            file.chart = await gzip(JSON.stringify(writeLevel(score, settings.density)))
            if (await this.offer(named('web_live_song_new', song.name), file)) await library.addRecent(file)
        } catch (e) {
            console.warn('The chart with the old song', e)
        }
    }
    /** Lets someone download a chart that the host replaced, and then its song, unless that is a file here already. */
    private offer(text: string, file: SavedFile) {
        const { musicId, musicName = '' } = file
        // Looked up now, as the browser may let go of it while the question is open
        const found = musicId && !this.onDevice.has(musicId) ? library.music(musicId).catch(() => undefined) : undefined
        const answer = this.offers.then(async () => {
            const song = await found
            const songName = song && (await songFileName(song, musicName))
            if (!(await ask(text, t('web_save_chart'), t('web_live_chart_skip')))) return false
            download(file.chart, file.name)
            if (song && musicId && !this.onDevice.has(musicId) && (await ask(named('web_live_song_too', musicName || songName!), t('web_save_song'), t('web_live_chart_skip')))) {
                download(song, songName!)
                await this.keepOnDevice(musicId)
                this.editor.emit('file')
            }
            return true
        })
        // The next question comes in any case
        this.offers = answer.then(() => undefined, () => undefined)
        return answer
    }
    private offers: Promise<void> = Promise.resolve()
    private get openNow() {
        return { score: this.editor.score, file: this.saved(new Blob()), dirty: this.editor.dirty }
    }
    async makeHost(p: Person) {
        const { live } = this
        const name = this.nameOf(p.slot, p.here.name)
        if (!live || !(await ask(named('web_live_host_ask', name), t('web_live_host_give'), t('cancel')))) return
        try {
            const now = live.people.find((x) => x.id === p.id)
            if (now && (await live.makeHost(now.me))) toast(named('web_live_host_given', name))
            else toast(named('web_live_not_here', name), true)
        } catch {
            toast(t('web_live_failed'), true)
        }
    }
    /** Sends someone away, and undoes what has happened since they came if that is wished. */
    async kick(p: Person) {
        const { live } = this
        if (!live) return
        const name = this.nameOf(p.slot, p.here.name)
        const before = live.visits.of(p.id)
        const back = h('input', { type: 'checkbox' })
        const time = typeof before === 'object' && before.at ? ` (${new Date(before.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : ''
        const more = typeof before === 'object'
            ? [h('label', { className: 'field check' }, h('span', {}, t('web_live_back') + time), back), h('p', { className: 'hint' }, t('web_live_back_hint'))]
            : [h('p', { className: 'hint' }, t(before ? 'web_live_back_none' : 'web_live_back_unknown'))]
        if (!(await ask(named('web_live_kick_ask', name), t('web_live_kick'), t('cancel'), ...more))) return
        try {
            // They may have loaded the page again while this was open
            const now = live.people.find((x) => x.id === p.id)
            const done = now && (await live.kick(now.me))
            if (!done || done.missing) toast(named('web_live_not_here', name), true)
            else toast(named(done.address ? 'web_live_kick_done' : done.app ? 'web_live_kick_app' : 'web_live_kick_same', name), !done.address)
            if (!back.checked || typeof before !== 'object') return live.tell()
            await live.catchUp()
            if (this.live === live) this.editor.restore('Roll back', before.score)
        } catch (e) {
            console.warn('Kick', e)
            toast(t('web_live_failed'), true)
        }
    }
    setChatOpacity(v: number) {
        settings.chatOpacity = v
        this.chat.look()
    }
    say(text: string) {
        const { live } = this
        live?.doc.say({ name: settings.liveName.trim().slice(0, 40), slot: live.slot, text, at: Date.now() })
        this.chat.update()
        this.touchSession()
    }
    get liveLink() {
        return this.live && new URL('?live=' + this.live.room, location.origin + location.pathname).href
    }
    private liveHooks(): LiveHooks {
        return {
            here: () => ({
                name: settings.liveName.trim().slice(0, 40), tick: Math.round(this.editor.cursor), sel: [...this.editor.sel].slice(0, 300),
                layer: this.editor.score.layers[this.editor.layer]?.key ?? '', song: this.session.musicId,
            }),
            every: () => settings.liveEvery,
            busy: () => this.input.busy || this.swapping,
            adopt: (score, chart) => {
                const { editor, live } = this
                if (!chart || !live) return editor.adopt(score)
                const old = this.openNow
                this.pause()
                this.input.cancel()
                editor.load(score, chart.name.replace(/\.gz$/i, '') + '.gz')
                editor.live = live.doc
                editor.dirty = true
                this.view.scrollTo(0)
                this.touchSession()
                void this.offerOld(old, this.base())
            },
            changed: () => this.showLive(),
            chat: () => (this.chat.update(), this.touchSession()),
            score: () => this.editor.score,
            song: (song, before) => {
                if (song && before) void this.offerBefore(song, before)
                void this.wantSong(song)
            },
            songFile: async (id) => (id === this.session.musicId ? library.music(id) : undefined),
            gotSong: (song, file) => void this.keepSong(song, file),
            ended: (why) => {
                const { live } = this
                if (!live) return
                this.live = this.editor.live = undefined
                // The server let go of the place in the meantime. The chart is still there, and so are one's edits
                if (this.session.live) this.session.live.chart = live.doc.chart
                if (why === 'left') return void this.joinLive(live.room, live.doc.waiting)
                this.session.live = undefined
                setAddress('live')
                this.setLive(why)
                toast(t(liveTexts[why] ?? 'web_live_failed'), true)
            },
        }
    }
    get songMissing() {
        const song = this.live?.doc.song
        return song && song.id !== this.session.musicId && !this.ownSong ? song : undefined
    }
    /** A file that was opened here because the shared song could not be sent. */
    private ownSong = false
    private async wantSong(song?: Song) {
        this.ownSong = false
        this.songAsked.clear()
        if (!song) {
            if (!this.session.musicId) return
            Object.assign(this.session, NO_SONG)
            await this.setSong(undefined)
            this.editor.emit('file')
            return this.showLive()
        }
        if (song.id === this.session.musicId) return
        const file = await library.music(song.id)
        if (file) return this.keepSong(song, file)
        this.askForSong()
        this.showLive()
    }
    private askForSong() {
        const { live, songMissing } = this
        if (!live || !songMissing || this.songOpening || live.post.progress !== undefined) return
        const tries = (me: string) => this.songAsked.get(me) ?? 0
        const from = live.people.filter((p) => p.here.song === songMissing.id && tries(p.me) < 3).sort((a, b) => tries(a.me) - tries(b.me))[0]
        if (!from) return
        this.songAsked.set(from.me, tries(from.me) + 1)
        void live.fetchSong(songMissing, from.me).then((ok) => ok || this.showLive())
    }
    retrySong() {
        this.songAsked.clear()
        this.askForSong()
    }
    private async keepSong(song: Song, file: Blob) {
        if (this.live?.doc.song?.id !== song.id) return
        this.songOpening = true
        try {
            await this.setSong(file)
        } catch {
            this.ownSong = true
            return toast(t('error_load_music_file'), true)
        } finally {
            this.songOpening = false
        }
        Object.assign(this.session, { ...NO_SONG, musicId: song.id, musicName: song.name })
        await library.addMusic(file, song.name).catch(() => void toast(t('web_storage_full'), true))
        this.editor.emit('file')
        this.showLive()
    }
    private setLive(s: LiveState) {
        this.liveState = s
        this.showLive()
    }
    private liveShown = ''
    private wasHost = false
    private showLive() {
        const { live } = this
        this.liveBtn.hidden = !live
        this.view.others = (live?.people ?? []).map((p) => ({ name: this.nameOf(p.slot, p.here.name), color: COLORS[p.slot], tick: p.here.tick, sel: new Set(p.here.sel) }))
        this.view.invalidate()
        if (live) this.askForSong()
        if (live && live.host !== this.wasHost) {
            this.wasHost = live.host
            if (live.host) toast(t('web_live_host_now'))
        }
        // Cursors move many times a second. A button that is replaced under a finger would miss the tap
        const shown = JSON.stringify([this.liveState, settings.liveName, live && [live.room, live.host, live.offline, live.post.progress, this.songMissing, live.people.map((p) => [p.me, p.slot, p.host, p.here.name])]])
        if (shown === this.liveShown) return
        this.liveShown = shown
        this.chat.update()
        if (live) {
            this.liveBtn.classList.toggle('off', live.offline)
            this.liveBtn.replaceChildren(...[{ slot: live.slot }, ...live.people].map((p) => h('i', { style: `background:${COLORS[p.slot]}` })))
            this.liveBtn.setAttribute('aria-label', `${t('web_live')}: ${live.people.length + 1}`)
        }
        if (this.sheet?.id === 'live') this.renderPanel()
    }
    nameOf(slot: number, name: string) {
        return name || `${t('web_live_person')} ${slot + 1}`
    }

    async restoreSong() {
        const { originalId, originalName, originalShift } = this.session
        const f = originalId && (await library.music(originalId))
        if (!f) return
        await this.attachSong(f, originalName ?? 'song')
        this.shiftMusic(-(originalShift ?? 0))
    }
    setBackground(where: 'preview' | 'timeline', f: Blob) {
        const url = URL.createObjectURL(f)
        if (where === 'preview') {
            returnLook()
            this.pvImage = url
        } else this.view.backgroundUrl = url
        this.lastPreview = ''
        this.view.invalidate()
    }
    /** What the preview shows behind the stage, if anything. */
    get pvPicture() {
        return settings.pvBackground ? image(this.pvImage ?? DEFAULT_BG) : undefined
    }
    pvReady() {
        return loaded([this.pvImage ?? DEFAULT_BG])
    }
    private dropBackground() {
        this.pvImage = undefined
        this.lastPreview = ''
    }
    resetBackground() {
        defaultLook()
        this.dropBackground()
    }
    async screenshot() {
        await loaded(PREVIEW_ASSETS())
        const c = h('canvas', { width: 1920, height: 1080 })
        const ctx = c.getContext('2d')!
        await this.pvReady()
        drawBackdrop(ctx, 1920, 1080, this.pvPicture)
        new Stage(this.editor.score).draw(ctx, 1920, 1080, this.now)
        c.toBlob((b) => b && download(b, `${this.base()} ${this.timeEl.textContent!.replace(':', '.')}.png`))
    }
}
