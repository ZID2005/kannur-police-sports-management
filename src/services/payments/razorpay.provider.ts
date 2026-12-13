import crypto from 'crypto';
import Razorpay from 'razorpay';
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

export interface RazorpaySdkClient {
  orders: {
    create(params: {
      amount: number;
      currency: string;
      receipt: string;
      notes?: Record<string, string>;
    }): Promise<{
      id: string;
      amount: number | string;
      currency: string;
      receipt?: string | null;
      status: string;
      notes?: Record<string, string>;
    }>;
  };
  payments: {
    refund(
      paymentId: string,
      params: {
        amount: number;
        speed?: 'normal' | 'optimum';
        receipt?: string;
        notes?: Record<string, string>;
      }
    ): Promise<{
      id: string;
      payment_id?: string;
      amount?: number | string;
      status?: string;
    }>;
    fetch(paymentId: string): Promise<{
      id: string;
      order_id?: string | null;
      amount: number | string;
      currency?: string;
      status: string;
      method?: string | null;
      email?: string | null;
      captured?: boolean;
    }>;
    fetchRefund?(
      paymentId: string,
      refundId: string
    ): Promise<{
      id: string;
      payment_id?: string;
      amount?: number | string;
      status?: string;
    }>;
  };
  refunds?: {
    fetch(
      refundId: string,
      params?: { payment_id?: string }
    ): Promise<{
      id: string;
      payment_id?: string;
      amount?: number | string;
      status?: string;
    }>;
  };
}

let testClientOverride: RazorpaySdkClient | null = null;

/**
 * Allows automated tests to supply a mock Razorpay SDK client cleanly without
 * hitting live Razorpay servers.
 */
export function setRazorpayClientOverrideForTests(client: RazorpaySdkClient | null): void {
  testClientOverride = client;
}

function timingSafeHexEqual(expectedHex: string, providedSignature: string): boolean {
  const cleanProvided = providedSignature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanProvided)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const providedBuf = Buffer.from(cleanProvided, 'utf8');
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function mapRazorpayRefundStatus(rawStatus: string | undefined): 'PENDING' | 'PROCESSED' | 'FAILED' {
  const normalized = (rawStatus ?? '').trim().toLowerCase();
  if (normalized === 'processed') {
    return 'PROCESSED';
  }
  if (normalized === 'failed') {
    return 'FAILED';
  }
  return 'PENDING';
}

export class RazorpayPaymentProvider implements PaymentGateway {
  public readonly provider = 'razorpay' as const;

  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private readonly injectedClient?: RazorpaySdkClient;
  private cachedClient: RazorpaySdkClient | null = null;

  constructor(config: {
    keyId: string;
    keySecret: string;
    webhookSecret?: string;
    client?: RazorpaySdkClient;
  }) {
    this.keyId = config.keyId;
    this.keySecret = config.keySecret;
    this.webhookSecret = config.webhookSecret ?? '';
    this.injectedClient = config.client;
  }

  private getClient(): RazorpaySdkClient {
    if (testClientOverride) {
      return testClientOverride;
    }
    if (this.injectedClient) {
      return this.injectedClient;
    }
    if (!this.cachedClient) {
      this.cachedClient = new Razorpay({
        key_id: this.keyId,
        key_secret: this.keySecret,
      }) as unknown as RazorpaySdkClient;
    }
    return this.cachedClient;
  }

  async createOrder(input: GatewayOrderInput): Promise<GatewayOrderResult> {
    const amountPaise = Math.round(input.amountPaise);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new Error('Order amount in paise must be a positive integer.');
    }

    const currency = input.currency ?? 'INR';
    const receipt = input.receipt.trim().slice(0, 40);
    const created = await this.getClient().orders.create({
      amount: amountPaise,
      currency,
      receipt,
      ...(input.notes ? { notes: input.notes } : {}),
    });

    return {
      provider: 'razorpay',
      orderId: created.id,
      amountPaise: Number(created.amount ?? amountPaise),
      currency: 'INR',
      receipt: created.receipt ?? receipt,
      status: created.status ?? 'created',
      notes: created.notes ?? input.notes,
    };
  }

  verifyCheckoutSignature(input: VerifyCheckoutSignatureInput): boolean {
    if (!this.keySecret || !input.orderId || !input.paymentId || !input.signature) {
      return false;
    }
    const payload = `${input.orderId}|${input.paymentId}`;
    const expectedHex = crypto
      .createHmac('sha256', this.keySecret)
      .update(payload, 'utf8')
      .digest('hex');
    return timingSafeHexEqual(expectedHex, input.signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string): boolean {
    if (!this.webhookSecret || !Buffer.isBuffer(rawBody) || !signatureHeader) {
      return false;
    }
    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');
    return timingSafeHexEqual(expectedHex, signatureHeader);
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const amountPaise = Math.round(input.amountPaise);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new Error('Refund amount in paise must be a positive integer.');
    }

    const refunded = await this.getClient().payments.refund(input.paymentId, {
      amount: amountPaise,
      speed: input.speed ?? 'normal',
      ...(input.receipt ? { receipt: input.receipt.trim().slice(0, 40) } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    });

    const rawStatus = refunded.status ?? 'pending';
    return {
      refundId: refunded.id,
      paymentId: refunded.payment_id ?? input.paymentId,
      amountPaise: Number(refunded.amount ?? amountPaise),
      status: mapRazorpayRefundStatus(rawStatus),
      rawStatus,
    };
  }

  async fetchRefund(paymentId: string, refundId: string): Promise<FetchRefundResult> {
    const client = this.getClient();
    const fetched =
      typeof client.payments?.fetchRefund === 'function'
        ? await client.payments.fetchRefund(paymentId, refundId)
        : typeof client.refunds?.fetch === 'function'
          ? await client.refunds.fetch(refundId, { payment_id: paymentId })
          : null;

    if (!fetched) {
      throw new Error('Razorpay SDK client does not support fetchRefund.');
    }

    const rawStatus = fetched.status ?? 'pending';
    return {
      refundId: fetched.id || refundId,
      paymentId: fetched.payment_id ?? paymentId,
      amountPaise: Number(fetched.amount ?? 0),
      status: mapRazorpayRefundStatus(rawStatus),
      rawStatus,
    };
  }

  async fetchPayment(paymentId: string): Promise<GatewayPaymentDetails> {
    const fetched = await this.getClient().payments.fetch(paymentId);
    return {
      paymentId: fetched.id,
      orderId: fetched.order_id ?? null,
      amountPaise: Number(fetched.amount ?? 0),
      currency: fetched.currency ?? 'INR',
      status: fetched.status,
      method: fetched.method ?? null,
      email: fetched.email ?? null,
      captured: Boolean(fetched.captured),
    };
  }
}
