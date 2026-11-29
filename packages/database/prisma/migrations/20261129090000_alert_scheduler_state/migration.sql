-- Alert scheduler state + integrity hardening (Phase 5.9.7.B)
-- ADDITIVE. Does not modify the committed alert foundation migration.
-- NOT APPLIED to the primary database.
--
-- Adds durable per-target evaluation state and two database-enforced integrity
-- guards: (1) identity-defining rule fields are immutable while incidents or
-- evaluation states depend on the rule; (2) alert_events are append-only at the
-- database level (only actorId may be nulled by a user deletion).

BEGIN;

CREATE TABLE "alert_evaluation_states" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "ruleId" UUID NOT NULL,
  "targetKey" TEXT NOT NULL,
  "scope" "AlertScope" NOT NULL,
  "workspaceId" UUID,
  "projectId" UUID,
  "deploymentId" UUID,
  "runtimeInstanceId" UUID,
  "runtimeGeneration" INTEGER,
  "lastObservationKey" TEXT,
  "lastObservationAt" TIMESTAMPTZ(3),
  "breachStreak" INTEGER NOT NULL DEFAULT 0,
  "recoveryStreak" INTEGER NOT NULL DEFAULT 0,
  "consecutiveObservations" INTEGER NOT NULL DEFAULT 0,
  "lastEvaluatedAt" TIMESTAMPTZ(3),
  "nextEvaluateAt" TIMESTAMPTZ(3) NOT NULL,
  "leaseOwnerId" UUID,
  "leaseToken" UUID,
  "leaseExpiresAt" TIMESTAMPTZ(3),
  "fencingToken" BIGINT NOT NULL DEFAULT 0,
  "failureCount" INTEGER NOT NULL DEFAULT 0,
  "lastErrorAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alert_evaluation_states_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "aes_target_key_key" UNIQUE ("targetKey"),
  CONSTRAINT "aes_lease_token_key" UNIQUE ("leaseToken"),
  CONSTRAINT "aes_scope_workspace_chk" CHECK (
    ("scope" = 'PLATFORM' AND "workspaceId" IS NULL) OR
    ("scope" = 'WORKSPACE' AND "workspaceId" IS NOT NULL)
  ),
  CONSTRAINT "aes_counts_chk" CHECK (
    "breachStreak" >= 0 AND "recoveryStreak" >= 0 AND
    "consecutiveObservations" >= 0 AND "failureCount" >= 0 AND "fencingToken" >= 0
  ),
  CONSTRAINT "aes_generation_chk" CHECK ("runtimeGeneration" IS NULL OR "runtimeGeneration" >= 0),
  CONSTRAINT "aes_lease_chk" CHECK (
    ("leaseToken" IS NULL AND "leaseOwnerId" IS NULL AND "leaseExpiresAt" IS NULL) OR
    ("leaseToken" IS NOT NULL AND "leaseOwnerId" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)
  ),
  CONSTRAINT "aes_target_len_chk" CHECK (length("targetKey") BETWEEN 1 AND 512)
);

CREATE INDEX "aes_due_idx" ON "alert_evaluation_states" ("nextEvaluateAt");
CREATE INDEX "aes_rule_idx" ON "alert_evaluation_states" ("ruleId");

ALTER TABLE "alert_evaluation_states"
  ADD CONSTRAINT "aes_rule_fkey" FOREIGN KEY ("ruleId") REFERENCES "alert_rules" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- (1) Rule identity immutability while depended upon.
CREATE FUNCTION "alert_rules_identity_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."scope" IS DISTINCT FROM OLD."scope"
     OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."category" IS DISTINCT FROM OLD."category"
     OR NEW."unit" IS DISTINCT FROM OLD."unit"
     OR NEW."comparison" IS DISTINCT FROM OLD."comparison"
     OR NEW."threshold" IS DISTINCT FROM OLD."threshold"
     OR NEW."thresholdUnit" IS DISTINCT FROM OLD."thresholdUnit"
     OR NEW."recoveryThreshold" IS DISTINCT FROM OLD."recoveryThreshold"
     OR NEW."windowSeconds" IS DISTINCT FROM OLD."windowSeconds"
     OR NEW."requiredObservations" IS DISTINCT FROM OLD."requiredObservations"
     OR NEW."recoveryObservations" IS DISTINCT FROM OLD."recoveryObservations" THEN
    IF EXISTS (SELECT 1 FROM "alert_incidents" i WHERE i."ruleId" = OLD."id")
       OR EXISTS (SELECT 1 FROM "alert_evaluation_states" s WHERE s."ruleId" = OLD."id") THEN
      RAISE EXCEPTION 'rule % has dependent incidents/state; identity fields are immutable', OLD."id" USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "alert_rules_identity_guard_trg"
  BEFORE UPDATE ON "alert_rules"
  FOR EACH ROW EXECUTE FUNCTION "alert_rules_identity_guard"();

-- (2) Append-only alert_events (actorId may be nulled by user deletion).
CREATE FUNCTION "alert_events_append_only"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'alert_events are append-only' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."incidentId" IS DISTINCT FROM OLD."incidentId"
     OR NEW."type" IS DISTINCT FROM OLD."type"
     OR NEW."metadata" IS DISTINCT FROM OLD."metadata"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'alert_events are append-only (only actorId may change)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "alert_events_append_only_trg"
  BEFORE UPDATE OR DELETE ON "alert_events"
  FOR EACH ROW EXECUTE FUNCTION "alert_events_append_only"();

COMMIT;