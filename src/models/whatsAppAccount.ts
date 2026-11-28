import prisma from '../database/prisma'
import { WhatsAppAccountType } from '../types/whatsAppAccountType'

function factory() {

    const query = prisma.whatsAppAccounts

    function buildWhere(input?: string, startDate?: string, endDate?: string) {

        const where: any = {}

        const term = input ? String(input).trim() : ''

        if (term) {

            where.OR = [

                { name: { contains: term, mode: 'insensitive' } },
                { number: { contains: term, mode: 'insensitive' } },
                { clientId: term },
                { webhookUrl: { contains: term, mode: 'insensitive' } },

            ]

        }

        if (startDate || endDate) {

            where.createdAt = {

                gte: startDate ? new Date(startDate) : undefined,
                lte: endDate ? new Date(endDate) : undefined,

            }

        }

        return where

    }

    return {

        query,

        find: async (input: string | number) => {

            if (!input) return null

            const value = String(input).trim()

            if (!value) return null

            const data = await query.findFirst({

                where: {

                    OR: [

                        { id: value },
                        { clientId: value },
                        { number: value },

                    ],

                },

            })

            return data

        },

        get: async (input?: string) => {

            const where = buildWhere(input)

            const data = await query.findMany({

                where,
                orderBy: { id: 'desc' },

            })

            return data || []

        },

        upsert: async (item: WhatsAppAccountType) => {

            const data = await query.upsert({

                where: { id: item.id || '' },
                update: {

                    name: item.name,
                    number: item.number,
                    clientId: item.clientId,
                    status: item.status,
                    webhookUrl: item.webhookUrl,
                    keepAlive: item.keepAlive,

                },
                create: {

                    name: item.name,
                    number: item.number,
                    clientId: item.clientId,
                    status: item.status || 'pendingQr',
                    webhookUrl: item.webhookUrl,
                    keepAlive: item.keepAlive ?? false,

                },

            })

            return data

        },

        delete: async (id: string) => {

            if (!id) return null

            const existing = await query.findFirst({ where: { id } })

            if (!existing) return null

            return await query.delete({ where: { id } })

        },

        paginated: async (index: number, limit: number, input: any = '', startDate: any = '', endDate: any = '') => {

            const where = buildWhere(input, startDate, endDate)

            const [ data, total ] = await Promise.all([

                query.findMany({

                    where,
                    skip: index,
                    take: limit,
                    orderBy: { id: 'desc' },

                }),

                query.count({ where }),

            ])

            return { data: data || [], total: total || 0 }

        },

    }

}

export const WhatsAppAccountModel = factory()
