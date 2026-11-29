"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "@/lib/api";
import { useDashboard } from "@/components/dashboard/dashboard-provider";
import {
  DEPLOYMENT_CURRENT, DEPLOYMENT_HISTORY, PLATFORM_GROUPS, deploymentPollMs, isMonitoringTerminal,
  maxDeploymentRangeMs, maxPlatformRangeMs, monitoringKey, platformPollMs, platformStepSeconds,
  pollingInterval, type DeploymentMetric, type DeploymentOverview, type PlatformGroup, type PlatformMetric,
} from "./monitoring-model";

export * from "./monitoring-model";

const queryOptions = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchIntervalInBackground: false,
  gcTime: 60_000,
} as const;

function useMonitoringSession() {
  const dashboard = useDashboard();
  const client = useQueryClient();
  const userId = dashboard.user?.id ?? "";
  const workspaceId = dashboard.activeWorkspace?.id ?? "";
  const scope = [userId, workspaceId] as const;
  const sessionKey = ["monitoring-session-denied", userId];
  const session = useQuery<ApiError | null>({
    queryKey: sessionKey, queryFn: async () => null, enabled: false, gcTime: Infinity,
  });
  async function read<T>(path: string, signal: AbortSignal): Promise<T> {
    try {
      return await apiFetch<T>(path, { signal });
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && error.status === 401 && !client.getQueryData(sessionKey)) {
        client.setQueryData(sessionKey, error);
        void dashboard.refresh();
      }
      throw error;
    }
  }
  return { client, userId, workspaceId, scope, read, sessionError: session.data };
}

export function usePlatformMetrics(group: PlatformGroup, metric?: string, rangeMs?: number) {
  const { client, userId, scope, read, sessionError } = useMonitoringSession();
  const accessKey = ["monitoring-platform-denied", userId];
  const access = useQuery<ApiError | null>({
    queryKey: accessKey, queryFn: async () => null, enabled: false, gcTime: Infinity,
  });
  const accessError = sessionError ?? access.data;
  const historical = rangeMs !== undefined;
  const groupDefinition = PLATFORM_GROUPS.find((section) => section.id === group);
  const allowed = metric ? groupDefinition?.metrics.some((entry) => entry.id === metric) : group === "overview" && !historical;
  const result = useQuery<{ group: PlatformGroup; metrics: PlatformMetric[] }>({
    ...queryOptions,
    queryKey: monitoringKey(scope, "platform", group, metric ?? "", rangeMs ?? 0),
    enabled: !!userId && !!allowed && !accessError && (!historical || (rangeMs > 0 && rangeMs <= maxPlatformRangeMs)),
    staleTime: historical ? 60_000 : platformPollMs,
    refetchInterval: historical ? false : (query) => {
      const error = query.state.error;
      const unavailable = query.state.data?.metrics.some((item) =>
        item.availability === "busy" || item.availability === "unavailable" || item.availability === "timeout");
      return accessError ? false : error ? pollingInterval(error, platformPollMs) : unavailable ? 60_000 : platformPollMs;
    },
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams();
      if (metric) params.set("metric", metric);
      if (historical) {
        const endMs = Date.now();
        params.set("startMs", String(endMs - rangeMs));
        params.set("endMs", String(endMs));
        params.set("stepSeconds", String(platformStepSeconds(rangeMs)));
      }
      try {
        return await read<{ group: PlatformGroup; metrics: PlatformMetric[] }>(
          `/monitoring/platform/${group}?${params}`, signal);
      } catch (error) {
        if (!signal.aborted && isMonitoringTerminal(error)) client.setQueryData(accessKey, error);
        throw error;
      }
    },
  });
  const error = accessError ?? result.error;
  return { ...result, isPending: !error && result.isPending, isError: !!error, error, data: error ? undefined : result.data };
}

type ProjectOption = { id: string; name: string };
type DeploymentOption = { id: string; status: string; createdAt: string };

export function useMonitoringProjects() {
  const { scope, workspaceId, read, sessionError } = useMonitoringSession();
  const result = useQuery<ProjectOption[]>({
    ...queryOptions, queryKey: monitoringKey(scope, "projects"), enabled: !!workspaceId && !sessionError,
    staleTime: 30_000,
    queryFn: ({ signal }) => read<ProjectOption[]>("/projects", signal),
  });
  const error = sessionError ?? result.error;
  return { ...result, isPending: !error && result.isPending, isError: !!error, error, data: error ? undefined : result.data };
}

export function useMonitoringDeployments(projectId: string) {
  const { scope, workspaceId, read, sessionError } = useMonitoringSession();
  const result = useQuery<DeploymentOption[]>({
    ...queryOptions, queryKey: monitoringKey(scope, "deployments", projectId),
    enabled: !!workspaceId && !!projectId && !sessionError, staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const result = await read<{ items: DeploymentOption[] }>(
        `/projects/${encodeURIComponent(projectId)}/deployments?perPage=100`, signal);
      return result.items;
    },
  });
  const error = sessionError ?? result.error;
  return { ...result, isPending: !error && result.isPending, isError: !!error, error, data: error ? undefined : result.data };
}

function deploymentPath(projectId: string, deploymentId: string) {
  return `/projects/${encodeURIComponent(projectId)}/deployments/${encodeURIComponent(deploymentId)}/monitoring`;
}

export function useDeploymentOverview(projectId: string, deploymentId: string) {
  const { scope, workspaceId, read, sessionError } = useMonitoringSession();
  const result = useQuery<DeploymentOverview>({
    ...queryOptions, queryKey: monitoringKey(scope, "deployment", projectId, deploymentId, "overview"),
    enabled: !!workspaceId && !!projectId && !!deploymentId && !sessionError, staleTime: deploymentPollMs,
    refetchInterval: (query) => sessionError ? false : pollingInterval(query.state.error, deploymentPollMs),
    queryFn: ({ signal }) => read<DeploymentOverview>(`${deploymentPath(projectId, deploymentId)}/overview`, signal),
  });
  const error = sessionError ?? result.error;
  return { ...result, isPending: !error && result.isPending, isError: !!error, error, data: error ? undefined : result.data };
}

export function useDeploymentMetric(projectId: string, deploymentId: string, metric: string, rangeMs?: number) {
  const { scope, workspaceId, read, sessionError } = useMonitoringSession();
  const historical = rangeMs !== undefined;
  const allowed = (historical ? DEPLOYMENT_HISTORY : DEPLOYMENT_CURRENT).some((item) => item.id === metric);
  const result = useQuery<DeploymentMetric>({
    ...queryOptions,
    queryKey: monitoringKey(scope, "deployment", projectId, deploymentId, metric, rangeMs ?? 0),
    enabled: !!workspaceId && !!projectId && !!deploymentId && allowed && !sessionError &&
      (!historical || (rangeMs > 0 && rangeMs <= maxDeploymentRangeMs)),
    staleTime: historical ? 30_000 : deploymentPollMs,
    refetchInterval: historical ? false : (query) => sessionError ? false : pollingInterval(query.state.error, deploymentPollMs),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ metric });
      if (historical) {
        const endMs = Date.now();
        params.set("startMs", String(endMs - rangeMs));
        params.set("endMs", String(endMs));
      }
      return read<DeploymentMetric>(
        `${deploymentPath(projectId, deploymentId)}/${historical ? "history" : "current"}?${params}`, signal);
    },
  });
  const error = sessionError ?? result.error;
  return { ...result, isPending: !error && result.isPending, isError: !!error, error, data: error ? undefined : result.data };
}
