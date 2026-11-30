"use client";

import * as React from "react";
import {
  Cpu,
  MessageCircle,
  Monitor,
  Rocket,
  Terminal,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function SectionHeading({
  kicker,
  title,
  description,
}: {
  kicker: string;
  title: string;
  description: string;
}) {
  return (
    <div className="section-heading">
      <p className="section-kicker">{kicker}</p>
      <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">
        {title}
      </h2>
      <p className="mt-5 max-w-md text-[14px] leading-7 text-zinc-600 dark:text-zinc-400">
        {description}
      </p>
    </div>
  );
}

function CardWrapper({
  children,
  className,
  hover = true,
}: {
  children: React.ReactNode;
  className?: string;
  hover?: boolean;
}) {
  return (
    <article
      className={cn(
        "relative overflow-hidden rounded-xl border border-zinc-200 bg-white text-zinc-950 shadow-sm transition-colors duration-200 hover:border-zinc-300/80 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:hover:border-zinc-700",
        hover && "group",
        className
      )}
    >
      {children}
    </article>
  );
}

function CardHeaderContent({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="px-6 pt-6 pb-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="grid size-8 place-items-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          <Icon className="size-4" />
        </div>
        <p className="text-[10px] font-semibold tracking-wider text-zinc-500 dark:text-zinc-500">
          {subtitle}
        </p>
      </div>
      <h3 className="text-[17px] font-semibold leading-tight">{title}</h3>
    </div>
  );
}

function DeploymentCard() {
  return (
    <CardWrapper className="lg:col-span-6 lg:row-span-2">
      <CardHeaderContent
        icon={Rocket}
        title="Push code. Deploy with confidence."
        subtitle="Deployment"
      />
      <div className="px-6 pb-6">
        <div className="flex items-end justify-between gap-1 h-24">
          {[
            { label: "GitHub", status: "connected" as const },
            { label: "Build", status: "running" as const },
            { label: "Docker", status: "pending" as const },
            { label: "Deploy", status: "idle" as const },
          ].map((step, index) => {
            const isLast = index === 3;
            return (
              <div
                key={step.label}
                className="flex flex-col items-center gap-1.5 relative"
              >
                <div
                  className={cn(
                    "size-8 rounded-full flex items-center justify-center border z-10 shadow-sm transition-colors duration-200 group-hover:scale-110",
                    step.status === "connected"
                      ? "bg-zinc-900 text-white border-zinc-900"
                      : step.status === "running"
                      ? "bg-white text-zinc-950 border-zinc-300 ring-2 ring-zinc-200 animate-pulse"
                      : step.status === "pending"
                      ? "bg-white text-zinc-500 border-zinc-300"
                      : "bg-white text-zinc-400 border-zinc-200",
                    "dark:bg-zinc-950 dark:border-zinc-700"
                  )}
                >
                  <div className="size-1.5 rounded-full bg-current opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
                </div>
                <span
                  className={cn(
                    "text-[9px] font-medium leading-none",
                    step.status === "connected"
                      ? "text-zinc-900 dark:text-zinc-100"
                      : step.status === "running"
                      ? "text-blue-600 dark:text-blue-400"
                      : step.status === "pending"
                      ? "text-zinc-500 dark:text-zinc-500"
                      : "text-zinc-400 dark:text-zinc-500"
                  )}
                >
                  {step.label}
                </span>
                {!isLast && (
                  <svg
                    className="absolute -top-4 left-1/2 -translate-x-1/2 size-1 stroke-zinc-300 dark:stroke-zinc-700"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="18 6 12 12 6 18" />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-5 text-[12px] leading-6 text-zinc-600 dark:text-zinc-400">
          Connect a GitHub repository and CloudPilot builds a Docker image and
          deploys it as a container. Follow builds, releases, and deployment
          status from the dashboard.
        </p>
        <Button
          asChild
          size="sm"
          className="mt-6 w-full text-[12px] font-medium"
        >
          <a href="/signup">Start deploying</a>
        </Button>
      </div>
    </CardWrapper>
  );
}

function ObservabilityCard() {
  return (
    <CardWrapper className="lg:col-span-3 lg:row-span-1">
      <CardHeaderContent
        icon={Monitor}
        title="See everything. Miss nothing."
        subtitle="Observability"
      />
      <div className="px-6 pb-6">
        <div className="h-24 w-full overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 relative">
          <svg
            className="absolute inset-0 w-full h-full stroke-current stroke-zinc-400 dark:stroke-zinc-700"
            viewBox="0 0 400 100"
            preserveAspectRatio="none"
          >
            <polyline
              points="0,60 40,75 80,55 120,70 160,45 200,65 240,50 280,70 320,55 360,65 400,40"
              fill="none"
            />
          </svg>
          <div className="absolute bottom-0 left-0 w-full h-1 bg-gradient-to-r from-zinc-300 via-transparent to-zinc-300 dark:from-zinc-700 dark:via-transparent dark:to-zinc-700" />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {[
            { label: "CPU", value: "32%", Icon: Cpu },
            { label: "Memory", value: "60%", Icon: Monitor },
          ].map(({ label, value, Icon: MetricIcon }) => (
            <div
              key={label}
              className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-800"
            >
              <div className="flex items-center gap-2 mb-1">
                <MetricIcon className="size-3 text-zinc-500 dark:text-zinc-500" />
                <p className="text-[9px] font-medium text-zinc-600 dark:text-zinc-400">
                  {label} utilization
                </p>
              </div>
              <p className="text-[13px] font-mono font-semibold text-zinc-950 dark:text-zinc-100">
                {value}
              </p>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className="size-2 rounded-full bg-emerald-500" />
          <p className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
            All systems operational
          </p>
        </div>
      </div>
    </CardWrapper>
  );
}

function RecoveryCard() {
  return (
    <CardWrapper className="lg:col-span-3 lg:row-span-1">
      <CardHeaderContent
        icon={RefreshCw}
        title="Recover with control."
        subtitle="Recovery"
      />
      <div className="px-6 pb-6">
        <div className="space-y-3">
          {[
            { label: "Incident detected", time: "2:14 PM", status: "active" },
            { label: "Recovery requested", time: "2:15 PM", status: "pending" },
            { label: "Health verified", time: "2:17 PM", status: "idle" },
          ].map((step, index) => {
            const isLast = index === 2;
            return (
              <div
                key={step.label}
                className="flex items-start gap-3 relative pl-4"
              >
                {!isLast && (
                  <svg
                    className="absolute left-0 top-3 -translate-x-1/2 w-px h-4 bg-zinc-300 dark:bg-zinc-700"
                    fill="none"
                    stroke="currentColor"
                  />
                )}
                <div
                  className={cn(
                    "size-5 shrink-0 rounded-full border flex items-center justify-center z-10 shadow-sm",
                    step.status === "active"
                      ? "bg-amber-600 text-white border-amber-600"
                      : step.status === "pending"
                      ? "bg-white text-zinc-950 border-zinc-300"
                      : "bg-white text-zinc-400 border-zinc-200",
                    "dark:bg-zinc-950"
                  )}
                >
                  <div className="size-1 rounded-full bg-current opacity-0 transition-opacity duration-300" />
                </div>
                <div>
                  <p className="text-[12px] font-medium text-zinc-950 dark:text-zinc-100">
                    {step.label}
                  </p>
                  <p className="text-[10px] font-mono text-zinc-500 dark:text-zinc-500">
                    {step.time}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-4 text-[12px] leading-6 text-zinc-600 dark:text-zinc-400">
          Automatic recovery is implemented and disabled by default. It only
          runs where explicitly enabled and when the deployment is eligible.
        </p>
      </div>
    </CardWrapper>
  );
}

function DeploymentLogsCard() {
  const logs = [
    { prefix: "$", text: "prepare-source", result: "repository context ready", color: "text-emerald-400" },
    { prefix: "$", text: "build-container", result: "Docker image built successfully", color: "text-emerald-400" },
    { prefix: "$", text: "deploy", result: "container started on port 8080", color: "text-blue-400" },
    { prefix: "$", text: "health-check", result: "/health returned HTTP 200 · deployment healthy", color: "text-amber-400" },
  ];

  return (
    <CardWrapper className="lg:col-span-3 lg:row-span-1">
      <CardHeaderContent
        icon={Terminal}
        title="Every log. One place."
        subtitle="Deployment logs"
      />
      <div className="px-6 pb-6">
        <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 font-mono text-[9px] text-zinc-300 dark:bg-zinc-950">
          <div className="flex h-6 items-center gap-1.5 border-b border-zinc-800 px-3">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="size-1.5 rounded-full bg-zinc-600"
              />
            ))}
            <span className="ml-2 text-zinc-500">cloudpilot/deploy</span>
          </div>
          <div className="space-y-2 p-3 max-h-24 overflow-y-auto">
            {logs.map((log, index) => (
              <div key={index} className="flex items-start gap-2">
                <span className={cn(log.color, "shrink-0")}>{log.prefix}</span>
                <span className="text-zinc-400">{log.text}</span>
                <span className="ml-2 text-zinc-500">→</span>
                <span className="ml-1 text-zinc-400">{log.result}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </CardWrapper>
  );
}

function AIAssistanceCard() {
  return (
    <CardWrapper className="lg:col-span-3 lg:row-span-1">
      <CardHeaderContent
        icon={MessageCircle}
        title="Your AI DevOps companion."
        subtitle="AI assistance"
      />
      <div className="px-6 pb-6">
        <div className="space-y-3">
          <div className="ml-auto max-w-[80%] rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">You</p>
            <p className="mt-1 text-[12px] leading-5 text-zinc-950 dark:text-zinc-100">
              What should I check before deploying a new Docker image?
            </p>
          </div>
          <div className="max-w-[80%] rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">CloudPilot AI</p>
            <p className="mt-1 text-[12px] leading-5 text-zinc-950 dark:text-zinc-100">
              Confirm the image builds from the intended commit, check the
              container port and environment variables, then verify that the
              health endpoint returns HTTP 200 after deployment.
            </p>
          </div>
        </div>
        <p className="mt-4 text-[11px] leading-5 text-zinc-500 dark:text-zinc-500">
          Conversational deployment guidance and general DevOps help powered by
          Persona AI. Infrastructure-aware tools remain pending verification.
          GitHub sign-in required for the dedicated assistant.
        </p>
      </div>
    </CardWrapper>
  );
}

function DeploymentLifecycleCard() {
  const releases = [
    { version: "v2.4.0", status: "healthy", date: "2 hours ago" },
    { version: "v2.3.1", status: "healthy", date: "1 day ago" },
    { version: "v2.3.0", status: "rolled-back", date: "3 days ago" },
    { version: "v2.2.0", status: "healthy", date: "1 week ago" },
  ];

  return (
    <CardWrapper className="lg:col-span-6 lg:row-span-1">
      <CardHeaderContent
        icon={Rocket}
        title="Manage every release."
        subtitle="Deployment lifecycle"
      />
      <div className="px-6 pb-6">
        <div className="space-y-3">
          {releases.map((release) => (
            <div
              key={release.version}
              className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800"
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] font-medium text-zinc-900 dark:text-zinc-100">
                  {release.version}
                </span>
                <span
                  className={cn(
                    "inline-flex h-5 items-center rounded-full border px-2 text-[9px] font-medium leading-none",
                    release.status === "healthy"
                      ? "border-emerald-500/30 text-emerald-600 bg-emerald-500/10 dark:border-emerald-500/20 dark:text-emerald-400 dark:bg-emerald-500/5"
                      : release.status === "rolled-back"
                      ? "border-amber-500/30 text-amber-600 bg-amber-500/10 dark:border-amber-500/20 dark:text-amber-400 dark:bg-amber-500/5"
                      : "border-zinc-300 text-zinc-600 bg-zinc-50 dark:border-zinc-700 dark:text-zinc-500 dark:bg-zinc-900"
                  )}
                >
                  {release.status === "rolled-back" ? "Rolled back" : "Healthy"}
                </span>
              </div>
              <span className="text-[10px] font-mono text-zinc-500 dark:text-zinc-500">
                {release.date}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between pt-4 border-t border-zinc-100 dark:border-zinc-800/50">
          <p className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">
            Total deployments
          </p>
          <p className="text-[13px] font-mono font-semibold text-zinc-950 dark:text-zinc-100">
            48
          </p>
        </div>
      </div>
    </CardWrapper>
  );
}

export function PlatformCapabilities() {
  return (
    <section id="features" className="border-y border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-900/30">
      <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-24">
        <SectionHeading
          kicker="THE CLOUDPILOT PLATFORM"
          title="From first commit to production."
          description={
            "Everything you need to ship, observe, and operate your applications from one intelligent DevOps platform."
          }
        />
        <div className="mt-10 grid gap-4 lg:gap-6 [&>article]:break-inside-auto">
          {/* Deployment - wide, tall (left) */}
          <div className="lg:col-start-1 lg:col-span-6 lg:row-span-2">
            <DeploymentCard />
          </div>
          {/* Observability - top right */}
          <div className="lg:col-start-7 lg:col-span-3 lg:row-start-1 lg:row-span-1">
            <ObservabilityCard />
          </div>
          {/* Recovery - top far right */}
          <div className="lg:col-start-10 lg:col-span-3 lg:row-start-1 lg:row-span-1">
            <RecoveryCard />
          </div>
          {/* Deployment logs - middle right */}
          <div className="lg:col-start-7 lg:col-span-3 lg:row-start-2 lg:row-span-1">
            <DeploymentLogsCard />
          </div>
          {/* AI assistance - middle far right */}
          <div className="lg:col-start-10 lg:col-span-3 lg:row-start-2 lg:row-span-1">
            <AIAssistanceCard />
          </div>
          {/* Deployment lifecycle - wide bottom */}
          <div className="lg:col-start-7 lg:col-span-6 lg:row-start-3 lg:row-span-1">
            <DeploymentLifecycleCard />
          </div>
        </div>
      </div>
    </section>
  );
}
