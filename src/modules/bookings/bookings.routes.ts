import { Router } from 'express';
import {
  authenticate,
  requireGovtVerificationApproved,
  requirePasswordChanged,
} from '../../middleware/auth.middleware';
import { bookingCheckoutLimiter } from '../../middleware/rateLimit';
import { validateBody, validateParams } from '../../middleware/validate.middleware';
import { BookingsController } from './bookings.controller';
import {
  bookingIdParamSchema,
  cancelBookingSchema,
  reserveSlotSchema,
} from './bookings.schema';

const bookingsRouter = Router();

bookingsRouter.post(
  '/reserve',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  validateBody(reserveSlotSchema),
  BookingsController.reserve
);

bookingsRouter.get('/my', authenticate, BookingsController.getMyBookings);

bookingsRouter.post(
  '/:id/cancel',
  authenticate,
  bookingCheckoutLimiter,
  requirePasswordChanged,
  validateParams(bookingIdParamSchema),
  validateBody(cancelBookingSchema),
  BookingsController.cancel
);

export default bookingsRouter;
