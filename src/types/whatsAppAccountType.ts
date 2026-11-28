export interface WhatsAppAccountType {

    id?: string
    name: string
    number: string
    clientId: string
    status?: string
    webhookUrl?: string | null
    keepAlive?: boolean
    updatedAt?: Date | string
    createdAt?: Date | string

}

export const EMPTY_WHATS_APP_ACCOUNT = {

    id: undefined,
    name: '',
    number: '',
    clientId: '',
    status: '',
    webhookUrl: '',
    keepAlive: false,
    updatedAt: undefined,
    createdAt: undefined,

}
