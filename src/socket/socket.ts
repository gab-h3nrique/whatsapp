import crypto from 'crypto'
import type http from 'http'
import type { Duplex } from 'stream'
import { WhatsAppAccountModel } from '../models/whatsAppAccount'
import auth from '../utils/auth'
import Whatsapp from '../whatsapp/whatsapp'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const MAX_BUFFER = 20 * 1024 * 1024

interface SocketClient {

    id: string
    socket: Duplex
    channel: string | null
    buffer: Buffer

}

function factory() {

    const clients = new Map<string, SocketClient>()

    function encodeFrame(payloadText: string, opcode: number = 0x1): Buffer {

        const payload = Buffer.from(payloadText, 'utf8')

        const length = payload.length

        if (length < 126) {

            const frame = Buffer.allocUnsafe(2 + length)

            frame[0] = 0x80 | opcode

            frame[1] = length

            payload.copy(frame, 2)

            return frame

        }

        if (length < 65536) {

            const frame = Buffer.allocUnsafe(4 + length)

            frame[0] = 0x80 | opcode

            frame[1] = 126

            frame.writeUInt16BE(length, 2)

            payload.copy(frame, 4)

            return frame

        }

        const frame = Buffer.allocUnsafe(10 + length)

        frame[0] = 0x80 | opcode

        frame[1] = 127

        frame.writeBigUInt64BE(BigInt(length), 2)

        payload.copy(frame, 10)

        return frame

    }

    function sendRaw(client: SocketClient, data: unknown) {

        if (client.socket.destroyed || !client.socket.writable) return

        try {

            const text = typeof data === 'string' ? data : JSON.stringify(data)

            client.socket.write(encodeFrame(text, 0x1))

        } catch {

            clients.delete(client.id)

            client.socket.destroy()

        }

    }

    function sendPong(client: SocketClient, payload: Buffer) {

        if (client.socket.destroyed || !client.socket.writable) return

        try {

            const len = Math.min(payload.length, 125)

            const frame = Buffer.allocUnsafe(2 + len)

            frame[0] = 0x8a

            frame[1] = len

            payload.copy(frame, 2, 0, len)

            client.socket.write(frame)

        } catch {

            clients.delete(client.id)

            client.socket.destroy()

        }

    }

    function parseQueryParams(url?: string): URLSearchParams | null {

        if (!url) return null

        const queryIndex = url.indexOf('?')

        if (queryIndex === -1) return null

        return new URLSearchParams(url.slice(queryIndex + 1))

    }

    function parseTokenFromUrl(url?: string): string {

        const params = parseQueryParams(url)

        if (!params) return ''

        return params.get('token') || ''

    }

    function parseChannelFromUrl(url?: string): string | null {

        const params = parseQueryParams(url)

        if (!params) return null

        const raw = params.get('channel') || params.get('account') || params.get('number')

        if (!raw || !raw.trim()) return null

        return raw.trim()

    }

    function replySocket(client: SocketClient, event: string, payload: Record<string, unknown>, requestId?: string) {

        sendRaw(client, {

            event,
            requestId: requestId || null,
            ...payload,
            timestamp: new Date().toISOString(),

        })

    }

    async function handleSendMessage(client: SocketClient, parsed: any, requestId?: string) {

        const from = parsed?.from ? String(parsed.from) : (client.channel || '')
        const to = parsed?.to ? String(parsed.to) : ''
        const message = parsed?.message ? String(parsed.message) : undefined
        const base64 = parsed?.base64 ? String(parsed.base64) : undefined

        if (!from) return replySocket(client, 'message_result', { success: false, status: 400, data: null, message: 'from property is required.' }, requestId)

        if (!to) return replySocket(client, 'message_result', { success: false, status: 400, data: null, message: 'to property is required.' }, requestId)

        if (!message && !base64) return replySocket(client, 'message_result', { success: false, status: 400, data: null, message: 'message or base64 property is required.' }, requestId)

        const found = await WhatsAppAccountModel.find(from)

        if (!found) return replySocket(client, 'message_result', { success: false, status: 404, data: null, message: 'WhatsApp account not found.' }, requestId)

        const result = await Whatsapp.send(found.id, to, message, base64)

        return replySocket(client, 'message_result', { success: result.success, status: result.status, data: result.data, message: result.message }, requestId)

    }

    async function handleTyping(client: SocketClient, parsed: any, requestId?: string) {

        const from = parsed?.from ? String(parsed.from) : (client.channel || '')
        const to = parsed?.to ? String(parsed.to) : ''
        const seen = Boolean(parsed?.seen)

        if (!from) return replySocket(client, 'typing_result', { success: false, status: 400, data: null, message: 'from property is required.' }, requestId)

        if (!to) return replySocket(client, 'typing_result', { success: false, status: 400, data: null, message: 'to property is required.' }, requestId)

        const found = await WhatsAppAccountModel.find(from)

        if (!found) return replySocket(client, 'typing_result', { success: false, status: 404, data: null, message: 'WhatsApp account not found.' }, requestId)

        const ok = await Whatsapp.typing(found.id, to, seen)

        return replySocket(client, 'typing_result', { success: ok, status: 200, data: { typing: ok }, message: '' }, requestId)

    }

    async function handleClientMessage(client: SocketClient, text: string) {

        let parsed: any

        try {

            parsed = JSON.parse(text)

        } catch {

            return

        }

        const type = typeof parsed?.type === 'string' ? parsed.type.trim() : ''
        const requestId = typeof parsed?.requestId === 'string' ? parsed.requestId : undefined

        if (!type) return

        try {

            if (type === 'subscribe') {

                const nextChannel = typeof parsed.channel === 'string' ? parsed.channel.trim() : ''

                client.channel = nextChannel || null

                return replySocket(client, 'subscribed', { success: true, channel: client.channel }, requestId)

            }

            if (type === 'message' || type === 'send_message') return await handleSendMessage(client, parsed, requestId)

            if (type === 'typing') return await handleTyping(client, parsed, requestId)

        } catch (error: any) {

            const status = typeof error?.status === 'number' ? error.status : 500

            const message = error?.message || 'Internal server error'

            replySocket(client, 'error', { success: false, status, data: null, message }, requestId)

        }

    }

    function decodeFrames(client: SocketClient) {

        while (client.buffer.length >= 2) {

            const firstByte = client.buffer[0]

            const secondByte = client.buffer[1]

            const opcode = firstByte & 0x0f

            const isMasked = (secondByte & 0x80) !== 0

            let payloadLength = secondByte & 0x7f

            let offset = 2

            if (payloadLength === 126) {

                if (client.buffer.length < 4) return

                payloadLength = client.buffer.readUInt16BE(2)

                offset = 4

            } else if (payloadLength === 127) {

                if (client.buffer.length < 10) return

                payloadLength = Number(client.buffer.readBigUInt64BE(2))

                offset = 10

            }

            if (payloadLength > MAX_BUFFER) {

                clients.delete(client.id)

                client.socket.destroy()

                return

            }

            const maskLength = isMasked ? 4 : 0

            const totalFrameSize = offset + maskLength + payloadLength

            if (client.buffer.length < totalFrameSize) return

            let payload = client.buffer.subarray(offset + maskLength, totalFrameSize)

            if (isMasked) {

                const mask = client.buffer.subarray(offset, offset + 4)

                const unmasked = Buffer.allocUnsafe(payloadLength)

                for (let i = 0; i < payloadLength; i++) {

                    unmasked[i] = payload[i] ^ mask[i % 4]

                }

                payload = unmasked

            }

            client.buffer = client.buffer.subarray(totalFrameSize)

            if (opcode === 0x8) {

                if (!client.socket.destroyed && client.socket.writable) client.socket.write(Buffer.from([ 0x88, 0x00 ]))

                client.socket.end()

                clients.delete(client.id)

                return

            }

            if (opcode === 0x9) {

                sendPong(client, payload)

                continue

            }

            if (opcode === 0x1) handleClientMessage(client, payload.toString('utf8'))

        }

    }

    function attach(server: http.Server) {

        server.on('upgrade', (req, socket: Duplex) => {

            const token = parseTokenFromUrl(req.url) || auth.extractToken(req)

            if (!auth.isValidToken(token)) {

                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')

                socket.destroy()

                return

            }

            const key = req.headers['sec-websocket-key']

            if (!key || Array.isArray(key)) {

                socket.destroy()

                return

            }

            const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64')

            const headers = [
                'HTTP/1.1 101 Switching Protocols',
                'Upgrade: websocket',
                'Connection: Upgrade',
                `Sec-WebSocket-Accept: ${accept}`,
                '',
                '',
            ]

            socket.write(headers.join('\r\n'))

            const id = crypto.randomUUID()

            const channel = parseChannelFromUrl(req.url)

            const client: SocketClient = { id, socket, channel, buffer: Buffer.alloc(0) }

            clients.set(id, client)

            socket.on('data', (chunk: Buffer) => {

                if (client.buffer.length + chunk.length > MAX_BUFFER) {

                    clients.delete(id)

                    socket.destroy()

                    return

                }

                client.buffer = Buffer.concat([ client.buffer, chunk ])

                try {

                    decodeFrames(client)

                } catch {

                    clients.delete(id)

                    socket.destroy()

                }

            })

            socket.on('close', () => clients.delete(id))

            socket.on('error', () => clients.delete(id))

        })

    }

    function emit(channel: string, event: string, data: unknown) {

        const payload = {

            event,
            channel,
            data,
            timestamp: new Date().toISOString(),

        }

        clients.forEach(client => {

            if (client.channel !== null && client.channel !== channel) return

            sendRaw(client, payload)

        })

    }

    return {

        attach,
        emit,

    }

}

const Socket = factory()

export default Socket
