import { FailModel } from '../models/failModel'
import { FailType } from '../types/failType'

function factory() {

    return {

        error: (fn: any) => {

            return async (req: any, res: any, next: any) => {

                try {

                    await fn(req, res, next)

                } catch (error: any) {

                    if (typeof error?.status === 'number' && error.status >= 400 && error.status < 600) return res.status(error.status).json({ success: false, data: null, message: error.message || 'Request failed.' })

                    const safeHeaders = { ...(req.headers || {}) }

                    delete safeHeaders.authorization
                    delete safeHeaders.Authorization
                    delete safeHeaders['x-api-token']
                    delete safeHeaders['X-Api-Token']

                    const safeQuery = { ...(req.query || {}) }

                    delete safeQuery.token

                    const formatedData = {

                        url: String(req.url || '').replace(/([?&]token=)[^&]*/gi, '$1***'),
                        method: req.method,
                        headers: safeHeaders,
                        body: req.body,
                        query: safeQuery,

                    }

                    const formatedError = {

                        name: error?.name || 'UnknownError',
                        message: error?.message || 'An unknown error occurred.',
                        stack: error?.stack || 'No stack trace available.',

                    }

                    const item: FailType = {

                        type: 'api',
                        name: formatedError.name,
                        message: formatedError.message,
                        data: formatedData,
                        error: formatedError,

                    }

                    await FailModel.upsert(item).catch(err => console.error('❌ Error saving fail:', err))

                    return res.status(500).json({ success: false, data: null, message: 'Internal server error.' })

                }

            }

        },

    }

}

const handler = factory()

export default handler
