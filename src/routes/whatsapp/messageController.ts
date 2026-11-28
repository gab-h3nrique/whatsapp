import { WhatsAppAccountModel } from '../../models/whatsAppAccount'
import { WhatsAppChatModel } from '../../models/whatsAppChat'
import Whatsapp from '../../whatsapp/whatsapp'

function factory() {

    return {

        get: async (req: any, res: any) => {

            const { query } = req

            const chatId = query.chatId ? String(query.chatId) : ''

            if (!chatId) return res.status(400).json({ success: false, data: null, message: 'chatId property is required.' })

            const rawPage = query.page !== undefined && query.page !== '' ? Number(query.page) : NaN
            const rawLimit = query.limit !== undefined && query.limit !== '' ? Number(query.limit) : NaN

            const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1
            const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50

            const index = (page - 1) * limit

            const { data, total } = await WhatsAppChatModel.getMessages(chatId, index, limit)

            return res.status(200).json({ success: true, data, total, message: '' })

        },

        media: async (req: any, res: any) => {

            const { query } = req

            const id = query.id ? String(query.id) : ''

            if (!id) return res.status(400).json({ success: false, data: null, message: 'id property is required.' })

            const found = await WhatsAppChatModel.getMessageMedia(id)

            if (!found || !found.media) return res.status(404).json({ success: false, data: null, message: 'Media not found.' })

            const buffer = Buffer.from(found.media)

            res.setHeader('Content-Type', found.mediaType || 'application/octet-stream')

            res.setHeader('X-Content-Type-Options', 'nosniff')

            res.setHeader('Content-Length', buffer.length)

            return res.status(200).end(buffer)

        },

        post: async (req: any, res: any) => {

            const { body } = req

            const from = body.from ? String(body.from) : ''
            const to = body.to ? String(body.to) : ''
            const message = body.message ? String(body.message) : undefined
            const base64 = body.base64 ? String(body.base64) : undefined

            if (!from) return res.status(400).json({ success: false, data: null, message: 'from property is required.' })

            if (!to) return res.status(400).json({ success: false, data: null, message: 'to property is required.' })

            if (!message && !base64) return res.status(400).json({ success: false, data: null, message: 'message or base64 property is required.' })

            const found = await WhatsAppAccountModel.find(from)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            const result = await Whatsapp.send(found.id, to, message, base64)

            return res.status(result.status).json({ success: result.success, data: result.data, message: result.message })

        },

        delete: async (req: any, res: any) => {

            const rawId = req.query?.id || req.body?.id

            const id = rawId ? String(rawId) : ''

            if (!id) return res.status(400).json({ success: false, data: null, message: 'id is required.' })

            const deleted = await WhatsAppChatModel.deleteMessage(id)

            if (!deleted) return res.status(404).json({ success: false, data: null, message: 'Message not found.' })

            return res.status(200).json({ success: true, data: null, message: 'Message deleted successfully.' })

        },

    }

}

const MessageController = factory()

export default MessageController
