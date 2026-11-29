"use client";

import { ChatCircleIcon, PulseIcon, RocketLaunchIcon } from "@phosphor-icons/react";
import { DashboardPageShell } from "@/components/dashboard/page-shell";
import { PersonaChatView } from "@/components/persona/chat-sdk";

const DEFAULT_AGENT_ID = process.env.NEXT_PUBLIC_PERSONA_AGENT_ID;

export default function AiAssistantPage() {
  return (
    <DashboardPageShell
      breadcrumb="AI Assistant"
      title="AI Assistant"
      description="Context-aware infrastructure diagnostics and chat assistant."
    >
      <div className="h-[calc(100dvh-13rem)] min-h-[28rem] overflow-hidden rounded-xl border border-border bg-background">
        <PersonaChatView
          agentId={DEFAULT_AGENT_ID}
          title="CloudPilot AI"
          threadListCollapsible
          emptyTitle="How can I help with your infrastructure?"
          starterPrompts={[
            {
              label: "Check deployment health",
              icon: RocketLaunchIcon,
              template: "Check the health and status of my recent deployments.",
            },
            {
              label: "Investigate alerts",
              icon: PulseIcon,
              template: "Summarize any active or recent alerts and suggest next steps.",
            },
            {
              label: "What can you do?",
              icon: ChatCircleIcon,
              template: "What can you help me with in CloudPilot?",
            },
          ]}
          className="h-full"
        />
      </div>
    </DashboardPageShell>
  );
}
