export interface RazorpayCheckoutOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: 'INR';
  name: string;
  description: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
    escape?: boolean;
    backdropclose?: boolean;
  };
  handler: (response: {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
  }) => void;
}

export interface RazorpayFailedEvent {
  error?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', handler: (response: RazorpayFailedEvent) => void): void;
}

interface RazorpayConstructor {
  new (options: RazorpayCheckoutOptions): RazorpayInstance;
}

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

let checkoutScriptPromise: Promise<void> | null = null;

/**
 * Dynamically loads Razorpay Standard Checkout script (`checkout.js`) on demand
 * and caches the resolved promise cleanly across checkout invocations.
 */
export function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout requires a browser window.'));
  }

  if (typeof window.Razorpay === 'function') {
    return Promise.resolve();
  }

  if (checkoutScriptPromise) {
    return checkoutScriptPromise;
  }

  checkoutScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
    );

    if (existing) {
      if (typeof window.Razorpay === 'function') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          checkoutScriptPromise = null;
          reject(new Error('Failed to load Razorpay Checkout script.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      checkoutScriptPromise = null;
      reject(
        new Error(
          'Unable to load Razorpay Checkout. Please check your internet connection and try again.'
        )
      );
    };
    document.body.appendChild(script);
  });

  return checkoutScriptPromise;
}

export interface RazorpayGatewayOrderPayload {
  provider: 'razorpay';
  keyId: string;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  paymentId: string;
  referenceType: 'SLOT_BOOKING' | 'MEMBERSHIP';
  referenceId: string;
  receipt: string;
  prefill: {
    name: string;
    email: string;
  };
}

export function isRazorpayGatewayOrderPayload(
  value: unknown
): value is RazorpayGatewayOrderPayload {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as Record<string, unknown>).provider === 'razorpay' &&
      typeof (value as Record<string, unknown>).orderId === 'string'
  );
}

/**
 * Opens Razorpay Standard Checkout modal and resolves/rejects cleanly on verification payload,
 * user dismissal, or payment failure. Never uses local/self-hosted checkout scripts.
 */
export async function openRazorpayCheckoutModal(params: {
  order: RazorpayGatewayOrderPayload;
  description: string;
}): Promise<{
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}> {
  await loadRazorpayCheckoutScript();

  const RazorpayCtor = window.Razorpay;
  if (typeof RazorpayCtor !== 'function') {
    throw new Error('Razorpay Checkout SDK is unavailable.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const rzp = new RazorpayCtor({
      key: params.order.keyId,
      order_id: params.order.orderId,
      amount: params.order.amountPaise,
      currency: params.order.currency ?? 'INR',
      name: 'Kannur City Police Sports Complex',
      description: params.description,
      prefill: {
        name: params.order.prefill?.name || undefined,
        email: params.order.prefill?.email || undefined,
      },
      theme: {
        color: '#2563eb',
      },
      modal: {
        escape: true,
        backdropclose: false,
        ondismiss: () => {
          if (settled) return;
          settled = true;
          const dismissErr = new Error(
            'Payment window closed before completion. You can retry payment anytime.'
          );
          (dismissErr as any).code = 'RAZORPAY_DISMISSED';
          reject(dismissErr);
        },
      },
      handler: (response) => {
        if (settled) return;
        settled = true;
        resolve({
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
        });
      },
    });

    rzp.on('payment.failed', (failure) => {
      if (settled) return;
      settled = true;
      const reason =
        failure?.error?.description ||
        failure?.error?.reason ||
        'Payment failed or was declined by your bank. Please try again.';
      const failErr = new Error(reason);
      (failErr as any).code = 'RAZORPAY_FAILED';
      reject(failErr);
    });

    rzp.open();
  });
}

/**
 * Unifies mock instant responses and Razorpay Standard Checkout flows behind one clean call.
 * Preserves instant settlement responses directly, or opens Razorpay Checkout, runs the server-side
 * HMAC-SHA256 verification callback, and toggles verifying state for DotMatrix feedback.
 */
export async function completeGatewayOrMockSettlement<
  TDirect,
  TOrder extends RazorpayGatewayOrderPayload = RazorpayGatewayOrderPayload,
>(
  response: TDirect | TOrder,
  options: {
    description: string;
    onVerifyingChange?: (verifying: boolean) => void;
    verifyPayment: (payload: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => Promise<TDirect>;
  }
): Promise<TDirect> {
  if (!isRazorpayGatewayOrderPayload(response)) {
    return response;
  }

  const checkoutResponse = await openRazorpayCheckoutModal({
    order: response,
    description: options.description,
  });

  options.onVerifyingChange?.(true);
  try {
    return await options.verifyPayment(checkoutResponse);
  } finally {
    options.onVerifyingChange?.(false);
  }
}
