/**
 * CloudPilot — Monitoring query validation (Phase 5.9.5.A)
 *
 * Validates an allowlisted query request before any upstream call. User input
 * can never inject PromQL: only enumerated/pattern-validated label values are
 * interpolated into fixed catalog templates.
 */

import type { MonitoringConfig } from "./config.js";
import { buildQuery, getCatalogEntry, type CatalogEntry, type CatalogFilters } from "./catalog.js";
import { isRangeRequest, type QueryRequest } from "./contracts.js";

const MAX_SKEW_MS = 5 * 60 * 1000;
const ROUTE_PATTERN = /^[A-Za-z0-9/_.:\-]{1,160}$/;
const LABEL_PATTERN = /^[A-Za-z0-9_:.\-]{1,48}$/;
const DEFAULT_RATE_WINDOW_SECONDS = 300;

export type ValidationCode =
  | "unsupported_query"
  | "invalid_request"
  | "range_too_large"
  | "too_many_points"
  | "invalid_step"
  | "invalid_time"
  | "invalid_filter";

export class MonitoringValidationError extends Error {
  constructor(public readonly code: ValidationCode, message: string) {
    super(message);
    this.name = "MonitoringValidationError";
  }
}

export type NormalizedQuery = Readonly<{
  entry: CatalogEntry;
  expr: string;
  startMs?: number;
  endMs?: number;
  stepSeconds?: number;
  timeMs?: number;
}>;

function validateFilters(filters: CatalogFilters): void {
  if (filters.route !== undefined && !ROUTE_PATTERN.test(filters.route)) {
    throw new MonitoringValidationError("invalid_filter", "Invalid route filter");
  }
  for (const [key, value] of Object.entries(filters)) {
    if (key === "route" || key === "slot" || value === undefined) continue;
    if (typeof value !== "string" || !LABEL_PATTERN.test(value)) {
      throw new MonitoringValidationError("invalid_filter", `Invalid ${key} filter`);
    }
  }
  if (filters.slot !== undefined && (!Number.isInteger(filters.slot) || filters.slot < 1 || filters.slot > 8)) {
    throw new MonitoringValidationError("invalid_filter", "Invalid slot filter");
  }
}

export function validateQuery(request: QueryRequest, config: MonitoringConfig, nowMs = Date.now()): NormalizedQuery {
  const entry = getCatalogEntry(request.id);
  if (!entry) throw new MonitoringValidationError("unsupported_query", "Unsupported monitoring query");

  const filters: CatalogFilters = {};
  if (request.filters) {
    validateFilters(request.filters);
    Object.assign(filters, request.filters);
  }

  const rateWindow = Math.min(DEFAULT_RATE_WINDOW_SECONDS, config.maxRangeSeconds);
  const expr = buildQuery(entry.id, filters, Math.max(config.minStepSeconds, rateWindow));

  if (isRangeRequest(request)) {
    const { startMs, endMs, stepSeconds } = request;
    if (![startMs, endMs, stepSeconds].every((value) => typeof value === "number" && Number.isFinite(value))) {
      throw new MonitoringValidationError("invalid_time", "Invalid range parameters");
    }
    if (startMs > endMs) throw new MonitoringValidationError("invalid_time", "start must not exceed end");
    if (endMs > nowMs + MAX_SKEW_MS) throw new MonitoringValidationError("invalid_time", "end is in the future");
    if (stepSeconds < config.minStepSeconds) throw new MonitoringValidationError("invalid_step", "step below minimum");
    const rangeSeconds = (endMs - startMs) / 1000;
    if (rangeSeconds > config.maxRangeSeconds) throw new MonitoringValidationError("range_too_large", "range exceeds maximum");
    const points = Math.floor(rangeSeconds / stepSeconds) + 1;
    if (points > config.maxPoints) throw new MonitoringValidationError("too_many_points", "too many points");
    if (!entry.kinds.includes("range")) throw new MonitoringValidationError("invalid_request", "range query not supported for this metric");
    return { entry, expr, startMs, endMs, stepSeconds };
  }

  const timeMs = request.timeMs ?? nowMs;
  if (!Number.isFinite(timeMs)) throw new MonitoringValidationError("invalid_time", "Invalid instant time");
  if (timeMs > nowMs + MAX_SKEW_MS) throw new MonitoringValidationError("invalid_time", "time is in the future");
  if (!entry.kinds.includes("instant")) throw new MonitoringValidationError("invalid_request", "instant query not supported for this metric");
  return { entry, expr, timeMs };
}