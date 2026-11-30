import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return { gatewayConfigured: Boolean(process.env.AGENTICAI_EMBED_GATEWAY_URL) };
};

export default function Index() {
  const { gatewayConfigured } = useLoaderData<typeof loader>();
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
