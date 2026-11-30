import { afterEach, describe, expect, it, vi } from "vitest";
import { exportPKCS8, generateKeyPair, importJWK, jwtVerify } from "jose";

import {
  clearIdentitySigningKeyCacheForTests,
  createIdentityAssertion,
  getIdentityAssertionConfig,
  getIdentityPublicJwk,
  SigningConfigurationError,
} from "../app/services/identity-assertion.server";

const originalEnv = { ...process.env };

async function configureSigningEnvironment() {
  const { privateKey } = await generateKeyPair("EdDSA");
  process.env.AGENTICAI_ASSERTION_ISSUER = "lawson-shopify-identity";
  process.env.AGENTICAI_ASSERTION_AUDIENCE = "agenticai-token-exchange";
  process.env.IDENTITY_SIGNING_PRIVATE_KEY = await exportPKCS8(privateKey);
  process.env.IDENTITY_SIGNING_KEY_ID = "test-ed25519-key";
  process.env.IDENTITY_TOKEN_TTL_SECONDS = "60";
  clearIdentitySigningKeyCacheForTests();
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  clearIdentitySigningKeyCacheForTests();
});

describe("identity assertions", () => {
  it("signs a minimal verified Shopify customer assertion with EdDSA", async () => {
    await configureSigningEnvironment();
    const token = await createIdentityAssertion({
      tenant: "lawson",
      shop: "lawson.myshopify.com",
      customerId: "123456789",
      identityType: "shopify_customer",
      authenticated: true,
    });
    const jwk = await getIdentityPublicJwk();
    const publicKey = await importJWK(jwk, "EdDSA");
    const { payload, protectedHeader } = await jwtVerify(token, publicKey, {
      issuer: "lawson-shopify-identity",
      audience: "agenticai-token-exchange",
    });

    expect(protectedHeader).toMatchObject({ alg: "EdDSA", kid: "test-ed25519-key" });
    expect(payload).toMatchObject({
      sub: "shopify-customer-123456789",
      tenant: "lawson",
      shop: "lawson.myshopify.com",
      identity_type: "shopify_customer",
      role: "shopper",
    });
    expect(payload.exp! - payload.iat!).toBe(60);
    expect(typeof payload.jti).toBe("string");
    expect(jwk.d).toBeUndefined();
  });

  it("requires valid configuration and a 60–120 second lifetime", async () => {
    delete process.env.IDENTITY_SIGNING_PRIVATE_KEY;
    expect(() => getIdentityAssertionConfig()).toThrow(SigningConfigurationError);

    await configureSigningEnvironment();
    process.env.IDENTITY_TOKEN_TTL_SECONDS = "30";
    expect(() => getIdentityAssertionConfig()).toThrow(SigningConfigurationError);
  });

  it("rejects incorrect audience during verification", async () => {
    await configureSigningEnvironment();
    const token = await createIdentityAssertion({
      tenant: "lawson", shop: "lawson.myshopify.com", customerId: "1", identityType: "shopify_customer", authenticated: true,
    });
    await expect(jwtVerify(token, await importJWK(await getIdentityPublicJwk(), "EdDSA"), { audience: "another-audience" }))
      .rejects.toThrow();
  });
});
