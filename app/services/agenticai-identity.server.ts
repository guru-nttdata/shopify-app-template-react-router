import { createIdentityAssertion } from "./identity-assertion.server";
import { getVerifiedShopper, IdentityRequestError } from "./shopify-identity.server";

type ProxySession = { shop: string };
type AppProxyContext = { session?: ProxySession | null };
type AuthenticateAppProxy = (request: Request) => Promise<AppProxyContext>;

type TimestampedValue = { count: number; resetAt: number };

export class IdentityRequestControls {
  private readonly requests = new Map<string, TimestampedValue>();
  private readonly replays = new Map<string, number>();

  consumeRateLimit(key: string, now: number, limit: number, windowSeconds: number) {
    const current = this.requests.get(key);
    if (!current || current.resetAt <= now) {
      this.requests.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      return;
    }
    if (current.count >= limit) throw new IdentityRequestError("Rate limit exceeded", 429, "unauthorized");
    current.count += 1;
  }

  rejectReplay(key: string, now: number, ttlSeconds: number) {
    for (const [existing, expiresAt] of this.replays) {
      if (expiresAt <= now) this.replays.delete(existing);
    }
    if (this.replays.has(key)) throw new IdentityRequestError("Replay detected", 409, "unauthorized");
    this.replays.set(key, now + ttlSeconds * 1000);
  }
}

const requestControls = new IdentityRequestControls();

function envBoolean(name: string, fallback: boolean) {
  const value = process.env[name];
  return value === undefined ? fallback : value.toLowerCase() === "true";
}

function positiveInteger(name: string, fallback: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new Error(`${name} must be a positive integer no greater than ${max}`);
  }
  return value;
}

function jsonError(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function log(event: string, fields: Record<string, unknown>) {
  // Deliberately omit assertions, customer IDs, request bodies, and signatures.
  console.info(JSON.stringify({ event, ...fields }));
}

export async function runIdentityProxyAction(input: {
  request: Request;
  authenticateAppProxy: AuthenticateAppProxy;
  controls?: IdentityRequestControls;
  now?: () => number;
}): Promise<Response> {
  const now = input.now ?? Date.now;
  try {
    // This is the official Shopify package verifier. No custom HMAC verification
    // is performed here and no unverified parameter is trusted before this call.
    const proxyContext = await input.authenticateAppProxy(input.request);
    if (!proxyContext.session?.shop) {
      return jsonError(401, "unauthorized");
    }

    const url = new URL(input.request.url);
    const timestamp = Number(url.searchParams.get("timestamp"));
    const freshnessSeconds = positiveInteger("APP_PROXY_FRESHNESS_SECONDS", 60, 300);
    const currentSeconds = Math.floor(now() / 1000);
    if (!Number.isInteger(timestamp) || timestamp > currentSeconds + 15 || currentSeconds - timestamp > freshnessSeconds) {
      return jsonError(401, "unauthorized");
    }

    const shopper = getVerifiedShopper({
      verifiedShop: proxyContext.session.shop,
      proxyShopParameter: url.searchParams.get("shop"),
      loggedInCustomerId: url.searchParams.get("logged_in_customer_id"),
      allowedShop: process.env.LAWSON_SHOP_DOMAIN || "",
      tenant: process.env.LAWSON_TENANT || "lawson",
      allowGuest: envBoolean("ALLOW_GUEST_CHAT", false),
    });

    const signature = url.searchParams.get("signature");
    if (!signature) return jsonError(401, "unauthorized");

    const controls = input.controls ?? requestControls;
    controls.rejectReplay(`${shopper.shop}:${signature}`, now(), freshnessSeconds);
    controls.consumeRateLimit(
      `${shopper.shop}:${shopper.customerId ?? "guest"}`,
      now(),
      positiveInteger("IDENTITY_RATE_LIMIT_PER_MINUTE", 30, 1000),
      60,
    );

    const subjectToken = await createIdentityAssertion(shopper);
    log("agenticai.identity_issued", { shop: shopper.shop, identityType: shopper.identityType });
    return Response.json(
      { subjectToken },
      { headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" } },
    );
  } catch (error) {
    if (error instanceof IdentityRequestError) {
      log("agenticai.identity_rejected", { status: error.status, code: error.code });
      return jsonError(error.status, error.code);
    }
    if (error instanceof Response) return jsonError(error.status === 429 ? 429 : 401, "unauthorized");
    log("agenticai.identity_failed", { reason: error instanceof Error ? error.name : "unknown" });
    return jsonError(500, "identity_unavailable");
  }
}
