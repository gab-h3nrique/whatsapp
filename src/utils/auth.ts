import crypto from 'crypto'

function getExpectedToken(): string {

    return process.env.ACCESS_TOKEN || 'GARREN'

}

function factory() {

    function isValidToken(token: string): boolean {

        if (!token || typeof token !== 'string') return false

        const expected = getExpectedToken()

        const tokenBuffer = Buffer.from(token)

        const expectedBuffer = Buffer.from(expected)

        if (tokenBuffer.length !== expectedBuffer.length) return false

        return crypto.timingSafeEqual(tokenBuffer, expectedBuffer)

    }

    function extractToken(req: any): string {

        const authHeader = req.headers?.authorization || req.headers?.Authorization || ''

        if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim()

        const apiToken = req.headers?.['x-api-token']

        if (typeof apiToken === 'string' && apiToken.trim()) return apiToken.trim()

        const queryToken = req.query?.token

        if (typeof queryToken === 'string' && queryToken.trim()) return queryToken.trim()

        return ''

    }

    function middleware(req: any, res: any, next: any) {

        const token = extractToken(req)

        if (!isValidToken(token)) return res.status(401).json({ success: false, data: null, message: 'Unauthorized' })

        return next()

    }

    return {

        isValidToken,
        extractToken,
        middleware,

    }

}

const auth = factory()

export default auth
