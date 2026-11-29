/**
 * CloudPilot — Rule and incident stores (Phase 5.9.7.B.1)
 *
 * Read-only adapters over the shared Prisma client. They use parameterised raw
 * SQL (no schema regeneration required) and map rows to the shared domain types.
 * `windowSeconds` is converted to `windowMs` once, at the boundary.
 */

import { prisma } from "@cloudpilot/database";
import type { AlertCategory, AlertComparison, AlertMetricUnit, AlertRule, AlertScope, AlertSeverity, AlertState } from "@cloudpilot/alerting";
import type { IncidentStore, RuleStore } from "./scheduler.js";

interface RuleRow {
  id: string;
  name: string;
  scope: AlertScope;
  workspaceId: string | null;
  projectId: string | null;
  category: AlertCategory;
  unit: AlertMetricUnit;
  severity: AlertSeverity;
  comparison: AlertComparison | null;
  threshold: number | null;
  thresholdUnit: AlertMetricUnit | null;
  recoveryThreshold: number | null;
  windowSeconds: number;
  requiredObservations: number;
  recoveryObservations: number;
  enabled: boolean;
}

const RULE_COLUMNS = `id, name, scope, "workspaceId", "projectId", category, unit, severity,
  comparison, threshold, "thresholdUnit", "recoveryThreshold", "windowSeconds",
  "requiredObservations", "recoveryObservations", enabled`;

export class PrismaRuleStore implements RuleStore {
  async getRule(ruleId: string): Promise<AlertRule | null> {
    const rows = await prisma.$queryRawUnsafe<RuleRow[]>(
      `SELECT ${RULE_COLUMNS} FROM alert_rules WHERE id = $1`,
      ruleId,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      scope: row.scope,
      category: row.category,
      unit: row.unit,
      severity: row.severity,
      windowMs: row.windowSeconds * 1_000,
      requiredObservations: row.requiredObservations,
      recoveryObservations: row.recoveryObservations,
      enabled: row.enabled,
      ...(row.projectId !== null ? { projectId: row.projectId } : {}),
      ...(row.comparison !== null ? { comparison: row.comparison } : {}),
      ...(row.threshold !== null ? { threshold: row.threshold } : {}),
      ...(row.thresholdUnit !== null ? { thresholdUnit: row.thresholdUnit } : {}),
      ...(row.recoveryThreshold !== null ? { recoveryThreshold: row.recoveryThreshold } : {}),
    };
  }
}

export class PrismaIncidentStore implements IncidentStore {
  async currentState(fingerprint: string): Promise<AlertState | null> {
    const rows = await prisma.$queryRawUnsafe<{ state: AlertState }[]>(
      `SELECT state FROM alert_incidents
        WHERE fingerprint = $1 AND state IN ('ACTIVE', 'ACKNOWLEDGED')
        LIMIT 1`,
      fingerprint,
    );
    return rows[0]?.state ?? null;
  }
}