import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 20000,
    // Default cleanly to mock payments and locked-off booking refunds in tests regardless of local .env;
    // individual test suites override these explicitly in beforeEach when testing live flows.
    env: {
      PAYMENT_PROVIDER: 'mock',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: '',
      ENABLE_BOOKING_REFUNDS: 'false',
    },
  },
});
