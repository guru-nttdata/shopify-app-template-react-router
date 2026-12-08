import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { B2BReportingError } from "../services/b2b-reporting.server";
import { refreshRepeatB2BLocationSnapshot } from "../services/b2b-report-snapshot.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return { gatewayConfigured: Boolean(process.env.AGENTICAI_EMBED_GATEWAY_URL) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  try {
    const report = await refreshRepeatB2BLocationSnapshot(session.shop, admin, session.scope);
    return { ok: true, locationCount: report.total_locations ?? 0, refreshedAt: report.last_refreshed_at };
  } catch (error) {
    if (error instanceof B2BReportingError) return { ok: false, message: error.message, code: error.code, retryAt: error.retryAt };
    throw error;
  }
};

export default function Index() {
  const { gatewayConfigured } = useLoaderData<typeof loader>();
  const refreshResult = useActionData<typeof action>();
  return (
    <s-page heading="Lawson AgenticAI">
      <s-section heading="Storefront identity bridge">
        <s-paragraph>
          This custom app verifies signed Shopify App Proxy requests and issues a
          short-lived identity assertion for the Lawson AgenticAI gateway.
        </s-paragraph>
        <s-paragraph>
          The default storefront endpoint is <code>/apps/lawson-ai/identity</code>.
          Enable the single “AI Chat” app embed in the active theme to load the
          AgenticAI widget.
        </s-paragraph>
      </s-section>
      <s-section heading="B2B company-location reporting">
        <s-paragraph>
          Refresh the aggregate-only ShopifyQL snapshot before asking Sidekick about repeat fulfilled B2B locations. The snapshot covers the last 12 months and is read-only.
        </s-paragraph>
        <Form method="post">
          <button type="submit">Refresh B2B reporting snapshot</button>
        </Form>
        {refreshResult?.ok && <s-paragraph>Snapshot refreshed at {refreshResult.refreshedAt}; {refreshResult.locationCount} company locations are available to Sidekick.</s-paragraph>}
        {refreshResult && !refreshResult.ok && <s-paragraph>Refresh unavailable: {refreshResult.message}</s-paragraph>}
      </s-section>
      <s-section heading="Deployment checks">
        <s-unordered-list>
          <s-list-item>Install the app only on the configured Lawson shop.</s-list-item>
          <s-list-item>Configure an Ed25519 key and give AgenticAI the JWKS URL.</s-list-item>
          <s-list-item>
            AgenticAI Embed Gateway: {gatewayConfigured ? "configured" : "not configured"}
          </s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
