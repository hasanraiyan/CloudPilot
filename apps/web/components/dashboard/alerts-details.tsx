"use client";

import { CircleAlert, CircleCheck, ChevronRight } from "lucide-react";
import { useState, type ReactNode, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useAcknowledgeAlert, useAlertEvents, useAlertIncident, useAlertRule } from "./alerts-data";
import {
  alertError, categoryLabel, comparisonLabel, formatAlertDate, formatAlertValue, isResolvedConflict, severityLabel, stateLabel,
  type AlertScope, type Incident, type IncidentState, type Rule, type Severity,
} from "./alerts-model";

const severityStyle = {
  CRITICAL: "border-red-200 bg-red-50 text-red-800 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-300",
  WARNING: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300",
  INFO: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/70 dark:bg-blue-950/50 dark:text-blue-300",
};

const stateStyle = {
  ACTIVE: "bg-orange-500",
  ACKNOWLEDGED: "bg-blue-500",
  RESOLVED: "bg-emerald-500",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <Badge variant="outline" className={severityStyle[severity]}>{severityLabel(severity)}</Badge>;
}

export function StateBadge({ state }: { state: IncidentState }) {
  return (
    <Badge variant="outline" className="gap-1.5 bg-background font-normal">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${stateStyle[state]}`} />
      {stateLabel(state)}
    </Badge>
  );
}

export function AlertStatus({ title, description, onRetry }: {
  title: string;
  description: string;
  onRetry?: () => void;
}) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-xl border border-dashed bg-card px-4 py-5 text-sm sm:px-5">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title}</p>
        <p className="mt-1 max-w-prose text-muted-foreground">{description}</p>
        {onRetry && <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>Try again</Button>}
      </div>
    </div>
  );
}

export function AlertFailure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <AlertStatus {...alertError(error)} onRetry={onRetry} />;
}

export function AlertLoading({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="space-y-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className="h-12 w-full motion-reduce:animate-none" />)}
    </div>
  );
}

export function AlertPagination({ cursor, next, loading, onPage }: {
  cursor: string | null;
  next: string | null;
  loading: boolean;
  onPage: (cursor: string | null) => void;
}) {
  if (!cursor && !next) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {cursor && <Button type="button" variant="outline" size="sm" onClick={() => onPage(null)}>First page</Button>}
      {next && <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => onPage(next)}>
        Next page <ChevronRight aria-hidden="true" />
      </Button>}
    </div>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2">
      {items.map(([name, value]) => <div key={name} className="min-w-0 bg-background px-3 py-2.5">
        <dt className="text-xs text-muted-foreground">{name}</dt>
        <dd className="mt-0.5 wrap-anywhere font-medium">{value}</dd>
      </div>)}
    </dl>
  );
}

function IncidentFacts({ incident }: { incident: Incident }) {
  const items: [string, ReactNode][] = [
    ["First observed", formatAlertDate(incident.firstObservedAt)],
    ["Last observed", formatAlertDate(incident.lastObservedAt)],
    ["Latest measurement", formatAlertValue(incident.latestValue, incident.latestUnit)],
    ["Occurrences", incident.occurrenceCount.toLocaleString()],
  ];
  if (incident.projectId) items.push(["Project ID", <span key="project" className="font-mono text-xs">{incident.projectId}</span>]);
  if (incident.deploymentId) items.push(["Deployment ID", <span key="deployment" className="font-mono text-xs">{incident.deploymentId}</span>]);
  if (incident.acknowledgedAt) {
    items.push(["Acknowledged", formatAlertDate(incident.acknowledgedAt)]);
    items.push(["Acknowledged by", incident.acknowledgedBy ?? "Account unavailable"]);
  }
  if (incident.resolvedAt) {
    items.push(["Resolved", formatAlertDate(incident.resolvedAt)]);
    if (incident.resolutionReason === "recovered") items.push(["Resolution reason", "Condition recovered"]);
  }
  return <Facts items={items} />;
}

const eventLabel = {
  OPENED: "Opened",
  ACKNOWLEDGED: "Acknowledged",
  RESOLVED: "Resolved",
  UPDATED: "Updated",
};

function IncidentTimeline({ scope, id }: { scope: AlertScope; id: string }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const events = useAlertEvents(scope, id, cursor, true);

  return (
    <section aria-label="Incident timeline" className="space-y-3">
      <h3 className="text-sm font-semibold">Event timeline</h3>
      {events.error ? <>
        <AlertFailure error={events.error} />
        <AlertPagination cursor={cursor} next={null} loading={false} onPage={setCursor} />
      </> : !events.data ? <AlertLoading label="Loading incident events" rows={2} /> : events.data.items.length ? (
        <ol className="ml-1 border-l pl-4">
          {events.data.items.map((event) => (
            <li key={event.id} className="relative min-w-0 pb-4 last:pb-0">
              <span aria-hidden="true" className="absolute top-1.5 -left-[20px] size-2 rounded-full border border-background bg-muted-foreground" />
              <p className="font-medium">{eventLabel[event.type]}</p>
              <time dateTime={event.createdAt} className="text-xs text-muted-foreground">{formatAlertDate(event.createdAt)}</time>
              {event.actorId && <p className="mt-0.5 wrap-anywhere text-xs text-muted-foreground">Actor {event.actorId}</p>}
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted-foreground">No events on this page.</p>}
      {events.data && <AlertPagination cursor={cursor} next={events.data.nextCursor} loading={events.isFetching} onPage={setCursor} />}
    </section>
  );
}

const dialogClass = "max-h-[calc(100dvh-2rem)] overflow-y-auto motion-reduce:animate-none sm:max-w-2xl sm:p-6";

interface DetailProps {
  scope: AlertScope;
  id: string;
  onClose: () => void;
  opener: RefObject<HTMLElement | null>;
}

function restoreFocus(event: Event, opener: RefObject<HTMLElement | null>) {
  if (opener.current?.isConnected) {
    event.preventDefault();
    opener.current.focus();
  }
}

function focusCancel(button: HTMLButtonElement | null) {
  button?.focus();
}

export function AlertIncidentDialog({ scope, id, onClose, opener, canAcknowledge }: DetailProps & { canAcknowledge: boolean }) {
  const detail = useAlertIncident(scope, id, true);
  const acknowledgement = useAcknowledgeAlert(scope, id);
  const [confirming, setConfirming] = useState(false);
  const result = detail.data;
  const conflict = isResolvedConflict(acknowledgement.error);
  const permissionDenied = acknowledgement.error instanceof ApiError && [401, 403].includes(acknowledgement.error.status);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className={dialogClass} onCloseAutoFocus={(event) => restoreFocus(event, opener)}>
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="wrap-anywhere text-lg leading-6">{result?.ruleName ?? "Incident details"}</DialogTitle>
          <DialogDescription>{result ? categoryLabel(result.category) : "Incident observations and event history"}</DialogDescription>
        </DialogHeader>
        {detail.error ? <AlertFailure error={detail.error} /> : !result ? <AlertLoading label="Loading incident details" /> : <>
          <div className="flex flex-wrap gap-2"><SeverityBadge severity={result.severity} /><StateBadge state={result.state} /></div>
          <IncidentFacts incident={result} />
          {conflict ? <AlertStatus title="Incident resolved" description="The incident resolved before acknowledgement could be recorded." /> :
            acknowledgement.error ? <AlertFailure error={acknowledgement.error} /> :
            acknowledgement.isSuccess ? <p role="status" className="flex items-center gap-2 font-medium">
              <CircleCheck aria-hidden="true" className="size-4 text-emerald-600 dark:text-emerald-400" /> Acknowledgement recorded.
            </p> : null}
          {canAcknowledge && result.state === "ACTIVE" && !conflict && !permissionDenied && !acknowledgement.isSuccess && (
            confirming ? <section aria-label="Confirm acknowledgement" className="space-y-3 rounded-lg border bg-muted/35 p-3">
              <div>
                <h3 className="font-semibold">Acknowledge this incident?</h3>
                <p className="mt-1 text-muted-foreground">This records that you reviewed the incident. The underlying condition remains active until it resolves.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={acknowledgement.isPending}
                  ref={focusCancel} onClick={() => setConfirming(false)}>Cancel</Button>
                <Button type="button" disabled={acknowledgement.isPending}
                  onClick={() => acknowledgement.mutate(undefined, { onSuccess: () => setConfirming(false) })}>
                  {acknowledgement.isPending ? "Acknowledging…" : "Confirm acknowledgement"}
                </Button>
              </div>
            </section> : <div><Button type="button" onClick={() => setConfirming(true)}>Acknowledge incident</Button></div>
          )}
          <IncidentTimeline scope={scope} id={id} />
        </>}
      </DialogContent>
    </Dialog>
  );
}

const comparisons = {
  GT: "Greater than",
  GTE: "Greater than or equal to",
  LT: "Less than",
  LTE: "Less than or equal to",
};

const units = {
  ratio: "Ratio",
  percentage: "Percentage",
  count: "Count",
  seconds: "Seconds",
  milliseconds: "Milliseconds",
  connections: "Connections",
  bytes: "Bytes",
  operations_per_second: "Operations per second",
  requests_per_second: "Requests per second",
};

function RuleFacts({ rule }: { rule: Rule }) {
  return <Facts items={[
    ["Threshold", formatAlertValue(rule.threshold, rule.thresholdUnit ?? rule.unit)],
    ["Comparison", rule.comparison ? `${comparisons[rule.comparison]} (${comparisonLabel(rule.comparison)})` : "—"],
    ["Measurement unit", units[rule.unit]],
    ["Recovery threshold", formatAlertValue(rule.recoveryThreshold, rule.thresholdUnit ?? rule.unit)],
    ["Evaluation window", formatAlertValue(rule.windowSeconds, "seconds")],
    ["Required observations", rule.requiredObservations.toLocaleString()],
    ["Recovery observations", rule.recoveryObservations.toLocaleString()],
  ]} />;
}

export function AlertRuleDialog({ scope, id, onClose, opener }: DetailProps) {
  const detail = useAlertRule(scope, id, true);
  const rule = detail.data;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className={dialogClass} onCloseAutoFocus={(event) => restoreFocus(event, opener)}>
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="wrap-anywhere text-lg leading-6">{rule?.name ?? "Alert rule"}</DialogTitle>
          <DialogDescription>{rule ? categoryLabel(rule.category) : "Rule configuration"}</DialogDescription>
        </DialogHeader>
        {detail.error ? <AlertFailure error={detail.error} /> : !rule ? <AlertLoading label="Loading alert rule" /> : <>
          <div className="flex flex-wrap gap-2">
            <SeverityBadge severity={rule.severity} />
            <Badge variant="outline">{rule.enabled ? "Enabled" : "Disabled"}</Badge>
          </div>
          {rule.description && <p className="wrap-anywhere whitespace-pre-wrap text-muted-foreground">{rule.description}</p>}
          <RuleFacts rule={rule} />
        </>}
      </DialogContent>
    </Dialog>
  );
}
