import db from "../db.server";
import { type RepeatB2BLocation, type ShopifyQLAdminClient, getRepeatB2BLocations } from "./b2b-reporting.server";

export const MAX_SIDEKICK_RESULTS = 20;
export const MAX_SIDEKICK_RESPONSE_BYTES = 15_000;

export interface RepeatB2BLocationReport {
  status: "ok" | "no_report_available";
  report_name: "Repeat Fulfilled B2B Locations";
  period: "Last 12 months";
  source: "ShopifyQL";
  last_refreshed_at?: string;
  is_partial: boolean;
  warnings?: string[];
  locations: RepeatB2BLocation[];
  total_locations?: number;
}

export function normalizePagination(limitValue: string | number | null | undefined, offsetValue: string | number | null | undefined) {
  const requestedLimit = Number(limitValue ?? 10);
  const requestedOffset = Number(offsetValue ?? 0);
  return {
    limit: Number.isFinite(requestedLimit) ? Math.max(1, Math.min(MAX_SIDEKICK_RESULTS, Math.floor(requestedLimit))) : 10,
    offset: Number.isFinite(requestedOffset) ? Math.max(0, Math.min(10_000, Math.floor(requestedOffset))) : 0,
  };
}

function parseLocations(value: string): RepeatB2BLocation[] {
  const locations = JSON.parse(value) as unknown;
  if (!Array.isArray(locations)) throw new Error("Stored B2B report snapshot has an invalid locations payload.");
  return locations as RepeatB2BLocation[];
}

function parseWarnings(value: string): string[] {
  const warnings = JSON.parse(value) as unknown;
  return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === "string") : [];
}

export function formatSnapshotReport(snapshot: { refreshedAt: Date; locationsJson: string; warningsJson: string; isPartial: boolean } | null, pagination: { limit: number; offset: number }): RepeatB2BLocationReport {
  if (!snapshot) return { status: "no_report_available", report_name: "Repeat Fulfilled B2B Locations", period: "Last 12 months", source: "ShopifyQL", is_partial: false, locations: [] };
  const locations = parseLocations(snapshot.locationsJson);
  const report: RepeatB2BLocationReport = {
    status: "ok", report_name: "Repeat Fulfilled B2B Locations", period: "Last 12 months", source: "ShopifyQL",
    last_refreshed_at: snapshot.refreshedAt.toISOString(), is_partial: snapshot.isPartial,
    locations: locations.slice(pagination.offset, pagination.offset + pagination.limit), total_locations: locations.length,
  };
  const warnings = parseWarnings(snapshot.warningsJson);
  if (warnings.length) report.warnings = warnings.slice(0, 5);
  if (new TextEncoder().encode(JSON.stringify(report)).byteLength > MAX_SIDEKICK_RESPONSE_BYTES) throw new Error("Prepared Sidekick report exceeds the response size limit.");
  return report;
}

export async function getPreparedRepeatB2BLocationReport(shop: string, pagination: { limit: number; offset: number }) {
  const snapshot = await db.b2BReportingSnapshot.findUnique({ where: { shop } });
  return formatSnapshotReport(snapshot, pagination);
}

export async function refreshRepeatB2BLocationSnapshot(shop: string, admin: ShopifyQLAdminClient, grantedScopes: string | null | undefined) {
  const report = await getRepeatB2BLocations(admin, grantedScopes);
  const refreshedAt = new Date();
  await db.b2BReportingSnapshot.upsert({
    where: { shop },
    create: { shop, refreshedAt, locationsJson: JSON.stringify(report.locations), warningsJson: JSON.stringify(report.warnings), isPartial: report.isPartial },
    update: { refreshedAt, locationsJson: JSON.stringify(report.locations), warningsJson: JSON.stringify(report.warnings), isPartial: report.isPartial },
  });
  return getPreparedRepeatB2BLocationReport(shop, { limit: MAX_SIDEKICK_RESULTS, offset: 0 });
}
