export interface WhatsAppChatType {

    id?: string
    userId: string
    number?: string | null
    name?: string | null
    unread?: boolean
    keepMessages?: boolean
    retentionDays?: number
    lastMessageAt?: Date | string | null
    accountId: string
    createdAt?: Date | string
    updatedAt?: Date | string

}

export interface WhatsAppMessageType {

    id?: string
    chatId: string
    fromMe: boolean
    type: string
    body?: string | null
    ack: number
    mediaType?: string | null
    hasMedia?: boolean
    timestamp: Date | string
    createdAt?: Date | string

}
