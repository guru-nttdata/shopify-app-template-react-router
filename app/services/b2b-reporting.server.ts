export const REPEAT_B2B_LOCATIONS_QUERY = `FROM sales
SHOW orders, total_sales, net_sales,
     quantity_ordered, net_items_sold
WHERE is_b2b_order = true
  AND order_fulfillment_status = 'fulfilled'
GROUP BY company_location_name, company_location_id
HAVING orders >= 2
  AND total_sales > 0
  AND net_items_sold > 0
SINCE -12m
UNTIL today
ORDER BY total_sales DESC`;

const SHOPIFYQL_GRAPHQL_QUERY = `#graphql
  query GetRepeatB2BLocations($query: String!) {
    shopifyqlQuery(query: $query) {
      tableData {
        columns { name displayName dataType }
        rows
      }
      parseErrors
      parseWarnings
    }
  }
`;

export interface RepeatB2BLocation {
  company_location_id: string;
  company_location_name: string;
  orders: number;
  total_sales: number;
  net_sales: number;
  quantity_ordered: number;
  net_items_sold: number;
}

interface GraphQLResponse { json(): Promise<unknown>; }
export interface ShopifyQLAdminClient {
  graphql(query: string, options: { variables: { query: string } }): Promise<GraphQLResponse>;
}

interface ShopifyQLTableData {
  columns?: Array<{ name?: string }>;
  rows?: Array<Record<string, unknown> | unknown[]>;
}

interface ShopifyQLPayload {
  data?: { shopifyqlQuery?: { tableData?: ShopifyQLTableData | null; parseErrors?: unknown[] | null; parseWarnings?: unknown[] | null } | null } | null;
  errors?: Array<{ message?: string; extensions?: { code?: string; cost?: { windowResetAt?: string } } }>;
  extensions?: { shopifyqlCost?: { requestedQueryCost?: number; maximumAvailable?: number; currentlyAvailable?: number; windowResetAt?: string } };
}

export class B2BReportingError extends Error {
  constructor(
    message: string,
    public readonly code: "missing_read_reports" | "protected_customer_data_required" | "shopifyql_parse_error" | "shopifyql_throttled" | "shopifyql_error",
    public readonly retryAt?: string,
  ) {
    super(message);
    this.name = "B2BReportingError";
  }
}

export function hasRequiredReportingScope(scope: string | null | undefined) {
  return (scope ?? "").split(",").map((value) => value.trim()).includes("read_reports");
}

function errorText(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "message" in value && typeof value.message === "string") return value.message;
  return JSON.stringify(value);
}

function numberValue(value: unknown, field: string) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new B2BReportingError(`ShopifyQL returned an invalid ${field} value.`, "shopifyql_error");
}

function stringValue(value: unknown, field: string) {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  throw new B2BReportingError(`ShopifyQL returned an invalid ${field} value.`, "shopifyql_error");
}

function rowAsRecord(row: Record<string, unknown> | unknown[], columns: Array<{ name?: string }> = []) {
  if (!Array.isArray(row)) return row;
  return Object.fromEntries(columns.map((column, index) => [column.name ?? String(index), row[index]]));
}

export function normalizeRepeatB2BLocations(tableData: ShopifyQLTableData): RepeatB2BLocation[] {
  return (tableData.rows ?? []).map((rawRow) => {
    const row = rowAsRecord(rawRow, tableData.columns);
    return {
      company_location_id: stringValue(row.company_location_id, "company_location_id"),
      company_location_name: stringValue(row.company_location_name, "company_location_name"),
      orders: numberValue(row.orders, "orders"),
      total_sales: numberValue(row.total_sales, "total_sales"),
      net_sales: numberValue(row.net_sales, "net_sales"),
      quantity_ordered: numberValue(row.quantity_ordered, "quantity_ordered"),
      net_items_sold: numberValue(row.net_items_sold, "net_items_sold"),
    };
  });
}

function errorForGraphQL(payload: ShopifyQLPayload) {
  const firstError = payload.errors?.[0];
  if (!firstError) return undefined;
  const message = firstError.message ?? "ShopifyQL could not run the report.";
  const code = firstError.extensions?.code;
  if (code === "THROTTLED") return new B2BReportingError(message, "shopifyql_throttled", firstError.extensions?.cost?.windowResetAt);
  if (/read_reports/i.test(message)) return new B2BReportingError(message, "missing_read_reports");
  if (/protected customer data|level 2/i.test(message)) return new B2BReportingError(message, "protected_customer_data_required");
  return new B2BReportingError(message, "shopifyql_error");
}

export interface RepeatB2BLocationsResult {
  locations: RepeatB2BLocation[];
  warnings: string[];
  isPartial: boolean;
  cost?: {
    requestedQueryCost?: number;
    maximumAvailable?: number;
    currentlyAvailable?: number;
    windowResetAt?: string;
  };
}

export async function getRepeatB2BLocations(admin: ShopifyQLAdminClient, grantedScopes: string | null | undefined): Promise<RepeatB2BLocationsResult> {
  if (!hasRequiredReportingScope(grantedScopes)) {
    throw new B2BReportingError("The app must be reinstalled with the read_reports scope before this report can be refreshed.", "missing_read_reports");
  }
  const response = await admin.graphql(SHOPIFYQL_GRAPHQL_QUERY, { variables: { query: REPEAT_B2B_LOCATIONS_QUERY } });
  const payload = await response.json() as ShopifyQLPayload;
  const graphQLError = errorForGraphQL(payload);
  if (graphQLError) throw graphQLError;
  const result = payload.data?.shopifyqlQuery;
  const parseErrors = result?.parseErrors?.map(errorText).filter(Boolean) ?? [];
  if (parseErrors.length > 0) throw new B2BReportingError(`ShopifyQL rejected the report query: ${parseErrors.join("; ")}`, "shopifyql_parse_error");
  if (!result?.tableData) throw new B2BReportingError("ShopifyQL returned no table data.", "shopifyql_error");
  const warnings = result.parseWarnings?.map(errorText).filter(Boolean) ?? [];
  return {
    locations: normalizeRepeatB2BLocations(result.tableData),
    warnings,
    isPartial: warnings.some((warning) => /partial|incomplete|row limit/i.test(warning)),
    cost: payload.extensions?.shopifyqlCost,
  };
}
