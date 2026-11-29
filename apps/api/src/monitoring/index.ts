export { loadMonitoringConfig, type MonitoringConfig } from "./config.js";
export { PrometheusClient } from "./prometheus-client.js";
export { queryCatalog, getCatalogEntry, listCatalogIds, buildQuery, type CatalogEntry, type CatalogFilters } from "./catalog.js";
export { validateQuery, MonitoringValidationError, type NormalizedQuery } from "./validation.js";
export { isRangeRequest } from "./contracts.js";
export type {
  QueryRequest, InstantQueryRequest, RangeQueryRequest, QueryResult, QueryStatus,
  MetricSeries, SeriesPoint, MetricUnit, QueryScope,
} from "./contracts.js";

// Phase 5.9.5.B — workspace authorization & runtime identity mapping
export {
  MonitoringAuthorizationService,
  type MonitoringAuthDb,
} from "./authorization.js";
export {
  RuntimeMetricIdentityResolver,
  ConfigFileSlotBindingSource,
  type SlotBindingSource,
  type RuntimeIdentityDb,
  type RuntimeRow,
} from "./runtime-identity.js";
export { DeploymentMetricsService, type DeploymentMetricResult } from "./deployment-metrics.js";
export {
  isValidSlot,
  MAX_SLOT,
  MIN_SLOT,
  type WorkspaceRole,
  type MonitoringScopeRequest,
  type AuthorizedMonitoringScope,
  type AuthorizationDenialCode,
  type AuthorizationResult,
  type RuntimeSlotBinding,
  type VerifiedRuntimeMetricIdentity,
  type IdentityFailureCode,
  type IdentityResolution,
  type MetricAvailability,
} from "./identity-contracts.js";
export { CollectorObservationClient } from "./collector-observations.js";
export { canonicalContainerName, containerNamesEqual } from "./container-name.js";
