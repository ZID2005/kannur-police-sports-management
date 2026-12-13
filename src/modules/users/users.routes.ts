import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware';
import { bookingCheckoutLimiter } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate.middleware';
import { UsersController } from './users.controller';
import { penResubmitSchema } from './users.schema';

const usersRouter = Router();

usersRouter.use(authenticate);

usersRouter.patch(
  '/me/pen-resubmit',
  bookingCheckoutLimiter,
  validateBody(penResubmitSchema),
  UsersController.resubmitPen
);

usersRouter.post(
  '/me/switch-to-public',
  bookingCheckoutLimiter,
  UsersController.switchToPublic
);

export default usersRouter;
