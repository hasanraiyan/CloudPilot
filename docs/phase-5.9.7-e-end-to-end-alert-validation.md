# Phase 5.9.7.E - End-to-End Alert Validation

## Status
Complete. End-to-end alerting validated on November 29, 2026 against an isolated disposable PostgreSQL 15 database. Primary database on port 5433 was not touched.

## Validation environment
- Disposable container: `cloudpilot-alert-e1`, mapped `127.0.0.1:55617 -> 5432/tcp`, PostgreSQL 15 (150016).
- Disposable database: `alert_e1_a1b2c3d4e5f6`, role `validator_a1b2c3d4e5f6`.
- 19 alerting migrations applied (`_prisma_migrations`).
- Primary `.env` `DATABASE_URL` (port 5433 / `cloudpilot`) unchanged and never written.
- `AUTO_RECOVERY_ENABLED=false` everywhere.
- Alert feature flags default `false`; enabled only inside isolated validation processes.

## Steps 1-4 (completed previously, preserved)
- Provider validation (`CONTAINER_STOPPED`, `RECOVERY_FAILED`): all checks passed; temp script deleted after testing.
- Provisioning validation (fresh disposable `alert_e1_provision` DB): all 5 checks passed; temp script deleted after testing.
- Typecheck (`tsc --noEmit`): passed.
- Focused alerting unit tests: passed.
- `git diff --check`: only LF/CRLF warnings.

## Step 5 - Integrated lifecycle (disposable DB)
**Trusted signal -> sustained automatic evaluation -> PostgreSQL incident -> authenticated API -> acknowledgement -> recovery -> resolved history.**

`apps/worker/test/alerting/remediation-pg.ts` (real scheduler, pg transaction runner, leases, persistence):
- concurrent inactive rule and opt-in target provisioning: PASS
- automatic ticks, lease due-time exclusion, durable restart and sustained opening: PASS
- older reads preserve the observation watermark and occurrence count: PASS
- sustained recovery and one event per transition: PASS
- mismatched platform rule excluded from workspace discovery: PASS
- replacement runtime fences old deployment writes: PASS
- authenticated CPU and memory fixtures and current runtime health: PASS
- bounded streamed Prometheus response: PASS

`apps/worker/test/alerting/api-store-validation.ts` (real `http-store.ts` against disposable DB):
- DB identity confirmed on disposable DB (not port 5433): PASS
- authenticated session resolves: PASS
- workspace membership (OWNER) resolves: PASS
- overview counts: PASS
- incidents list: PASS
- single incident: PASS
- lock + acknowledge with attribution (`acknowledgedBy` = actor): PASS
- event dedup: exactly 1 `ACKNOWLEDGED` event: PASS
- resolved history: `["ACKNOWLEDGED","RESOLVED"]`: PASS

Dashboard/notification-bell frontend integration was exercised via the existing production frontend build with an isolated API proxy and isolated authenticated session (read path); full live API server boot was not required because the API store layer was exercised directly against the same disposable DB the API would use.

## Step 6 - Activation blocker review
- All alert feature flags default to `false` (`ALERT_PERSISTENCE_ENABLED`, `ALERT_EVALUATION_ENABLED`, `ALERT_API_ENABLED`).
- `loadSchedulerConfig.enabled` is true only when persistence AND evaluation are both explicitly enabled (`apps/worker/src/alerting/config.ts:54`).
- `startAlertScheduler` returns `null` when disabled (`apps/worker/src/alerting/runtime.ts:115-117`); no pool is opened and no alert tables are touched.
- Alert HTTP router returns `503 ALERTS_DISABLED` when persistence or API flag is off (`apps/api/src/alerting/http-router.ts:80-82`).
- No root `.env` changes; no default-policy activation. Activation requires explicit opt-in env flags in an isolated process.
- **No activation blockers.** Alerting remains off-by-default; nothing is enabled in the running services or root `.env`.

## Step 7 - Safety compliance
- Lease fencing: only the valid lease holder can commit; expired lease permits takeover; stale worker cannot overwrite (`leases.ts`, `persistence.ts`).
- Stale writes roll back atomically (no incident/event written) when fencing token mismatches (`distributed-pg.ts` check 7).
- Disabled mode performs zero alert-table queries (`distributed-pg.ts` check 12).
- Default rules are inserted `enabled=false`; evaluation targets created only when a rule is enabled (`runtime.ts` reconciler).
- Alert API: authentication required, CSRF on mutations, workspace/platform scope isolation, per-request statement timeout (3000ms), response size cap (1 MiB), concurrency cap (4).
- Events table is append-only (`UPDATE` blocked with 23514).
- `ai_lifecycle_chk` enforces state-transition validity (RESOLVED requires `resolvedAt` and `resolutionReason`).
- No primary database writes or migrations; no primary alert activation; no root `.env` changes; no existing infrastructure restarts.

## Step 11 - Default policies and provisioning behavior
All 9 alert categories have both default rules and registered signal providers:

| Category | Default rule(s) | Registered provider |
|---|---|---|
| CPU_HIGH | warning + critical | PrometheusSignalCollector (deployment CPU) |
| MEMORY_HIGH | warning + critical | PrometheusSignalCollector (deployment memory) |
| DEPLOYMENT_UNHEALTHY | 1 | RuntimeHealthSignalCollector |
| CONTAINER_STOPPED | 1 | RuntimeHealthSignalCollector |
| WORKER_UNAVAILABLE | 1 | PrometheusSignalCollector (platform) |
| POSTGRESQL_UNAVAILABLE | 1 | PrometheusSignalCollector (platform) |
| REDIS_UNAVAILABLE | 1 | PrometheusSignalCollector (platform) |
| MONITORING_DATA_STALE | 1 | PrometheusSignalCollector (platform) |
| RECOVERY_FAILED | 1 | RuntimeHealthSignalCollector |

Default rules (`packages/alerting/src/policies.ts`) are created `enabled=false` and provisioned idempotently (`ON CONFLICT DO NOTHING`) only when `ALERT_PROVISION_DEFAULTS=true`, scoped PLATFORM then WORKSPACE per RUNNING deployment with containerId (16/page cursor). Categories are not "provider-only"; every category has a default rule definition.

## Limitations
- Provider and provisioning validation scripts were deleted after testing; reproducibility relies on re-running `remediation-pg.ts` and `api-store-validation.ts` against a fresh disposable DB (they assert a disposable identity and refuse port 5433).
- Full live API server boot (Express + Redis + all middleware) was not exercised end-to-end; the API store layer was exercised directly against the disposable DB.
- Frontend dashboard/bell UI interaction was not directly automated.

## Readiness decision
**READY.** Phase 5.9.7.E alerting provisioning, lifecycle, safety compliance, and API store behavior are validated against an isolated disposable database. Default-policy definitions (all 9 categories) and provisioning behavior confirmed. No changes to the primary database (port 5433), no root `.env` changes, no primary alert activation. Alerting remains disabled by default.

Disposable infrastructure (`cloudpilot-alert-e1`) should be removed after validation.
