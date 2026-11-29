import { prisma } from "@cloudpilot/database";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { MonitoringAuthorizationService } from "../monitoring/authorization.js";
import { CollectorObservationClient } from "../monitoring/collector-observations.js";
import { loadMonitoringConfig } from "../monitoring/config.js";
import { createDeploymentMonitoringRouter } from "../monitoring/deployment-monitoring-router.js";
import { DeploymentMetricsService } from "../monitoring/deployment-metrics.js";
import { ConfigFileSlotBindingSource, RuntimeMetricIdentityResolver } from "../monitoring/runtime-identity.js";

const config = loadMonitoringConfig();
let collector: CollectorObservationClient | null = null;
const tokenFile = process.env.CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE;
if (config.enabled && tokenFile) {
  try { collector = CollectorObservationClient.fromTokenFile(tokenFile); }
  catch { /* Invalid or absent collector credentials leave metrics unavailable. */ }
}

const resolver = new RuntimeMetricIdentityResolver({
  deploymentRuntimeInstance: {
    findFirst: ({ where, orderBy }) => prisma.deploymentRuntimeInstance.findFirst({
      where,
      select: {
        id: true, workspaceId: true, projectId: true, deploymentId: true, runtimeAttempt: true,
        status: true, containerId: true, containerName: true, startedAt: true, createdAt: true,
      },
      ...(orderBy ? { orderBy } : {}),
    }),
  },
}, new ConfigFileSlotBindingSource());

const service = new DeploymentMetricsService(new MonitoringAuthorizationService(prisma), resolver, collector, config);

export const deploymentMonitoringRouter = createDeploymentMonitoringRouter({
  authenticate: requireAuth,
  async activeWorkspace(sessionId, userId) {
    const row = await prisma.session.findFirst({
      where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { activeWorkspaceId: true },
    });
    return row?.activeWorkspaceId ?? null;
  },
  query: service.query.bind(service),
  enabled: config.enabled,
  historicalEnabled: config.historicalEnabled,
});
