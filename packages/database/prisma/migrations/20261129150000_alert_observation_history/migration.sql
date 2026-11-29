ALTER TABLE "alert_evaluation_states"
  ADD COLUMN "observationHistory" JSONB,
  ADD CONSTRAINT "aes_observation_history_size"
    CHECK ("observationHistory" IS NULL OR octet_length("observationHistory"::text) <= 1048576);
