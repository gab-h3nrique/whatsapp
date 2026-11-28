# WhatsApp Service

Microserviço de integração com WhatsApp (baseado em `whatsapp-web.js`, Express, Prisma/PostgreSQL e WebSocket nativo) para gerenciamento de múltiplas contas, conexão via QR Code ou Pairing Code, envio/recebimento de mensagens de texto e imagem, simulação de digitação (`typing`), histórico em banco de dados e comunicação em tempo real via HTTP e WebSocket.

---

## Requisitos e Configuração

### Variáveis de Ambiente (`.env`)

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3002` | Porta do servidor HTTP e WebSocket |
| `DATABASE_URL` | — | String de conexão PostgreSQL para o Prisma |
| `ACCESS_TOKEN` | `GARREN` | Token de autenticação para HTTP e WebSocket |
| `CHROME_PATH` | `undefined` | Caminho opcional do executável do Chrome/Chromium |

### Scripts

```bash
npm install
npm run build   # compila TypeScript para dist/
npm run dev     # desenvolvimento com hot reload (tsx watch)
npm start       # produção (node dist/server.js)
```

---

## Autenticação

Todas as rotas HTTP e conexões WebSocket exigem o `ACCESS_TOKEN` configurado no ambiente.

**HTTP** (qualquer uma das opções):
- Header `Authorization: Bearer <ACCESS_TOKEN>`
- Header `x-api-token: <ACCESS_TOKEN>`
- Query string `?token=<ACCESS_TOKEN>`

**WebSocket**:
- Query string `ws://localhost:3002?token=<ACCESS_TOKEN>`
- Ou headers `Authorization: Bearer <ACCESS_TOKEN>` / `x-api-token: <ACCESS_TOKEN>`

---

## Fluxo de Integração (Projeto Pediu)

1. **Criar/Atualizar conta:** `POST /account/whatsapp` informando `name`, `number` (com DDI/DDD, ex: `5511999999999`), e opcionalmente `webhookUrl` e `keepAlive`.
2. **Conectar a conta:**
   - **Por QR Code:** chamar `GET /account/whatsapp/qrcode?account=<id_ou_numero>` (retorna imagem PNG) ou escutar o evento `qr` no WebSocket.
   - **Por Código (Pairing Code):** chamar `GET` ou `POST /account/whatsapp/code` com `account` e `phone` (opcional; usa o `number` da conta se omitido), ou escutar o evento `code` no WebSocket.
3. **Acompanhar conexão:** consultar `GET /account/whatsapp/status?account=<id_ou_numero>` ou escutar o evento `status` no WebSocket até ficar `connected`.
4. **Simular digitando (opcional):** chamar `POST /account/whatsapp/typing` (ou enviar comando `typing` via WebSocket) antes de responder ao cliente. O indicador expira automaticamente após ~25s ou imediatamente ao enviar uma mensagem em seguida.
5. **Enviar mensagens:** usar `POST /account/whatsapp/message` (ou `POST /message`), ou comando `message` via WebSocket.
6. **Receber mensagens e histórico:**
   - Em tempo real: via **WebSocket** (evento `message`) e/ou **Webhook** (`webhookUrl`).
   - Sob demanda (banco de dados): `GET /chat`, `GET /message` e `GET /message/media`.

---

## Endpoints HTTP

### Contas WhatsApp

#### `GET /account/whatsapp`
Lista ou busca contas cadastradas (`clientId` é omitido da resposta).

- **Query params:**
  - `id` — busca por `id`, `number` ou `clientId`
  - `input` — filtro textual
  - `page` e `limit` (máx. 100) — ativa paginação e retorna `{ success, data, total, message }`

#### `POST /account/whatsapp`
Cria uma nova conta ou atualiza uma existente (quando `id` é enviado).

```json
{
  "id": "opcional-para-atualizar",
  "name": "Pediu Loja Centro",
  "number": "5511999999999",
  "webhookUrl": "https://seu-backend.com/webhook/whatsapp",
  "keepAlive": true
}
```

> **`keepAlive`**: quando `false` (padrão), contas conectadas sem atividade por 4 minutos entram em modo `sleeping` para economizar memória e acordam automaticamente no próximo envio ou verificação periódica. Para atendimento contínuo com recebimento imediato, use `keepAlive: true`.

#### `DELETE /account/whatsapp`
Remove a conta do banco e apaga a sessão local.
- **Query ou Body:** `id` (obrigatório).

#### `GET /account/whatsapp/qrcode`
Inicia a sessão (se necessário) e retorna o QR Code como imagem `image/png`.
- **Query params:** `account` ou `id` (`id` ou `number` da conta).

#### `GET /account/whatsapp/code` | `POST /account/whatsapp/code`
Inicia a sessão com pareamento por número e retorna o código de 8 dígitos.
- **Query ou Body:**
  - `account` ou `id` (obrigatório)
  - `phone` (opcional — caso não informado, usa o `number` da conta)
- **Resposta:** `{ "success": true, "data": { "code": "ABCD-EFGH" }, "message": "" }`

#### `GET /account/whatsapp/status`
Verifica o estado atual do cliente Puppeteer/WhatsApp Web e do banco.
- **Query params:** `account` ou `id`
- **Resposta:** `{ "success": true, "data": { "id", "name", "number", "status", "dbStatus" }, "message": "" }`
- **Possíveis status:** `starting`, `connecting`, `pendingQr`, `connected`, `disconnected`, `sleeping`, `error`.

#### `POST /account/whatsapp/typing`
Simula o status "digitando..." no chat do destinatário. O estado reseta automaticamente após ~25 segundos ou assim que uma mensagem for enviada para o mesmo chat.

```json
{
  "from": "5511999999999",
  "to": "5511988888888",
  "seen": true
}
```
- `from`: `id` ou `number` da conta remetente.
- `to`: número do destinatário (com DDI/DDD) ou `@lid` / `@g.us`.
- `seen` (opcional): se `true`, marca as mensagens do chat como lidas (`sendSeen`) antes de enviar o estado de digitação.

#### `POST /account/whatsapp/disconnect`
Desconecta e encerra a instância em memória da conta.
- **Body:** `{ "id": "..." }` ou `{ "account": "..." }`.

---

### Envio de Mensagens (Texto e Imagem)

#### `POST /account/whatsapp/message` (alias: `POST /message`)
Envia mensagem de texto e/ou imagem em base64.

```json
{
  "from": "5511999999999",
  "to": "5511988888888",
  "message": "Olá! Seu pedido saiu para entrega.",
  "base64": "data:image/png;base64,iVBORw0KGgo..."
}
```
- `from`: `id` ou `number` da conta remetente.
- `to`: número do destinatário.
- `message`: texto da mensagem (ou legenda quando `base64` é enviado).
- `base64`: imagem em data URI base64 (`data:image/<tipo>;base64,...`).
- **Resposta:** `{ "success": true, "data": "<whatsappMessageId>", "message": "" }`

---

### Chats e Histórico de Mensagens (Tabelas)

O serviço persiste automaticamente conversas (`whatsAppChats`) e mensagens de texto e imagem (`whatsAppMessages`) recebidas e enviadas (`message_create`). Mensagens expiram conforme `retentionDays` (padrão `7` dias), a menos que `keepMessages: true` esteja ativo no chat.

#### `GET /chat`
Lista ou busca conversas.
- **Query params:**
  - `id` — busca um chat específico pelo UUID
  - `accountId` — filtra por conta
  - `input` — busca por `userId`, `number` ou `name`
  - `page` e `limit` (máx. 100) — paginação ordenada por `lastMessageAt desc`

#### `POST /chat`
Atualiza metadados/retenção de um chat.
```json
{
  "id": "uuid-do-chat",
  "name": "João Silva",
  "unread": false,
  "keepMessages": true,
  "retentionDays": 30
}
```

#### `DELETE /chat`
Remove um chat e suas mensagens (`onDelete: Cascade`).
- **Query ou Body:** `id`.

#### `GET /message`
Busca mensagens salvas de um chat ordenadas da mais recente para a mais antiga.
- **Query params:**
  - `chatId` (obrigatório) — UUID do chat
  - `page` (padrão `1`)
  - `limit` (padrão `50`, máx. `100`)
- **Retorno:** cada item inclui `id`, `chatId`, `fromMe`, `type`, `body`, `ack`, `mediaType`, `hasMedia`, `timestamp`, `createdAt`.

#### `GET /message/media`
Baixa o binário da imagem salva em uma mensagem.
- **Query params:** `id` (UUID da mensagem).
- **Retorno:** stream binário com header `Content-Type` correspondente (ex.: `image/jpeg`, `image/png`).

#### `DELETE /message`
Remove uma mensagem específica pelo `id`.
- **Query ou Body:** `id`.

---

## Webhook (Recebimento HTTP)

Quando `webhookUrl` está definido na conta, mensagens recebidas disparam um `POST` com `Content-Type: application/json` (timeout de 30s):

```json
{
  "id": "3EB0...",
  "from": "5511988888888",
  "clientId": "5511988888888",
  "to": "5511999999999",
  "name": "Nome do Contato",
  "type": "chat",
  "message": "Quero fazer um pedido"
}
```

---

## WebSocket (Tempo Real Bidirecional)

Conecte via WebSocket nativo:

```text
ws://localhost:3002?token=GARREN&channel=5511999999999
```

- Se `channel` (ou `account` / `number`) for informado, o cliente recebe apenas eventos daquela conta. Sem `channel`, recebe eventos de todas as contas.

### Eventos recebidos do servidor (`server -> client`)

Todos os eventos seguem o formato:
```json
{
  "event": "message",
  "channel": "5511999999999",
  "data": { ... },
  "timestamp": "2026-11-28T12:00:00.000Z"
}
```

| `event` | `data` | Quando ocorre |
|---|---|---|
| `status` | `{ accountId, status }` | Mudança de status da conta |
| `qr` | `{ accountId, qr }` | Novo QR Code gerado (string bruta do QR) |
| `code` | `{ accountId, code }` | Novo Pairing Code gerado |
| `message` | `{ chat, message }` | Nova mensagem salva (recebida ou enviada) |
| `ack` | `{ id, whatsappId, ack }` | Atualização de confirmação (`1` enviado, `2` entregue, `3` lido) |
| `subscribed` | `{ success, channel }` | Confirmação de troca de canal |
| `message_result` | `{ success, status, data, message, requestId }` | Retorno do comando `message` / `send_message` |
| `typing_result` | `{ success, status, data, message, requestId }` | Retorno do comando `typing` |
| `error` | `{ success, status, data, message, requestId }` | Erro inesperado ao processar comando |

### Comandos enviados pelo cliente (`client -> server`)

#### Inscrever/trocar canal
```json
{
  "type": "subscribe",
  "channel": "5511999999999",
  "requestId": "req-1"
}
```

#### Simular digitando (`typing`)
```json
{
  "type": "typing",
  "from": "5511999999999",
  "to": "5511988888888",
  "seen": true,
  "requestId": "req-2"
}
```
> Se `from` for omitido e o socket já estiver inscrito em um `channel`, usa o `channel` atual.

#### Enviar mensagem (texto ou imagem)
```json
{
  "type": "message",
  "from": "5511999999999",
  "to": "5511988888888",
  "message": "Pedido confirmado!",
  "base64": "data:image/png;base64,...",
  "requestId": "req-3"
}
```
> Também aceita `"type": "send_message"`. O `requestId` é opcional e devolvido no evento `message_result` para correlacionar a resposta.
