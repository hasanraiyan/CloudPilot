import {
  Activity,
  Bell,
  Box,
  Cpu,
  MemoryStick,
  GitBranch,
  LayoutDashboard,
  MessageCircle,
  MoreHorizontal,
  Settings,
  Terminal,
} from "lucide-react";

export function HeroPreview() {
  return (
    <div
      className="relative mx-auto w-full max-w-[520px]"
      aria-label="Illustrative CloudPilot dashboard preview"
    >
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-[0_28px_90px_-48px_rgba(24,24,27,0.48)] dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex h-10 items-center justify-between border-b border-zinc-200 px-3 dark:border-zinc-800">
          <div className="flex gap-1.5">
            <span className="size-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
            <span className="size-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
            <span className="size-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          </div>
          <span className="rounded border border-zinc-200 px-2 py-1 font-mono text-[8px] text-zinc-500 dark:border-zinc-800">
            ILLUSTRATIVE PREVIEW
          </span>
        </div>
        <div className="grid min-h-[390px] grid-cols-[42px_minmax(0,1fr)] sm:grid-cols-[116px_minmax(0,1fr)]">
          <aside className="border-r border-zinc-200 p-1.5 dark:border-zinc-800 sm:p-3">
            <div className="mb-5 flex items-center gap-2 px-1">
              <span className="grid size-6 place-items-center rounded-md bg-zinc-950 text-white dark:bg-white dark:text-zinc-950">
                <Box className="size-3" />
              </span>
              <span className="hidden text-[10px] font-semibold sm:block">Acme Cloud</span>
            </div>
            {([
              [LayoutDashboard, "Overview"],
              [GitBranch, "Deployments"],
              [Activity, "Monitoring"],
              [Terminal, "Logs"],
              [MessageCircle, "AI Assistant"],
              [Settings, "Settings"],
            ] as const).map(([Icon, label], index) => (
              <div
                key={label}
                className={`mb-1 flex h-8 items-center gap-2 rounded-md px-2 text-[9px] ${
                  index === 0
                    ? "bg-zinc-100 font-medium text-zinc-900 dark:bg-zinc-900 dark:text-white"
                    : "text-zinc-500"
                }`}
              >
                <Icon aria-hidden="true" className="size-3 shrink-0" />
                <span className="sr-only sm:not-sr-only">{label}</span>
              </div>
            ))}
          </aside>
          <div className="min-w-0 p-3 sm:p-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold">Overview</p>
                <p className="mt-1 text-[8px] text-zinc-500">Illustrative workspace data</p>
              </div>
              <span className="rounded-md border border-zinc-200 px-2 py-1 font-mono text-[8px] text-zinc-500 dark:border-zinc-800">
                sample
              </span>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                ["Builds", "48"],
                ["Healthy", "3 / 3"],
                ["Alerts", "1"],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border border-zinc-200 p-1.5 sm:p-2.5 dark:border-zinc-800">
                  <p className="text-[10px] text-zinc-500">{label}</p>
                  <p className="mt-2 text-[17px] font-semibold tracking-tight">{value}</p>
                </div>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {([
                [Cpu, "CPU", "32%", 32],
                [MemoryStick, "Memory", "4.8 / 8 GB", 60],
              ] as const).map(([Icon, label, value, percent]) => (
                <div key={label} className="rounded-lg border border-zinc-200 p-2 sm:p-3 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                    <span className="flex items-center gap-1 text-[10px] font-medium"><Icon aria-hidden="true" className="size-3 shrink-0" />{label}</span>
                    <span className="font-mono text-[8px] text-zinc-500">{value}</span>
                  </div>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                    <div className="h-full rounded-full bg-blue-500" style={{ width: `${percent}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-[1fr_0.8fr] gap-2">
              <div className="rounded-lg border border-zinc-200 p-2 sm:p-3 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <p className="text-[9px] font-medium">Container health</p>
                  <MoreHorizontal className="size-3 text-zinc-400" />
                </div>
                {["api", "worker", "web"].map((service) => (
                  <div key={service} className="mt-2 flex flex-wrap items-center justify-between gap-x-1 text-[8px]">
                    <span className="flex items-center gap-2"><span className="size-1.5 rounded-full bg-emerald-500" />{service}</span>
                    <span className="font-mono text-zinc-400">healthy</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-zinc-200 p-2 sm:p-3 dark:border-zinc-800">
                <p className="text-[9px] font-medium">Recent deployments</p>
                {[
                  ["Build #48", "Healthy"],
                  ["Build #47", "Stopped"],
                  ["Build #46", "Failed"],
                ].map(([build, status]) => (
                  <div key={build} className="mt-2 flex flex-wrap items-center justify-between gap-x-1 text-[8px]">
                    <span>{build}</span>
                    <span className="font-mono text-zinc-500">{status}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg border border-zinc-200 p-2 sm:p-3 dark:border-zinc-800">
              <span className="flex items-center gap-1.5 text-[9px] font-medium">
                <Bell aria-hidden="true" className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
                API health check failed
              </span>
              <span className="font-mono text-[8px] text-amber-700 dark:text-amber-400">Acknowledged</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
