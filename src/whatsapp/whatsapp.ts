import { Client, LocalAuth, Message, MessageMedia } from "whatsapp-web.js"

import fs from "fs"
import { WhatsAppAccountType } from "../types/whatsAppAccountType";
import { WhatsAppAccountModel } from "../models/whatsAppAccount";
import { FailType } from "../types/failType";
import { FailModel } from "../models/failModel";
import JS from "../utils/JS";
import path from "path";
import Socket from "../socket/socket";
import { WhatsAppChatModel } from "../models/whatsAppChat";


const WEB_VERSION_CACHE: any = { type: 'remote', remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html', }
// const WEB_VERSION_CACHE = { type: 'local' }

// folga acima do padrão da lib (30s) para máquina lenta, sem deixar a request presa por minutos
const AUTH_TIMEOUT = 2 * 60 * 1000 // 2min

// mesmo caminho que o LocalAuth usa (relativo ao cwd), assim o delete apaga a sessão certa em dev e em prod
const AUTH_PATH = path.resolve('./.wwebjs_auth')

// NAO ABRE O NAVEGADOR [INDICADO PARA OTIMIZAR SERVIDOR PROD]
const PUPPETEER = {
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-accelerated-2d-canvas',
    '--no-first-run',
    '--no-zygote',
    '--disable-gpu',
    '--hide-crash-restore-bubble'
  ]
}

// erros comuns do chrome fechando/navegando, só poluiriam a tabela de fails
const BROWSER_NOISE = ["Execution context was destroyed", "Target closed", "Session closed", "Protocol error", "detached Frame"]

const isBrowserNoise = (error: any) => BROWSER_NOISE.some(n => String(error?.message || error || '').includes(n))

process.on("uncaughtException", (error) => {

  if(isBrowserNoise(error)) return console.warn("⚠️ browser error ignorado:", error.message)

  console.error("❌ uncaughtException:", error)

  saveFail('runtime', error, 'uncaughtException')

})

process.on("unhandledRejection", (reason: any) => {

  console.warn("⚠️ unhandledRejection:", reason)

  if(isBrowserNoise(reason)) return

  saveFail('runtime', reason, 'unhandledRejection')

})

function saveFail(type: string, error: any, message: string, data: any = null) {

  const formatedError = {
    name: error?.name || 'UnknownError',
    message: error?.message || String(error || 'An unknown error occurred.'),
    stack: error?.stack || 'No stack trace available.',
  }

  const item: FailType = {
    name: formatedError.name,
    type,
    message,
    data,
    error: formatedError,
    status: 'new',
  }

  return FailModel.upsert(item).catch(e => console.error("❌ Error saving fail:", e))

}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {

  let timer: NodeJS.Timeout

  const timeout = new Promise<T>((_, reject) => timer = setTimeout(() => reject(new Error(message)), ms))

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))

}

export class NumberNotRegisteredError extends Error {

  // o handler.error responde com esse status em vez de 500
  status = 422

  constructor(number: string) {

    super(`Number ${number} is not registered on WhatsApp.`)

    this.name = "NumberNotRegisteredError"

  }

}

// retorno do send: status é a sugestão de código http para o controller devolver
export type SendResult = { status: number, success: boolean, message: string, data: string | null }

const sendResult = (status: number, message: string = '', data: string | null = null): SendResult => ({ status, success: status === 200, message, data })

type Status =  "starting" | "connecting" | "qr" | "connected" | "disconnected" | "error" | "pendingQr" | "sleeping"

const STATUS: Record<Status, Status> = {
  starting: "starting",
  connecting: "connecting",
  qr: "qr",
  connected: "connected",
  disconnected: "disconnected",
  error: "error",
  pendingQr: "pendingQr",
  sleeping: "sleeping"
}

interface IClient {

  account: WhatsAppAccountType,
  client: Client,
  initialized?: boolean
  initializingPromise?: Promise<void> | null


  lastActivity?: number
  reconnectAttempts?: number
  reconnecting?: boolean

  isReady?: boolean
  lastQr?: string | null
  lastPairingCode?: string | null
  heartbeatInterval?: NodeJS.Timeout
  heartbeatFailures?: number
  heartbeatRunning?: boolean

}

function factory() {

  const formatNumber = (number: string) => number.includes("@c.us") ? number : `${number}@c.us`

  // o whatsapp renomeou _serialized para $1 em 2026
  const serialize = (wid: any): string | undefined => wid?._serialized || wid?.$1

  const isNoLidError = (error: any) => String(error?.message || error).includes("No LID for user")

  // variante do 9º digito para numeros BR: 55 + DDD + 9 + 8 digitos <-> 55 + DDD + 8 digitos
  const ninthDigitVariant = (digits: string): string | null => {

    if(!digits.startsWith("55")) return null

    if(digits.length === 13 && digits[4] === "9") return digits.slice(0, 4) + digits.slice(5)

    if(digits.length === 12) return digits.slice(0, 4) + "9" + digits.slice(4)

    return null

  }

  // cache accountId:digits -> chatId resolvido no servidor do whatsapp
  const CHAT_ID_CACHE = new Map<string, { chatId: string, expires: number }>()

  const CHAT_ID_TTL = 24 * 60 * 60 * 1000 // 24h

  // teto do cache para não crescer para sempre com números novos
  const CHAT_ID_MAX = 5000

  const getChatIdCache = (key: string) => {

    const cached = CHAT_ID_CACHE.get(key)

    if(!cached) return null

    if(cached.expires > Date.now()) return cached.chatId

    CHAT_ID_CACHE.delete(key)

    return null

  }

  // o Map mantém a ordem de inserção, o primeiro é sempre o mais antigo
  const setChatIdCache = (key: string, chatId: string) => {

    CHAT_ID_CACHE.delete(key)

    if(CHAT_ID_CACHE.size >= CHAT_ID_MAX) CHAT_ID_CACHE.delete(CHAT_ID_CACHE.keys().next().value)

    CHAT_ID_CACHE.set(key, { chatId, expires: Date.now() + CHAT_ID_TTL })

  }

  const clearChatIdCache = (accountId: string) => {

    for(const key of CHAT_ID_CACHE.keys()) {

      if(key.startsWith(`${accountId}:`)) CHAT_ID_CACHE.delete(key)

    }

  }

  // mapa em memória msg.id._serialized -> id UUID salvo no banco (sem coluna whatsappId)
  const MESSAGE_ID_MAP = new Map<string, string>()

  const MESSAGE_ID_MAX = 10000

  const getMessageIdMap = (whatsappId: string) => MESSAGE_ID_MAP.get(whatsappId) || null

  const setMessageIdMap = (whatsappId: string, messageId: string) => {

    MESSAGE_ID_MAP.delete(whatsappId)

    if(MESSAGE_ID_MAP.size >= MESSAGE_ID_MAX) MESSAGE_ID_MAP.delete(MESSAGE_ID_MAP.keys().next().value)

    MESSAGE_ID_MAP.set(whatsappId, messageId)

  }

  const CLIENTS = new Map<string, IClient>()

  const QR_REQUESTS = new Map<string, Promise<string>>()

  const PAIRING_REQUESTS = new Map<string, Promise<string>>()

  const MAX_RECONNECT = 5

  const CHECK_SLEEPING_INTERVAL = 10 * 60 * 1000 // 10min

  const HEART_BEAT_INTERVAL = 30000 // 30s

  const IDLE_TIMEOUT = 4 * 60 * 1000 // 4min

  const IDLE_PENDING_QR = 8 * 60 * 1000 // 8min

  const INIT_TIMEOUT = 12 * 60 * 1000 // 12min (só trava de segurança, acima das duas esperas de 5min da lib)

  const STATE_TIMEOUT = 10000 // 10s

  const DESTROY_TIMEOUT = 15000 // 15s

  const READY_TIMEOUT = 60000 // 60s

  const QR_TIMEOUT = 3 * 60 * 1000 // 3min

  const CLEAN_MESSAGES_INTERVAL = 60 * 60 * 1000 // 1h

  // por enquanto só texto e imagem
  const SAVED_TYPES = ["chat", "image"]

  let checkingSleeping = false

  return {

    get clients() {

      return Array.from(CLIENTS.values())

    },

    set clients(value: IClient[]) {

      value.forEach(v => CLIENTS.set(v.account.id, v))

    },

    createWhatsAppClient(account: WhatsAppAccountType, pairingPhone?: string) {

      const options: any = {
        authStrategy: new LocalAuth({ clientId: account.clientId, dataPath: AUTH_PATH }),
        puppeteer: PUPPETEER,
        webVersionCache: WEB_VERSION_CACHE,
        authTimeoutMs: AUTH_TIMEOUT,
        takeoverOnConflict: true,
        takeoverTimeoutMs: 0
      }

      if(pairingPhone) options.pairWithPhoneNumber = { phoneNumber: pairingPhone, showNotification: true, intervalMs: 180000 }

      return new Client(options)

    },

    createClient(account: WhatsAppAccountType, pairingPhone?: string) {

      const client: IClient = {
        account,
        client: this.createWhatsAppClient(account, pairingPhone),
        initialized: false,
        initializingPromise: null,
        lastActivity: Date.now(),
        reconnectAttempts: 0,
        reconnecting: false,
        isReady: false,
        lastQr: null,
        lastPairingCode: null,
        heartbeatInterval: undefined,
        heartbeatFailures: 0,
        heartbeatRunning: false
      }

      CLIENTS.set(account.id, client)

      return client

    },

    getClient(accountId: string) {

      return CLIENTS.get(accountId)

    },

    async updateAccount(account: WhatsAppAccountType) {

      let instance = CLIENTS.get(account.id)

      if(!instance) return

      instance.account = account

      CLIENTS.set(account.id, instance)

    },

    async setStatus(accountId: string, status: Status) {

      const instance = this.getClient(accountId)

      const foundAccount = await WhatsAppAccountModel.find(accountId)

      if(!foundAccount) return

      if(instance) instance.account = { ...foundAccount, status } as any

      if(foundAccount.status === status) return

      // atualiza só o status para não sobrescrever outros campos alterados em paralelo
      await WhatsAppAccountModel.query.update({ where: { id: foundAccount.id }, data: { status } })

      Socket.emit(foundAccount.number, "status", { accountId: foundAccount.id, status })

    },

    async getStatus(accountId: string): Promise<Status> {

      try {

        const instance = CLIENTS.get(accountId)

        if(!instance) return STATUS.disconnected

        if(!instance.client?.pupPage || instance.client.pupPage.isClosed()) return STATUS.disconnected

        const status = await withTimeout(instance.client.getState(), STATE_TIMEOUT, "getState timeout")

        if(status === "CONNECTED") return STATUS.connected

        if(["OPENING", "PAIRING", "CONNECTING"].includes(status)) return STATUS.connecting

        return STATUS.disconnected

      } catch (error) {

        return STATUS.disconnected

      }

    },

    async destroyClient(instance: IClient) {

      if(instance.heartbeatInterval) clearInterval(instance.heartbeatInterval)

      instance.heartbeatInterval = undefined

      instance.initialized = false

      instance.isReady = false

      instance.lastQr = null

      instance.lastPairingCode = null

      // tira os listeners antes para o destroy não disparar "disconnected" e reconectar sozinho
      instance.client.removeAllListeners()

      try {

        await withTimeout(instance.client.destroy(), DESTROY_TIMEOUT, "destroy timeout")

      } catch(error) {

        console.warn(`⚠️ destroy failed --- ${instance.account?.name}`, error)

        // garante que o chrome não fique órfão
        try { instance.client.pupBrowser?.process()?.kill("SIGKILL") } catch(e) {}

      }

    },

    async removeSession(clientId: string) {

      if(!clientId) return

      const dir = path.join(AUTH_PATH, `session-${String(clientId)}`)

      if(!fs.existsSync(dir)) return

      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })

    },

    async clearRestoredTabs(clientId: string) {

      if(!clientId) return

      const dir = path.join(AUTH_PATH, `session-${String(clientId)}`, 'Default')

      // arquivos que o chrome usa para restaurar abas, o login do whatsapp não fica aqui
      const files = ['Sessions', 'Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']

      for(const file of files) await fs.promises.rm(path.join(dir, file), { recursive: true, force: true }).catch(() => {})

    },

    async cleanSessions() {

      try {

        if(!fs.existsSync(AUTH_PATH)) return

        const accounts = await WhatsAppAccountModel.query.findMany({ select: { clientId: true } })

        // banco vazio provavelmente é config errada, melhor não apagar nada
        if(!accounts.length) return

        const clientIds = new Set(accounts.map(a => `session-${a.clientId}`))

        const dirs = await fs.promises.readdir(AUTH_PATH, { withFileTypes: true })

        for(const dir of dirs) {

          if(!dir.isDirectory()) continue

          if(!dir.name.startsWith("session-")) continue

          if(clientIds.has(dir.name)) continue

          console.log(`🧹 Removing orphan session --- ${dir.name}`)

          await fs.promises.rm(path.join(AUTH_PATH, dir.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })

        }

      } catch(error) {

        console.error("❌ Error cleaning sessions:", error)

      }

    },

    async reconnect(accountId: string) {

      const instance = CLIENTS.get(accountId)

      if(!instance) return

      if(instance.reconnecting) return

      if(instance.initializingPromise) return

      const attempts = instance.reconnectAttempts || 0

      if(attempts >= MAX_RECONNECT) console.log(`❌ Max reconnect reached for --- ${instance.account.name}`)

      if(attempts >= MAX_RECONNECT) return await this.disconnect(accountId, STATUS.error)

      instance.reconnecting = true

      instance.heartbeatFailures = 0

      instance.reconnectAttempts = attempts + 1

      const DELAY = Math.min( 5000 * Math.pow(2, attempts), 60000)

      console.log(`🔄 Reconnecting account --- ${instance.account.name} (${attempts + 1}/${MAX_RECONNECT})`)

      try {

        await this.destroyClient(instance)

        instance.client = this.createWhatsAppClient(instance.account)

      } catch(error) {

        console.error(error)

      }

      setTimeout(async () => {

        try {

          // conta removida ou recriada enquanto esperava
          if(CLIENTS.get(accountId) !== instance) return

          await this.init(accountId)

        } catch(error) {

          console.error(error)

        } finally {

          instance.reconnecting = false

        }

      }, DELAY)

    },

    async logout(accountId: string) {

      await this.delete(accountId)

    },

    async disconnect(accountId: string, status?: Status) {

      const instance = CLIENTS.get(accountId)

      if(!instance) return

      await this.destroyClient(instance)

      CLIENTS.delete(accountId)

      await this.setStatus(accountId, status || STATUS.disconnected).catch(console.error)

    },

    async sleep(accountId: string) {

      const instance = CLIENTS.get(accountId)

      if(!instance) return

      await this.destroyClient(instance)

      CLIENTS.delete(accountId)

      await this.setStatus(accountId, STATUS.sleeping).catch(console.error)

    },

    async checkSleeping() {

      if(checkingSleeping) return

      checkingSleeping = true

      try {

        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000)

        const LIMIT = 10

        const accounts = await WhatsAppAccountModel.query.findMany({
          where: { status: STATUS.sleeping, updatedAt: { lt: oneHourAgo } },
          orderBy: { updatedAt: "asc" },
          take: LIMIT
        })

        for(const account of accounts) {

          try {

            const instance = await this.init(account.id)

            if(!instance) continue

            await this.waitReady(instance, READY_TIMEOUT)

            const state = await this.getStatus(account.id)

            // ainda conectando: o heartbeat cuida dele
            if(state !== STATUS.disconnected) continue

            await this.disconnect(account.id)

          } catch(error) {

            console.error(`❌ Error checking sleeping account --- ${account.name}`, error)

          }

        }

      } catch(error) {

        console.error("❌ Error checking sleeping accounts:", error)

      } finally {

        checkingSleeping = false

      }

    },

    startHeartbeat(accountId: string) {

      let instance = CLIENTS.get(accountId)

      if(!instance) return

      if(instance.heartbeatInterval) clearInterval(instance.heartbeatInterval)

      const interval = setInterval(async () => {

        let instance = CLIENTS.get(accountId)

        if(!instance) return clearInterval(interval)

        // evita empilhar verificações se a anterior ainda não terminou
        if(instance.heartbeatRunning) return

        instance.heartbeatRunning = true

        try {

          const state = await this.getStatus(accountId)

          if(state === STATUS.connected) instance.heartbeatFailures = 0

          // mantém o banco igual ao que a rota health enxerga
          if(state === STATUS.connected) await this.setStatus(accountId, STATUS.connected)

          if(state === STATUS.connected) return await this.verifyActivity(instance)

          if(instance.account.status === STATUS.pendingQr) return await this.verifyPendingTime(instance)

          if(state === STATUS.connecting) return

          if(instance.account.status === STATUS.sleeping) return

          instance.heartbeatFailures = (instance.heartbeatFailures || 0) + 1

          await this.setStatus(accountId, STATUS.disconnected)

          if(instance.heartbeatFailures < 3) return

          await this.reconnect(accountId)

        } catch (error) {

          instance.heartbeatFailures = (instance.heartbeatFailures || 0) + 1

          console.log("error: ", error)

          console.log(`❌ Cliente travado: ${accountId}`)

          if(instance.heartbeatFailures >= 3) await this.reconnect(accountId)

        } finally {

          instance.heartbeatRunning = false

        }

      }, HEART_BEAT_INTERVAL)

      instance.heartbeatInterval = interval

    },

    async verifyActivity(instance: IClient) {

      if(!instance) return

      if(!instance.account) return

      const now = Date.now()

      if(instance.account.keepAlive) return

      if(instance.account.status != STATUS.connected) return

      const last = instance.lastActivity || 0

      if((now - last) < IDLE_TIMEOUT) return

      await this.sleep(instance.account.id)

      console.log(`💤 Sleeping account --- ${instance.account.name}`)

    },

    async verifyPendingTime(instance: IClient) {

      if(!instance) return

      if(!instance.account) return

      const now = Date.now()

      const { status } = instance?.account

      if(status != STATUS.pendingQr) return

      const last = instance.lastActivity || 0

      if((now - last) < IDLE_PENDING_QR) return

      console.log(`💤 pendingQr shutdown --- ${instance.account.name}`)

      await this.disconnect(instance.account.id)

    },

    touch(accountId: string) {

      const instance = CLIENTS.get(accountId)

      if(!instance) return

      instance.lastActivity = Date.now()

    },

    async closeExtraPages(instance: IClient) {

      try {

        const browser = instance.client.pupBrowser

        if(!browser) return

        const pages = await browser.pages()

        // abas restauradas pelo chrome abrem o mesmo whatsapp e geram o "open in another window"
        for(const page of pages) {

          if(page === instance.client.pupPage) continue

          await page.close().catch(() => {})

        }

      } catch(error) {

        console.warn(`⚠️ Error closing extra pages --- ${instance.account?.name}`, error)

      }

    },

    async waitReady(instance: IClient, ms: number) {

      const limit = Date.now() + ms

      while(!instance.isReady && Date.now() < limit) await JS.sleep(500)

      return instance.isReady

    },

    async waitQr(instance: IClient, ms: number) {

      const limit = Date.now() + ms

      while(!instance.lastQr && Date.now() < limit) await JS.sleep(500)

      if(!instance.lastQr) throw new Error("QR timeout")

      return instance.lastQr

    },

    async waitPairingCode(instance: IClient, ms: number) {

      const limit = Date.now() + ms

      while(!instance.lastPairingCode && Date.now() < limit) await JS.sleep(500)

      if(!instance.lastPairingCode) throw new Error("Pairing code timeout")

      return instance.lastPairingCode

    },

    async init(accountId: string, pairingPhone?: string) {

      let instance = CLIENTS.get(accountId)

      if(!instance) {

        const account = await WhatsAppAccountModel.find(accountId) as any

        if(!account) return null

        instance = this.createClient(account, pairingPhone)

      }

      if(instance.initialized) return instance

      if(instance.initializingPromise) {

        await instance.initializingPromise

        return instance

      }

      instance.initializingPromise = (async () => {

        const { account, client } = instance

        client.removeAllListeners()

        instance.isReady = false

        instance.lastQr = null

        instance.lastPairingCode = null

        client.on("qr", async qr => {

          // guarda o último qr para a rota devolver na hora, sem esperar o próximo
          instance.lastQr = qr

          await this.setStatus(account.id, STATUS.pendingQr)

          const currentAccount = CLIENTS.get(accountId)?.account || account

          Socket.emit(currentAccount.number, "qr", { accountId: account.id, qr })

        })

        client.on("code", async (code: string) => {

          instance.lastPairingCode = code

          await this.setStatus(account.id, STATUS.pendingQr)

          const currentAccount = CLIENTS.get(accountId)?.account || account

          Socket.emit(currentAccount.number, "code", { accountId: account.id, code })

        })

        client.on("auth_failure", async (msg) => await this.setStatus(account.id, STATUS.disconnected))

        client.on("disconnected", async (reason) => {

          console.log(`🔌 Disconnected: ${account.id} | reason: ${reason}`)

          instance.initialized = false

          instance.isReady = false

          instance.lastQr = null

          instance.lastPairingCode = null

          // logout no celular: fecha o chrome, a reconexão vem pela rota do qrcode
          if(reason === "LOGOUT") return await this.disconnect(accountId)

          await this.setStatus(account.id, STATUS.disconnected)

          await this.reconnect(accountId)

        })

        client.on("authenticated", async () => {

          console.log(`✅ authenticated account ${account.id} -- ${account.number} -- ${account.name}`)

          instance.reconnectAttempts = 0
          instance.heartbeatFailures = 0
          instance.lastQr = null
          instance.lastPairingCode = null

          this.touch(account.id)

        })

        client.on("ready", async () => {

          console.log(`🟢 ready account ${account.id} -- ${account.number} -- ${account.name}`)

          instance.isReady = true

          await this.closeExtraPages(instance)

          this.touch(account.id)

          await this.setStatus(account.id, STATUS.connected)

        })

        client.on("message", async (msg: Message) => {

          try {

            const message = msg?.body || null

            if(!message && msg?.type !== 'chat') return

            if(message && String(message)?.trim()?.toLowerCase() === "!!ping!!") return msg.reply("!!pong!!")

            const contact = await msg.getContact()

            const ID = msg?.id?.id || null

            const NAME = contact?.pushname || contact?.name || ""

            const CLIENT_ID = msg.from ? msg?.from.split("@")[0] : null

            const NUMBER = contact?.id?.user

            const currentAccount = CLIENTS.get(accountId)?.account || account

            const payload = JSON.stringify( {
              id: ID,
              from: NUMBER,
              clientId: CLIENT_ID,
              to: currentAccount.number,
              name: NAME,
              type: msg?.type || null,
              message: message || ""
            })

            if(!currentAccount.webhookUrl) return

            console.log(`🌐 request send: POST ${currentAccount.webhookUrl}`)

            await fetch(currentAccount.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: AbortSignal.timeout(30000) })

          } catch (error) {

            console.error("❌ Error handling incoming message:", error)

            // só o essencial da mensagem, o objeto inteiro carrega o client junto
            const data = { id: msg?.id?._serialized || null, from: msg?.from || null, to: msg?.to || null, type: msg?.type || null, body: msg?.body || null }

            await saveFail('message', error, `Error processing message from ${msg?.from}`, data)

          }

        })

        // recebidas e enviadas (api ou celular) vão para o histórico
        client.on("message_create", async (msg: Message) => {

          const currentAccount = CLIENTS.get(accountId)?.account || account

          await this.saveMessage(currentAccount, msg)

        })

        client.on("message_ack", async (msg: Message, ack: number) => {

          const currentAccount = CLIENTS.get(accountId)?.account || account

          await this.saveAck(currentAccount, msg, ack)

        })

        console.log(`⌛ Initializing account ${account.id} -- ${account.number} -- ${account.name}`)

        await this.setStatus(account.id, STATUS.starting)

        await this.clearRestoredTabs(account.clientId)

        await withTimeout(client.initialize(), INIT_TIMEOUT, "initialize timeout")

        await this.closeExtraPages(instance)

        instance.initialized = true

      })()

      try {

        await instance.initializingPromise

      } catch(error) {

        console.error(`❌ Initialize failed --- ${instance.account.name}`, error)

        // fecha o chrome que ficou aberto e deixa um client novo pronto para a próxima tentativa
        await this.destroyClient(instance)

        instance.client = this.createWhatsAppClient(instance.account)

        await this.setStatus(accountId, STATUS.disconnected).catch(console.error)

        throw error

      } finally {

        instance.initializingPromise = null

        // heartbeat sempre ativo para reconectar caso o init falhe
        if(CLIENTS.get(accountId) === instance) this.startHeartbeat(accountId)

      }

      return instance

    },

    async initAll() {

      await this.cleanSessions()

      setInterval(() => this.checkSleeping(), CHECK_SLEEPING_INTERVAL)

      setInterval(() => this.cleanMessages(), CLEAN_MESSAGES_INTERVAL)

      const accounts = await WhatsAppAccountModel.query.findMany()

      for(const account of accounts) {

        // dormindo acorda pelo checkSleeping ou no envio; pendingQr só sobe quando pedirem o qrcode
        if(account.status === STATUS.sleeping) continue

        if(account.status === STATUS.pendingQr) continue

        try {

          await this.init(account.id)

        } catch(error) {

          console.error(`❌ Error initializing account --- ${account.name}`, error)

        }

      }

    },

    async delete(accountId: string) {

      const instance = CLIENTS.get(accountId)

      // sem instância em memória (dormindo, desconectada) ainda precisa apagar a sessão do disco
      const account = instance?.account || await WhatsAppAccountModel.find(accountId)

      if(instance) await this.destroyClient(instance)

      CLIENTS.delete(accountId)

      clearChatIdCache(accountId)

      if(!account) return

      await this.removeSession(account.clientId)

    },

    async qrCode(accountId: string) {

      // duas chamadas ao mesmo tempo compartilham o mesmo qr
      if(QR_REQUESTS.has(accountId)) return await QR_REQUESTS.get(accountId)

      const request = this.requestQrCode(accountId)

      QR_REQUESTS.set(accountId, request)

      try {

        return await request

      } finally {

        QR_REQUESTS.delete(accountId)

      }

    },

    async requestQrCode(accountId: string): Promise<string> {

      const current = CLIENTS.get(accountId)

      // já está aguardando leitura: devolve o qr atual sem reiniciar o chrome
      const waitingQr = current?.initialized && current.account.status === STATUS.pendingQr ? current.lastQr : null

      if(waitingQr) this.touch(accountId)

      if(waitingQr) return waitingQr

      await this.delete(accountId)

      const instance = await this.init(accountId)

      if(!instance) throw new Error("Client not found")

      this.touch(accountId)

      if(instance.lastQr) return instance.lastQr

      return await this.waitQr(instance, QR_TIMEOUT)

    },

    async pairingCode(accountId: string, phoneNumber?: string) {

      // duas chamadas ao mesmo tempo compartilham o mesmo código
      if(PAIRING_REQUESTS.has(accountId)) return await PAIRING_REQUESTS.get(accountId)

      const request = this.requestPairingCode(accountId, phoneNumber)

      PAIRING_REQUESTS.set(accountId, request)

      try {

        return await request

      } finally {

        PAIRING_REQUESTS.delete(accountId)

      }

    },

    async requestPairingCode(accountId: string, phoneNumber?: string): Promise<string> {

      const account = CLIENTS.get(accountId)?.account || await WhatsAppAccountModel.find(accountId)

      if(!account) throw new Error("Client not found")

      const digits = String(phoneNumber || account.number || "").replace(/\D/g, "")

      if(!digits) throw new Error("Phone number is required")

      const current = CLIENTS.get(accountId)

      // já está aguardando pareamento: devolve o código atual sem reiniciar o chrome
      const waitingCode = current?.initialized && current.account.status === STATUS.pendingQr ? current.lastPairingCode : null

      if(waitingCode) this.touch(accountId)

      if(waitingCode) return waitingCode

      await this.delete(accountId)

      const instance = await this.init(accountId, digits)

      if(!instance) throw new Error("Client not found")

      this.touch(accountId)

      if(instance.lastPairingCode) return instance.lastPairingCode

      return await this.waitPairingCode(instance, QR_TIMEOUT)

    },

    // contato em @lid não traz o número, pergunta ao whatsapp qual é o telefone dele
    async phoneNumber(accountId: string, chatId: string): Promise<string | null> {

      if(!chatId.endsWith("@lid")) return chatId.split("@")[0]

      const client = CLIENTS.get(accountId)?.client

      if(!client) return null

      try {

        const [result] = await withTimeout(client.getContactLidAndPhone([chatId]), STATE_TIMEOUT, "getContactLidAndPhone timeout")

        return result?.pn ? String(result.pn).split("@")[0] : null

      } catch(error) {

        return null

      }

    },

    // garante que o mapeamento telefone -> LID esteja carregado no store do WhatsApp Web
    async loadLid(client: Client, chatId: string): Promise<string | null> {

      try {

        const [result] = await withTimeout(client.getContactLidAndPhone([chatId]), STATE_TIMEOUT, "getContactLidAndPhone timeout")

        return serialize(result?.lid) || (typeof result?.lid === "string" ? result.lid : null) || null

      } catch(error) {

        return null

      }

    },

    /**
     * Resolve o id canonico do contato no servidor do whatsapp.
     * O id montado localmente (numero@c.us) pode divergir do registrado (ex: 9º digito),
     * e nesse caso o WhatsApp Web não encontra o LID e lança "No LID for user".
     */
    async numberId(client: Client, number: string, accountId?: string): Promise<string> {

      if(number.endsWith("@lid") || number.endsWith("@g.us")) return number

      const digits = number.replace(/@c\.us$/, "").replace(/\D/g, "")

      const cacheKey = `${accountId || ""}:${digits}`

      const cached = getChatIdCache(cacheKey)

      if(cached) return cached

      let chatId: string | undefined

      try {

        // resolve o id real no whatsapp (ex: números com ou sem o 9)
        chatId = serialize(await withTimeout(client.getNumberId(digits), STATE_TIMEOUT, "getNumberId timeout"))

        const variant = ninthDigitVariant(digits)

        if(!chatId && variant) chatId = serialize(await withTimeout(client.getNumberId(variant), STATE_TIMEOUT, "getNumberId timeout"))

      } catch(error) {

        // whatsapp web lento/instável: mantém o comportamento antigo, sem cachear
        return formatNumber(digits)

      }

      // não achou: tenta o envio mesmo assim (o whatsapp pode ter falhado na consulta), sem cachear
      if(!chatId) return formatNumber(digits)

      setChatIdCache(cacheKey, chatId)

      return chatId

    },

    async send(accountId: string, number: string, message?: any, base64?: string): Promise<SendResult> {

      if(!message && !base64) return sendResult(400, 'message or image proprety is required.')

      let instance = CLIENTS.get(accountId)

      if(!instance || !instance.initialized) instance = await this.init(accountId)

      if(!instance) return sendResult(404, 'whatsApp account not found.')

      const ready = instance.isReady || await this.waitReady(instance, READY_TIMEOUT)

      // conta não conectou a tempo (qr pendente, sessão caída)
      if(!ready) return sendResult(503, 'whatsApp account not ready.')

      this.touch(accountId)

      const client = instance.client

      const chatId = await this.numberId(client, number, accountId)

      let options = undefined

      if(base64) {

        let formattedBase64 = base64.replace(/^data:image\/\w+;base64,/, '')

        let imageType = base64.match(/^data:(image\/\w+);base64,/)?.[1]

        options = { caption: message || '' }

        message = new MessageMedia(imageType, formattedBase64)

      }

      let MSG: Message

      try {

        MSG = await client.sendMessage(chatId, message, options)

      } catch(error) {

        if(!isNoLidError(error)) throw error

        // última tentativa: força a busca do LID e envia direto para ele
        const lid = await this.loadLid(client, chatId)

        // sem LID depois de tentar de verdade: o número não está no whatsapp
        if(!lid) return sendResult(422, `Number ${number} is not registered on WhatsApp.`)

        MSG = await client.sendMessage(lid, message, options)

      }

      if(!MSG || MSG.ack === -1) return sendResult(503, 'message not sent.')

      // id da mensagem para quem quiser acompanhar os tiques pelo socket
      return sendResult(200, '', MSG.id?._serialized || null)

    },

    async typing(accountId: string, number: string, seen?: boolean): Promise<boolean> {

      const instance = CLIENTS.get(accountId)

      if(!instance?.isReady) return false

      // conta a atividade para não dormir antes da mensagem chegar
      this.touch(accountId)

      const chatId = await this.numberId(instance.client, number, accountId)

      const chat = await instance.client.getChatById(chatId)

      if(!chat) throw new NumberNotRegisteredError(number)

      if(seen) await chat.sendSeen()

      // expira sozinho em ~25s, o envio da mensagem já limpa
      await chat.sendStateTyping()

      return true

    },

    async saveMessage(account: WhatsAppAccountType, msg: Message) {

      try {

        if(!SAVED_TYPES.includes(msg?.type)) return

        if(msg.isStatus) return

        const chat: any = await msg.getChat()

        // canal (newsletter) não é conversa, e nem tem getContact
        if(!chat || chat.isChannel) return

        const chatId = chat?.id?._serialized

        if(!chatId) return

        const contact = typeof chat.getContact === 'function' ? await chat.getContact().catch(() => null) : null

        const name = contact?.pushname || contact?.name || chat?.name || ""

        // telefone real quando o whatsapp informar, o lid nunca entra como número
        const number = contact?.number || await this.phoneNumber(account.id, chatId) || null

        const timestamp = msg.timestamp ? new Date(msg.timestamp * 1000) : new Date()

        const file = msg.hasMedia ? await msg.downloadMedia().catch(() => null) : null

        // binário ocupa menos que o base64
        const media = file?.data ? Buffer.from(file.data, "base64") : undefined

        const savedChat = await WhatsAppChatModel.upsert(account.id, chatId, number, name, msg.fromMe, timestamp)

        const message = await WhatsAppChatModel.saveMessage(savedChat.id, msg.fromMe, msg.type, msg.body || null, msg.ack || 0, timestamp, media, file?.mimetype)

        if(msg.id?._serialized) setMessageIdMap(msg.id._serialized, message.id)

        Socket.emit(account.number, "message", { chat: savedChat, message: { ...message, hasMedia: !!media } })

      } catch(error) {

        console.error("❌ Error saving message:", error)

        const data = { id: msg?.id?._serialized || null, from: msg?.from || null, to: msg?.to || null, type: msg?.type || null }

        await saveFail('message', error, `Error saving message from ${msg?.from}`, data)

      }

    },

    async saveAck(account: WhatsAppAccountType, msg: Message, ack: number) {

      try {

        const whatsappId = msg?.id?._serialized

        if(!whatsappId) return

        let messageId = getMessageIdMap(whatsappId)

        if(!messageId) {

          await JS.sleep(300)

          messageId = getMessageIdMap(whatsappId)

        }

        if(!messageId) return

        const count = await WhatsAppChatModel.updateAck(messageId, ack)

        if(!count) return

        Socket.emit(account.number, "ack", { id: messageId, whatsappId, ack })

      } catch(error) {

        console.error("❌ Error saving ack:", error)

      }

    },

    async cleanMessages() {

      try {

        const total = await WhatsAppChatModel.cleanMessages()

        if(total) console.log(`🧹 Removed ${total} expired messages`)

      } catch(error) {

        console.error("❌ Error cleaning messages:", error)

      }

    }

  }

}

const Whatsapp = factory()

export default Whatsapp
