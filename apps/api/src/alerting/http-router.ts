import { Router, type Request, type RequestHandler } from "express";
import type { z } from "zod";
import { ApiError } from "../utils/api-error.js";
import { successResponse } from "../utils/api-response.js";
import type { AlertConfig } from "./config.js";
import {
  alertId, decodeAlertCursor, emptyAlertInput, eventQuery, incidentQuery, overviewQuery, ruleQuery,
  type ResourceFilter,
} from "./http-contracts.js";
import * as store from "./http-store.js";

const unavailable = () => new ApiError(503, "Alert persistence is unavailable.", "ALERTS_UNAVAILABLE");
const notFound = () => new ApiError(404, "Alert resource not found.", "NOT_FOUND");
const invalid = () => new ApiError(400, "Invalid alert request.", "VALIDATION_ERROR");
const forbidden = () => new ApiError(403, "Alert access is forbidden.", "FORBIDDEN");
const unauthenticated = () => new ApiError(401, "Authentication required.", "UNAUTHORIZED");
const maxResponseBytes = 1_048_576;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}

function idParam(req: Request) {
  const id = alertId.safeParse(req.params.id);
  if (!id.success) throw notFound();
  return id.data;
}

function cursorParam(value?: string) {
  if (!value) return undefined;
  const cursor = decodeAlertCursor(value);
  if (!cursor) throw invalid();
  return cursor;
}

async function validateResource(tx: store.AlertSql, access: store.AlertAccess, filter: ResourceFilter) {
  if (!await store.hasAlertResource(tx, access, filter)) throw notFound();
}

export function createAlertRouter(deps: {
  authenticate: RequestHandler;
  csrf: RequestHandler;
  config: AlertConfig;
  operator(userId: string): Promise<boolean>;
  transaction<T>(work: (tx: store.AlertSql) => Promise<T>): Promise<T>;
}) {
  const router = Router();
  let active = 0;

  async function authorize(tx: store.AlertSql, principal: store.AlertPrincipal, platform: boolean, mutation: boolean) {
    const session = await store.readAlertSession(tx, principal, mutation);
    if (!session) throw unauthenticated();
    if (platform) {
      if (!await deps.operator(principal.userId)) throw forbidden();
      return { scope: "PLATFORM", workspaceId: null } as const;
    }
    if (!session.activeWorkspaceId) throw notFound();
    const membership = await store.readAlertMembership(tx, principal, session.activeWorkspaceId, mutation);
    if (!membership) throw notFound();
    if (mutation && membership.role !== "OWNER" && membership.role !== "ADMIN") throw forbidden();
    return { scope: "WORKSPACE", workspaceId: session.activeWorkspaceId } as const;
  }

  type Handler = (tx: store.AlertSql, access: store.AlertAccess, req: Request,
    principal: store.AlertPrincipal, revalidate: () => Promise<void>) => Promise<unknown>;

  function register(method: "get" | "post", suffix: string, handle: Handler) {
    for (const platform of [false, true]) {
      router[method](`${platform ? "/platform" : ""}${suffix}`, (_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        next();
      }, deps.authenticate, ...(method === "post" ? [deps.csrf] : []), async (req, res) => {
        const principal = {
          userId: alertId.safeParse(req.userId), sessionId: alertId.safeParse(req.sessionId),
        };
        if (!principal.userId.success || !principal.sessionId.success) throw unauthenticated();
        const identity = { userId: principal.userId.data, sessionId: principal.sessionId.data };
        if (!deps.config.persistenceEnabled || !deps.config.apiEnabled) {
          throw new ApiError(503, "Alerts are disabled.", "ALERTS_DISABLED");
        }
        if (active >= 4) throw new ApiError(503, "Too many alert requests.", "ALERTS_BUSY");
        active++;
        try {
          const body = await deps.transaction(async (tx) => {
            const mutation = method === "post";
            const access = await authorize(tx, identity, platform, mutation);
            const revalidate = async () => {
              const fresh = await authorize(tx, identity, platform, mutation);
              if (fresh.workspaceId !== access.workspaceId) throw notFound();
            };
            const result = await handle(tx, access, req, identity, revalidate);
            const encoded = JSON.stringify(successResponse(result));
            if (Buffer.byteLength(encoded) > maxResponseBytes) throw unavailable();
            await revalidate();
            return encoded;
          });
          res.type("json").send(body);
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw unavailable();
        } finally {
          active--;
        }
      });
    }
  }

  register("get", "/overview", async (tx, access, req) => {
    const query = parse(overviewQuery, req.query);
    await validateResource(tx, access, query);
    return store.overview(tx, access, query);
  });
  register("get", "/incidents", async (tx, access, req) => {
    const query = parse(incidentQuery, req.query);
    const cursor = cursorParam(query.cursor);
    await validateResource(tx, access, query);
    const result = await store.incidents(tx, access, query, cursor);
    if (!result) throw invalid();
    return result;
  });
  register("get", "/incidents/:id", async (tx, access, req) => {
    parse(emptyAlertInput, req.query);
    const result = await store.incident(tx, access, idParam(req));
    if (!result) throw notFound();
    return result;
  });
  register("get", "/incidents/:id/events", async (tx, access, req) => {
    const { limit, cursor } = parse(eventQuery, req.query);
    const boundary = cursorParam(cursor);
    const id = idParam(req);
    if (!await store.incident(tx, access, id)) throw notFound();
    const result = await store.events(tx, access, id, limit, boundary);
    if (!result) throw invalid();
    return result;
  });
  register("post", "/incidents/:id/acknowledge", async (tx, access, req, identity, revalidate) => {
    parse(emptyAlertInput, req.query);
    parse(emptyAlertInput, req.body === undefined ? {} : req.body);
    const id = idParam(req);
    const locked = await store.lockIncident(tx, access, id);
    if (!locked) throw notFound();
    if (locked.state === "RESOLVED") throw new ApiError(409, "Resolved incidents cannot be acknowledged.", "ALERT_RESOLVED");
    if (locked.state === "ACKNOWLEDGED") return locked;
    await revalidate();
    return store.acknowledge(tx, access, id, identity.userId);
  });
  register("get", "/rules", async (tx, access, req) => {
    const query = parse(ruleQuery, req.query);
    const cursor = cursorParam(query.cursor);
    await validateResource(tx, access, query);
    const result = await store.rules(tx, access, query.limit, query.projectId, cursor);
    if (!result) throw invalid();
    return result;
  });
  register("get", "/rules/:id", async (tx, access, req) => {
    parse(emptyAlertInput, req.query);
    const result = await store.rule(tx, access, idParam(req));
    if (!result) throw notFound();
    return result;
  });
  return router;
}
