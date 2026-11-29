"use client";

import {
  Activity, Bell, ChevronRight, CircleCheck, CircleDot, Clock3, Globe2, Info, Layers3, RefreshCw, TriangleAlert,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAlertIncidents, useAlertOverview, useAlertRules } from "./alerts-data";
import {
  AlertFailure, AlertIncidentDialog, AlertLoading, AlertPagination, AlertRuleDialog, AlertStatus, SeverityBadge, StateBadge,
} from "./alerts-details";
import {
  canAcknowledge, CATEGORIES, categoryLabel, dateFilter, formatAlertDate, formatAlertValue, isAlertId,
  SEVERITIES, severityLabel, STATES, stateLabel,
  type AlertFilters, type AlertScope, type Category, type Incident, type IncidentState, type Overview, type Rule, type Severity,
} from "./alerts-model";
import { useDashboard } from "./dashboard-provider";
import { useMonitoringDeployments, useMonitoringProjects } from "./monitoring-data";

const inputClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-sm font-normal text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60";

const countItems = [
  { key: "active", label: "Active", icon: Activity, tone: "text-orange-700 dark:text-orange-400" },
  { key: "acknowledged", label: "Acknowledged", icon: CircleDot, tone: "text-blue-700 dark:text-blue-400" },
  { key: "resolved", label: "Resolved", icon: CircleCheck, tone: "text-emerald-700 dark:text-emerald-400" },
  { key: "unresolvedCritical", label: "Unresolved critical", icon: TriangleAlert, tone: "text-red-700 dark:text-red-400" },
  { key: "unresolvedWarning", label: "Unresolved warning", icon: TriangleAlert, tone: "text-amber-700 dark:text-amber-400" },
  { key: "unresolvedInfo", label: "Unresolved info", icon: Info, tone: "text-sky-700 dark:text-sky-400" },
] as const;

function OverviewCards({ counts }: { counts?: Overview["counts"] }) {
  return (
    <dl aria-label="Incident overview" aria-busy={!counts} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
      {countItems.map(({ key, label, icon: Icon, tone }) => (
        <div key={key} className="min-w-0 rounded-xl border bg-card p-3 sm:p-4">
          <dt className="flex items-start gap-2 text-xs leading-4 font-medium text-muted-foreground">
            <Icon aria-hidden="true" className={`size-4 shrink-0 ${tone}`} /> {label}
          </dt>
          <dd className="mt-2 text-2xl leading-none font-semibold tracking-tight tabular-nums">
            {counts ? counts[key].toLocaleString() : <Skeleton className="h-6 w-12 motion-reduce:animate-none" />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SelectField({ label, value, onChange, children, disabled }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium">
      {label}
      <select className={inputClass} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
        {children}
      </select>
    </label>
  );
}

function WorkspaceFields({ filters, onChange }: { filters: AlertFilters; onChange: (filters: AlertFilters) => void }) {
  const projects = useMonitoringProjects();
  const deployments = useMonitoringDeployments(filters.projectId ?? "");
  const projectLabel = projects.error ? "Projects unavailable" : projects.isPending ? "Loading projects…" : "All projects";
  const deploymentLabel = !filters.projectId ? "Choose a project first" : deployments.error ?
    "Deployments unavailable" : deployments.isPending ? "Loading deployments…" : "All deployments";

  return <>
    <SelectField label="Project" value={filters.projectId ?? ""} disabled={!projects.data} onChange={(projectId) => {
      onChange({ ...filters, projectId: projectId || undefined, deploymentId: undefined });
    }}>
      <option value="">{projectLabel}</option>
      {projects.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </SelectField>
    <SelectField label="Deployment" value={filters.deploymentId ?? ""} disabled={!deployments.data} onChange={(deploymentId) => {
      onChange({ ...filters, deploymentId: deploymentId || undefined });
    }}>
      <option value="">{deploymentLabel}</option>
      {deployments.data?.map(({ id, status, createdAt }) => (
        <option key={id} value={id}>{status} · {formatAlertDate(createdAt)} · {id.slice(0, 8)}</option>
      ))}
    </SelectField>
  </>;
}

function DateField({ label, value, onChange, invalid }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  return <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium">
    {label}
    <input className={inputClass} type="date" value={value} min="0001-01-01" max="9999-12-31"
      onChange={(event) => onChange(event.target.value)}
      aria-invalid={invalid} aria-describedby={invalid ? "alert-date-range-error" : undefined} />
  </label>;
}

function AlertFiltersPanel({ workspace, filters, onChange, from, to, onFrom, onTo, invalid, clear }: {
  workspace: boolean;
  filters: AlertFilters;
  onChange: (filters: AlertFilters) => void;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  invalid: boolean;
  clear: () => void;
}) {
  const [showFilters, setShowFilters] = useState(false);
  const fieldsId = useId();
  const applied = Object.values(filters).filter(Boolean).length + Number(!!from) + Number(!!to);
  return (
    <section aria-label="Incident filters" className="space-y-3 rounded-xl border bg-card p-3.5 sm:p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="hidden text-sm font-semibold sm:block">Incident filters</h2>
        <Button type="button" variant="ghost" size="sm" className="sm:hidden" aria-controls={fieldsId}
          aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          {showFilters ? "Hide filters" : "Show filters"}{applied > 0 && ` (${applied} applied)`}
        </Button>
        <Button type="button" variant="ghost" size="sm" className={showFilters || applied ? "" : "hidden sm:inline-flex"} onClick={clear}>
          Clear filters
        </Button>
      </div>
      <div id={fieldsId} className={`${showFilters ? "grid" : "hidden sm:grid"} grid-cols-1 gap-3 min-[375px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4`}>
        <SelectField label="Severity" value={filters.severity ?? ""} onChange={(severity) => onChange({ ...filters, severity: (severity || undefined) as Severity | undefined })}>
          <option value="">All severities</option>
          {SEVERITIES.map((value) => <option key={value} value={value}>{severityLabel(value)}</option>)}
        </SelectField>
        <SelectField label="State" value={filters.state ?? ""} onChange={(state) => onChange({ ...filters, state: (state || undefined) as IncidentState | undefined })}>
          <option value="">All states</option>
          {STATES.map((value) => <option key={value} value={value}>{stateLabel(value)}</option>)}
        </SelectField>
        <SelectField label="Category" value={filters.category ?? ""} onChange={(category) => onChange({ ...filters, category: (category || undefined) as Category | undefined })}>
          <option value="">All categories</option>
          {CATEGORIES.map((value) => <option key={value} value={value}>{categoryLabel(value)}</option>)}
        </SelectField>
        {workspace && <WorkspaceFields filters={filters} onChange={onChange} />}
        <DateField label="Observed from (UTC)" value={from} onChange={onFrom} invalid={invalid} />
        <DateField label="Observed before (UTC)" value={to} onChange={onTo} invalid={invalid} />
      </div>
      {invalid && <p id="alert-date-range-error" role="alert" className="text-sm text-destructive">Choose valid dates with the start before the end.</p>}
    </section>
  );
}

type OpenItem = (id: string, event: MouseEvent<HTMLButtonElement>) => void;

function IncidentItems({ items, open }: { items: Incident[]; open: OpenItem }) {
  return <>
    <ul aria-label="Incidents" className="divide-y rounded-xl border bg-card lg:hidden">
      {items.map((incident) => (
        <li key={incident.id} className="min-w-0">
          <button type="button" onClick={(event) => open(incident.id, event)}
            className="block w-full min-w-0 rounded-lg px-3.5 py-3 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <span className="flex items-start justify-between gap-2">
              <span className="wrap-anywhere font-medium">{incident.ruleName}</span>
              <ChevronRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">{categoryLabel(incident.category)}</span>
            <span className="mt-2 flex flex-wrap items-center gap-1.5">
              <SeverityBadge severity={incident.severity} /><StateBadge state={incident.state} />
            </span>
            <time dateTime={incident.lastObservedAt} className="mt-2 block text-xs text-muted-foreground">Last observed {formatAlertDate(incident.lastObservedAt)}</time>
          </button>
        </li>
      ))}
    </ul>
    <div className="hidden overflow-hidden rounded-xl border bg-card lg:block">
      <table className="w-full table-fixed border-collapse text-left text-sm">
        <caption className="sr-only">Incidents</caption>
        <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
          <tr><th scope="col" className="w-[32%] px-4 py-3 font-medium">Incident</th>
            <th scope="col" className="w-[17%] px-2 font-medium">Severity</th>
            <th scope="col" className="w-[21%] px-2 font-medium">State</th>
            <th scope="col" className="px-2 font-medium">Last observed</th>
            <th scope="col" className="w-14"><span className="sr-only">Incident details</span></th></tr>
        </thead>
        <tbody className="divide-y">
          {items.map((incident) => (
            <tr key={incident.id} className="hover:bg-muted/30">
              <th scope="row" className="px-4 py-3 font-medium">
                <span className="block wrap-anywhere">{incident.ruleName}</span>
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{categoryLabel(incident.category)}</span>
              </th>
              <td className="px-2"><SeverityBadge severity={incident.severity} /></td>
              <td className="px-2"><StateBadge state={incident.state} /></td>
              <td className="px-2 text-xs text-muted-foreground">
                <time dateTime={incident.lastObservedAt}>{formatAlertDate(incident.lastObservedAt)}</time>
              </td>
              <td className="pl-1">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Open incident: ${incident.ruleName}`}
                  onClick={(event) => open(incident.id, event)}><ChevronRight aria-hidden="true" /></Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </>;
}

function RuleItems({ items, open }: { items: Rule[]; open: OpenItem }) {
  return (
    <ul aria-label="Alert rules" className="divide-y rounded-xl border bg-card">
      {items.map((rule) => (
        <li key={rule.id} className="min-w-0">
          <button type="button" onClick={(event) => open(rule.id, event)}
            className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg p-3.5 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto_auto]">
            <span className="min-w-0 space-y-1">
              <span className="block wrap-anywhere font-medium">{rule.name}</span>
              <span className="block text-xs text-muted-foreground">{categoryLabel(rule.category)}</span>
              {rule.description && <span className="line-clamp-2 wrap-anywhere text-sm text-muted-foreground">{rule.description}</span>}
            </span>
            <span className="hidden text-sm text-muted-foreground lg:block">{formatAlertValue(rule.threshold, rule.thresholdUnit ?? rule.unit)}</span>
            <span className="col-start-1 row-start-2 flex flex-wrap gap-1.5 lg:col-start-auto lg:row-start-auto">
              <SeverityBadge severity={rule.severity} /><Badge variant="outline">{rule.enabled ? "Enabled" : "Disabled"}</Badge>
            </span>
            <ChevronRight aria-hidden="true" className="col-start-2 row-start-1 size-4 shrink-0 text-muted-foreground lg:col-start-auto lg:row-start-auto" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function ScopeButton({ scope, active, onChange }: { scope: AlertScope; active: boolean; onChange: (scope: AlertScope) => void }) {
  const Icon = scope === "workspace" ? Layers3 : Globe2;
  return <Button type="button" variant={active ? "outline" : "ghost"} aria-pressed={active} className="h-8"
    onClick={() => onChange(scope)}><Icon aria-hidden="true" /> {scope === "workspace" ? "Workspace" : "Platform"}</Button>;
}

function changeAlertUrl(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  Object.entries(values).forEach(([key, value]) => {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  });
  window.history.replaceState(null, "", url);
}

function ScopeDashboard({ scope, incidentId, role, workspaceId }: {
  scope: AlertScope;
  incidentId: string | null;
  role: string | undefined;
  workspaceId: string;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const [filters, setFilters] = useState<AlertFilters>({});
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [ruleCursor, setRuleCursor] = useState<string | null>(null);
  const [tab, setTab] = useState<"incidents" | "rules">("incidents");
  const [ruleId, setRuleId] = useState<string | null>(null);
  const fromTimestamp = dateFilter(from);
  const toTimestamp = dateFilter(to);
  const invalidRange = Boolean((from && !fromTimestamp) || (to && !toTimestamp) ||
    (fromTimestamp && toTimestamp && fromTimestamp >= toTimestamp));
  const queryFilters: AlertFilters = { ...filters, from: fromTimestamp, to: toTimestamp };
  const filtered = Object.values(queryFilters).some(Boolean);

  const base = useAlertOverview(scope);
  const accessible = !!base.data;
  const specific = useAlertOverview(scope, queryFilters, accessible && filtered && !invalidRange);
  const overview = filtered ? specific : base;
  const incidents = useAlertIncidents(scope, queryFilters, cursor, accessible && tab === "incidents" && !invalidRange);
  const rules = useAlertRules(scope, filters.projectId, ruleCursor, accessible && tab === "rules");

  function changeFilters(next: AlertFilters) {
    if (next.projectId !== filters.projectId) setRuleCursor(null);
    setFilters(next);
    setCursor(null);
  }

  function clearFilters() {
    changeFilters({});
    setFrom("");
    setTo("");
  }

  const openIncident: OpenItem = (id, event) => {
    opener.current = event.currentTarget;
    changeAlertUrl({ incident: id, workspace: workspaceId || null });
  };

  const openRule: OpenItem = (id, event) => {
    opener.current = event.currentTarget;
    setRuleId(id);
  };

  if (scope === "workspace" && !workspaceId) return (
    <AlertStatus title="Choose a workspace" description="Select an active workspace to view its incidents and alert rules." />
  );
  if (base.error) return <AlertFailure error={base.error} onRetry={() => void base.refetch()} />;
  if (!accessible) return <OverviewCards />;

  const refreshing = overview.isFetching || (tab === "incidents" ? incidents.isFetching : rules.isFetching);
  function refresh() {
    if (!invalidRange) void overview.refetch();
    if (tab === "incidents" && !invalidRange) void incidents.refetch();
    if (tab === "rules") void rules.refetch();
  }

  return (
    <div className="space-y-4">
      {invalidRange ? null : overview.error ? <AlertFailure error={overview.error} /> : <OverviewCards counts={overview.data?.counts} />}
      <AlertFiltersPanel workspace={scope === "workspace"} filters={filters} onChange={changeFilters} from={from} to={to}
        onFrom={(value) => { setFrom(value); setCursor(null); }} onTo={(value) => { setTo(value); setCursor(null); }}
        invalid={invalidRange} clear={clearFilters} />
      <Tabs value={tab} onValueChange={(value) => setTab(value === "rules" ? "rules" : "incidents")} className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Alert data" className="bg-muted/80">
            <TabsTrigger value="incidents"><Activity aria-hidden="true" /> Incidents</TabsTrigger>
            <TabsTrigger value="rules"><Clock3 aria-hidden="true" /> Alert rules</TabsTrigger>
          </TabsList>
          <Button type="button" variant="outline" size="lg" onClick={refresh} disabled={refreshing || (invalidRange && tab === "incidents")}>
            <RefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
        <TabsContent value="incidents" className="space-y-3">
          {invalidRange ? null : incidents.error ? <AlertFailure error={incidents.error} /> :
            !incidents.data ? <AlertLoading label="Loading incidents" /> :
            incidents.data.items.length ? <IncidentItems items={incidents.data.items} open={openIncident} /> :
            <AlertStatus title="No matching incidents" description="Change the filters or check a different workspace or scope." />}
          <AlertPagination cursor={cursor} next={incidents.data?.nextCursor ?? null} loading={incidents.isFetching} onPage={setCursor} />
        </TabsContent>
        <TabsContent value="rules" className="space-y-3">
          {rules.error ? <AlertFailure error={rules.error} /> :
            !rules.data ? <AlertLoading label="Loading alert rules" /> :
            rules.data.items.length ? <RuleItems items={rules.data.items} open={openRule} /> :
            <AlertStatus title="No matching alert rules" description="There are no alert rules for this scope and project." />}
          <AlertPagination cursor={ruleCursor} next={rules.data?.nextCursor ?? null} loading={rules.isFetching} onPage={setRuleCursor} />
        </TabsContent>
      </Tabs>
      {incidentId && <AlertIncidentDialog key={incidentId} scope={scope} id={incidentId} opener={opener}
        canAcknowledge={canAcknowledge(scope, role, accessible)}
        onClose={() => changeAlertUrl({ incident: null, workspace: null })} />}
      {ruleId && !incidentId && <AlertRuleDialog key={ruleId} scope={scope} id={ruleId} opener={opener} onClose={() => setRuleId(null)} />}
    </div>
  );
}

export function AlertsDashboard() {
  const { activeWorkspace, user } = useDashboard();
  const search = useSearchParams();
  const scope = search.get("scope") === "platform" ? "platform" : "workspace";
  const workspaceId = activeWorkspace?.id ?? "";
  const [initialWorkspace] = useState(workspaceId);
  const incidentParam = search.get("incident");
  const selectedWorkspace = search.get("workspace") ?? initialWorkspace;
  const incidentId = isAlertId(incidentParam) && selectedWorkspace === workspaceId ? incidentParam.toLowerCase() : null;

  function selectScope(next: AlertScope) {
    if (next === scope) return;
    changeAlertUrl({ scope: next === "platform" ? "platform" : null, incident: null, workspace: null });
  }

  return (
    <div className="min-w-0 space-y-5 pb-6">
      <header className="flex flex-col gap-3 border-b pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2.5 text-2xl leading-tight font-semibold tracking-tight sm:text-3xl">
            <Bell aria-hidden="true" className="size-5 shrink-0 text-muted-foreground sm:size-6" /> Alerts
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Review incidents, event history, and alert rules.</p>
        </div>
        <div role="group" aria-label="Alert scope" className="flex w-fit max-w-full items-center gap-0.5 rounded-lg bg-muted/80 p-1">
          <ScopeButton scope="workspace" active={scope === "workspace"} onChange={selectScope} />
          <ScopeButton scope="platform" active={scope === "platform"} onChange={selectScope} />
        </div>
      </header>
      <ScopeDashboard key={`${user?.id ?? ""}:${workspaceId}:${scope}`} scope={scope} incidentId={incidentId}
        role={activeWorkspace?.role} workspaceId={workspaceId} />
    </div>
  );
}
