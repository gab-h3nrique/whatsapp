import prisma from '../database/prisma'
import { FailType } from '../types/failType'

function factory() {

    const query = prisma.fails

    function buildWhere(input?: string, startDate?: string, endDate?: string) {

        const where: any = {}

        const term = input ? String(input).trim() : ''

        if (term) {

            where.OR = [

                { type: { contains: term, mode: 'insensitive' } },
                { name: { contains: term, mode: 'insensitive' } },
                { message: { contains: term, mode: 'insensitive' } },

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

        find: async (input: any) => {

            if (!input) return null

            const numericId = Number(input)

            const orConditions: any[] = [

                { type: { contains: String(input), mode: 'insensitive' } },
                { name: { contains: String(input), mode: 'insensitive' } },
                { message: { contains: String(input), mode: 'insensitive' } },

            ]

            if (Number.isInteger(numericId)) orConditions.unshift({ id: numericId })

            const data = await query.findFirst({

                where: { OR: orConditions },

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

        upsert: async (item: FailType) => {

            const data = await query.upsert({

                where: { id: item.id || -1 },
                update: item,
                create: item,

            })

            return data

        },

        delete: async (id: number) => {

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

export const FailModel = factory()
