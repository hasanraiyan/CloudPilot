"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "@/lib/api";
import { useDashboard } from "./dashboard-provider";
import {
  alertKey, alertPath, alertPollInterval, isAlertId, isResolvedConflict,
  parseIncident, parseIncidentEvent, parseOverview, parsePage, parseRule, postAcknowledgement, scopedAlert,
  type AlertFilters, type AlertScope,
} from "./alerts-model";

function useAlertIdentity() {
  const { user, activeWorkspace, switchingWorkspace, workspaceVersion } = useDashboard();
  const userId = user?.id ?? "";
  const workspaceId = activeWorkspace?.id ?? "";
  async function read(path: string, init: RequestInit) {
    const version = workspaceVersion(workspaceId);
    if (version === undefined) throw new DOMException("Workspace is changing", "AbortError");
    function requireCurrentWorkspace() {
      if (workspaceVersion(workspaceId) !== version) throw new DOMException("Workspace changed", "AbortError");
    }
    const data = await apiFetch<unknown>(path, init).catch((error: unknown) => {
      requireCurrentWorkspace();
      throw error;
    });
    requireCurrentWorkspace();
    return data;
  }
  return { userId, workspaceId, switchingWorkspace, read };
}

function scopeBlocked(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "ALERTS_DISABLED");
}

function useAlertQuery<T>(
  scope: AlertScope, resource: string, parameters: unknown[], path: string,
  parse: (value: unknown) => T, enabled: boolean, poll = false, probesScope = false,
) {
  const { userId, workspaceId, switchingWorkspace, read } = useAlertIdentity();
  const client = useQueryClient();
  const accessKey = alertKey(userId, workspaceId, scope, "access-error");
  const access = useQuery<ApiError | null>({ queryKey: accessKey, queryFn: async () => null, enabled: false });
  const key = alertKey(userId, workspaceId, scope, resource, ...parameters);
  const result = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const priorDenial = probesScope ? client.getQueryData(accessKey) : null;
      try {
        const data = parse(await read(path, { signal }));
        if (priorDenial && !signal.aborted && client.getQueryData(accessKey) === priorDenial) {
          const probe = client.getQueryCache().find({ queryKey: key, exact: true });
          void client.resetQueries({
            queryKey: alertKey(userId, workspaceId, scope),
            predicate: (query) => query !== probe && scopeBlocked(query.state.error),
          });
          client.setQueryData(accessKey, null);
        }
        return data;
      } catch (error) {
        if (scopeBlocked(error) && !signal.aborted) client.setQueryData(accessKey, error);
        throw error;
      }
    },
    enabled: enabled && !!userId && (scope === "platform" || !!workspaceId) && !switchingWorkspace && !access.data,
    staleTime: 30_000,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: (query) => query.state.error ? false : poll ? "always" : true,
    refetchOnReconnect: (query) => !query.state.error,
    refetchOnMount: (query) => alertPollInterval(query.state.error) !== false,
    refetchIntervalInBackground: false,
    refetchInterval: poll ? (query) => alertPollInterval(query.state.error, query.state.errorUpdateCount) : false,
  });
  const error = access.data ?? result.error;
  return { ...result, error, data: switchingWorkspace || error ? undefined : result.data };
}

export function useAlertOverview(scope: AlertScope, filters: AlertFilters = {}, enabled = true) {
  const path = alertPath(scope, "/overview", filters);
  return useAlertQuery(scope, "overview", [filters], path, parseOverview, enabled, true, !path.includes("?"));
}

export function useAlertIncidents(scope: AlertScope, filters: AlertFilters, cursor: string | null, enabled = true, limit = 25) {
  return useAlertQuery(scope, "incidents", [filters, cursor, limit], alertPath(scope, "/incidents", filters, limit, cursor),
    (value) => parsePage(value, (item) => scopedAlert(parseIncident(item), scope), limit), enabled, !cursor);
}

export function useAlertIncident(scope: AlertScope, id: string | null, enabled = true) {
  return useAlertQuery(scope, "incident", [id], alertPath(scope, "/incidents/" + encodeURIComponent(id ?? "")),
    (value) => scopedAlert(parseIncident(value), scope, id ?? undefined), enabled && isAlertId(id));
}

const detailLimit = 25;

export function useAlertEvents(scope: AlertScope, id: string | null, cursor: string | null, enabled = true) {
  const path = alertPath(scope, "/incidents/" + encodeURIComponent(id ?? "") + "/events", {}, detailLimit, cursor);
  return useAlertQuery(scope, "events", [id, cursor], path, (value) => parsePage(value, parseIncidentEvent, detailLimit),
    enabled && isAlertId(id));
}

export function useAlertRules(scope: AlertScope, projectId: string | undefined, cursor: string | null, enabled = true) {
  const filters = projectId ? { projectId } : {};
  const path = alertPath(scope, "/rules", filters, detailLimit, cursor);
  return useAlertQuery(scope, "rules", [filters, cursor], path,
    (value) => parsePage(value, (item) => scopedAlert(parseRule(item), scope), detailLimit), enabled);
}

export function useAlertRule(scope: AlertScope, id: string | null, enabled = true) {
  const path = alertPath(scope, "/rules/" + encodeURIComponent(id ?? ""));
  return useAlertQuery(scope, "rule", [id], path, (value) => scopedAlert(parseRule(value), scope, id ?? undefined),
    enabled && isAlertId(id));
}

export function useAcknowledgeAlert(scope: AlertScope, id: string | null) {
  const { userId, workspaceId, read } = useAlertIdentity();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => postAcknowledgement(read, scope, id),
    onSettled: async (_data, error) => {
      if (scopeBlocked(error) && (error.status !== 403 || (scope === "platform" && error.code === "FORBIDDEN"))) {
        client.setQueryData(alertKey(userId, workspaceId, scope, "access-error"), error);
      }
      if (error && !isResolvedConflict(error)) return;
      await client.invalidateQueries({
        queryKey: alertKey(userId, workspaceId, scope),
        predicate: ({ queryKey }) => queryKey[4] === "overview" || queryKey[4] === "incidents" ||
          ((queryKey[4] === "incident" || queryKey[4] === "events") && queryKey[5] === id),
      });
    },
  });
}
