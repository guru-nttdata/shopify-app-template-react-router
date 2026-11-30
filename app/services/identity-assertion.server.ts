import { exportJWK, importPKCS8, SignJWT, type JWK, type KeyLike } from "jose";
import { randomUUID } from "node:crypto";

import type { VerifiedShopper } from "./shopify-identity.server";

export type IdentityAssertionConfig = {
  issuer: string;
  audience: string;
  privateKey: string;
  keyId: string;
  ttlSeconds: number;
};

export class SigningConfigurationError extends Error {}

let cachedPrivateKey: { pem: string; key: KeyLike | Uint8Array } | undefined;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new SigningConfigurationError(`${name} must be configured`);
  return value;
}

export function getIdentityAssertionConfig(): IdentityAssertionConfig {
  const ttl = Number(process.env.IDENTITY_TOKEN_TTL_SECONDS ?? "60");
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 120) {
    throw new SigningConfigurationError("IDENTITY_TOKEN_TTL_SECONDS must be an integer from 60 to 120");
  }
  return {
    issuer: required("AGENTICAI_ASSERTION_ISSUER"),
    audience: required("AGENTICAI_ASSERTION_AUDIENCE"),
    privateKey: required("IDENTITY_SIGNING_PRIVATE_KEY").replace(/\\n/g, "\n"),
    keyId: required("IDENTITY_SIGNING_KEY_ID"),
    ttlSeconds: ttl,
  };
}

async function signingKey(privateKey: string): Promise<KeyLike | Uint8Array> {
  if (!cachedPrivateKey || cachedPrivateKey.pem !== privateKey) {
    cachedPrivateKey = { pem: privateKey, key: await importPKCS8(privateKey, "EdDSA") };
  }
  return cachedPrivateKey.key;
}

export async function createIdentityAssertion(
  shopper: VerifiedShopper,
  config = getIdentityAssertionConfig(),
  now = new Date(),
): Promise<string> {
  const key = await signingKey(config.privateKey);
  const jti = randomUUID();
  const subject = shopper.customerId
    ? `shopify-customer-${shopper.customerId}`
    : `shopify-guest-${jti}`;

  return new SignJWT({
    tenant: shopper.tenant,
    shop: shopper.shop,
    identity_type: shopper.identityType,
    role: "shopper",
  })
    .setProtectedHeader({ alg: "EdDSA", kid: config.keyId, typ: "JWT" })
    .setIssuer(config.issuer)
    .setAudience(config.audience)
    .setSubject(subject)
    .setIssuedAt(Math.floor(now.getTime() / 1000))
    .setNotBefore(Math.floor(now.getTime() / 1000))
    .setExpirationTime(Math.floor(now.getTime() / 1000) + config.ttlSeconds)
    .setJti(jti)
    .sign(key);
}

export async function getIdentityPublicJwk(config = getIdentityAssertionConfig()): Promise<JWK> {
  const jwk = await exportJWK(await signingKey(config.privateKey));
  delete jwk.d;
  return { ...jwk, kid: config.keyId, alg: "EdDSA", use: "sig" };
}

/** Only test suites that replace environment keys should call this. */
export function clearIdentitySigningKeyCacheForTests() {
  cachedPrivateKey = undefined;
}
