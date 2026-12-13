import { Router } from 'express';
import {
  authenticate,
  requireGovtVerificationApproved,
  requirePasswordChanged,
} from '../../middleware/auth.middleware';
import { bookingCheckoutLimiter } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate.middleware';
import { PaymentsController } from './payments.controller';
import { settlePaymentSchema, verifyRazorpayPaymentSchema } from './payments.schema';

const paymentsRouter = Router();

paymentsRouter.use(authenticate);

// 1. Settle an eligible MEMBERSHIP (APPROVED_UNPAID) or SLOT_BOOKING (PENDING_PAYMENT) via ONLINE_GATEWAY
//    Mutating checkout write: scoped to bookingCheckoutLimiter AFTER authenticate (keyed per user)
paymentsRouter.post(
  '/settle',
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  validateBody(settlePaymentSchema),
  PaymentsController.settleOnlinePayment
);

// 1b. Razorpay Checkout order initiation & HMAC-SHA256 verification
paymentsRouter.post(
  '/razorpay/create-order',
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  validateBody(settlePaymentSchema),
  PaymentsController.createRazorpayOrder
);

paymentsRouter.post(
  '/razorpay/verify',
  bookingCheckoutLimiter,
  requirePasswordChanged,
  requireGovtVerificationApproved,
  validateBody(verifyRazorpayPaymentSchema),
  PaymentsController.verifyRazorpayPayment
);

// 2. View authenticated user's payment receipts & pricing breakdowns (read-only; generalApiLimiter only)
paymentsRouter.get('/my', PaymentsController.getMyPayments);

export default paymentsRouter;
