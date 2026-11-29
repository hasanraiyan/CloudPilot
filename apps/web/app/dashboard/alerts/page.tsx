import { Suspense } from "react";
import { AlertsDashboard } from "@/components/dashboard/alerts-dashboard";
import { DashboardPageShell } from "@/components/dashboard/page-shell";

export const instant = false;

export default function AlertsPage() {
  return (
    <DashboardPageShell breadcrumb="Alerts">
      <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading alerts…</p>}>
        <AlertsDashboard />
      </Suspense>
    </DashboardPageShell>
  );
}
