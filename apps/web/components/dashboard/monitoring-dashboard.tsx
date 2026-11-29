"use client";

import { useState, type ReactNode } from "react";
import { Activity, ChartNoAxesCombined, Layers3, Server } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDashboard } from "./dashboard-provider";
import { monitoringTooltipTimestamp } from "./monitoring-model";
import {
  chartSegments, DEPLOYMENT_CURRENT, DEPLOYMENT_HISTORY, formatMetric, monitoringMessage,
  PLATFORM_GROUPS, platformStepSeconds, useDeploymentMetric, useDeploymentOverview,
  useMonitoringDeployments, useMonitoringProjects, usePlatformMetrics, type PlatformGroup, type PlatformMetric,
} from "./monitoring-data";

type Point = { timestampMs: number; value: number | null };
type Series = { label: string; points: readonly Point[] };
type Metric = { id: string; label: string; unit: string };


const platformRanges = [
  [0, "Current"], [900_000, "15 minutes"], [3_600_000, "1 hour"], [21_600_000, "6 hours"],
  [86_400_000, "24 hours"], [604_800_000, "7 days"],
] as const;
const deploymentRanges = [[0, "Current"], [300_000, "5 minutes"], [600_000, "10 minutes"], [1_200_000, "20 minutes"]] as const;
const seriesColors = ["#2563eb", "#047857", "#7c3aed", "#b45309", "#be185d", "#0e7490", "#4338ca", "#64748b"];

const dimensionNames: Readonly<Record<string, string>> = {
  attempt: "Attempt", backend: "Collector", job: "Target", job_type: "Job type",
  outcome: "Outcome", queue: "Queue", route: "Route", state: "State", trigger: "Trigger", action: "Action",
};
const nameOverrides: Readonly<Record<string, string>> = {
  prometheus: "Prometheus", "cloudpilot-api": "API", "cloudpilot-worker": "Worker",
  "cloudpilot-containers": "Container collector", "cloudpilot-postgres": "PostgreSQL",
  "cloudpilot-redis": "Redis", docker: "Containers", postgres: "PostgreSQL", redis: "Redis",
};

function seriesName(labels: Readonly<Record<string, string>>, fallback: string) {
  // These are the only public dimensions supported by the platform response.
  return Object.entries(labels).flatMap(([key, value]) => {
    if (key === "job" || key === "backend") return Object.hasOwn(nameOverrides, value) ? [nameOverrides[value]] : [];
    if (!Object.hasOwn(dimensionNames, key)) return [];
    return [`${dimensionNames[key]}: ${value}`];
  }).join(" · ") || fallback;
}

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const fullTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function timestamp(timestampMs: number, short = false) {
  if (!Number.isFinite(timestampMs)) return "Time unavailable";
  return (short ? clockFormat : fullTimeFormat).format(timestampMs);
}

function display(value: number | null, metric: Metric) {
  if (value === 0 || value === 1) {
    if (["platform.targets_up", "platform.infra_backend_up", "queue.collection_success"].includes(metric.id)) {
      return value === 1 ? "Successful" : "Failed";
    }
    if (metric.id === "platform.worker_available") return value === 1 ? "Available" : "Unavailable";
    if (metric.id === "platform.health_monitoring_enabled" || metric.id === "platform.automatic_recovery_enabled") {
      return value === 1 ? "Enabled" : "Disabled";
    }
    if (metric.id === "infra.container_running") return value === 1 ? "Running" : "Stopped";
  }
  return formatMetric(value, metric.unit);
}

function StatusPanel({ reason }: { reason: unknown }) {
  const { title, description } = monitoringMessage(reason);
  return (
    <div className="flex gap-3 rounded-lg border border-dashed bg-muted/25 p-4 text-sm" role="status">
      <Activity aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-1 leading-5 text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" className="space-y-3">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function Field({ label, value, onChange, children, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; children: ReactNode; disabled?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs font-medium">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {children}
      </select>
    </label>
  );
}

function Values({ metric, series, clockLabel, emphasize = false }: {
  metric: Metric; series: readonly Series[]; clockLabel: string; emphasize?: boolean;
}) {
  return (
    <dl className="divide-y rounded-lg border bg-muted/15">
      {series.map(({ points, label }, index) => {
        const point = points.at(-1);
        return (
          <div key={index} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5">
            <dt className="min-w-0 break-all text-xs text-muted-foreground">{label}</dt>
            <dd className="ml-auto text-right">
              <p className={emphasize && series.length === 1 ? "text-2xl font-semibold tracking-tight tabular-nums" : "font-mono text-sm font-medium tabular-nums"}>{display(point?.value ?? null, metric)}</p>
              {point && <p className="mt-0.5 text-[11px] text-muted-foreground">
                {clockLabel} <time dateTime={new Date(point.timestampMs).toISOString()}>{timestamp(point.timestampMs)}</time>
              </p>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function MetricChart({ metric, series, cadenceMs, clockLabel }: {
  metric: Metric; series: readonly Series[]; cadenceMs: number; clockLabel: string;
}) {
  const [seriesPage, setSeriesPage] = useState(0);
  const page = Math.min(seriesPage, Math.max(0, Math.ceil(series.length / 8) - 1));
  const config: ChartConfig = {};
  const rows = new Map<number, { stamp: number; [key: string]: number | null }>();
  const lines: { key: string; hasIsolatedPoint: boolean; color: string }[] = [];

  for (const [index, entry] of series.slice(page * 8, page * 8 + 8).entries()) {
    const color = seriesColors[index % seriesColors.length];
    const key = `series${index}`;
    const segments = chartSegments([...entry.points], cadenceMs);
    if (!segments.length) continue;
    lines.push({ key, color, hasIsolatedPoint: segments.some((segment) => segment.length === 1) });
    config[key] = { label: entry.label, color };

    let previous: number | undefined;
    for (const segment of segments) {
      const first = segment[0]?.timestampMs;
      if (previous !== undefined && first !== undefined && first > previous) {
        // A null row splits the stroke when the collector skipped samples.
        const gap = previous + (first - previous) / 2;
        rows.set(gap, { ...(rows.get(gap) ?? { stamp: gap }), [key]: null });
      }
      for (const { timestampMs, value } of segment) {
        const row = rows.get(timestampMs) ?? { stamp: timestampMs };
        row[key] = value;
        rows.set(timestampMs, row);
        previous = timestampMs;
      }
    }
  }
  if (!lines.length) return <StatusPanel reason="empty" />;
  const linesWithGaps = [...rows.values()].sort((left, right) => left.stamp - right.stamp).map((row) => {
    for (const line of lines) {
      if (!(line.key in row)) row[line.key] = null;
    }
    return row;
  });

  return (
    <figure className="min-w-0 space-y-3">
      {series.length > 8 && <div className="max-w-52">
        <Field label="Displayed series" value={String(page)} onChange={(value) => setSeriesPage(Number(value))}>
          {Array.from({ length: Math.ceil(series.length / 8) }, (_, index) => (
            <option key={index} value={index}>{index * 8 + 1}–{Math.min((index + 1) * 8, series.length)} of {series.length}</option>
          ))}
        </Field>
      </div>}
      <figcaption className="sr-only">{metric.label} over time. {clockLabel} is shown on the horizontal axis.</figcaption>
      <ChartContainer config={config} className="aspect-auto! h-60 w-full min-w-0 sm:h-72">
        <LineChart data={linesWithGaps} margin={{ top: 9, right: 12, bottom: 4, left: 1 }} accessibilityLayer>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="stamp" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(value: unknown) => timestamp(Number(value), true)} minTickGap={28} tick={{ fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
          <YAxis width={70} tickFormatter={(value: unknown) => formatMetric(Number(value), metric.unit)} tick={{ fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
          <ChartTooltip
            content={<ChartTooltipContent labelFormatter={(_label, entries) => {
              const stamp = monitoringTooltipTimestamp(entries[0]?.payload);
              return stamp === null ? "Time unavailable" : <time dateTime={new Date(stamp).toISOString()}>{clockLabel} {timestamp(stamp)}</time>;
            }} formatter={(value: unknown, name: unknown) => (
              <div className="flex min-w-40 justify-between gap-3">
                <span>{typeof name === "string" ? name : metric.label}</span>
                <span className="font-mono tabular-nums">{formatMetric(typeof value === "number" ? value : null, metric.unit)}</span>
              </div>
            )} />}
          />
          {lines.map((line) => <Line key={line.key} dataKey={line.key} name={String(config[line.key]?.label ?? metric.label)} stroke={line.color} strokeWidth={2} dot={line.hasIsolatedPoint ? { r: 2 } : false} type={metric.id === "infra.container_running" ? "stepAfter" : "linear"} connectNulls={false} isAnimationActive={false} />)}
        </LineChart>
      </ChartContainer>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground" aria-label="Chart legend">
        {series.slice(page * 8, page * 8 + 8).map((entry, index) => (
          <li key={index} className="flex min-w-0 items-center gap-1.5 break-all">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seriesColors[index] }} />
            {entry.label}
          </li>
        ))}
      </ul>
    </figure>
  );
}

function platformSeries(metric: PlatformMetric, label: string): Series[] {
  return metric.series.map((series) => ({
    label: seriesName(series.labels, label),
    points: series.points.map((point) => ({ timestampMs: point.evaluationTimestampMs, value: point.value })),
  }));
}

function OverviewSignal({ metric, descriptor }: { metric?: PlatformMetric; descriptor: Metric }) {
  const series = metric?.availability === "available" ? platformSeries(metric, descriptor.label) : [];
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader><h3 className="text-sm font-medium">{descriptor.label}</h3></CardHeader>
      <CardContent>
        {series.length > 0
          ? <Values metric={descriptor} series={series} clockLabel="Evaluated" />
          : <StatusPanel reason={metric?.availability ?? "unknown"} />}
      </CardContent>
    </Card>
  );
}

function PlatformOverview() {
  const query = usePlatformMetrics("overview");
  const group = PLATFORM_GROUPS[0];
  return (
    <section className="space-y-4" aria-label="Platform availability">
      <div>
        <h2 className="text-lg font-semibold">Platform availability</h2>
        <p className="mt-1 text-sm text-muted-foreground">Capability signals describe reported configuration. Target status describes the last observed scrape.</p>
      </div>
      {query.isError ? <StatusPanel reason={query.error} /> : query.isPending ? <Loading label="Loading platform availability" /> : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
          {group.metrics.map((descriptor) => (
            <OverviewSignal key={descriptor.id} descriptor={descriptor} metric={query.data?.metrics.find((metric) => metric.id === descriptor.id)} />
          ))}
        </div>
      )}
    </section>
  );
}

function PlatformDetail({ group }: { group: (typeof PLATFORM_GROUPS)[number] }) {
  const [selectedMetric, setSelectedMetric] = useState<string>(group.metrics[0]?.id ?? "");
  const [range, setRange] = useState(group.id === "api" ? 3_600_000 : 0);
  const descriptor = group.metrics.find((metric) => metric.id === selectedMetric);
  const query = usePlatformMetrics(group.id, selectedMetric, range || undefined);
  const metric = query.data?.metrics.find((entry) => entry.id === selectedMetric);
  const series = metric?.availability === "available" && descriptor ? platformSeries(metric, descriptor.label) : [];
  const age = metric?.freshness?.collectionAgeSeconds;

  return (
    <Card className="min-w-0">
      <CardHeader>
        <h2 className="text-lg font-semibold">{group.label}</h2>
        {group.id === "health-recovery" && <p className="text-sm text-muted-foreground">Counts represent observations. A missing sample leaves activity unknown.</p>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
          <Field label="Metric" value={selectedMetric} onChange={setSelectedMetric}>
            {group.metrics.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </Field>
          <Field label="Time range" value={String(range)} onChange={(value) => setRange(Number(value))}>
            {platformRanges.map(([ms, label]) => <option key={ms} value={ms}>{label}</option>)}
          </Field>
        </div>
        {query.isError ? <StatusPanel reason={query.error} /> : query.isPending ? <Loading label={`Loading ${descriptor?.label ?? "metric"}`} /> :
          !descriptor || !series.length ? <StatusPanel reason={metric?.availability ?? "empty"} /> :
          <>
            {range > 0 ? <MetricChart key={selectedMetric} metric={descriptor} series={series} cadenceMs={platformStepSeconds(range) * 1000} clockLabel="Evaluated" />
              : <Values metric={descriptor} series={series} clockLabel="Evaluated" emphasize />}
          </>}
        {!query.isError && age != null && <p className="text-xs text-muted-foreground">Collection age {formatMetric(age, "seconds")}</p>}
      </CardContent>
    </Card>
  );
}

function Platform() {
  const [active, setActive] = useState<PlatformGroup>("overview");
  return (
    <Tabs value={active} onValueChange={(value) => setActive(value as PlatformGroup)} activationMode="manual" className="min-w-0 gap-4">
      <TabsList aria-label="Platform metric groups" variant="line" className="h-auto! w-full flex-wrap justify-start gap-x-3 gap-y-2 border-b pb-2">
        {PLATFORM_GROUPS.map((group) => <TabsTrigger key={group.id} value={group.id} className="h-8 flex-none px-2 text-xs sm:text-sm">{group.label}</TabsTrigger>)}
      </TabsList>
      {PLATFORM_GROUPS.map((group) => (
        <TabsContent key={group.id} value={group.id} className="min-w-0">
          {active === group.id && (group.id === "overview" ? <PlatformOverview /> : <PlatformDetail key={group.id} group={group} />)}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function DeploymentMeasurements({ projectId, deploymentId }: { projectId: string; deploymentId: string }) {
  const overview = useDeploymentOverview(projectId, deploymentId);
  const [range, setRange] = useState(0);
  const [currentMetric, setCurrentMetric] = useState<string>(DEPLOYMENT_CURRENT[0].id);
  const [historyMetric, setHistoryMetric] = useState<string>(DEPLOYMENT_HISTORY[0].id);
  const historyEnabled = overview.data?.history.enabled === true;
  const effectiveRange = historyEnabled ? range : 0;
  const allowedOverview = !overview.isError && !!overview.data &&
    (effectiveRange > 0 || overview.data.availability === "available");
  const choices = effectiveRange ? DEPLOYMENT_HISTORY : DEPLOYMENT_CURRENT;
  const metricId = effectiveRange ? historyMetric : currentMetric;
  const descriptor = choices.find((metric) => metric.id === metricId);
  const query = useDeploymentMetric(
    allowedOverview ? projectId : "", allowedOverview ? deploymentId : "", metricId, effectiveRange || undefined,
  );
  const segments = query.data?.segments.map((segment, index) => ({
    label: effectiveRange ? `Segment ${index + 1}` : descriptor?.label ?? "Current value",
    points: segment.points,
  })) ?? [];
  const lastObserved = overview.data?.latestObservationMs;

  return (
    <Card className="min-w-0">
      <CardHeader className="border-b border-border/70">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Resource measurements</h3>
          {overview.isError || !overview.data ? null : <Badge variant="outline">{monitoringMessage(overview.data.availability).title}</Badge>}
        </div>
        {!overview.isError && lastObserved != null && <p className="text-xs text-muted-foreground">
          Last observed <time dateTime={new Date(lastObserved).toISOString()}>{timestamp(lastObserved)}</time>
        </p>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">
        {overview.isError ? <StatusPanel reason={overview.error} /> : overview.isPending ? <Loading label="Loading deployment monitoring" /> :
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
              <Field label="Time range" value={String(effectiveRange)} onChange={(value) => setRange(Number(value))}>
                {deploymentRanges.filter(([ms]) => ms === 0 || historyEnabled).map(([ms, label]) => <option key={ms} value={ms}>{label}</option>)}
              </Field>
              <Field label="Resource metric" value={metricId} onChange={effectiveRange ? setHistoryMetric : setCurrentMetric}>
                {choices.map((metric) => <option key={metric.id} value={metric.id}>{metric.label}</option>)}
              </Field>
            </div>
            {!allowedOverview ? <StatusPanel reason={overview.data?.availability ?? "unknown"} /> :
              query.isError ? <StatusPanel reason={query.error} /> : query.isPending ? <Loading label="Loading resource metric" /> :
              !descriptor || query.data?.status === "empty" || !segments.length ? <StatusPanel reason={overview.data?.availability === "available" ? "empty" : overview.data?.availability ?? "empty"} /> :
              effectiveRange > 0
                ? <MetricChart key={metricId} metric={descriptor} series={segments} cadenceMs={10_000} clockLabel="Collected" />
                : <Values metric={descriptor} series={segments} clockLabel="Collected" emphasize />}
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              {historyEnabled
                ? <p>History retains up to 20 minutes in memory and clears on collector restart.</p>
                : <p>Deployment history is disabled.</p>}
              {metricId === "infra.container_cpu_ratio" && <p>CPU is measured as a percentage of one logical core and can exceed 100%.</p>}
              <p>Network receive and transmit rates are unsupported.</p>
            </div>
          </>}
      </CardContent>
    </Card>
  );
}

function Deployments() {
  const [selectedProject, setSelectedProject] = useState("");
  const [selectedDeployment, setSelectedDeployment] = useState("");
  const projects = useMonitoringProjects();
  const projectId = !projects.isError && projects.data?.some(({ id }) => id === selectedProject) ? selectedProject : "";
  const deployments = useMonitoringDeployments(projectId);
  const deploymentId = !deployments.isError && deployments.data?.some(({ id }) => id === selectedDeployment) ? selectedDeployment : "";

  return (
    <section aria-labelledby="deployment-resources-heading" className="min-w-0 space-y-4">
      <Card>
        <CardHeader>
          <h2 id="deployment-resources-heading" className="text-lg font-semibold">Deployment resources</h2>
          <p className="text-sm text-muted-foreground">Choose a project and deployment in the active workspace.</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
            <Field label="Project" value={projectId} onChange={(id) => { setSelectedProject(id); setSelectedDeployment(""); }} disabled={projects.isPending || projects.isError}>
              <option value="">Select a project</option>
              {projects.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Field>
            <Field label="Deployment" value={deploymentId} onChange={setSelectedDeployment} disabled={!projectId || deployments.isPending || deployments.isError}>
              <option value="">Select a deployment</option>
              {deployments.data?.map(({ id, status, createdAt }) => (
                <option key={id} value={id}>{status} · {timestamp(new Date(createdAt).getTime())}</option>
              ))}
            </Field>
          </div>
          {projects.isError ? <StatusPanel reason={projects.error} /> : projects.isPending ? <Loading label="Loading projects" /> :
            !projects.data?.length ? <p role="status" className="text-sm text-muted-foreground">No projects in this workspace.</p> :
            projectId && (deployments.isError ? <StatusPanel reason={deployments.error} /> : deployments.isPending ? <Loading label="Loading deployments" /> :
              !deployments.data?.length ? <p role="status" className="text-sm text-muted-foreground">No deployments in this project.</p> : null)}
        </CardContent>
      </Card>
      {projectId && deploymentId && <DeploymentMeasurements key={`${projectId}:${deploymentId}`} projectId={projectId} deploymentId={deploymentId} />}
    </section>
  );
}

export function MonitoringDashboard() {
  const { activeWorkspace } = useDashboard();
  const [scope, setScope] = useState("platform");
  return (
    <div className="min-w-0 space-y-5 pb-6">
      <header className="flex flex-wrap items-center gap-3 border-b pb-5">
        <div className="grid size-10 shrink-0 place-items-center rounded-lg border border-blue-500/20 bg-blue-500/10 text-blue-700 dark:text-blue-300">
          <ChartNoAxesCombined aria-hidden="true" className="size-5" />
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">Monitoring</h1>
          <p className="mt-1 text-sm text-muted-foreground">Platform signals and deployment resource measurements.</p>
        </div>
      </header>
      <Tabs value={scope} onValueChange={setScope} activationMode="manual" className="min-w-0 gap-5">
        <TabsList aria-label="Monitoring scope" className="h-auto! max-w-full flex-wrap items-stretch justify-start">
          <TabsTrigger value="platform" className="h-8 flex-none px-2.5 text-xs sm:text-sm"><Server aria-hidden="true" />Platform</TabsTrigger>
          <TabsTrigger value="deployment" className="h-8 flex-none px-2.5 text-xs sm:text-sm"><Layers3 aria-hidden="true" />Deployment resources</TabsTrigger>
        </TabsList>
        <TabsContent value="platform" className="min-w-0">{scope === "platform" && <Platform />}</TabsContent>
        <TabsContent value="deployment" className="min-w-0">
          {scope === "deployment" && (activeWorkspace ? <Deployments key={activeWorkspace.id} /> :
            <StatusPanel reason="missing_workspace" />)}
        </TabsContent>
      </Tabs>
    </div>
  );
}
