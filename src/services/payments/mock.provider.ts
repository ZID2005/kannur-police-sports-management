import crypto from 'crypto';
import type {
  FetchRefundResult,
  GatewayOrderInput,
  GatewayOrderResult,
  GatewayPaymentDetails,
  PaymentGateway,
  RefundPaymentInput,
  RefundPaymentResult,
  VerifyCheckoutSignatureInput,
} from './gateway.interface';

export class MockPaymentProvider implements PaymentGateway {
  public readonly provider = 'mock' as const;

  async createOrder(input: GatewayOrderInput): Promise<GatewayOrderResult> {
    const amountPaise = Math.round(input.amountPaise);
    return {
      provider: 'mock',
      orderId: `order_mock_${crypto.randomBytes(6).toString('hex')}`,
      amountPaise,
      currency: input.currency ?? 'INR',
      receipt: input.receipt.slice(0, 40),
      status: 'created',
      notes: input.notes,
    };
  }

  verifyCheckoutSignature(input: VerifyCheckoutSignatureInput): boolean {
    return Boolean(input.orderId && input.paymentId && input.signature);
  }

  verifyWebhookSignature(_rawBody: Buffer, signatureHeader: string): boolean {
    return Boolean(signatureHeader && signatureHeader.trim().length > 0);
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    return {
      refundId: `rfnd_mock_${crypto.randomBytes(6).toString('hex')}`,
      paymentId: input.paymentId,
      amountPaise: Math.round(input.amountPaise),
      status: 'PROCESSED',
      rawStatus: 'processed',
    };
  }

  async fetchRefund(paymentId: string, refundId: string): Promise<FetchRefundResult> {
    return {
      refundId,
      paymentId,
      amountPaise: 0,
      status: 'PROCESSED',
      rawStatus: 'processed',
    };
  }

  async fetchPayment(paymentId: string): Promise<GatewayPaymentDetails> {
    return {
      paymentId,
      orderId: null,
      amountPaise: 0,
      currency: 'INR',
      status: 'captured',
      method: 'mock',
      email: null,
      captured: true,
    };
  }
}
