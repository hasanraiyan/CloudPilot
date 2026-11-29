# Phase 5.9.6 — Monitoring dashboard

The authenticated dashboard route at `/dashboard/monitoring` has separate Platform and Deployment resources panels. The platform tabs cover Overview, API Performance, Workers, Queues, PostgreSQL, Redis, and Health & Recovery. Each detailed group exposes a metric selector and current or historical range controls. Overview renders the six observed capability, availability, and freshness signals. One selected metric is queried at a time outside the overview.

## API and security

The dashboard uses the existing CloudPilot session, workspace provider, credentialed API client and TanStack Query provider. It calls the existing authenticated endpoints documented in [the frontend contract](phase-5.9.6-monitoring-frontend-contract.md). No monitoring endpoints, server permissions, or recovery controls changed. Platform visibility depends on the API's explicit operator authorization. HTTP 403 produces a restricted state and stops platform requests for the user within the current client cache. Workspace roles are not used to infer platform access. Deployment resource selection remains separate.

The deployment panel lists projects from the active workspace and up to 100 recent deployments from the selected project's authorized list. Workspace and project changes reset selection. User, workspace, project, deployment, metric and range are included in applicable query keys. Read requests receive the TanStack abort signal. HTTP 401 stops monitoring reads and invokes the existing session refresh flow. Errors are mapped to fixed UI messages rather than showing upstream error text.

## Metrics and time ranges

The chart uses actual returned values and timestamps. Deployment graphs use collection time and preserve separate identity segments. Platform graphs use Prometheus evaluation time. Nulls, invalid values and gaps break the series. No placeholder values are generated. Plots show up to eight series per page, with a legend, tooltips and the selected metric's units. Raw ratios are converted to percentages once. Historical CPU is already a percentage of one logical core and can exceed 100%. Memory is formatted in binary units, API latency in milliseconds and worker, health and recovery durations in seconds.

Platform ranges run from 15 minutes to seven days with a minimum 15-second step. The frontend picks a step yielding up to ten points per series, so even 100 series fit the 1,000-point upstream cap. Deployment ranges are five, ten or twenty minutes with a fixed ten-second collector cadence. History is process-local and disappears on collector restart. Missing memory limits stay empty. Network metrics remain explicitly unsupported.

Current deployment and platform requests poll at a minimum of ten and fifteen seconds, respectively. Queries pause background polling and avoid focus or reconnect refetches. Retriable transient failures back off, forbidden and disabled responses stop polling, and history refreshes on range changes. Only the visible scope and group mount monitoring queries. The API still enforces all permissions and workload limits.

## Files

- `apps/web/app/dashboard/monitoring/page.tsx` mounts the dashboard using the existing shell.
- `apps/web/components/dashboard/monitoring-dashboard.tsx` implements controls, metric states and charts.
- `apps/web/components/dashboard/monitoring-data.ts` provides credentialed query hooks and access handling.
- `apps/web/components/dashboard/monitoring-model.ts` defines frontend metric metadata, formatting, bounds and chart segmentation.
- `apps/web/test/monitoring-model.test.ts` covers the unit, gap, state, scope and polling rules.
- `apps/web/test/monitoring-browser.fixture.ts` provides test-only loopback responses for browser validation. It is excluded from the dashboard runtime path.

Primary rollout requires an approved deployment and the appropriate backend feature activation. Platform metrics additionally require explicit operator provisioning and deployment resources require the approved collector configuration. A frontend deploy alone does not activate either source.

## Isolated validation

Five focused model tests passed. The production Next.js build, including TypeScript validation, and affected-file ESLint checks passed. The build used a separate dependency copy and build output in the isolated worktree.

Browser validation used a loopback API fixture, with no requests to the primary API. At widths of 390, 768, 1024 and 1440 pixels, the checked chart views fit without horizontal page overflow. An independent browser review also checked a 375-pixel viewport and confirmed dark chart axis readability after adjustment. The browser runs covered operator overview and charts, workspace-owner restriction across repeated tab switches without new platform reads, disabled and expired session states, stale queues, project and deployment selection, current numeric zero, unavailable memory limits, separate CPU history segments, and exclusion of private fixture labels. Production activation and live primary observations were outside validation.

Protected listener PIDs, CloudPilot container IDs and states, and persistent volume names matched the preflight inventory. The primary checkout and environment were left unchanged. No shared build output, service restart, feature activation, commit or push occurred.
