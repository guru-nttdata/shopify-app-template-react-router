import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import { runIdentityProxyAction } from "../services/agenticai-identity.server";
import { authenticate } from "../shopify.server";

/** Shopify App Proxy backend target: POST /proxy/lawson-ai/identity. */
export async function action({ request }: ActionFunctionArgs) {
  return runIdentityProxyAction({
    request,
    authenticateAppProxy: (proxyRequest) => authenticate.public.appProxy(proxyRequest),
  });
}

export function loader(_: LoaderFunctionArgs) {
  return new Response(null, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } });
}
