// Test-only env. Must be set before any lib/env.ts import, so this file is
// listed under vitest.config.ts → setupFiles.
process.env.NEXT_PUBLIC_SITE_URL ??= "http://localhost:3000";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://stub.supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "stub_anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "stub_service";
process.env.COINPAY_MERCHANT_ID ??= "stub_merchant";
process.env.COINPAY_API_KEY ??= "stub_api_key";
process.env.COINPAY_API_URL ??= "https://stub.coinpayportal.com/api";
process.env.COINPAY_WEBHOOK_SECRET ??= "stub_webhook_secret";
process.env.WORKER_URL ??= "http://127.0.0.1:9080";
process.env.WORKER_SHARED_SECRET ??= "stub_worker_secret";
process.env.CRON_SECRET ??= "stub_cron_secret";
process.env.POSTHOG_HOST ??= "https://stub.posthog.test";
process.env.POSTHOG_PROJECT_API_KEY ??= "stub_posthog_project_api_key";
process.env.POSTHOG_INBOUND_WEBHOOK_SECRET ??= "stub_posthog_webhook_secret";
process.env.ANTHROPIC_API_KEY ??= "stub_anthropic";
process.env.RESEND_FROM ??= "Test <test@example.com>";
process.env.SP_TOKEN_PEPPER ??= "stub_pepper";
// AES-256-GCM vault key (lib/sp/vault.ts) — must decode to 32 bytes.
process.env.SOCIAL_VAULT_KEY ??= Buffer.alloc(32, 7).toString("base64");

// Sealed operator keys: no DB in unit tests, so no sealed rows (env fallback
// applies unless a test installs its own loader).
const { setOperatorRowLoaderForTests } = await import("../lib/sealed/operator");
setOperatorRowLoaderForTests(async () => null);
export {};

// Serving shares what it read between fills. Each test brings its own data.
import { beforeEach } from "vitest";
beforeEach(async () => {
  // Through vitest's module registry, so a test that resets modules gets a fresh copy anyway.
  const { resetInventoryCache } = await import("@/lib/ads/candidates");
  const { resetPaperSpendCache } = await import("@/lib/ads/paperSpend");
  resetInventoryCache?.();
  resetPaperSpendCache?.();
});
