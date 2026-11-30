import {
  Activity,
  Bell,
  ArrowRight,
  Box,
  ChevronDown,
  Code2,
  MessageCircle,
  GitBranch,
  Monitor,
  Network,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { LandingNavbar } from "@/components/landing/navbar";
import { Brand } from "@/components/landing/brand";
import { HeroPreview } from "@/components/landing/hero-preview";
import { PublicChatPanel } from "@/components/persona/chat-sdk/public-chat-panel";
import { PlatformCapabilities } from "@/components/landing/platform-capabilities";
import { GitHubIcon } from "@/components/shared/github-icon";

export const metadata: Metadata = {
  title: "CloudPilot — Intelligent DevOps Platform",
  description: "Build, deploy, monitor, and recover applications with CloudPilot, an intelligent DevOps platform with conversational AI assistance.",
};

const copyrightYear = new Date().getUTCFullYear();

const githubUrl = "https://github.com/raziquehasan/CloudPilot";

const workflow = [
  ["Connect GitHub", GitBranch],
  ["Configure Project", Settings],
  ["Build Image", Box],
  ["Deploy Container", Rocket],
  ["Monitor Health", Monitor],
  ["Detect Incidents", Bell],
  ["Recover", RefreshCw],
  ["Verify Health", ShieldCheck],
] as const;

const techStack: ReadonlyArray<{
  category: string;
  one: string;
  two: string;
  Icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
}> = [
  { category: "Frontend", one: "Next.js", two: "React · TypeScript", Icon: Code2 },
  { category: "Backend", one: "Express.js", two: "Node.js · Zod", Icon: Terminal },
  { category: "Database", one: "PostgreSQL", two: "Prisma · UUID isolation", Icon: Box },
  { category: "Queue processing", one: "Redis", two: "BullMQ · Workers", Icon: RefreshCw },
  { category: "Monitoring", one: "Prometheus", two: "Grafana dashboards · Pino logs", Icon: Activity },
  { category: "Container runtime", one: "Docker", two: "Azure and Terraform planned", Icon: Rocket },
];

function ArchitectureNode({ title, label }: { title: string; label: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 px-3 py-3 text-center dark:border-zinc-800">
      <p className="text-[11px] font-semibold">{title}</p>
      <p className="mt-1 font-mono text-[9px] text-zinc-500 dark:text-zinc-400">{label}</p>
    </div>
  );
}

function ArchitectureArrow({ vertical = false }: { vertical?: boolean }) {
  return (
    <ArrowRight
      aria-hidden="true"
      className={
        vertical
          ? "mx-auto my-2 size-4 rotate-90 text-zinc-400"
          : "mx-auto size-4 rotate-90 self-center text-zinc-400 sm:rotate-0"
      }
    />
  );
}

function FooterColumn({
  title,
  links,
}: {
  title: string;
  links: [string, string][];
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-4 space-y-3">
        {links.map(([label, href]) => (
          href.startsWith("https://") ? (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-[12px] text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
            >
              {label}
            </a>
          ) : (
            <Link
              key={label}
              href={href}
              className="block text-[12px] text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
            >
              {label}
            </Link>
          )
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <main className="min-h-screen overflow-x-hidden bg-white text-zinc-950 dark:bg-zinc-950 dark:text-zinc-50">
      <LandingNavbar />

      <section id="top" className="mx-auto grid max-w-6xl items-center gap-8 px-5 pb-16 pt-8 sm:px-8 sm:pt-10 lg:grid-cols-[1fr_1fr] lg:gap-8 lg:pb-16 lg:pt-12">
        <div>
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[11px] font-medium text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <span className="size-1.5 rounded-full bg-blue-500" />
            Intelligent DevOps Platform
          </div>
          <h1 className="max-w-[620px] text-[clamp(2.75rem,4.8vw,4.25rem)] font-semibold leading-[1.02] tracking-[-0.04em]">
            Deploy smarter.
            <br />
            <span className="text-zinc-500 dark:text-zinc-300 sm:whitespace-nowrap">Scale confidently.</span>
          </h1>
          <p className="mt-7 max-w-[520px] text-[16px] leading-7 text-zinc-600 dark:text-zinc-400 sm:text-[17px]">
            Build, deploy, monitor, and recover applications from one intelligent DevOps platform with integrated AI assistance.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link href="/login" className="primary-button">
              <GitHubIcon /> Continue with GitHub <ArrowRight className="size-4" />
            </Link>
            <Link href="#features" className="secondary-button">Explore Platform</Link>
          </div>
        </div>
        <HeroPreview />
      </section>

      <PlatformCapabilities />

      <section className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-24">
        <div className="section-heading">
          <p className="section-kicker">How it works</p>
          <h2>From source to recovery.</h2>
        </div>
        <ol className="mt-10 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-8">
          {workflow.map(([label, Icon], index) => (
            <li key={label} className="relative rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
              {index < workflow.length - 1 && <span aria-hidden="true" className="absolute -right-2 top-1/2 hidden h-px w-2 bg-zinc-300 dark:bg-zinc-700 lg:block" />}
              <span className="font-mono text-[9px] text-zinc-400">{String(index + 1).padStart(2, "0")}</span>
              <Icon className="mt-5 size-4 text-blue-600 dark:text-blue-400" />
              <p className="mt-3 text-[12px] font-medium">{label}</p>
            </li>
          ))}
        </ol>
        <p className="mt-5 flex items-start gap-2 text-[13px] leading-6 text-zinc-600 dark:text-zinc-400">
          <MessageCircle aria-hidden="true" className="mt-1 size-4 shrink-0" />
          <span><Link href="#ai-assistant" className="font-medium underline underline-offset-4">Persona AI Assistant</Link> is available alongside the workflow for optional conversational guidance.</span>
        </p>
      </section>

      <section id="architecture" className="border-y border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-900/30">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-24">
          <div className="grid gap-12 lg:grid-cols-[0.72fr_1.28fr]">
            <div>
              <p className="section-kicker">Architecture</p>
              <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">A modular platform foundation.</h2>
              <p className="mt-5 max-w-md text-[14px] leading-7 text-zinc-600 dark:text-zinc-400">
                Clear boundaries connect the interface, API, data layer, queues, and infrastructure lifecycle.
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="grid items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr]">
                <ArchitectureNode title="Next.js" label="Frontend" />
                <ArchitectureArrow />
                <ArchitectureNode title="Express API" label="Project and deployment APIs" />
              </div>
              <ArchitectureArrow vertical />
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <p className="mb-3 font-mono text-[9px] uppercase tracking-wider text-zinc-500">Data branch</p>
                  <ArchitectureNode title="Alert evaluation" label="Enabled rules evaluate health signals" />
                  <ArchitectureArrow vertical />
                  <ArchitectureNode title="PostgreSQL" label="Prisma ORM · incident persistence" />
                </div>
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <p className="mb-3 font-mono text-[9px] uppercase tracking-wider text-zinc-500">Queue branch</p>
                  <ArchitectureNode title="Redis + BullMQ" label="Worker queue" />
                  <ArchitectureArrow vertical />
                  <ArchitectureNode title="Background workers" label="Build · deploy · monitor · recover" />
                  <ArchitectureArrow vertical />
                  <ArchitectureNode title="Docker" label="Container runtime" />
                </div>
              </div>
              <ArchitectureArrow vertical />
              <div className="grid items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr]">
                <ArchitectureNode title="Deployment health monitoring" label="Container state and health checks" />
                <ArchitectureArrow />
                <ArchitectureNode title="Manual and automatic recovery" label="Automatic recovery off by default" />
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <p className="mb-3 font-mono text-[9px] uppercase tracking-wider text-zinc-500">Observability</p>
                  <ArchitectureNode title="Prometheus" label="Platform and runtime metrics" />
                  <ArchitectureArrow vertical />
                  <ArchitectureNode title="Grafana" label="Metrics dashboards" />
                </div>
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <p className="mb-3 font-mono text-[9px] uppercase tracking-wider text-zinc-500">Conversational AI</p>
                  <ArchitectureNode title="Next.js Persona proxy" label="CloudPilot session" />
                  <ArchitectureArrow vertical />
                  <ArchitectureNode title="Persona AI" label="Conversational integration implemented" />
                  <p className="mt-2 text-center text-[10px] leading-4 text-zinc-600 dark:text-zinc-400">Infrastructure-aware tools pending verification.</p>
                </div>
              </div>
              <div className="mt-3 rounded-lg border border-dashed border-zinc-300 p-3 text-center dark:border-zinc-700">
                <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">Planned cloud integration</p>
                <p className="mt-2 text-[11px] font-medium">Microsoft Azure + Terraform</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="ai-assistant" className="border-b border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 py-20 sm:px-8 sm:py-24 lg:grid-cols-[0.8fr_1.2fr]">
          <div>
            <p className="section-kicker">Persona AI Assistant</p>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">Your infrastructure. Now conversational.</h2>
            <p className="mt-5 max-w-md text-[14px] leading-7 text-zinc-600 dark:text-zinc-400">
              Ask CloudPilot AI for deployment guidance and general DevOps help. Infrastructure-aware diagnostics are pending verification, and approval-based automation is planned.
            </p>
            <Link href="/dashboard/ai-assistant" className="primary-button mt-6 w-fit">
              <MessageCircle aria-hidden="true" className="size-4 shrink-0" />
              Open AI Assistant
              <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
            </Link>
            <p className="mt-3 text-[12px] text-zinc-500">GitHub sign-in required.</p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm sm:p-6 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13px] font-semibold">CloudPilot AI</p>
              <span className="status-chip">Illustrative conversation</span>
            </div>
            <dl className="mt-5 space-y-4 text-[13px] leading-6">
              <div className="ml-auto max-w-[95%] rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
                <dt className="font-semibold">You</dt>
                <dd className="mt-1 text-zinc-600 dark:text-zinc-400">What should I check before deploying a new Docker image?</dd>
              </div>
              <div className="max-w-[95%] rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <dt className="font-semibold">CloudPilot AI</dt>
                <dd className="mt-1 text-zinc-600 dark:text-zinc-400">Confirm the image builds from the intended commit, check the container port and environment variables, then verify that the health endpoint returns HTTP 200 after deployment.</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      <section id="documentation" className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr]">
          <div>
            <p className="section-kicker">Technology stack</p>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">Built with a modern engineering stack.</h2>
          </div>
          <div className="grid gap-px overflow-hidden rounded-xl border border-zinc-200 bg-zinc-200 sm:grid-cols-2 dark:border-zinc-800 dark:bg-zinc-800">
            {techStack.map((item) => {
              const { category, one, two, Icon: TechIcon } = item;
              return (
                <article key={category} className="bg-white p-5 dark:bg-zinc-950">
                  <div className="flex items-center justify-between">
                    <span className="grid size-8 place-items-center rounded-md border border-zinc-200 text-zinc-700 dark:border-zinc-800 dark:text-zinc-300"><TechIcon className="size-4" /></span>
                  </div>
                  <p className="mt-5 text-[10px] font-mono uppercase tracking-wider text-zinc-400">{category}</p>
                  <div className="mt-3 space-y-1 text-[13px]">
                    <p className="font-semibold">{one}</p>
                    <p className="text-zinc-500">{two}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </div>

        <div className="mt-16 grid gap-4 lg:grid-cols-3">
          {[
            [Search, "Developer experience", "Clear project structure, focused tools, and source-based configuration."],
            [ShieldCheck, "Security principles", "Tenant isolation, secret boundaries, and explicit authorization requirements."],
            [Network, "Reliability principles", "Health checks, bounded timeouts, retries, and visible lifecycle state."],
          ].map(([Icon, title, text]) => (
            <article key={String(title)} className="rounded-xl border border-zinc-200 p-6 dark:border-zinc-800">
              <Icon className="size-5 text-zinc-700 dark:text-zinc-300" />
              <h3 className="mt-5 text-[15px] font-semibold">{String(title)}</h3>
              <p className="mt-2 text-[13px] leading-6 text-zinc-600 dark:text-zinc-400">{String(text)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="border-y border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-900/30">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-24">
          <div className="section-heading">
            <p className="section-kicker">Product previews</p>
            <h2>Infrastructure and delivery, in one view.</h2>
          </div>
          <div className="mt-10 grid gap-4 lg:grid-cols-2">
            <article className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[11px] font-semibold">Infrastructure monitoring preview</p>
                  <p className="mt-1 text-[10px] text-zinc-500">Example Docker runtime metrics</p>
                </div>
                <span className="status-chip">Illustrative</span>
              </div>
              <div className="mt-6 grid grid-cols-2 gap-3">
                {[
                  ["CPU utilization", "32%", "of capacity", 32],
                  ["Memory utilization", "60%", "4.8 GB / 8 GB", 60],
                  ["Disk usage", "45%", "18 GB / 40 GB", 45],
                  ["Docker runtime health", "3 / 3", "containers healthy", 100],
                ].map(([title, value, detail, percent]) => (
                  <div key={title} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-[9px] text-zinc-500">{title}</p>
                    <p className="mt-2 text-[16px] font-semibold">{value}</p>
                    <p className="mt-1 font-mono text-[8px] text-zinc-400">{detail}</p>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                      <div className="h-full rounded-full bg-blue-500" style={{ width: `${percent}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                <p className="text-[11px] font-semibold">Example incident · API health check</p>
                <ol aria-label="Incident lifecycle" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px]">
                  <li className="text-red-700 dark:text-red-400">Active</li>
                  <li aria-hidden="true"><ArrowRight className="size-3 text-zinc-500" /></li>
                  <li className="text-amber-700 dark:text-amber-400">Acknowledged</li>
                  <li aria-hidden="true"><ArrowRight className="size-3 text-zinc-500" /></li>
                  <li className="text-emerald-700 dark:text-emerald-400">Resolved</li>
                </ol>
                <p className="mt-2 text-[10px] text-zinc-600 dark:text-zinc-400">Manual recovery verified · /health returned HTTP 200.</p>
              </div>
            </article>
            <article className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[11px] font-semibold">Deployment workflow preview</p>
                  <p className="mt-1 text-[10px] text-zinc-500">Example deployment and health checks</p>
                </div>
                <span className="status-chip">Illustrative</span>
              </div>
              <div className="mt-6 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 font-mono text-[9px] text-zinc-300">
                <div className="flex h-8 items-center gap-1.5 border-b border-zinc-800 px-3">
                  <span className="size-1.5 rounded-full bg-zinc-600" />
                  <span className="size-1.5 rounded-full bg-zinc-600" />
                  <span className="size-1.5 rounded-full bg-zinc-600" />
                  <span className="ml-2 text-[8px] text-zinc-500">cloudpilot/deploy</span>
                </div>
                <div className="space-y-2 p-3">
                  <p><span className="text-emerald-400">$</span> prepare-source</p>
                  <p className="text-zinc-500">→ repository context ready</p>
                  <p><span className="text-emerald-400">$</span> build-container</p>
                  <p className="text-zinc-500">→ Docker image built successfully</p>
                  <p><span className="text-blue-400">$</span> deploy</p>
                  <p className="text-zinc-500">→ container started on port 8080</p>
                  <p><span className="text-amber-400">$</span> health-check</p>
                  <p className="text-zinc-500">→ /health returned HTTP 200 · deployment healthy</p>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section id="platform" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-20 sm:px-8 sm:py-24">
        <div className="section-heading">
          <p className="section-kicker">The CloudPilot platform</p>
          <h2>Everything you need to ship with confidence.</h2>
        </div>
        <div className="mt-10 grid gap-px overflow-hidden rounded-xl border border-zinc-200 bg-zinc-200 sm:grid-cols-2 lg:grid-cols-4 dark:border-zinc-800 dark:bg-zinc-800">
          {([
            [Rocket, "Deploy", "Connect GitHub repositories, build Docker images, and manage application deployments."],
            [Activity, "Observe", "Monitor application health, infrastructure metrics, deployment logs, and operational incidents."],
            [RefreshCw, "Recover", "Detect failures and perform controlled application recovery."],
            [MessageCircle, "AI Assistance", "Get conversational deployment guidance and DevOps assistance powered by Persona AI."],
          ] as const).map(([Icon, title, description]) => (
            <article key={title} className="bg-white p-6 dark:bg-zinc-950">
              <span className="grid size-9 place-items-center rounded-lg border border-zinc-200 text-blue-600 dark:border-zinc-800 dark:text-blue-400">
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <h3 className="mt-5 text-[15px] font-semibold">{title}</h3>
              <p className="mt-2 text-[13px] leading-6 text-zinc-600 dark:text-zinc-400">{description}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="faq" className="border-t border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-900/30">
        <div className="mx-auto max-w-3xl px-5 py-20 text-center sm:px-8 sm:py-24">
          <p className="section-kicker">Frequently asked questions</p>
          <h2 className="mt-3 text-3xl font-semibold tracking-tight">Questions, answered clearly.</h2>
          <div className="mt-8 space-y-2 text-left">
            {([
              ["What is CloudPilot?", "CloudPilot is an intelligent DevOps platform for building, deploying, monitoring, and recovering applications. Connect GitHub repositories and manage Docker deployments, logs, and health from one dashboard."],
              ["How do I deploy an application?", "Sign in with GitHub, connect a repository to a project, and configure the deployment. CloudPilot builds a Docker image, starts the container, and shows the build logs and resulting health checks."],
              ["Which cloud providers does CloudPilot support?", "CloudPilot runs applications on a Docker runtime. Microsoft Azure is the selected future cloud provider. Public Azure hosting, Terraform provisioning, and production CI/CD are planned."],
              ["Can I monitor my applications?", "Yes. View container health checks, deployment logs, and infrastructure metrics collected by Prometheus and displayed in Grafana. Incident alerting has been validated locally and depends on enabled rules and environment configuration."],
              ["How does CloudPilot AI work?", "The authenticated assistant uses Persona AI for conversational deployment guidance and general DevOps questions. Infrastructure-aware tools remain pending verification, and approval-based automation is planned."],
              ["Can CloudPilot recover failed applications?", "Yes. You can request manual recovery and check the resulting application health. Automatic, policy-based recovery is implemented and disabled by default. It only runs where explicitly enabled and when the deployment is eligible."],
              ["Can I contribute to CloudPilot?", <>Yes. Explore the <a href={githubUrl} className="font-medium underline underline-offset-4">GitHub repository</a>, then report an issue or open a pull request.</>],
            ] as const).map(([question, answer]) => (
              <details key={question} className="group rounded-lg border border-zinc-200 bg-white px-4 dark:border-zinc-800 dark:bg-zinc-950">
                <summary className="cursor-pointer flex list-none items-center justify-between gap-4 py-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 [&::-webkit-details-marker]:hidden">
                  <span>{question}</span>
                  <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-zinc-500 group-open:rotate-180" />
                </summary>
                <p className="pb-4 text-[12px] leading-6 text-zinc-600 dark:text-zinc-400">{answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8">
          <div className="flex flex-col items-start justify-between gap-6 rounded-2xl border border-zinc-200 bg-zinc-50 p-7 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-900">
            <div>
              <p className="section-kicker">BUILD. DEPLOY. MONITOR.</p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight">Your next deployment starts here.</h2>
              <p className="mt-3 max-w-md text-[13px] leading-6 text-zinc-600 dark:text-zinc-400">
                From GitHub repository to running application. Manage your entire deployment lifecycle with CloudPilot.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link href="/signup" className="primary-button">Get Started</Link>
              <Link href="/documentation" className="secondary-button">View Documentation</Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto max-w-6xl py-12 pl-5 pr-16 sm:pl-8 sm:pr-20 xl:px-8">
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-8 lg:grid-cols-[1.35fr_repeat(4,minmax(0,1fr))]">
            <div className="col-span-2 lg:col-span-1">
              <Brand />
              <p className="mt-4 max-w-xs text-[12px] leading-6 text-zinc-500 dark:text-zinc-400">
                The intelligent DevOps platform for building, deploying, monitoring, and managing applications.
              </p>
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="CloudPilot on GitHub"
                className="mt-4 inline-flex size-10 items-center justify-center rounded-md border border-zinc-200 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-zinc-800 dark:hover:bg-zinc-900"
              >
                <GitHubIcon />
              </a>
            </div>
            <FooterColumn
              title="Product"
              links={[
                ["Overview", "#top"],
                ["Deployments", "/dashboard/deployments"],
                ["Infrastructure", "/dashboard/infrastructure"],
                ["Monitoring", "/dashboard/monitoring"],
                ["Alerts", "/dashboard/alerts"],
                ["AI Assistant", "/dashboard/ai-assistant"],
              ]}
            />
            <FooterColumn
              title="Platform"
              links={[
                ["GitHub Integration", "#github-integration"],
                ["Docker Deployments", "#docker-deployments"],
                ["Health Monitoring", "#health-monitoring"],
                ["Recovery Engine", "#recovery-engine"],
                ["Deployment Logs", "#deployment-logs"],
              ]}
            />
            <FooterColumn
              title="Resources"
              links={[
                ["Documentation", "/documentation"],
                ["Architecture", "#architecture"],
                ["GitHub Repository", githubUrl],
                ["Frequently Asked Questions", "#faq"],
                ["Report an Issue", `${githubUrl}/issues`],
              ]}
            />
            <FooterColumn
              title="Company"
              links={[
                ["About CloudPilot", "#platform"],
                ["Contributors", `${githubUrl}#contributors`],
              ]}
            />
          </div>
          <div className="mt-10 flex flex-col gap-3 border-t border-zinc-200 pt-6 text-[11px] text-zinc-500 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:text-zinc-400">
            <p>
              © {copyrightYear} CloudPilot. Developed by{" "}
              <a href="https://github.com/raziquehasan" className="underline underline-offset-2">Razique Hasan</a>.
            </p>
            <p>Built for developers, by developers.</p>
          </div>
        </div>
      </footer>

      <PublicChatPanel />
    </main>
  );
}
