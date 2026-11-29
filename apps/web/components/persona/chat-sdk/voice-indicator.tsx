"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import type { PersonaVoiceState } from "@personaai/react";

/**
 * Lightweight voice-state indicator (chat-only mode without orb-ui).
 */
function VoiceIndicator({
  state,
  size = 28,
  className,
}: {
  state: PersonaVoiceState;
  volume?: number;
  size?: number;
  className?: string;
}) {
  const isActive = state !== "idle" && state !== "ended";

  return (
    <div
      aria-label={`Voice ${state}`}
      style={{ width: size, height: size }}
      className={cn(
        "flex items-center justify-center rounded-full border border-border bg-muted/60",
        isActive && "animate-pulse border-primary bg-primary/15",
        className
      )}
    >
      <span
        className={cn(
          "size-2 rounded-full bg-muted-foreground",
          isActive && "bg-primary"
        )}
      />
    </div>
  );
}

export { VoiceIndicator };
