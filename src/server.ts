import express from 'express'
import http from 'http'
import routes from './routes/routes'
import Socket from './socket/socket'
import Whatsapp from './whatsapp/whatsapp'



//================ EXPRESS SETUP ================= //
const port = parseInt(process.env.PORT || '3002', 10)



// ================= EXPRESS SETUP ================= //
const app = express()

app.use(express.json({ limit: '20mb' }))

app.use((req, res, next) => {

    res.setHeader('Access-Control-Allow-Origin', '*')

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')

    res.setHeader('Access-Control-Allow-Headers', '*')

    res.setHeader('Access-Control-Allow-Credentials', 'true')

    if (req.method === 'OPTIONS') return res.sendStatus(200)

    const safeUrl = String(req.url || '').replace(/([?&]token=)[^&]*/gi, '$1***')

    console.log(`request received: ${req.method} ${safeUrl}`)

    next()

})

routes(app)

const server = http.createServer(app)

Socket.attach(server)

server.setTimeout(1000 * 60 * 5) // 5 minutes

server.keepAliveTimeout = 1000 * 60 * 5

server.headersTimeout = 1000 * 60 * 5

Whatsapp.initAll()

server.listen(port, () => console.log(`✅ Server listening at http://localhost:${port} as ${process.env.NODE_ENV ? process.env.NODE_ENV : 'development'}`))
