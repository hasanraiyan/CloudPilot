/**
 * CloudPilot — Monitoring query configuration (Phase 5.9.5.A)
 *
 * Validated, immutable backend configuration for the internal Prometheus
 * query client. Disabled by default. The upstream endpoint is always the
 * trusted server-configured Prometheus; it is never taken from a request.
 */

import { z } from "zod";

const DEFAULT_BASE_URL = "http://127.0.0.1:9090";

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === "string" && value.trim().length === 0) return undefined;
  return value;
}

/** Explicit boolean parsing; never Boolean("false"). */
function booleanEnv(defaultValue: boolean) {
  return z.preprocess(
    (value) => {
      const normalized = emptyToUndefined(value);
      return typeof normalized === "string" ? normalized.trim().toLowerCase() : normalized;
    },
    z.enum(["true", "false", "1", "0"]).default(defaultValue ? "true" : "false")
      .transform((value) => value === "true" || value === "1"),
  );
}

function intEnv(minimum: number, maximum: number, defaultValue: number) {
  return z.preprocess(
    (value) => {
      const normalized = emptyToUndefined(value);
      if (typeof normalized === "string" && /^[0-9]+$/.test(normalized.trim())) return Number(normalized);
      return normalized;
    },
    z.number().int().min(minimum).max(maximum).default(defaultValue),
  );
}

const baseUrlSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).max(2048).default(DEFAULT_BASE_URL),
).transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "PROMETHEUS_BASE_URL must be a valid URL" });
    return z.NEVER;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "PROMETHEUS_BASE_URL must use http or https" });
    return z.NEVER;
  }
  if (url.username || url.password) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "PROMETHEUS_BASE_URL must not contain credentials" });
    return z.NEVER;
  }
  if (url.search || url.hash) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "PROMETHEUS_BASE_URL must not contain a query or fragment" });
    return z.NEVER;
  }
  const normalized = url.toString().replace(/\/$/, "");
  return normalized;
});

const schema = z.object({
  MONITORING_API_ENABLED: booleanEnv(false),
  MONITORING_HISTORY_ENABLED: booleanEnv(false),
  PLATFORM_MONITORING_ENABLED: booleanEnv(false),
  PROMETHEUS_BASE_URL: baseUrlSchema,
  PROMETHEUS_QUERY_TIMEOUT_MS: intEnv(100, 30_000, 5_000),
  PROMETHEUS_MAX_CONCURRENT_QUERIES: intEnv(1, 64, 4),
  PROMETHEUS_MAX_RANGE_SECONDS: intEnv(60, 604_800, 604_800),
  PROMETHEUS_MIN_STEP_SECONDS: intEnv(1, 3_600, 15),
  PROMETHEUS_MAX_POINTS: intEnv(10, 11_000, 1_000),
  PROMETHEUS_MAX_SERIES: intEnv(1, 10_000, 100),
  PROMETHEUS_MAX_RESPONSE_BYTES: intEnv(1_024, 16_777_216, 2_097_152),
});

export type MonitoringConfig = Readonly<{
  enabled: boolean;
  baseUrl: string;
  queryTimeoutMs: number;
  maxConcurrentQueries: number;
  maxRangeSeconds: number;
  minStepSeconds: number;
  maxPoints: number;
  maxSeries: number;
  maxResponseBytes: number;
}>;

export function loadMonitoringConfig(source: Record<string, string | undefined> = process.env): MonitoringConfig & { readonly historicalEnabled: boolean; readonly platformEnabled: boolean } {
  const parsed = schema.parse(source);
  return Object.freeze({
    enabled: parsed.MONITORING_API_ENABLED,
    historicalEnabled: parsed.MONITORING_HISTORY_ENABLED,
    platformEnabled: parsed.PLATFORM_MONITORING_ENABLED,
    baseUrl: parsed.PROMETHEUS_BASE_URL,
    queryTimeoutMs: parsed.PROMETHEUS_QUERY_TIMEOUT_MS,
    maxConcurrentQueries: parsed.PROMETHEUS_MAX_CONCURRENT_QUERIES,
    maxRangeSeconds: parsed.PROMETHEUS_MAX_RANGE_SECONDS,
    minStepSeconds: parsed.PROMETHEUS_MIN_STEP_SECONDS,
    maxPoints: parsed.PROMETHEUS_MAX_POINTS,
    maxSeries: parsed.PROMETHEUS_MAX_SERIES,
    maxResponseBytes: parsed.PROMETHEUS_MAX_RESPONSE_BYTES,
  });
}