export type PaymentGatewayProviderName = 'mock' | 'razorpay';

export type GatewayRefundStatusValue = 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED';

export interface GatewayOrderInput {
  amountPaise: number;
  currency?: 'INR';
  receipt: string;
  notes?: Record<string, string>;
}

export interface GatewayOrderResult {
  provider: PaymentGatewayProviderName;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  status: string;
  notes?: Record<string, string>;
}

export interface VerifyCheckoutSignatureInput {
  orderId: string;
  paymentId: string;
  signature: string;
}

export interface RefundPaymentInput {
  paymentId: string;
  amountPaise: number;
  speed?: 'normal' | 'optimum';
  receipt?: string;
  notes?: Record<string, string>;
}

export interface RefundPaymentResult {
  refundId: string;
  paymentId: string;
  amountPaise: number;
  status: Exclude<GatewayRefundStatusValue, 'NONE'>;
  rawStatus: string;
}

export type FetchRefundResult = RefundPaymentResult;

export interface GatewayPaymentDetails {
  paymentId: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  status: string;
  method?: string | null;
  email?: string | null;
  captured?: boolean;
}

/**
 * Clean swappable payment gateway abstraction separating application business logic
 * from vendor-specific SDK and signature verification details.
 */
export interface PaymentGateway {
  readonly provider: PaymentGatewayProviderName;

  createOrder(input: GatewayOrderInput): Promise<GatewayOrderResult>;

  verifyCheckoutSignature(input: VerifyCheckoutSignatureInput): boolean;

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string): boolean;

  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;

  fetchRefund(paymentId: string, refundId: string): Promise<FetchRefundResult>;

  fetchPayment(paymentId: string): Promise<GatewayPaymentDetails>;
}
