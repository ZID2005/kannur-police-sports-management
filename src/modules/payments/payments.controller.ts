import { Request, Response, NextFunction } from 'express';
import {
  OfficeReceiptInput,
  SettlePaymentInput,
  VerifyRazorpayPaymentInput,
} from './payments.schema';
import { PaymentsService } from './payments.service';
import { RazorpayService } from './razorpay.service';

export class PaymentsController {
  /**
   * POST /api/payments/settle
   */
  static async settleOnlinePayment(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as SettlePaymentInput;
      const result = await PaymentsService.settleOnlinePayment(req.user!, payload);

      const isGatewayOrder =
        result &&
        typeof result === 'object' &&
        'provider' in result &&
        (result as Record<string, unknown>).provider === 'razorpay';

      res.status(201).json({
        success: true,
        message: isGatewayOrder
          ? 'Razorpay payment order created cleanly. Complete checkout to confirm your receipt.'
          : 'Payment settled and booking confirmation receipt generated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/payments/razorpay/create-order
   */
  static async createRazorpayOrder(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as SettlePaymentInput;
      const result = await PaymentsService.settleOnlinePayment(req.user!, payload);

      res.status(201).json({
        success: true,
        message: 'Razorpay checkout order prepared cleanly.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/payments/razorpay/verify
   */
  static async verifyRazorpayPayment(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as VerifyRazorpayPaymentInput;
      const result = await RazorpayService.verifyCheckoutAndSettle(req.user!, payload);

      res.status(200).json({
        success: true,
        message: 'Payment verified and official GST receipt generated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/payments/razorpay/webhook
   * Uses express.raw() in app.ts BEFORE express.json() to preserve exact signature bytes.
   */
  static async handleRazorpayWebhook(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? ''), 'utf8');
      const signature = String(req.header('x-razorpay-signature') ?? '');
      const eventId = String(req.header('x-razorpay-event-id') ?? '');

      const result = await RazorpayService.handleWebhook(rawBody, signature, eventId);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/payments/my
   */
  static async getMyPayments(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await PaymentsService.getMyPayments(req.user!);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/payments/office-receipt
   */
  static async recordOfficeReceipt(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as OfficeReceiptInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await PaymentsService.recordOfficeReceipt(
        req.user!,
        payload,
        ipAddress
      );

      res.status(201).json({
        success: true,
        message: 'Office receipt recorded and settlement confirmed successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}
