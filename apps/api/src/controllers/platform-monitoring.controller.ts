import { prisma } from "@cloudpilot/database";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { loadMonitoringConfig } from "../monitoring/config.js";
import { createPlatformMonitoringRouter, platformQueryLimits } from "../monitoring/platform-monitoring-router.js";
import { platformOperatorCheck } from "../monitoring/platform-operator.js";
import { PrometheusClient } from "../monitoring/prometheus-client.js";

const config = loadMonitoringConfig();
const limits = platformQueryLimits(config);
const client = new PrometheusClient(limits);
const isOperator = platformOperatorCheck(process.env.PLATFORM_MONITORING_OPERATOR_FILE);

export const platformMonitoringRouter = createPlatformMonitoringRouter({
  authenticate: requireAuth,
  config: limits,
  enabled: config.platformEnabled,
  query: client.query.bind(client),
  async authorize(sessionId, userId) {
    const session = await prisma.session.findFirst({
      where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return session !== null && await isOperator(userId);
  },
});
