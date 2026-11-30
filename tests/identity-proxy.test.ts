import { afterEach, describe, expect, it, vi } from "vitest";
import { exportPKCS8, generateKeyPair } from "jose";

import { IdentityRequestControls, runIdentityProxyAction } from "../app/services/agenticai-identity.server";

const originalEnv = { ...process.env };
const now = 1_800_000_000_000;

async function configure() {
  const { privateKey } = await generateKeyPair("EdDSA");
  Object.assign(process.env, {
    LAWSON_SHOP_DOMAIN: "lawson.myshopify.com",
    LAWSON_TENANT: "lawson",
    ALLOW_GUEST_CHAT: "false",
    APP_PROXY_FRESHNESS_SECONDS: "60",
    IDENTITY_RATE_LIMIT_PER_MINUTE: "2",
    AGENTICAI_ASSERTION_ISSUER: "lawson-shopify-identity",
    AGENTICAI_ASSERTION_AUDIENCE: "agenticai-token-exchange",
    IDENTITY_SIGNING_PRIVATE_KEY: await exportPKCS8(privateKey),
    IDENTITY_SIGNING_KEY_ID: "test-key",
    IDENTITY_TOKEN_TTL_SECONDS: "60",
  });
}

function request(params: Record<string, string> = {}, body?: string) {
  const url = new URL("https://app.example/proxy/lawson-ai/identity");
  url.searchParams.set("shop", "lawson.myshopify.com");
  url.searchParams.set("timestamp", String(now / 1000));
  url.searchParams.set("signature", "valid-proxy-signature");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new Request(url, { method: "POST", body, headers: { "Content-Type": "application/json" } });
}

const authenticatedProxy = vi.fn(async () => ({ session: { shop: "lawson.myshopify.com" } }));
const rejectedProxy = vi.fn(async () => { throw new Response(null, { status: 401 }); });

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});

describe("App Proxy identity endpoint", () => {
  it("returns a subjectToken for a verified Shopify customer and ignores spoofed POST data", async () => {
    await configure();
    const response = await runIdentityProxyAction({
      request: request({ logged_in_customer_id: "123" }, JSON.stringify({ customerId: "999", email: "attacker@example.com" })),
      authenticateAppProxy: authenticatedProxy,
      controls: new IdentityRequestControls(), now: () => now,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).subjectToken).toEqual(expect.any(String));
  });

  it("rejects invalid or missing official App Proxy authentication", async () => {
    await configure();
    const response = await runIdentityProxyAction({ request: request(), authenticateAppProxy: rejectedProxy, now: () => now });
    expect(response.status).toBe(401);
  });

  it("rejects stale proxy timestamps", async () => {
    await configure();
    const response = await runIdentityProxyAction({
      request: request({ timestamp: String(now / 1000 - 61) }), authenticateAppProxy: authenticatedProxy,
      controls: new IdentityRequestControls(), now: () => now,
    });
    expect(response.status).toBe(401);
  });

  it("rejects a shop outside the Lawson installation allowlist", async () => {
    await configure();
    const response = await runIdentityProxyAction({
      request: request({ shop: "other.myshopify.com" }), authenticateAppProxy: authenticatedProxy,
      controls: new IdentityRequestControls(), now: () => now,
    });
    expect(response.status).toBe(403);
  });

  it("requires a customer unless guest chat is explicitly enabled", async () => {
    await configure();
    const denied = await runIdentityProxyAction({ request: request(), authenticateAppProxy: authenticatedProxy, controls: new IdentityRequestControls(), now: () => now });
    expect(denied.status).toBe(401);
    process.env.ALLOW_GUEST_CHAT = "true";
    const guest = await runIdentityProxyAction({ request: request({ signature: "guest-signature" }), authenticateAppProxy: authenticatedProxy, controls: new IdentityRequestControls(), now: () => now });
    expect(guest.status).toBe(200);
  });

  it("rejects replayed requests and applies a per-identity rate limit", async () => {
    await configure();
    const controls = new IdentityRequestControls();
    const first = await runIdentityProxyAction({ request: request({ logged_in_customer_id: "42" }), authenticateAppProxy: authenticatedProxy, controls, now: () => now });
    expect(first.status).toBe(200);
    const replay = await runIdentityProxyAction({ request: request({ logged_in_customer_id: "42" }), authenticateAppProxy: authenticatedProxy, controls, now: () => now });
    expect(replay.status).toBe(409);
    const second = await runIdentityProxyAction({ request: request({ logged_in_customer_id: "42", signature: "second" }), authenticateAppProxy: authenticatedProxy, controls, now: () => now });
    expect(second.status).toBe(200);
    const limited = await runIdentityProxyAction({ request: request({ logged_in_customer_id: "42", signature: "third" }), authenticateAppProxy: authenticatedProxy, controls, now: () => now });
    expect(limited.status).toBe(429);
  });
});
