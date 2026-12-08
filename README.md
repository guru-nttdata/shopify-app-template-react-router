# Lawson AgenticAI Shopify custom app

This is a Shopify React Router custom app that verifies Shopify storefront identity and gives the AgenticAI Embed Gateway a short-lived signed assertion. Shopify remains the customer identity provider. Keycloak is used only inside AgenticAI for service authentication; the storefront never redirects a shopper to Keycloak.

## What is included

- One Shopify App Proxy: `POST /apps/lawson-ai/identity` → application route `POST /proxy/lawson-ai/identity`.
- One theme app embed (`Lawson AI Chat`) that loads the AgenticAI loader; it sends no customer data through Liquid or browser state.
- Official `authenticate.public.appProxy(request)` validation before any proxy query parameter is used.
- Shop allowlisting, installation/session presence checks, request timestamp freshness, in-process replay prevention, and per-shopper rate limiting.
- An Ed25519 (`EdDSA`) JWT identity assertion with `kid`, `jti`, issuer, audience, `nbf`, and a 60–120 second lifetime.
- `/.well-known/jwks.json` public verification-key endpoint and unit/integration-style tests.

## Request flow

```text
Shopify customer → AI Chat theme app embed → POST /apps/lawson-ai/identity
  → Shopify App Proxy → POST /proxy/lawson-ai/identity
  → Shopify official App Proxy authentication → Lawson allowlist/session check
  → signed short-lived JWT ({ subjectToken }) → AgenticAI Embed Gateway
  → Token Exchange / Keycloak service authentication → Chat Broker / AI agents
```

The App Proxy configuration in `shopify.app.toml` is:

```toml
[access_scopes]
scopes = "write_app_proxy"

[app_proxy]
url = "/proxy/lawson-ai"
prefix = "apps"
subpath = "lawson-ai"
```

Shopify lets a merchant customize `apps/lawson-ai`. That does not change the backend target, but the `identity_path` setting on the single app embed must be updated to the customized storefront path.

## Local setup (PowerShell)

Prerequisites: Node.js 22.12+, npm, Shopify CLI, a Lawson development/custom app, and a development store. The app uses SQLite only for Shopify app sessions during local development.

```powershell
Copy-Item .env.example .env
npm install
npx prisma generate
npx prisma migrate deploy
shopify app config link --client-id <YOUR_SHOPIFY_CLIENT_ID>
shopify app dev
```

Set the values in `.env` (the CLI supplies the Shopify values when it runs). Generate an Ed25519 PKCS#8 key with your approved secret-management process. For example, OpenSSL on Windows:

```powershell
openssl genpkey -algorithm ED25519 -out lawson-ed25519-private.pem
Get-Content -Raw .\lawson-ed25519-private.pem
```

Store the PEM as `IDENTITY_SIGNING_PRIVATE_KEY` in your hosted secret manager; if it is a one-line environment value, replace newlines with `\n`. Do not commit the PEM or place it in Liquid/JavaScript.

Then install the app on **only** the `LAWSON_SHOP_DOMAIN` store, allow the `write_app_proxy` scope, and activate **Lawson AI Chat → AI Chat** under Online Store → Themes → Customize → App embeds. Use `shopify app deploy` to deploy the app configuration and theme extension after verification.

## Testing

```powershell
npm run typecheck
npm test
npm run build
```

From the actual storefront domain, open the browser network panel while signed in and trigger the widget. It should make a `POST` to `/apps/lawson-ai/identity` and receive `{ "subjectToken": "..." }` with `Cache-Control: no-store`. A guest gets HTTP 401 unless `ALLOW_GUEST_CHAT=true`; when enabled, it receives a distinct, anonymous guest assertion. Do not directly call the backend target as a substitute for testing: the official App Proxy verifier rejects a request without Shopify’s signature.

The test suite mocks only the external Shopify verifier boundary. Production code always calls Shopify’s `authenticate.public.appProxy`; final validation of Shopify-generated signatures requires a live installed store and `shopify app dev` HTTPS tunnel.

## Sidekick B2B reporting POC

This app also includes a read-only Sidekick App Data extension at `extensions/lawson-b2b-reporting`. It answers questions about **company locations** with at least two fulfilled B2B orders in the last 12 months. Results are location-level aggregates, never company-level totals or customer contact data.

Before using it, ensure the linked app configuration has `read_reports`, Shopify-managed installation (`use_legacy_install_flow = false`), and Level 2 protected-customer-data approval. ShopifyQL requires all three. The current linked configuration has the reporting and B2B company scopes; Shopify continues to enforce protected-data approval when the report is refreshed.

Apply the new app-owned snapshot migration and deploy the config/extension:

```powershell
npx prisma migrate deploy
shopify app deploy
shopify app dev
```

From the embedded app home, select **Refresh B2B reporting snapshot**. This is an authenticated, explicit refresh and is deliberately not scheduled. It runs the ShopifyQL query server-side and writes an aggregate-only snapshot to the existing Prisma database. The Sidekick tool reads only that snapshot through `GET /api/sidekick/b2b-repeat-locations`; it does not execute ShopifyQL or expose an Admin API token.

An authenticated embedded-app client can also explicitly refresh with `POST /api/reports/b2b-repeat-locations/refresh`. Both routes use `authenticate.admin(request)`; the Sidekick route returns the official CORS headers via the Shopify helper for the Sidekick sandbox.

Useful merchant questions include:

- “Show the top 10 B2B company locations with repeat fulfilled orders.”
- “Which B2B company locations generated the highest sales?”
- “How many orders and how much net sales did these locations generate?”

Open the development store directly after `shopify app dev`, use the Sidekick extension preview in the CLI development panel, refresh the snapshot, and ask one of the questions above. The response is deliberately `no_report_available` until a merchant refreshes it. A production Sidekick round trip cannot be claimed verified until that store-specific preview is completed.

## Identity and JWT security

The route never reads a customer ID from a request body, header, Liquid variable, or client state. After the official verifier succeeds, it uses only Shopify’s signed query context and the installed session’s shop. The session must exist, its shop must match both `LAWSON_SHOP_DOMAIN` and the signed `shop` parameter, and `logged_in_customer_id` must be numeric. Missing customer context is a guest, never an authenticated customer.

Assertions contain only verified, minimal context:

```json
{
  "iss": "<AGENTICAI_ASSERTION_ISSUER>",
  "sub": "shopify-customer-<Shopify ID>",
  "aud": "<AGENTICAI_ASSERTION_AUDIENCE>",
  "tenant": "lawson",
  "shop": "lawson.myshopify.com",
  "identity_type": "shopify_customer",
  "role": "shopper",
  "iat": 0,
  "nbf": 0,
  "exp": 0,
  "jti": "unique-id"
}
```

They are EdDSA JWTs with a `kid`; the private key remains server-side. Publish the public key URL as `https://<app-host>/.well-known/jwks.json`. To inspect a token safely in a non-production environment, decode only its header/payload locally; do not paste production assertions into third-party JWT viewers.

For key rotation, publish the new key with a new `IDENTITY_SIGNING_KEY_ID`, configure Token Exchange to accept both old and new public keys until all old tokens have expired, then retire the old key. This application exposes one currently active key; a multi-key deployment needs a key set backed by the organization’s secret/key-management system.

The replay and rate-limit controls are intentionally in-process safeguards. In a multi-instance production deployment, replace `IdentityRequestControls` with shared Redis/DynamoDB-style TTL storage so a replay cannot move between instances. Serve the app only over HTTPS.

## Required environment variables

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL` | Shopify app credentials and public HTTPS URL |
| `SHOPIFY_APP_SCOPES` | Set by Shopify CLI from the linked app configuration; includes `read_reports` for Sidekick B2B reporting. |
| `LAWSON_SHOP_DOMAIN`, `LAWSON_TENANT` | Strict installation allowlist and assertion tenant |
| `AGENTICAI_EMBED_GATEWAY_URL`, `AGENTICAI_SITE_KEY` | Operational widget configuration (embed settings supply public values) |
| `AGENTICAI_ASSERTION_ISSUER`, `AGENTICAI_ASSERTION_AUDIENCE` | Token Exchange validation contract |
| `IDENTITY_SIGNING_PRIVATE_KEY`, `IDENTITY_SIGNING_KEY_ID` | Server-only Ed25519 key and rotation identifier |
| `IDENTITY_TOKEN_TTL_SECONDS` | Integer from 60 to 120, normally `60` |
| `APP_PROXY_FRESHNESS_SECONDS` | Proxy timestamp window, max 300 seconds |
| `IDENTITY_RATE_LIMIT_PER_MINUTE` | Per shopper/guest rate limit |
| `ALLOW_GUEST_CHAT` | Explicitly enables anonymous guest assertions |

## AgenticAI team handoff

AgenticAI must configure Token Exchange to retrieve/cache the JWKS, require `alg=EdDSA`, select by `kid`, and strictly validate issuer, audience, expiry, `nbf`, `jti`, tenant (`lawson`), and the allowed claim schema. It must accept `shopify_customer` and (only if approved) `guest` identities separately, keep service credentials in Keycloak, and reject any browser-provided identity as authoritative.

They must also provide the real embed-loader URL/site key and confirm that its identity fetch contract is exactly `POST` plus `{ "subjectToken": "SIGNED_JWT" }`. If it needs a different response body or headers, change the adapter only after written agreement—do not expose a Token Exchange or Keycloak credential to the browser.

## Limits

An App Proxy signature proves Shopify forwarded storefront context; it is not a browser-bound customer OAuth token and does not authorize sensitive account operations. This implementation is intentionally limited to product discovery/chat. Order history, B2B/company access, customer-specific prices, returns, or any account write requires a separate Shopify-supported buyer authentication and ownership authorization design.
