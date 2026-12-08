import type { LoaderFunctionArgs } from "react-router";

import { getPreparedRepeatB2BLocationReport, normalizePagination } from "../services/b2b-report-snapshot.server";
import { authenticate } from "../shopify.server";

// Sidekick sandbox requests are authenticated by Shopify. authenticate.admin()
// validates/exchanges that token and cors() emits the required sandbox headers.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, cors } = await authenticate.admin(request);
  const url = new URL(request.url);
  const pagination = normalizePagination(url.searchParams.get("limit"), url.searchParams.get("offset"));
  const report = await getPreparedRepeatB2BLocationReport(session.shop, pagination);
  return cors(Response.json(report, { headers: { "Cache-Control": "no-store" } }));
};
