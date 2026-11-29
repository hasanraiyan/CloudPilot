"use client";

import * as React from "react";
import { PersonaProvider } from "@personaai/react";
import { ChatCircleIcon, PulseIcon, RocketLaunchIcon } from "@phosphor-icons/react";
import { PersonaChatFab, PersonaFrontendTools } from "@/components/persona/chat-sdk";

const DEFAULT_AGENT_ID = process.env.NEXT_PUBLIC_PERSONA_AGENT_ID;

export function PersonaAssistantShell({ children }: { children: React.ReactNode }) {
  return (
    <PersonaProvider
      baseUrl="/api/persona"
      defaultAgentId={DEFAULT_AGENT_ID}
      logLevel={process.env.NODE_ENV === "production" ? "warn" : "debug"}
    >
      <PersonaFrontendTools />
      {children}
      <PersonaChatFab
        agentId={DEFAULT_AGENT_ID}
        title="CloudPilot AI"
        launcherLabel="Open CloudPilot AI assistant"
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
      />
    </PersonaProvider>
  );
}
