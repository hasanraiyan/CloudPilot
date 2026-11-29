# Phase 5.9.8 — Production readiness review

**5.9.8.A verdict — READY WITH CONDITIONS for an approved controlled rollout.**
The project-scoped claim regression and a physical container stop and
restart passed on disposable PostgreSQL. The earlier E.2 monitoring-staleness
API and dashboard evidence still applies. Review the primary watcher incident
and the remaining monitoring UI checks before rollout.

## Confirmed findings

- The worker passed its `worker-<UUID>` logging label as the scheduler lease
  owner. PostgreSQL rejected the claim with SQLSTATE `22P02` because the
  lease-owner column is a UUID. The enabled, due, project-scoped fixture was
  discovered, but its fencing token stayed at zero and its last evaluation
  stayed null after the invalid claim. The runtime factory now generates a
  separate UUID by default. Worker logging still uses its readable label.
- The parity check failed before the build correction on stale
  `packages/alerting/dist/policies.js`. The root release build now generates
  Prisma and compiles database, queue, alerting and metrics dependencies
  before the worker and API. Both development entry points rebuild and
  check the alerting and metrics packages before starting their watchers.
  The stale distribution was a separate release-build gap.
- All six existing Prometheus targets reported up. Grafana axes, low-value
  rounding, tooltip timestamps and provider behavior under a real container
  stop require targeted verification. The existing scheduler diagnostic
  edit was preserved.

Full assertions and safety verification are in the
[E.2 validation record](phase-5.9.7-e-end-to-end-alert-validation.md).

## Release gates and rollback

### Verification

| Check | Result |
| --- | --- |
| `npm run check:runtime-build` | Rejected the stale distribution before rebuild. After rebuilding it matched 14 alerting and two metrics artifacts against compiler output in memory. |
| `npm run build` | Completed Prisma generation, dependency and server compilation, and the Next.js production build from the normal checkout. No temporary dependency compilation or alternate module resolution was used. |
| Project-scoped regression | The old owner failed with `22P02`. Automatic ticks using the corrected runtime factory discovered and claimed the same fixture, advanced fencing, and populated the evaluation timestamp. All eleven default rules stayed disabled in the fixture's scope. |
| Physical lifecycle | A local Docker HTTP container and the production owned-runtime health probe recorded running, exited and running again. The healthy baseline opened no alert. A physical stop opened exactly one unresolved incident across later ticks. A physical restart and fresh passed probe resolved that incident. The event timeline contained one `OPENED` and one `RESOLVED`. |
| Worker and API checks | TypeScript checks and `git diff --check` passed. |

Run the physical regression with
`node --import tsx apps/worker/test/alerting/container-lifecycle-pg.ts` after
verifying the disposable database and applying its 19 migrations. The test
requires a loopback-only PostgreSQL 15 instance named `alert_598a_<tag>`,
a matching `VALIDATION_CONTAINER_TAG`, a local `node:22-alpine` image, and
`AUTO_RECOVERY_ENABLED=false`. It refuses port 5433 and uses the immutable ID
and validation label to remove its own container. The build parity check
can run independently.

### Primary infrastructure incident

Tests and migrations used only disposable PostgreSQL and an owned disposable
Docker container. However, saving the worker wiring caused the existing
development watcher to reload with its previously enabled alert flags. The
fixed worker claimed and evaluated the primary project-scoped target. Read-only
checks showed fencing advance from 0 to 1 and an evaluation timestamp appear.
The target's rule had zero incidents at the follow-up check. This was a
primary write outside the requested validation boundary. The affected worker
was stopped and restored with process-local alert persistence, evaluation,
API and provisioning flags off and automatic recovery off. Its health
monitor and private metrics listener were restored. The primary rows were
left as found after that evaluation. A read-only follow-up still showed
fencing token 1, zero incidents for that target, eleven disabled rules and
one enabled validation rule. No primary migrations or root environment edits
were made. No existing deployment container was stopped. Build output
changes also reloaded the API watcher. The API recovered and all six
Prometheus targets reported up after the worker and API listeners returned.

Repository state at review was `main` and `origin/main` at `334f7a0`.
Changes include the root and workspace package scripts, parity checker,
scheduler composition, physical regression and this report. The pre-existing
scheduler diagnostic and E.2 report edits remain pending. No commit or push
was made.

### Review and rollback

Review the watcher-triggered evaluation before approving activation. Grafana
axis scaling, metric rounding and tooltip timestamps remain separate
monitoring UI verification tasks. Keep the existing scheduler diagnostic
edit for follow-up troubleshooting.

Keep alert flags disabled on the primary environment and automatic recovery
off. An eventual alert rollout should have separate approval. Rollback should
stop evaluation and provisioning, retain incident history, and revert to the
previous known-good application artifacts. An additive schema rollback
requires a separately reviewed migration strategy.

## Azure and Phase 6

Start with a Linux VM running Docker behind an HTTPS reverse proxy. Expose
only the web ingress, route deployment subdomains and verified custom domains
through TLS, and restrict administrative ingress through the VNet and NSG.
Keep PostgreSQL, Redis, Docker and monitoring listeners private. Validate
Linux filesystem paths and permissions, Docker socket access, BuildKit,
service shutdown, and readiness probes before migration.

Add Azure Container Registry for release images and Key Vault for secrets.
Evaluate managed PostgreSQL and Azure Managed Redis against recovery and
availability requirements. Use Blob Storage for encrypted off-host backups
and Azure Monitor and Log Analytics with an explicit retention budget.
Microsoft recommends Azure Managed Redis as the successor to Azure Cache for
Redis. [Microsoft Learn retirement FAQ](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/retirement-faq)

Sequence Phase 6 as Linux parity and restore drills, a reviewed Terraform plan,
then GitHub Actions build and promotion using federated identity. Review the
deployment, rollback and cost controls before provisioning any cloud resources.


## 5.9.8.B — Closure and activation gate

**Primary activation remains pending approval.** The earlier lifecycle and
release tests were preserved without rerunning them.

Read-only PostgreSQL inspection confirmed fencing token 1 after the documented
transition from 0, a recorded evaluation timestamp, zero incidents for the
validation rule, eleven disabled defaults, and one enabled rule. That sole
enabled rule is the existing project-scoped container-stop validation rule.
No evaluation history was rolled back. Prometheus showed the restored worker's
automatic recovery gauge at 0 and no active alert scheduler series. This
corroborates the disabled alert flags used when restoring the worker. The
primary API requires a session, and its alert flag state must be checked
with the approved authenticated session. This phase did not rebuild shared
packages or change watched API or worker code.

### Monitoring changes and checks

The Grafana API 5xx panel retains a raw ratio, formats it once as a percentage
and uses an explicit 0–100% axis. The frontend reads tooltip timestamps from
the hovered chart row. Missing chart values remain missing, stale states retain
their existing panels, small nonzero measurements stay visible, and CPU can
display above 100%. The existing responsive Monitoring and Alerts layouts
were reviewed in source. No new authenticated viewport run or live Grafana
panel change was performed.

| Command or check | Result |
| --- | --- |
| node --import tsx --test test/monitoring-model.test.ts from apps/web | 7 passed |
| node ../../node_modules/typescript/bin/tsc --noEmit --incremental false from apps/web | Passed |
| Scoped ESLint for the monitoring model, dashboard and test | Passed |
| npm run build -w web | Passed |
| Grafana JSON and 5xx axis checks | Seven JSON files parsed. Verified ratio query, percentunit and 0–1 axis bounds. |
| git diff --check | Passed |

All six Prometheus targets were up at the final check. The API, worker and
frontend listener PIDs matched the pre-edit check. The Phase B files are
the monitoring model, dashboard, model regression test, Grafana platform
overview and this report. The Phase A work remains in the original checkout.
Main and origin/main are at 334f7a0. Commit, push and primary activation
remain pending authorization.

### Approval-only primary activation

Run from the original checkout only after approval for alert activation and
for stopping and restarting the named validation container. Preserve normal
health monitoring and manual recovery. Keep the normal worker running with
alerts off and use a separate foreground scheduler with provisioning off.

First capture the exact target through the existing PostgreSQL container.
The query succeeds only with one enabled validation rule and eleven disabled
rules. Check the same immutable Docker container ID before every operation.

~~~powershell
function Invoke-PrimarySql([string] $Statement) {
    $result = $Statement | docker exec -i cloudpilot-postgres sh -c 'psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    if ($LASTEXITCODE -ne 0) { throw 'Primary SQL failed' }
    $result
}
$selection = @'
BEGIN READ ONLY;
SELECT json_build_object('rule',r.id,'runtime',d.id,'container',d."containerId",'fencing',s."fencingToken")
FROM alert_rules r JOIN alert_evaluation_states s ON s."ruleId"=r.id
JOIN deployment_runtime_instances d ON d.id=s."runtimeInstanceId"
 AND d."workspaceId"=s."workspaceId" AND d."projectId"=s."projectId"
 AND d."deploymentId"=s."deploymentId" AND d."runtimeAttempt"=s."runtimeGeneration"
WHERE r.enabled AND r.scope='WORKSPACE' AND r.category='CONTAINER_STOPPED'
 AND r."projectId" IS NOT NULL AND r."projectId"=s."projectId"
 AND r."workspaceId"=s."workspaceId" AND s.scope=r.scope AND d.status='RUNNING'
 AND NOT EXISTS (SELECT 1 FROM alert_rules other WHERE other.enabled AND other.id<>r.id)
 AND (SELECT count(*) FROM alert_rules WHERE NOT enabled)=11;
COMMIT;
'@
$target = Invoke-PrimarySql $selection | ConvertFrom-Json
if (@($target).Count -ne 1 -or $target.container -notmatch '^[a-f0-9]{64}$' -or
    $target.rule -notmatch '^[a-f0-9-]{36}$') { throw 'Ambiguous validation target' }
function Assert-ValidationContainer {
    $runtime = docker inspect --format '{{index .Config.Labels "cloudpilot.runtimeInstanceId"}}' $target.container
    if ($LASTEXITCODE -ne 0 -or $runtime -ne $target.runtime) { throw 'Runtime identity mismatch' }
}
Assert-ValidationContainer
if ((docker inspect --format '{{.State.Running}}' $target.container) -ne 'true') {
    throw 'Validation container must begin running'
}
~~~

Open the workspace Alerts page in the approved authenticated admin or owner
session. If the API returns ALERTS_DISABLED, obtain approval to gracefully
stop the existing API. Restart it from the same configuration and terminal,
retaining its bind address, metrics token, operator grants and monitoring
settings. Apply the following process-local overrides.

~~~powershell
$env:ALERT_PERSISTENCE_ENABLED = 'true'
$env:ALERT_API_ENABLED = 'true'
$env:ALERT_EVALUATION_ENABLED = 'false'
$env:ALERT_PROVISION_DEFAULTS = 'false'
$env:AUTO_RECOVERY_ENABLED = 'false'
npm.cmd run start -w @cloudpilot/api
~~~

In a separate PowerShell terminal at the repository root, use the approved
primary DATABASE_URL from the protected process configuration. The existing
dotenv loader may supply it when unset. The foreground scheduler verifies
that it sees the expected rule set before starting. This does not restart
the ordinary worker.

~~~powershell
$env:ALERT_PERSISTENCE_ENABLED = 'true'
$env:ALERT_EVALUATION_ENABLED = 'true'
$env:ALERT_PROVISION_DEFAULTS = 'false'
$env:ALERT_API_ENABLED = 'false'
$env:AUTO_RECOVERY_ENABLED = 'false'
@'
import assert from "node:assert/strict";
import { prisma } from "@cloudpilot/database";
import { startAlertScheduler } from "./apps/worker/dist/alerting/runtime.js";
const url = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
assert.equal(url.port, "5433");
const [state] = await prisma.$queryRawUnsafe(
  "SELECT count(*) FILTER (WHERE enabled)::int AS enabled, " +
  "count(*) FILTER (WHERE NOT enabled)::int AS disabled, " +
  "count(*) FILTER (WHERE enabled AND scope='WORKSPACE' AND " +
  "category='CONTAINER_STOPPED' AND \"projectId\" IS NOT NULL)::int AS validation FROM alert_rules"
);
assert.deepEqual(state, { enabled: 1, disabled: 11, validation: 1 });
const scheduler = startAlertScheduler({ env: process.env, logger: console });
assert.ok(scheduler);
await new Promise(resolve => {
  const timer = setInterval(() => {}, 1000);
  const stop = () => { clearInterval(timer); resolve(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
});
await scheduler.stop();
await prisma.$disconnect();
'@ | node --input-type=module
~~~

Back in the first terminal, wait for a fresh, healthy evaluated baseline. Run
the check until all four booleans are true and the count is zero. A failed
check stops the run before any Docker stop.

~~~powershell
$baselineCheck = @"
BEGIN READ ONLY;
SELECT s."fencingToken">$($target.fencing),s."lastEvaluatedAt" IS NOT NULL,
       h."checkedAt">((now() AT TIME ZONE 'UTC') - interval '45 seconds'),h."dockerResult"='PASSED',
       (SELECT count(*) FROM alert_incidents WHERE "ruleId"=s."ruleId")
FROM alert_evaluation_states s
JOIN LATERAL (SELECT "checkedAt","dockerResult" FROM deployment_health_checks
 WHERE "runtimeInstanceId"=s."runtimeInstanceId" ORDER BY generation DESC,"checkedAt" DESC LIMIT 1) h ON true
WHERE s."ruleId"='$($target.rule)';
COMMIT;
"@
if ((Invoke-PrimarySql $baselineCheck) -ne 't|t|t|t|0') { throw 'Healthy evaluated baseline is not ready' }
Assert-ValidationContainer
docker stop --time 5 $target.container
if ($LASTEXITCODE -ne 0) { throw 'Validation stop failed' }
~~~

Verify one active incident and the bell increment in the dashboard. Record
the timeline and acknowledge through the existing UI as an owner or admin.
Verify the original actor and timestamp and confirm a subsequent evaluation
retains one unresolved incident and one acknowledgement. On any failure,
start the same container immediately and stop the foreground scheduler.
For normal recovery run:

~~~powershell
Assert-ValidationContainer
docker start $target.container
if ($LASTEXITCODE -ne 0) { throw 'Restore the validation container before proceeding' }
$history = @"
BEGIN READ ONLY;
SELECT i.state,i."acknowledgedBy" IS NOT NULL,i."acknowledgedAt" IS NOT NULL,
       count(*) FILTER (WHERE e.type='OPENED'),
       count(*) FILTER (WHERE e.type='ACKNOWLEDGED'),
       count(*) FILTER (WHERE e.type='RESOLVED')
FROM alert_incidents i JOIN alert_events e ON e."incidentId"=i.id
WHERE i."ruleId"='$($target.rule)' GROUP BY i.id;
COMMIT;
"@
Invoke-PrimarySql $history
~~~

After a fresh healthy probe, require one line RESOLVED|t|t|1|1|1, the original
acknowledgement in history, and the bell back at its baseline. Stop the
foreground scheduler with Ctrl+C and confirm it exited before disabling
the sole validation rule. The incident, events and evaluation history stay
in place.

~~~powershell
if ((Invoke-PrimarySql $history) -ne 'RESOLVED|t|t|1|1|1') { throw 'Validate the resolved event chain first' }
$disabled = Invoke-PrimarySql @"
BEGIN;
UPDATE alert_rules SET enabled=false,"updatedAt"=now()
WHERE id='$($target.rule)' AND enabled AND category='CONTAINER_STOPPED'
  AND scope='WORKSPACE' AND "projectId" IS NOT NULL RETURNING id;
COMMIT;
"@
if ($disabled -ne $target.rule) { throw 'Validation rule disablement not confirmed' }
$targets = (Invoke-RestMethod http://127.0.0.1:9090/api/v1/targets).data.activeTargets
if ($targets.Count -ne 6 -or @($targets | Where-Object health -ne 'up').Count) {
  throw 'Wait for all six Prometheus targets to recover'
}
~~~

If the API was restarted, restore its prior flag settings through the approved
restart flow. Verify readiness, private metrics and manual recovery remain
available and automatic recovery remains off.

### Azure Phase 6 handoff

Start with an Ubuntu VM, Docker Compose, private PostgreSQL and Redis
connectivity, and HTTPS reverse proxy ingress for public deployment URLs and
verified custom domains. Use a VNet and NSG with restricted administrative
ingress. Keep the database, Redis, Docker socket and metrics private.
Use off-host encrypted backups and a timed restore drill before exposing
tenant data. Set disk, egress, retention and monthly budget limits. Treat
managed database, Redis and Kubernetes as requirements-driven additions.

Build versioned images in GitHub Actions, authenticate with Azure federated
identity, and publish to ACR. Store deployment credentials and rotated
application secrets in Key Vault. Manage the VM, network, identity and
ingress with Terraform and review its plan before applying it. Phase 6
also needs Linux permission and path validation, Docker isolation, DNS/TLS
renewal, queue behavior and graceful shutdown checks. No cloud resources
were provisioned.
