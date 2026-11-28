import auth from '../utils/auth'
import handler from '../utils/handler'
import failsController from './failController'
import ChatController from './whatsapp/chatController'
import MessageController from './whatsapp/messageController'
import WhatsappController from './whatsapp/whatsappController'

export default function routes(app: any) {

    app.use(auth.middleware)

    /////// FAIL ROUTES ///////
    app.get('/fail', handler.error(failsController.get))
    app.post('/fail', handler.error(failsController.post))
    app.delete('/fail', handler.error(failsController.delete))
    /////// FAIL ROUTES ///////

    /////// ACCOUNT WHATSAPP ROUTES ///////
    app.get('/account/whatsapp', handler.error(WhatsappController.get))
    app.post('/account/whatsapp', handler.error(WhatsappController.post))
    app.delete('/account/whatsapp', handler.error(WhatsappController.delete))

    app.post('/account/whatsapp/message', handler.error(WhatsappController.sendMessage))
    app.get('/account/whatsapp/qrcode', handler.error(WhatsappController.qrCode))
    app.get('/account/whatsapp/code', handler.error(WhatsappController.pairingCode))
    app.post('/account/whatsapp/code', handler.error(WhatsappController.pairingCode))
    app.get('/account/whatsapp/status', handler.error(WhatsappController.status))
    app.post('/account/whatsapp/typing', handler.error(WhatsappController.typing))
    app.post('/account/whatsapp/disconnect', handler.error(WhatsappController.disconnect))
    /////// ACCOUNT WHATSAPP ROUTES ///////

    /////// CHAT ROUTES ///////
    app.get('/chat', handler.error(ChatController.get))
    app.post('/chat', handler.error(ChatController.post))
    app.delete('/chat', handler.error(ChatController.delete))
    /////// CHAT ROUTES ///////

    /////// MESSAGE ROUTES ///////
    app.get('/message', handler.error(MessageController.get))
    app.get('/message/media', handler.error(MessageController.media))
    app.post('/message', handler.error(MessageController.post))
    app.delete('/message', handler.error(MessageController.delete))
    /////// MESSAGE ROUTES ///////

}
