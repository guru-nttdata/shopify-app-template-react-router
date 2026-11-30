export type VerifiedShopper = {
  tenant: string;
  shop: string;
  customerId: string | null;
  identityType: "shopify_customer" | "guest";
  authenticated: boolean;
};

export class IdentityRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: "unauthorized" | "bad_request" | "forbidden" = "unauthorized",
  ) {
    super(message);
  }
}

export function normalizeShopDomain(value: string): string {
  const shop = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
    throw new IdentityRequestError("Invalid shop domain", 400, "bad_request");
  }
  return shop;
}

function normalizeCustomerId(value: string): string {
  const customerId = value.trim();
  if (!/^\d+$/.test(customerId)) {
    throw new IdentityRequestError("Invalid customer identifier", 400, "bad_request");
  }
  return customerId;
}

/**
 * Builds an identity only from the post-verification App Proxy context. The
 * endpoint deliberately never reads a customer identifier from request bodies,
 * headers, Liquid, or browser state.
 */
export function getVerifiedShopper(input: {
  verifiedShop: string;
  proxyShopParameter: string | null;
  loggedInCustomerId: string | null;
  allowedShop: string;
  tenant: string;
  allowGuest: boolean;
}): VerifiedShopper {
  const verifiedShop = normalizeShopDomain(input.verifiedShop);
  const allowedShop = normalizeShopDomain(input.allowedShop);

  if (verifiedShop !== allowedShop) {
    throw new IdentityRequestError("Shop is not authorized", 403, "forbidden");
  }

  // The query parameter is only checked after the official Shopify verifier has
  // authenticated it. It must agree with the installed session's shop.
  if (input.proxyShopParameter && normalizeShopDomain(input.proxyShopParameter) !== verifiedShop) {
    throw new IdentityRequestError("Verified shop mismatch", 403, "forbidden");
  }

  if (!input.loggedInCustomerId) {
    if (!input.allowGuest) {
      throw new IdentityRequestError("Customer sign-in required", 401, "unauthorized");
    }
    return {
      tenant: input.tenant,
      shop: verifiedShop,
      customerId: null,
      identityType: "guest",
      authenticated: false,
    };
  }

  return {
    tenant: input.tenant,
    shop: verifiedShop,
    customerId: normalizeCustomerId(input.loggedInCustomerId),
    identityType: "shopify_customer",
    authenticated: true,
  };
}
