import { WhatsAppChatModel } from '../../models/whatsAppChat'

function factory() {

    return {

        get: async (req: any, res: any) => {

            const { query } = req

            const id = query.id ? String(query.id) : null
            const accountId = query.accountId ? String(query.accountId) : null
            const rawPage = query.page !== undefined && query.page !== '' ? Number(query.page) : NaN
            const rawLimit = query.limit !== undefined && query.limit !== '' ? Number(query.limit) : NaN
            const input = query.input ? String(query.input) : ''

            if (id) return res.status(200).json({ success: true, data: await WhatsAppChatModel.find(id), message: '' })

            if (!Number.isFinite(rawPage) || !Number.isFinite(rawLimit)) return res.status(200).json({ success: true, data: await WhatsAppChatModel.get(accountId || undefined, input), message: '' })

            const page = Math.max(1, Math.floor(rawPage))
            const limit = Math.min(100, Math.max(1, Math.floor(rawLimit)))

            const index = (page - 1) * limit

            const { data, total } = await WhatsAppChatModel.paginated(accountId, index, limit, input)

            return res.status(200).json({ success: true, data, total, message: '' })

        },

        post: async (req: any, res: any) => {

            const { body } = req

            const id = body.id ? String(body.id) : ''

            if (!id) return res.status(400).json({ success: false, data: null, message: 'id property is required.' })

            const payload: { name?: string, unread?: boolean, keepMessages?: boolean, retentionDays?: number } = {}

            if (body.name !== undefined) payload.name = String(body.name)

            if (body.unread !== undefined) payload.unread = Boolean(body.unread)

            if (body.keepMessages !== undefined) payload.keepMessages = Boolean(body.keepMessages)

            if (body.retentionDays !== undefined) payload.retentionDays = Number(body.retentionDays)

            const updated = await WhatsAppChatModel.update(id, payload)

            if (!updated) return res.status(404).json({ success: false, data: null, message: 'Chat not found.' })

            return res.status(200).json({ success: true, data: updated, message: '' })

        },

        delete: async (req: any, res: any) => {

            const rawId = req.query?.id || req.body?.id

            const id = rawId ? String(rawId) : ''

            if (!id) return res.status(400).json({ success: false, data: null, message: 'id is required.' })

            const deleted = await WhatsAppChatModel.delete(id)

            if (!deleted) return res.status(404).json({ success: false, data: null, message: 'Chat not found.' })

            return res.status(200).json({ success: true, data: null, message: 'Chat deleted successfully.' })

        },

    }

}

const ChatController = factory()

export default ChatController
