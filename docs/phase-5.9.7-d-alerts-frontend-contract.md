# Phase 5.9.7.D — Alerts frontend contract

Use `/api/v1/alerts` for the session's active workspace and
`/api/v1/alerts/platform` for explicit platform operators. Both prefixes
expose the same paths. Send session cookies with each request. Acknowledgement
also requires the `cloudpilot_csrf` cookie value in `X-CSRF-Token`.

| Method and path | Query parameters | Success data |
| --- | --- | --- |
| GET `/overview` | Incident filters | `Overview` |
| GET `/incidents` | Incident filters, `limit`, `cursor` | `Page<Incident>` |
| GET `/incidents/:id` | None | `Incident` |
| GET `/incidents/:id/events` | `limit`, `cursor` | `Page<IncidentEvent>` |
| POST `/incidents/:id/acknowledge` | None | `Acknowledgement` |
| GET `/rules` | `projectId`, `limit`, `cursor` | `Page<Rule>` |
| GET `/rules/:id` | None | `Rule` |

POST accepts an omitted body or an empty JSON object. Workspace members can
read. Workspace owners and admins can acknowledge. Platform reads and writes
require an explicit platform grant. IDs in paths and resource filters are UUIDs.
Foreign or unknown incident IDs return the same 404.

## Filters and pagination

- `severity` accepts `INFO`, `WARNING`, or `CRITICAL`.
- `state` accepts `ACTIVE`, `ACKNOWLEDGED`, or `RESOLVED`.
- `category` accepts `CPU_HIGH`, `MEMORY_HIGH`, `DEPLOYMENT_UNHEALTHY`,
  `CONTAINER_STOPPED`, `WORKER_UNAVAILABLE`, `POSTGRESQL_UNAVAILABLE`,
  `REDIS_UNAVAILABLE`, `MONITORING_DATA_STALE`, or `RECOVERY_FAILED`.
- `projectId` and `deploymentId` apply to workspace results. If both are
  supplied, the deployment must belong to that project. Resource filters on
  the platform routes return 404.
- `from` (inclusive) and `to` (exclusive) apply to `firstObservedAt`. Use UTC
  ISO 8601 with exactly three fractional digits, such as
  `2026-11-29T00:00:00.000Z`. Either bound may be omitted. With both, `from`
  must precede `to`.
- `limit` defaults to 25 and accepts integers from 1 through 100. Pass
  `nextCursor` unchanged with the same scope, endpoint, and filters. A null
  cursor marks the end. Start a new traversal when filters or workspace change.
- Incidents and rules sort by `createdAt DESC, id DESC`. Events sort by
  `createdAt ASC, id ASC`. Lists are live views. If a cursor's anchor no longer
  matches, the server returns 400 and the client can restart at page one.

## JSON schemas

HTTP 200 wraps the following data as `{ success: true, data }`. Dates are UTC
ISO 8601 strings. UUIDs are strings.

```ts
type Scope = "WORKSPACE" | "PLATFORM";
type Severity = "INFO" | "WARNING" | "CRITICAL";
type State = "ACTIVE" | "ACKNOWLEDGED" | "RESOLVED";
type Category =
  | "CPU_HIGH" | "MEMORY_HIGH" | "DEPLOYMENT_UNHEALTHY" | "CONTAINER_STOPPED"
  | "WORKER_UNAVAILABLE" | "POSTGRESQL_UNAVAILABLE" | "REDIS_UNAVAILABLE"
  | "MONITORING_DATA_STALE" | "RECOVERY_FAILED";
type Unit =
  | "ratio" | "percentage" | "count" | "seconds" | "milliseconds"
  | "connections" | "bytes" | "operations_per_second" | "requests_per_second";
type Page<T> = { items: T[]; nextCursor: string | null };
type Overview = {
  window: "all_time" | "filtered";
  counts: {
    active: number; acknowledged: number; resolved: number;
    unresolvedCritical: number; unresolvedWarning: number; unresolvedInfo: number;
  };
};
type Incident = {
  id: string; scope: Scope; severity: Severity; state: State;
  projectId: string | null; deploymentId: string | null;
  runtimeInstanceId: string | null; runtimeGeneration: number | null;
  firstObservedAt: string; lastObservedAt: string; occurrenceCount: number;
  acknowledgedAt: string | null; acknowledgedBy: string | null;
  resolvedAt: string | null; createdAt: string; resolutionReason: "recovered" | null;
  latestValue: number | null; latestUnit: Unit | null;
  category: Category; ruleId: string; ruleName: string;
};
type IncidentEvent = {
  id: string; type: "OPENED" | "ACKNOWLEDGED" | "RESOLVED" | "UPDATED";
  actorId: string | null; createdAt: string;
};
type Rule = {
  id: string; name: string; description: string | null; category: Category;
  scope: Scope; severity: Severity; projectId: string | null; unit: Unit;
  threshold: number | null; comparison: "GT" | "GTE" | "LT" | "LTE" | null;
  thresholdUnit: Unit | null; recoveryThreshold: number | null;
  windowSeconds: number; requiredObservations: number; recoveryObservations: number;
  enabled: boolean; createdAt: string;
};
type Acknowledgement = {
  id: string; state: "ACKNOWLEDGED"; acknowledgedAt: string; acknowledgedBy: string | null;
};
```

Overview counts apply all requested filters. Unresolved counts include active
and acknowledged incidents. The label `filtered` indicates a time bound.
Actor IDs may be null after account deletion. Render rule names and descriptions
as text. The API omits stored metadata, fingerprints, and free-form resolution
reasons. Successful alert responses use `Cache-Control: private, no-store`.

## Errors and refresh behavior

Errors use `{ success: false, error: { code, message } }`. Branch on status
and code. The surrounding API middleware can also return its global errors,
including rate limiting.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` | Invalid input, cursor, or JSON |
| 401 | `UNAUTHORIZED` | Session missing, expired, or revoked |
| 403 | `FORBIDDEN`, `CSRF_INVALID` | Acknowledgement role or platform grant denied, or CSRF failed |
| 404 | `NOT_FOUND` | Incident, rule, resource filter, or accessible active workspace unavailable |
| 409 | `ALERT_RESOLVED` | Incident already resolved |
| 503 | `ALERTS_DISABLED` | Alert API or alert persistence flag is off |
| 503 | `ALERTS_UNAVAILABLE`, `DEPENDENCY_NOT_READY` | Alert storage or session lookup failed |
| 503 | `ALERTS_BUSY` | Alert request concurrency limit reached |

Poll overview and the first incident page every 30–60 seconds while visible.
Pause background polling when hidden, refresh on focus, and back off on
transient 503s or rate limits. Stop periodic polling on disabled or permission
responses. Show disabled and unavailable views explicitly.

Refresh detail, timeline, and overview after acknowledgement. A repeated
authorized POST returns the recorded actor and timestamp while the incident
remains acknowledged. On 409, refresh to show its resolved state. Acknowledgement
changes shared incident state. Any future per-user notification read/unread
state needs independent storage and actions.

The current deployment keeps alert persistence, alert evaluation, the alert
API, and automatic recovery disabled. See the
[implementation and validation record](phase-5.9.7-c-authenticated-alert-apis.md)
for test coverage and pending PostgreSQL validation.
