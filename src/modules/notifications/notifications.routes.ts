import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware';
import { NotificationsController } from './notifications.controller';

const notificationsRouter = Router();

notificationsRouter.use(authenticate);

notificationsRouter.get('/', NotificationsController.listMyNotifications);
notificationsRouter.post('/read-all', NotificationsController.markAllAsRead);

export default notificationsRouter;
