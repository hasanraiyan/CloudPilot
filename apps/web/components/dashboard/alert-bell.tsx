"use client";

import { useState } from "react";
import { ArrowRight, Bell, Check } from "lucide-react";
import Link from "next/link";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useDashboard } from "./dashboard-provider";
import { useAlertIncidents, useAlertOverview } from "./alerts-data";
import { alertError, categoryLabel, recentUnresolved, severityLabel, stateLabel, unresolvedCount, type AlertScope } from "./alerts-model";

const previewLimit = 5;
const compactCount = new Intl.NumberFormat("en", { notation: "compact" });

export function AlertBell() {
  const { user, activeWorkspace, switchingWorkspace } = useDashboard();
  return <ScopedBell key={JSON.stringify([user?.id, activeWorkspace?.id])}
    workspaceId={activeWorkspace?.id ?? ""} switching={switchingWorkspace} />;
}

function ScopedBell({ workspaceId, switching }: { workspaceId: string; switching: boolean }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<AlertScope>("workspace");
  const overview = useAlertOverview(scope);
  const total = overview.data ? unresolvedCount(overview.data) : undefined;
  const loadPreview = open && !switching && total !== undefined && total > 0;
  const active = useAlertIncidents(scope, { state: "ACTIVE" }, null, loadPreview, previewLimit);
  const acknowledged = useAlertIncidents(scope, { state: "ACKNOWLEDGED" }, null, loadPreview, previewLimit);
  const error = alertError(overview.error ?? active.error ?? acknowledged.error);
  const items = recentUnresolved([...(active.data?.items ?? []), ...(acknowledged.data?.items ?? [])], previewLimit);
  const query = new URLSearchParams();
  if (scope === "platform") query.set("scope", scope);
  if (workspaceId) query.set("workspace", workspaceId);
  function link(id?: string) {
    const params = new URLSearchParams(query);
    if (id) params.set("incident", id);
    return "/dashboard/alerts" + (params.size ? "?" + params : "");
  }
  return (
    <DropdownMenu open={open && !switching} onOpenChange={setOpen}>
      <DropdownMenuTrigger disabled={switching}
        aria-label={total === undefined ? "Alert notifications" : "Alert notifications, " + total.toLocaleString() + " unresolved incidents"}
        className="relative grid size-9 place-items-center rounded-lg text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
        <Bell className="size-4" aria-hidden="true" />
        {total !== undefined && <span aria-hidden="true" title={total.toLocaleString() + " unresolved incidents"}
          className="absolute end-0 top-0 min-w-4 rounded-full bg-blue-700 px-0.5 text-center text-[9px] leading-4 font-semibold text-white tabular-nums dark:bg-blue-600">
          {total >= 1000 ? compactCount.format(total) : total}
        </span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={12} className="w-80 max-w-[calc(100vw-1.5rem)]">
        <DropdownMenuLabel className="flex items-center justify-between gap-3">
          <span>Alert notifications</span>
          {total !== undefined && <span className="text-xs font-normal text-muted-foreground">{total.toLocaleString()} unresolved</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {(["workspace", "platform"] as const).map((option) => (
          <DropdownMenuItem key={option} onSelect={(event) => { event.preventDefault(); setScope(option); }}>
            {option === "workspace" ? "Workspace alerts" : "Platform alerts"}
            {scope === option && <Check aria-label="Selected" className="ms-auto size-4" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {scope === "workspace" && !workspaceId ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">Select a workspace to view its alerts.</p>
        ) : overview.error || (loadPreview && (active.error || acknowledged.error)) ? (
          <div className="px-2 py-3" role="status">
            <p className="text-sm font-medium">{error.title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{error.description}</p>
          </div>
        ) : total === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">No unresolved incidents.</p>
        ) : total === undefined || active.isPending || acknowledged.isPending ? (
          <div className="space-y-2 px-2 py-3" role="status" aria-label="Loading alert notifications"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
        ) : items.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">The incident list has changed. Open Alerts for the latest results.</p>
        ) : items.map((incident) => (
          <DropdownMenuItem asChild key={incident.id}>
            <Link href={link(incident.id)} className="min-w-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{incident.ruleName}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {severityLabel(incident.severity)} · {stateLabel(incident.state)} · {categoryLabel(incident.category)}
                </span>
              </span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link href={link()}>Open Alerts <ArrowRight aria-hidden="true" className="ms-auto size-4" /></Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
