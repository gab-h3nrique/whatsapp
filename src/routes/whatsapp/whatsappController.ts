import crypto from 'crypto'
import QRCode from 'qrcode'
import { WhatsAppAccountModel } from '../../models/whatsAppAccount'
import { WhatsAppAccountType } from '../../types/whatsAppAccountType'
import Whatsapp from '../../whatsapp/whatsapp'

function sanitizeAccount(account: any) {

    if (!account) return null

    const { clientId, ...rest } = account

    return rest

}

function factory() {

    return {

        get: async (req: any, res: any) => {

            const { query } = req

            const id = query.id ? String(query.id) : null
            const rawPage = query.page !== undefined && query.page !== '' ? Number(query.page) : NaN
            const rawLimit = query.limit !== undefined && query.limit !== '' ? Number(query.limit) : NaN
            const input = query.input ? String(query.input) : ''
            const startDate = query.startDate ? String(query.startDate) : ''
            const endDate = query.endDate ? String(query.endDate) : ''

            if (id) return res.status(200).json({ success: true, data: sanitizeAccount(await WhatsAppAccountModel.find(id)), message: '' })

            if (!Number.isFinite(rawPage) || !Number.isFinite(rawLimit)) return res.status(200).json({ success: true, data: (await WhatsAppAccountModel.get(input)).map(sanitizeAccount), message: '' })

            const page = Math.max(1, Math.floor(rawPage))
            const limit = Math.min(100, Math.max(1, Math.floor(rawLimit)))

            const index = (page - 1) * limit

            const { data, total } = await WhatsAppAccountModel.paginated(index, limit, input, startDate, endDate)

            return res.status(200).json({ success: true, data: data.map(sanitizeAccount), total, message: '' })

        },

        post: async (req: any, res: any) => {

            const { body } = req

            const id = body.id ? String(body.id) : ''
            const name = body.name ? String(body.name) : ''
            const number = body.number ? String(body.number) : ''
            const webhookUrl = body.webhookUrl !== undefined ? (body.webhookUrl ? String(body.webhookUrl) : null) : undefined
            const keepAlive = body.keepAlive !== undefined ? Boolean(body.keepAlive) : undefined

            if (!name) return res.status(400).json({ success: false, data: null, message: 'name property is required.' })

            if (!number) return res.status(400).json({ success: false, data: null, message: 'number property is required.' })

            if (id) {

                const foundId = await WhatsAppAccountModel.find(id)

                if (!foundId) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

                if (number !== foundId.number) {

                    const existingNumber = await WhatsAppAccountModel.find(number)

                    if (existingNumber && existingNumber.id !== foundId.id) return res.status(400).json({ success: false, data: null, message: 'number already exists.' })

                }

                const updatedAccount: WhatsAppAccountType = {

                    id: foundId.id,
                    name,
                    number,
                    clientId: foundId.clientId,
                    status: foundId.status,
                    webhookUrl: webhookUrl !== undefined ? webhookUrl : foundId.webhookUrl,
                    keepAlive: keepAlive !== undefined ? keepAlive : foundId.keepAlive,

                }

                const saved = await WhatsAppAccountModel.upsert(updatedAccount)

                await Whatsapp.updateAccount(saved as any)

                return res.status(200).json({ success: true, data: sanitizeAccount(saved), message: '' })

            }

            const foundNumber = await WhatsAppAccountModel.find(number)

            if (foundNumber) return res.status(400).json({ success: false, data: null, message: 'number already exists.' })

            const newAccount: WhatsAppAccountType = {

                name,
                number,
                clientId: crypto.randomUUID(),
                status: 'pendingQr',
                webhookUrl: webhookUrl ?? null,
                keepAlive: keepAlive ?? false,

            }

            const created = await WhatsAppAccountModel.upsert(newAccount)

            if (!created?.id) return res.status(500).json({ success: false, data: null, message: 'Error creating WhatsApp account.' })

            return res.status(200).json({ success: true, data: sanitizeAccount(created), message: '' })

        },

        delete: async (req: any, res: any) => {

            const rawId = req.query?.id || req.body?.id

            const id = rawId ? String(rawId) : ''

            if (!id) return res.status(400).json({ success: false, data: null, message: 'id is required.' })

            const foundId = await WhatsAppAccountModel.find(id)

            if (!foundId) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            await Whatsapp.delete(foundId.id)

            await WhatsAppAccountModel.delete(foundId.id)

            return res.status(200).json({ success: true, data: null, message: 'Data deleted successfully.' })

        },

        sendMessage: async (req: any, res: any) => {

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

        qrCode: async (req: any, res: any) => {

            const { query } = req

            const account = query.account ? String(query.account) : (query.id ? String(query.id) : '')

            if (!account) return res.status(400).json({ success: false, data: null, message: 'account property is required.' })

            const found = await WhatsAppAccountModel.find(account)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            const qrText = await Whatsapp.qrCode(found.id)

            const pngBuffer = await QRCode.toBuffer(qrText)

            res.setHeader('Content-Type', 'image/png')

            res.setHeader('Content-Length', pngBuffer.length)

            return res.status(200).end(pngBuffer)

        },

        pairingCode: async (req: any, res: any) => {

            const rawAccount = req.query?.account || req.body?.account || req.query?.id || req.body?.id
            const rawPhone = req.query?.phone || req.body?.phone

            const account = rawAccount ? String(rawAccount) : ''
            const phone = rawPhone ? String(rawPhone) : undefined

            if (!account) return res.status(400).json({ success: false, data: null, message: 'account property is required.' })

            const found = await WhatsAppAccountModel.find(account)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            const code = await Whatsapp.pairingCode(found.id, phone)

            return res.status(200).json({ success: true, data: { code }, message: '' })

        },

        status: async (req: any, res: any) => {

            const { query } = req

            const account = query.account ? String(query.account) : (query.id ? String(query.id) : '')

            if (!account) return res.status(400).json({ success: false, data: null, message: 'account property is required.' })

            const found = await WhatsAppAccountModel.find(account)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            const status = await Whatsapp.getStatus(found.id)

            return res.status(200).json({ success: true, data: { id: found.id, name: found.name, number: found.number, status, dbStatus: found.status }, message: '' })

        },

        typing: async (req: any, res: any) => {

            const { body } = req

            const from = body.from ? String(body.from) : ''
            const to = body.to ? String(body.to) : ''
            const seen = Boolean(body.seen)

            if (!from) return res.status(400).json({ success: false, data: null, message: 'from property is required.' })

            if (!to) return res.status(400).json({ success: false, data: null, message: 'to property is required.' })

            const found = await WhatsAppAccountModel.find(from)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            const ok = await Whatsapp.typing(found.id, to, seen)

            return res.status(200).json({ success: ok, data: { typing: ok }, message: '' })

        },

        disconnect: async (req: any, res: any) => {

            const { body } = req

            const identifier = body.id ? String(body.id) : (body.account ? String(body.account) : '')

            if (!identifier) return res.status(400).json({ success: false, data: null, message: 'id or account property is required.' })

            const found = await WhatsAppAccountModel.find(identifier)

            if (!found) return res.status(404).json({ success: false, data: null, message: 'WhatsApp account not found.' })

            await Whatsapp.disconnect(found.id)

            return res.status(200).json({ success: true, data: null, message: 'Account disconnected successfully.' })

        },

    }

}

const WhatsappController = factory()

export default WhatsappController
