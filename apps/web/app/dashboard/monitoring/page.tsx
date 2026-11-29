import { DashboardPageShell } from "@/components/dashboard/page-shell";
import { MonitoringDashboard } from "@/components/dashboard/monitoring-dashboard";

// Private monitoring content renders after the dashboard session resolves.
export const instant = false;

export default function MonitoringPage() {
  return (
    <DashboardPageShell breadcrumb="Monitoring">
      <MonitoringDashboard />
    </DashboardPageShell>
  );
}
