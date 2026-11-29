import { z } from "zod";
import type { AlertCategory, AlertSeverity, AlertState } from "./contracts.js";

export const alertId = z.uuid().transform((value) => value.toLowerCase());
const categories = [
  "CPU_HIGH", "MEMORY_HIGH", "DEPLOYMENT_UNHEALTHY", "CONTAINER_STOPPED", "WORKER_UNAVAILABLE",
  "POSTGRESQL_UNAVAILABLE", "REDIS_UNAVAILABLE", "MONITORING_DATA_STALE", "RECOVERY_FAILED",
] as const satisfies readonly AlertCategory[];
const severities = ["CRITICAL", "WARNING", "INFO"] as const satisfies readonly AlertSeverity[];
const states = ["ACTIVE", "ACKNOWLEDGED", "RESOLVED"] as const satisfies readonly AlertState[];
const date = z.iso.datetime({ precision: 3 }).refine((value) => {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
});
const page = {
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).default(25),
  cursor: z.string().min(1).max(160).regex(/^[A-Za-z0-9_-]+$/).optional(),
};
const incidentFilters = {
  severity: z.enum(severities).optional(), state: z.enum(states).optional(),
  category: z.enum(categories).optional(), projectId: alertId.optional(), deploymentId: alertId.optional(),
  from: date.optional(), to: date.optional(),
};
const orderedRange = ({ from, to }: { from?: string | undefined; to?: string | undefined }) => !from || !to || from < to;
export const incidentQuery = z.strictObject({ ...page, ...incidentFilters }).refine(orderedRange);
export const overviewQuery = z.strictObject(incidentFilters).refine(orderedRange);
export const emptyAlertInput = z.strictObject({});
export const eventQuery = z.strictObject(page);
export const ruleQuery = z.strictObject({ ...page, projectId: alertId.optional() });

const cursorSchema = z.strictObject({ at: date, id: alertId });
export type Cursor = z.infer<typeof cursorSchema>;
export type IncidentQuery = z.infer<typeof incidentQuery>;
export type IncidentFilter = z.infer<typeof overviewQuery>;
export type ResourceFilter = Pick<IncidentFilter, "projectId" | "deploymentId">;

export function encodeAlertCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ at: at.toISOString(), id })).toString("base64url");
}

export function decodeAlertCursor(value: string): Cursor | null {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    if (!parsed.success || encodeAlertCursor(new Date(parsed.data.at), parsed.data.id) !== value) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
