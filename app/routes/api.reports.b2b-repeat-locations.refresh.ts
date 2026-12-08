import type { ActionFunctionArgs } from "react-router";

import { B2BReportingError } from "../services/b2b-reporting.server";
import { refreshRepeatB2BLocationSnapshot } from "../services/b2b-report-snapshot.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, cors } = await authenticate.admin(request);
  try {
    const report = await refreshRepeatB2BLocationSnapshot(session.shop, admin, session.scope);
    return cors(Response.json(report, { headers: { "Cache-Control": "no-store" } }));
  } catch (error) {
    if (error instanceof B2BReportingError) {
      const status = error.code === "shopifyql_throttled" ? 429 : error.code === "shopifyql_parse_error" ? 422 : 403;
      return cors(Response.json({ status: "report_unavailable", code: error.code, message: error.message, retry_at: error.retryAt }, { status }));
    }
    throw error;
  }
};
