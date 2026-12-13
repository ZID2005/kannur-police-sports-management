import {
  resolvePaymentProviderConfig,
  type PaymentProviderConfig,
} from '../../config/env';
import type { PaymentGateway } from './gateway.interface';
import { MockPaymentProvider } from './mock.provider';
import { RazorpayPaymentProvider } from './razorpay.provider';

export * from './gateway.interface';
export { MockPaymentProvider } from './mock.provider';
export {
  RazorpayPaymentProvider,
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from './razorpay.provider';

/**
 * Returns the resolved payment provider configuration from runtime environment variables
 * (`mock` vs `razorpay`), never exposing secret keys outside backend modules.
 */
export function getPaymentProviderConfig(
  rawEnv: NodeJS.ProcessEnv = process.env
): PaymentProviderConfig {
  return resolvePaymentProviderConfig(rawEnv);
}

/**
 * Returns an instantiated PaymentGateway matching `PAYMENT_PROVIDER`.
 * Automatically falls back cleanly to MockPaymentProvider in tests or when Razorpay keys are unset.
 */
export function getPaymentGateway(rawEnv: NodeJS.ProcessEnv = process.env): PaymentGateway {
  const config = resolvePaymentProviderConfig(rawEnv);
  if (config.provider === 'razorpay') {
    return new RazorpayPaymentProvider({
      keyId: config.keyId,
      keySecret: config.keySecret,
      webhookSecret: config.webhookSecret,
    });
  }
  return new MockPaymentProvider();
}
