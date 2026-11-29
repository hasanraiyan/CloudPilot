import { prisma, Prisma } from "@cloudpilot/database";
import "../config/env.js";
import { loadAlertConfig } from "../alerting/config.js";
import { createAlertRouter } from "../alerting/http-router.js";
import { requireAuth, requireCsrf } from "../middlewares/auth.middleware.js";
import { platformOperatorCheck } from "../monitoring/platform-operator.js";

export const alertRouter = createAlertRouter({
  authenticate: requireAuth,
  csrf: requireCsrf,
  config: loadAlertConfig(),
  operator: platformOperatorCheck(process.env.PLATFORM_MONITORING_OPERATOR_FILE),
  transaction: (work) => prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SET LOCAL statement_timeout = '3000ms'`);
    await tx.$executeRaw(Prisma.sql`SET LOCAL TIME ZONE 'UTC'`);
    return work(tx);
  }, { maxWait: 1500, timeout: 6000, isolationLevel: "ReadCommitted" }),
});
