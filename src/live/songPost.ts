/**
 * Hands the song from one browser to the other directly (WebRTC), so that it never goes
 * through the server. The two only need the server to find each other. Some mobile
 * networks do not allow it; then one opens the song file oneself.
 */
export type SongMail = { type: 'ask'; key: string; song: string; sdp: string } | { type: 'answer'; key: string; sdp: string } | { type: 'no'; key: string }

interface Hooks {
    send: (to: string, mail: SongMail) => void
    file: (song: string) => Promise<Blob | undefined>
    changed: () => void
}
const SERVERS: RTCConfiguration = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] }
const PIECE = 16_000
/** Without any progress for so long, it is not going to work. */
const PATIENCE = 25_000

interface Asking {
    pc: RTCPeerConnection
    from: string
    done: (file?: Blob) => void
}

export class SongPost {
    /** How much of the song has arrived, from 0 to 1. */
    progress?: number
    private asking = new Map<string, Asking>()
    private giving = new Set<RTCPeerConnection>()

    constructor(private hooks: Hooks) {}

    get active() {
        return this.asking.size + this.giving.size > 0
    }

    async ask(from: string, song: string): Promise<Blob | undefined> {
        if (typeof RTCPeerConnection === 'undefined') return
        const pc = new RTCPeerConnection(SERVERS)
        const key = Math.random().toString(36).slice(2)
        this.progress = 0
        this.hooks.changed()
        const file = await new Promise<Blob | undefined>((resolve) => {
            let timer = 0
            const wait = () => {
                clearTimeout(timer)
                timer = window.setTimeout(() => done(), PATIENCE)
            }
            const done = (file?: Blob) => {
                clearTimeout(timer)
                resolve(file)
            }
            this.asking.set(key, { pc, from, done })
            wait()
            const line = pc.createDataChannel('song')
            line.binaryType = 'arraybuffer'
            const parts: ArrayBuffer[] = []
            let [size, got, type] = [0, 0, '']
            line.onmessage = (e) => {
                wait()
                if (typeof e.data === 'string') return void ({ size, type } = JSON.parse(e.data))
                parts.push(e.data)
                got += e.data.byteLength
                const now = got / size
                if (now - (this.progress ?? 0) > 0.02 || now >= 1) {
                    this.progress = now
                    this.hooks.changed()
                }
                if (got >= size) done(new Blob(parts, { type }))
            }
            pc.onconnectionstatechange = () => pc.connectionState === 'failed' && done()
            void pc.createOffer()
                .then((o) => pc.setLocalDescription(o))
                .then(() => gathered(pc))
                .then(() => this.hooks.send(from, { type: 'ask', key, song, sdp: pc.localDescription!.sdp }))
                .catch(() => done())
        })
        pc.close()
        this.asking.delete(key)
        this.progress = undefined
        this.hooks.changed()
        return file
    }

    async receive(from: string, m: SongMail) {
        if (m.type !== 'ask') {
            const a = this.asking.get(m.key)
            if (!a || a.from !== from) return
            if (m.type === 'no') return a.done()
            return a.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => a.done())
        }
        const file = await this.hooks.file(m.song)
        if (!file || typeof RTCPeerConnection === 'undefined') return this.hooks.send(from, { type: 'no', key: m.key })
        const pc = new RTCPeerConnection(SERVERS)
        this.giving.add(pc)
        let timer = 0
        const stop = () => {
            clearTimeout(timer)
            pc.close()
            this.giving.delete(pc)
        }
        const wait = () => {
            clearTimeout(timer)
            timer = window.setTimeout(stop, PATIENCE)
        }
        wait()
        pc.onconnectionstatechange = () => /failed|closed|disconnected/.test(pc.connectionState) && stop()
        pc.ondatachannel = ({ channel }) => {
            channel.binaryType = 'arraybuffer'
            channel.bufferedAmountLowThreshold = PIECE * 8
            const give = async () => {
                const data = await file.arrayBuffer()
                channel.send(JSON.stringify({ size: data.byteLength, type: file.type }))
                for (let i = 0; i < data.byteLength; i += PIECE) {
                    if (channel.bufferedAmount > PIECE * 32) await new Promise((r) => channel.addEventListener('bufferedamountlow', r, { once: true }))
                    if (channel.readyState !== 'open') return stop()
                    channel.send(data.slice(i, i + PIECE))
                    wait()
                }
            }
            const go = () => void give().catch(stop)
            if (channel.readyState === 'open') go()
            else channel.onopen = go
            // The other side hangs up once it has everything
            channel.onclose = stop
        }
        try {
            await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
            await pc.setLocalDescription(await pc.createAnswer())
            await gathered(pc)
            this.hooks.send(from, { type: 'answer', key: m.key, sdp: pc.localDescription!.sdp })
        } catch {
            stop()
        }
    }
    /** Those who left will not send anything any more. */
    present(people: string[]) {
        for (const a of this.asking.values()) if (!people.includes(a.from)) a.done()
    }
    close() {
        for (const a of this.asking.values()) a.done()
        for (const pc of this.giving) pc.close()
        this.giving.clear()
    }
}
/** Waits until the browser knows its own addresses, so that one letter each way is enough. */
const gathered = (pc: RTCPeerConnection) =>
    new Promise<void>((resolve) => {
        if (pc.iceGatheringState === 'complete') return resolve()
        const timer = setTimeout(resolve, 2500)
        pc.addEventListener('icegatheringstatechange', () => {
            if (pc.iceGatheringState !== 'complete') return
            clearTimeout(timer)
            resolve()
        })
    })
