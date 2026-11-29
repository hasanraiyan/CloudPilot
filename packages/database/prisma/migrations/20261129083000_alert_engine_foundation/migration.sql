-- Alerting foundation (Phase 5.9.7.A, hardened 5.9.7.A.1)
-- NOT APPLIED. Provided for review; apply only to an approved database.
-- Additive only. Enforces workspace/scope isolation, resource ownership,
-- lifecycle integrity and bounded data at the DATABASE level (composite FK +
-- triggers + CHECK constraints), not only in application code. A partial unique
-- index forbids more than one unresolved (ACTIVE or ACKNOWLEDGED) incident per
-- fingerprint; resolved incidents are retained and excluded.

BEGIN;

CREATE TYPE "AlertCategory" AS ENUM (
  'CPU_HIGH', 'MEMORY_HIGH', 'DEPLOYMENT_UNHEALTHY', 'CONTAINER_STOPPED',
  'WORKER_UNAVAILABLE', 'POSTGRESQL_UNAVAILABLE', 'REDIS_UNAVAILABLE',
  'MONITORING_DATA_STALE', 'RECOVERY_FAILED'
);
CREATE TYPE "AlertSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');
CREATE TYPE "AlertState" AS ENUM ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED');
CREATE TYPE "AlertScope" AS ENUM ('PLATFORM', 'WORKSPACE');
CREATE TYPE "AlertComparison" AS ENUM ('GT', 'GTE', 'LT', 'LTE');
CREATE TYPE "AlertMetricUnit" AS ENUM (
  'ratio', 'percentage', 'count', 'seconds', 'milliseconds',
  'connections', 'bytes', 'operations_per_second', 'requests_per_second'
);
CREATE TYPE "AlertEventType" AS ENUM ('OPENED', 'ACKNOWLEDGED', 'RESOLVED', 'UPDATED');

CREATE TABLE "alert_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "description" TEXT,
  "category" "AlertCategory" NOT NULL,
  "scope" "AlertScope" NOT NULL,
  "workspaceId" UUID,
  "projectId" UUID,
  "severity" "AlertSeverity" NOT NULL,
  "unit" "AlertMetricUnit" NOT NULL,
  "comparison" "AlertComparison",
  "threshold" DOUBLE PRECISION,
  "thresholdUnit" "AlertMetricUnit",
  "recoveryThreshold" DOUBLE PRECISION,
  "windowSeconds" INTEGER NOT NULL,
  "requiredObservations" INTEGER NOT NULL,
  "recoveryObservations" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ar_scope_workspace_chk" CHECK (
    ("scope" = 'PLATFORM' AND "workspaceId" IS NULL) OR
    ("scope" = 'WORKSPACE' AND "workspaceId" IS NOT NULL)
  ),
  CONSTRAINT "ar_name_chk" CHECK (length("name") BETWEEN 1 AND 200),
  CONSTRAINT "ar_description_chk" CHECK ("description" IS NULL OR length("description") <= 1000),
  CONSTRAINT "ar_window_chk" CHECK ("windowSeconds" > 0 AND "windowSeconds" <= 604800),
  CONSTRAINT "ar_observations_chk" CHECK (
    "requiredObservations" BETWEEN 1 AND 10000 AND "recoveryObservations" BETWEEN 1 AND 10000
  ),
  CONSTRAINT "ar_threshold_chk" CHECK (
    ("threshold" IS NULL OR ("threshold" >= -1000000000 AND "threshold" <= 1000000000)) AND
    ("recoveryThreshold" IS NULL OR ("recoveryThreshold" >= -1000000000 AND "recoveryThreshold" <= 1000000000))
  ),
  CONSTRAINT "ar_comparison_threshold_chk" CHECK (
    ("comparison" IS NULL AND "threshold" IS NULL) OR
    ("comparison" IS NOT NULL AND "threshold" IS NOT NULL)
  ),
  CONSTRAINT "ar_project_workspace_chk" CHECK (
    "scope" = 'PLATFORM' OR "projectId" IS NULL OR "workspaceId" IS NOT NULL
  )
);

CREATE UNIQUE INDEX "ar_id_ws_key" ON "alert_rules" ("id", "workspaceId");

CREATE TABLE "alert_incidents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "ruleId" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "scope" "AlertScope" NOT NULL,
  "workspaceId" UUID,
  "projectId" UUID,
  "deploymentId" UUID,
  "runtimeInstanceId" UUID,
  "runtimeGeneration" INTEGER,
  "severity" "AlertSeverity" NOT NULL,
  "state" "AlertState" NOT NULL DEFAULT 'ACTIVE',
  "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
  "latestValue" DOUBLE PRECISION,
  "latestUnit" "AlertMetricUnit",
  "firstObservedAt" TIMESTAMP(3) NOT NULL,
  "lastObservedAt" TIMESTAMP(3) NOT NULL,
  "acknowledgedAt" TIMESTAMP(3),
  "acknowledgedBy" UUID,
  "resolvedAt" TIMESTAMP(3),
  "resolutionReason" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alert_incidents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_scope_workspace_chk" CHECK (
    ("scope" = 'PLATFORM' AND "workspaceId" IS NULL) OR
    ("scope" = 'WORKSPACE' AND "workspaceId" IS NOT NULL)
  ),
  CONSTRAINT "ai_fingerprint_chk" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "ai_occurrence_chk" CHECK ("occurrenceCount" BETWEEN 1 AND 2147483647),
  CONSTRAINT "ai_generation_chk" CHECK ("runtimeGeneration" IS NULL OR "runtimeGeneration" >= 0),
  CONSTRAINT "ai_lifecycle_chk" CHECK (
    ("state" <> 'ACTIVE' OR ("resolvedAt" IS NULL AND "acknowledgedAt" IS NULL)) AND
    ("state" <> 'ACKNOWLEDGED' OR ("acknowledgedAt" IS NOT NULL AND "resolvedAt" IS NULL)) AND
    ("state" <> 'RESOLVED' OR ("resolvedAt" IS NOT NULL AND "resolutionReason" IS NOT NULL))
  ),
  CONSTRAINT "ai_chronology_chk" CHECK (
    "lastObservedAt" >= "firstObservedAt" AND
    ("acknowledgedAt" IS NULL OR "acknowledgedAt" >= "firstObservedAt") AND
    ("resolvedAt" IS NULL OR "resolvedAt" >= "firstObservedAt") AND
    ("acknowledgedAt" IS NULL OR "resolvedAt" IS NULL OR "resolvedAt" >= "acknowledgedAt")
  ),
  CONSTRAINT "ai_reason_chk" CHECK ("resolutionReason" IS NULL OR length("resolutionReason") <= 1000),
  CONSTRAINT "ai_metadata_chk" CHECK ("metadata" IS NULL OR length("metadata"::text) <= 16384),
  CONSTRAINT "ai_latest_value_chk" CHECK ("latestValue" IS NULL OR ("latestValue" >= -1000000000000 AND "latestValue" <= 1000000000000))
);

CREATE TABLE "alert_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "incidentId" UUID NOT NULL,
  "type" "AlertEventType" NOT NULL,
  "actorId" UUID,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alert_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ae_metadata_chk" CHECK ("metadata" IS NULL OR length("metadata"::text) <= 16384)
);

CREATE INDEX "ar_scope_enabled_idx" ON "alert_rules" ("scope", "enabled");
CREATE INDEX "ar_ws_idx" ON "alert_rules" ("workspaceId");
CREATE INDEX "ar_project_idx" ON "alert_rules" ("projectId");

CREATE INDEX "ai_state_scope_sev_time_idx" ON "alert_incidents" ("state", "scope", "severity", "firstObservedAt");
CREATE INDEX "ai_ws_state_idx" ON "alert_incidents" ("workspaceId", "state");
CREATE INDEX "ai_rule_state_idx" ON "alert_incidents" ("ruleId", "state");
CREATE INDEX "ai_fingerprint_idx" ON "alert_incidents" ("fingerprint");

-- At most one unresolved (ACTIVE or ACKNOWLEDGED) incident per fingerprint.
CREATE UNIQUE INDEX "ai_unresolved_fingerprint_key"
  ON "alert_incidents" ("fingerprint")
  WHERE "state" IN ('ACTIVE', 'ACKNOWLEDGED');

CREATE INDEX "ae_incident_time_idx" ON "alert_events" ("incidentId", "createdAt");

-- Referential integrity. Rule and workspace deletions are RESTRICT to preserve
-- incident history. The acknowledgement actor uses SET NULL (compatible with the
-- AuditLog actor convention): the acknowledgement evidence (timestamp + actorId)
-- is preserved in the append-only alert_events log even if the user is removed.
ALTER TABLE "alert_rules"
  ADD CONSTRAINT "ar_workspace_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "alert_incidents"
  ADD CONSTRAINT "ai_rule_fkey" FOREIGN KEY ("ruleId") REFERENCES "alert_rules" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ai_rule_ws_fkey" FOREIGN KEY ("ruleId", "workspaceId") REFERENCES "alert_rules" ("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ai_workspace_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ai_ack_user_fkey" FOREIGN KEY ("acknowledgedBy") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "alert_events"
  ADD CONSTRAINT "ae_incident_fkey" FOREIGN KEY ("incidentId") REFERENCES "alert_incidents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ae_actor_fkey" FOREIGN KEY ("actorId") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Database-enforced scope/ownership consistency (covers nullable composite FK
-- gaps for platform incidents, which carry a NULL workspaceId).
CREATE FUNCTION "alert_incidents_consistency"() RETURNS trigger AS $$
DECLARE r "alert_rules"%ROWTYPE;
BEGIN
  SELECT * INTO r FROM "alert_rules" WHERE "id" = NEW."ruleId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'alert rule % does not exist', NEW."ruleId" USING ERRCODE = '23503';
  END IF;
  IF r."scope" <> NEW."scope" THEN
    RAISE EXCEPTION 'incident scope % does not match rule scope %', NEW."scope", r."scope" USING ERRCODE = '23514';
  END IF;
  IF NEW."runtimeGeneration" IS NOT NULL AND NEW."runtimeGeneration" < 0 THEN
    RAISE EXCEPTION 'runtimeGeneration must be non-negative' USING ERRCODE = '23514';
  END IF;
  IF NEW."scope" = 'PLATFORM' THEN
    IF NEW."workspaceId" IS NOT NULL OR NEW."projectId" IS NOT NULL OR NEW."deploymentId" IS NOT NULL OR NEW."runtimeInstanceId" IS NOT NULL THEN
      RAISE EXCEPTION 'platform incident must not carry workspace-owned identifiers' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."workspaceId" IS NULL THEN
      RAISE EXCEPTION 'workspace incident requires a workspace' USING ERRCODE = '23514';
    END IF;
    IF r."workspaceId" IS NULL OR r."workspaceId" <> NEW."workspaceId" THEN
      RAISE EXCEPTION 'incident workspace does not match rule workspace' USING ERRCODE = '23514';
    END IF;
    IF NEW."projectId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "projects" p WHERE p."id" = NEW."projectId" AND p."workspaceId" = NEW."workspaceId") THEN
      RAISE EXCEPTION 'project % is not owned by workspace %', NEW."projectId", NEW."workspaceId" USING ERRCODE = '23514';
    END IF;
    IF NEW."deploymentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "deployments" d WHERE d."id" = NEW."deploymentId" AND d."workspaceId" = NEW."workspaceId") THEN
      RAISE EXCEPTION 'deployment % is not owned by workspace %', NEW."deploymentId", NEW."workspaceId" USING ERRCODE = '23514';
    END IF;
    IF NEW."runtimeInstanceId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "deployment_runtime_instances" ri WHERE ri."id" = NEW."runtimeInstanceId" AND ri."workspaceId" = NEW."workspaceId") THEN
      RAISE EXCEPTION 'runtime % is not owned by workspace %', NEW."runtimeInstanceId", NEW."workspaceId" USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Database-enforced lifecycle transitions (acknowledgement never implies
-- recovery; RESOLVED is terminal).
CREATE FUNCTION "alert_incidents_lifecycle"() RETURNS trigger AS $$
BEGIN
  IF NEW."state" <> OLD."state" THEN
    IF OLD."state" = 'RESOLVED' THEN
      RAISE EXCEPTION 'resolved incident is terminal' USING ERRCODE = '23514';
    END IF;
    IF NEW."state" = 'ACKNOWLEDGED' AND OLD."state" <> 'ACTIVE' THEN
      RAISE EXCEPTION 'only ACTIVE incidents can be acknowledged' USING ERRCODE = '23514';
    END IF;
    IF NEW."state" = 'RESOLVED' AND OLD."state" NOT IN ('ACTIVE', 'ACKNOWLEDGED') THEN
      RAISE EXCEPTION 'invalid resolution transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "alert_incidents_consistency_trg"
  BEFORE INSERT OR UPDATE ON "alert_incidents"
  FOR EACH ROW EXECUTE FUNCTION "alert_incidents_consistency"();
CREATE TRIGGER "alert_incidents_lifecycle_trg"
  BEFORE UPDATE ON "alert_incidents"
  FOR EACH ROW EXECUTE FUNCTION "alert_incidents_lifecycle"();

COMMIT;