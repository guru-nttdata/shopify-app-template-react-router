import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";

import { REPEAT_B2B_LOCATIONS_QUERY, getRepeatB2BLocations } from "../app/services/b2b-reporting.server";
import {
  MAX_SIDEKICK_RESPONSE_BYTES,
  formatSnapshotReport,
  normalizePagination,
} from "../app/services/b2b-report-snapshot.server";

const successfulPayload = {
  data: {
    shopifyqlQuery: {
      tableData: {
        columns: [
          { name: "company_location_name" }, { name: "company_location_id" }, { name: "orders" },
          { name: "total_sales" }, { name: "net_sales" }, { name: "quantity_ordered" }, { name: "net_items_sold" },
        ],
        rows: [{
          company_location_name: "Pizza Zone - Main", company_location_id: "2987491623", orders: "3",
          total_sales: "4500.00", net_sales: "4200.00", quantity_ordered: "120", net_items_sold: "115",
        }],
      },
      parseErrors: [],
      parseWarnings: [],
    },
  },
  extensions: { shopifyqlCost: { requestedQueryCost: 1, maximumAvailable: 1000, currentlyAvailable: 999, windowResetAt: "2026-12-08T00:00:00Z" } },
};

function adminWith(payload: unknown) {
  return { graphql: vi.fn(async () => ({ json: async () => payload })) };
}

describe("B2B ShopifyQL reporting", () => {
  it("runs the required query and maps ShopifyQL strings to typed location values", async () => {
    const admin = adminWith(successfulPayload);
    const report = await getRepeatB2BLocations(admin, "write_app_proxy,read_reports");

    expect(admin.graphql).toHaveBeenCalledWith(expect.any(String), { variables: { query: REPEAT_B2B_LOCATIONS_QUERY } });
    expect(REPEAT_B2B_LOCATIONS_QUERY).toContain("GROUP BY company_location_name, company_location_id");
    expect(report.locations).toEqual([{
      company_location_name: "Pizza Zone - Main", company_location_id: "2987491623", orders: 3,
      total_sales: 4500, net_sales: 4200, quantity_ordered: 120, net_items_sold: 115,
    }]);
  });

  it("supports empty ShopifyQL results", async () => {
    const payload = structuredClone(successfulPayload);
    payload.data.shopifyqlQuery.tableData.rows = [];
    await expect(getRepeatB2BLocations(adminWith(payload), "read_reports")).resolves.toMatchObject({ locations: [] });
  });

  it("rejects parse errors before trying to read table data", async () => {
    const payload = { data: { shopifyqlQuery: { tableData: null, parseErrors: [{ message: "Unknown metric" }], parseWarnings: [] } } };
    await expect(getRepeatB2BLocations(adminWith(payload), "read_reports")).rejects.toMatchObject({ code: "shopifyql_parse_error" });
  });

  it("fails locally when read_reports was not granted", async () => {
    await expect(getRepeatB2BLocations(adminWith(successfulPayload), "write_app_proxy")).rejects.toMatchObject({ code: "missing_read_reports" });
  });

  it("returns ShopifyQL throttle reset information", async () => {
    const payload = { errors: [{ message: "Throttled", extensions: { code: "THROTTLED", cost: { windowResetAt: "2026-12-08T01:00:00Z" } } }] };
    await expect(getRepeatB2BLocations(adminWith(payload), "read_reports")).rejects.toMatchObject({
      code: "shopifyql_throttled", retryAt: "2026-12-08T01:00:00Z",
    });
  });

  it("identifies protected-customer-data authorization failures", async () => {
    const payload = { errors: [{ message: "Level 2 protected customer data access is required" }] };
    await expect(getRepeatB2BLocations(adminWith(payload), "read_reports")).rejects.toMatchObject({ code: "protected_customer_data_required" });
  });
});

describe("prepared Sidekick snapshot", () => {
  const locations = Array.from({ length: 25 }, (_, index) => ({
    company_location_id: String(index + 1), company_location_name: `Test location ${index + 1}`,
    orders: index + 2, total_sales: 1000 + index, net_sales: 900 + index,
    quantity_ordered: 10 + index, net_items_sold: 9 + index,
  }));
  const snapshot = {
    refreshedAt: new Date("2026-12-08T01:00:00Z"), locationsJson: JSON.stringify(locations), warningsJson: "[]", isPartial: false,
  };

  it("returns no_report_available when the merchant has not explicitly refreshed", () => {
    expect(formatSnapshotReport(null, normalizePagination(undefined, undefined))).toMatchObject({ status: "no_report_available", locations: [] });
  });

  it("retrieves a cached snapshot with bounded pagination", () => {
    const report = formatSnapshotReport(snapshot, normalizePagination(999, 3));
    expect(report).toMatchObject({ status: "ok", total_locations: 25, last_refreshed_at: "2026-12-08T01:00:00.000Z" });
    expect(report.locations).toHaveLength(20);
    expect(report.locations[0]?.company_location_id).toBe("4");
  });

  it("keeps a prepared response within Sidekick timing and size limits", () => {
    const startedAt = performance.now();
    const report = formatSnapshotReport(snapshot, normalizePagination(20, 0));
    expect(performance.now() - startedAt).toBeLessThan(100);
    expect(new TextEncoder().encode(JSON.stringify(report)).byteLength).toBeLessThan(MAX_SIDEKICK_RESPONSE_BYTES);
  });
});

describe("Sidekick extension registration and schema", () => {
  it("registers the read-only reporting tool with its declared schema", async () => {
    const registered = vi.fn();
    (globalThis as unknown as { shopify: unknown }).shopify = { tools: { register: registered } };
    const extension = await import("../extensions/lawson-b2b-reporting/src/index.js");
    extension.default();
    expect(registered).toHaveBeenCalledWith("get_repeat_b2b_locations", expect.any(Function));

    const schema = JSON.parse(await readFile(new URL("../extensions/lawson-b2b-reporting/tools.json", import.meta.url), "utf8")) as Array<{ name: string; inputSchema: { properties: { limit: { maximum: number } } } }>;
    expect(schema).toHaveLength(1);
    expect(schema[0]).toMatchObject({ name: "get_repeat_b2b_locations", inputSchema: { properties: { limit: { maximum: 20 } } } });
  });
});

describe("Sidekick endpoint authentication", () => {
  it("does not return a snapshot when Shopify authentication fails", async () => {
    vi.resetModules();
    const rejected = new Response(null, { status: 401 });
    vi.doMock("../app/shopify.server", () => ({ authenticate: { admin: vi.fn(async () => { throw rejected; }) } }));
    vi.doMock("../app/services/b2b-report-snapshot.server", () => ({
      normalizePagination: vi.fn(),
      getPreparedRepeatB2BLocationReport: vi.fn(),
    }));
    try {
      const { loader } = await import("../app/routes/api.sidekick.b2b-repeat-locations");
      await expect(loader({ request: new Request("https://app.example/api/sidekick/b2b-repeat-locations"), params: {}, context: {} } as never)).rejects.toBe(rejected);
    } finally {
      vi.doUnmock("../app/shopify.server");
      vi.doUnmock("../app/services/b2b-report-snapshot.server");
      vi.resetModules();
    }
  });
});
