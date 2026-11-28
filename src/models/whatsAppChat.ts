import prisma from '../database/prisma'

const MESSAGE_SELECT = {

    id: true,
    chatId: true,
    fromMe: true,
    type: true,
    body: true,
    ack: true,
    mediaType: true,
    timestamp: true,
    createdAt: true,

}

function factory() {

    const query = prisma.whatsAppChats

    const messageQuery = prisma.whatsAppMessages

    function buildChatWhere(accountId?: string | null, input?: string) {

        const where: any = {}

        if (accountId) where.accountId = accountId

        const term = input ? input.trim() : ''

        if (term) {

            where.OR = [

                { userId: { contains: term, mode: 'insensitive' } },
                { number: { contains: term, mode: 'insensitive' } },
                { name: { contains: term, mode: 'insensitive' } },

            ]

        }

        return where

    }

    return {

        query,
        messageQuery,

        find: async (id: string) => {

            if (!id) return null

            return await query.findFirst({ where: { id } })

        },

        get: async (accountId?: string, input?: string) => {

            const where = buildChatWhere(accountId, input)

            const data = await query.findMany({

                where,
                orderBy: [

                    { lastMessageAt: { sort: 'desc', nulls: 'last' } },
                    { updatedAt: 'desc' },

                ],

            })

            return data || []

        },

        paginated: async (accountId: string | null, index: number, limit: number, input?: string) => {

            const where = buildChatWhere(accountId, input)

            const [ data, total ] = await Promise.all([

                query.findMany({

                    where,
                    skip: index,
                    take: limit,
                    orderBy: [

                        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
                        { updatedAt: 'desc' },

                    ],

                }),

                query.count({ where }),

            ])

            return { data: data || [], total: total || 0 }

        },

        upsert: async (accountId: string, userId: string, number: string | null, name: string | null, fromMe: boolean, timestamp: Date) => {

            const cleanNumber = number && number.trim() ? number.trim() : null

            const cleanName = name && name.trim() ? name.trim() : null

            const updateData: any = { lastMessageAt: timestamp }

            if (!fromMe) updateData.unread = true

            if (cleanNumber) updateData.number = cleanNumber

            if (cleanName) updateData.name = cleanName

            const data = await query.upsert({

                where: {

                    accountId_userId: { accountId, userId },

                },

                update: updateData,

                create: {

                    accountId,
                    userId,
                    number: cleanNumber,
                    name: cleanName,
                    unread: !fromMe,
                    lastMessageAt: timestamp,

                },

            })

            return data

        },

        update: async (id: string, data: { name?: string, unread?: boolean, keepMessages?: boolean, retentionDays?: number }) => {

            if (!id) return null

            const existing = await query.findFirst({ where: { id } })

            if (!existing) return null

            const updateData: any = {}

            if (data.name !== undefined) updateData.name = data.name

            if (data.unread !== undefined) updateData.unread = Boolean(data.unread)

            if (data.keepMessages !== undefined) updateData.keepMessages = Boolean(data.keepMessages)

            if (data.retentionDays !== undefined) updateData.retentionDays = Math.max(1, Number(data.retentionDays) || 7)

            return await query.update({

                where: { id },
                data: updateData,

            })

        },

        delete: async (id: string) => {

            if (!id) return null

            const existing = await query.findFirst({ where: { id } })

            if (!existing) return null

            return await query.delete({ where: { id } })

        },

        saveMessage: async (chatId: string, fromMe: boolean, type: string, body: string | null, ack: number, timestamp: Date, media?: Buffer, mediaType?: string) => {

            const resolvedMediaType = media ? (mediaType || 'application/octet-stream') : (mediaType || null)

            const saved = await messageQuery.create({

                data: {

                    chatId,
                    fromMe,
                    type: type || 'chat',
                    body: body ?? null,
                    ack: ack || 0,
                    media: media ? new Uint8Array(media) : undefined,
                    mediaType: resolvedMediaType,
                    timestamp,

                },

                select: MESSAGE_SELECT,

            })

            return {

                ...saved,
                hasMedia: Boolean(media),

            }

        },

        getMessages: async (chatId: string, index: number, limit: number) => {

            if (!chatId) return { data: [], total: 0 }

            const [ rows, total ] = await Promise.all([

                messageQuery.findMany({

                    where: { chatId },
                    select: MESSAGE_SELECT,
                    skip: index,
                    take: limit,
                    orderBy: { timestamp: 'desc' },

                }),

                messageQuery.count({ where: { chatId } }),

            ])

            const data = (rows || []).map(item => ({

                ...item,
                hasMedia: Boolean(item.mediaType),

            }))

            return { data, total: total || 0 }

        },

        getMessageMedia: async (id: string) => {

            if (!id) return null

            return await messageQuery.findFirst({

                where: { id },
                select: {

                    id: true,
                    media: true,
                    mediaType: true,

                },

            })

        },

        deleteMessage: async (id: string) => {

            if (!id) return null

            const existing = await messageQuery.findFirst({

                where: { id },
                select: { id: true },

            })

            if (!existing) return null

            return await messageQuery.delete({

                where: { id },
                select: MESSAGE_SELECT,

            })

        },

        updateAck: async (id: string, ack: number) => {

            if (!id) return 0

            const result = await messageQuery.updateMany({

                where: { id },
                data: { ack },

            })

            return result.count

        },

        cleanMessages: async () => {

            const chats = await query.findMany({

                where: { keepMessages: false },
                select: { id: true, retentionDays: true },

            })

            let totalDeleted = 0

            for (const chat of chats) {

                const days = Math.max(1, chat.retentionDays)

                const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

                const result = await messageQuery.deleteMany({

                    where: {

                        chatId: chat.id,
                        timestamp: { lt: cutoff },

                    },

                })

                totalDeleted += result.count

            }

            return totalDeleted

        },

    }

}

export const WhatsAppChatModel = factory()
