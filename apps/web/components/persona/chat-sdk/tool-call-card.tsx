"use client";

import * as React from "react";
import {
  WrenchIcon,
  RobotIcon,
  WarningCircleIcon,
  CheckCircleIcon,
  CaretDownIcon,
  FileTextIcon,
} from "@phosphor-icons/react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Item, ItemMedia, ItemContent, ItemTitle, ItemDescription } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TodoChecklist } from "./todo-checklist";
import { AgentUpsertBody, summarizeUpsert, type AgentUpsertSummary } from "./agent-upsert-card";
import { LsDirectoryCard } from "./tool-cards/ls-directory-card";
import { ReadFileCard } from "./tool-cards/read-file-card";
import { GrepResultsView } from "./tool-cards/grep-results-view";
import { FileDiffCard, computeFileDiffStats } from "./tool-cards/diff-view";
import { RequestResponsePanel } from "./tool-cards/request-response-panel";
import { SearchCitationCard } from "./tool-cards/search-citation-card";
import {
  isLsTool,
  isReadFileTool,
  isFileWriteTool,
  isFileEditTool,
  isGrepTool,
  isSearchTool,
  parseToolArgs,
} from "./tool-cards/utils";
import { toolCallStatus } from "./tool-status";
import {
  type PersonaToolCall,
  type PersonaTodo,
} from "@personaai/react";

const TOOL_LABELS: Record<string, string> = {
  write_todos: "Planning next steps",
  task: "Delegating to a helper",
  present_file: "Sharing a file",
  read_file: "Reading a file",
  write_file: "Saving a file",
  edit_file: "Updating a file",
  ls: "Looking through files",
  glob: "Looking through files",
  grep: "Searching files",
  search_web: "Searching the web",
  web_search: "Searching the web",
  search: "Searching the web",
  image_generation: "Creating visual artifact",
};

function humanizeToolName(name: string): string {
  return TOOL_LABELS[name] ?? name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}


function parseTodosFromArgs(args: string | undefined): PersonaTodo[] | undefined {
  if (!args) return undefined;
  try {
    const parsed = JSON.parse(args);
    return Array.isArray(parsed?.todos) ? parsed.todos : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One collapsible card for a single tool call — icon/label/status header,
 * expandable body. Every tool call renders through this same chrome; a tool
 * only changes what's *inside* it: write_todos replaces the raw Input/Result
 * entirely with a TodoChecklist (the plan itself is the only thing worth
 * showing — the raw JSON is noise), task adds a RobotIcon + "View subagent"
 * button, a manage_agent create/update/patch call prepends an AgentUpsertBody
 * summary above the raw Input/Result every other tool shows. Never a second
 * card.
 */
function ToolCallCard({
  toolCall,
  todos,
  onOpenSubagent,
  onOpenFile,
  defaultOpen,
}: {
  toolCall: PersonaToolCall;
  todos?: PersonaTodo[];
  onOpenSubagent?: (toolCallId: string) => void;
  /** present_file's Open button — no card for any other tool uses this. */
  onOpenFile?: (path: string) => void;
  /** Overrides the initial expanded state (e.g. InterruptPanel forces this
   * open so the pending call's args are visible without an extra click). */
  defaultOpen?: boolean;
}) {
  const isTask = toolCall.toolName === "task";
  const isTodos = toolCall.toolName === "write_todos";
  // manage_agent is one consolidated CRUD tool (action: create/read/update/
  // patch/delete) — only create/update get the AgentUpsertBody form summary
  // (their `data` is a full field set worth rendering as a form); read/
  // delete/patch (a small {field,op,value} splice) fall through to the
  // generic Input/Result panel below, which is plenty readable for those.
  const manageAgentAction =
    toolCall.toolName === "manage_agent"
      ? (parseToolArgs(toolCall.args) as { action?: string } | null)?.action
      : undefined;
  const isUpsert = manageAgentAction === "create" || manageAgentAction === "update";
  const isLs = isLsTool(toolCall.toolName);
  const isReadFile = isReadFileTool(toolCall.toolName);
  const isGrep = isGrepTool(toolCall.toolName);
  const status = toolCallStatus(toolCall);
  const isPending = status === "running";
  const upsert: AgentUpsertSummary | null = isUpsert ? summarizeUpsert(toolCall) : null;
  // A failed tool run or an envelope that reports status:"error" both count as
  // error; an upsert that returns status:"success" reads as a success.
  const isError = upsert ? upsert.isError : status === "error";
  const upsertSucceeded = !!upsert?.succeeded;
  const label = upsert ? upsert.title : humanizeToolName(toolCall.toolName);
  // write_file/edit_file get a diffstat badge and a DiffView body instead of
  // raw args/result JSON — but only once the args have actually parsed into
  // a real diff, otherwise fall through to the generic Input/Result panel.
  const isFileDiff = (isFileWriteTool(toolCall.toolName) || isFileEditTool(toolCall.toolName)) && !isError;
  const diffStats = isFileDiff ? computeFileDiffStats(toolCall) : null;
  // This call's own args win — they reflect the plan as of this specific
  // write_todos call; the externally-passed `todos` (the turn's latest
  // snapshot) is only a fallback for a call still streaming partial args.
  const displayTodos = isTodos ? (parseTodosFromArgs(toolCall.args) ?? todos) : undefined;
  // An upsert starts expanded while it runs so the "Writing…" state is visible.
  const [open, setOpen] = React.useState(defaultOpen ?? (isUpsert ? isPending : false));

  // write_todos stays collapsible like every other tool card, but the
  // checklist only renders once — inside CollapsibleContent — instead of
  // once as a "collapsed preview" and again as "expanded content" (that
  // duplication is what looked like a bug: same list either way).
  if (isTodos) {
    return (
      <Collapsible open={open} onOpenChange={setOpen}>
        <Item variant="outline" size="sm" className="flex-col items-stretch">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex w-full items-center gap-2.5 text-left">
              <ItemMedia variant="icon">
                {isPending ? <Spinner className="text-primary" /> : <WrenchIcon />}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {label}
                  {isPending ? "…" : ""}
                </ItemTitle>
              </ItemContent>
              <CaretDownIcon
                className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
              />
            </button>
          </CollapsibleTrigger>

          <CollapsibleContent>
            {displayTodos?.length ? (
              <div className="mt-2 pl-8">
                <TodoChecklist todos={displayTodos} />
              </div>
            ) : null}
          </CollapsibleContent>
        </Item>
      </Collapsible>
    );
  }

  // present_file is a pointer to a workspace file, not something to inspect
  // as raw Input/Result JSON — a flat row (name + description/path) with an
  // explicit Open button that hands the path to the caller. Never
  // auto-opens: the whole point of the button is that opening is the user's
  // choice, not a side effect of the agent finishing the call.
  if (toolCall.toolName === "present_file") {
    const presentArgs = parseToolArgs(toolCall.args) as
      | { filePath?: string; title?: string; description?: string }
      | null;
    const filePath = presentArgs?.filePath || "";
    const fileName = filePath.split("/").pop() || filePath || "file";
    return (
      <Item variant="outline" size="sm" className="flex-row items-center gap-2.5">
        <ItemMedia variant="icon">
          <FileTextIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="truncate">{fileName}</ItemTitle>
          {presentArgs?.description ? (
            <ItemDescription className="truncate">{presentArgs.description}</ItemDescription>
          ) : filePath ? (
            <ItemDescription className="truncate font-mono">{filePath}</ItemDescription>
          ) : null}
        </ItemContent>
        {onOpenFile && filePath && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => onOpenFile(filePath)}
          >
            Open
          </Button>
        )}
      </Item>
    );
  }

  // search_web renders as a ChatGPT/Perplexity-grade citation card with favicons & direct source links
  if (isSearchTool(toolCall.toolName)) {
    return (
      <SearchCitationCard
        toolCall={toolCall}
        isPending={isPending}
        defaultOpen={defaultOpen}
      />
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Item
        variant="outline"
        size="sm"
        className={cn(
          "flex-col items-stretch",
          isError && "border-destructive/30",
          upsertSucceeded && "border-emerald-500/30"
        )}
      >
        <CollapsibleTrigger asChild>
          <button type="button" className="flex w-full items-center gap-2.5 text-left">
            <ItemMedia variant="icon">
              {isError ? (
                <WarningCircleIcon className="text-destructive" />
              ) : isPending ? (
                <Spinner className="text-primary" />
              ) : isTask ? (
                <RobotIcon />
              ) : upsertSucceeded ? (
                <CheckCircleIcon className="text-emerald-500" />
              ) : (
                <WrenchIcon />
              )}
            </ItemMedia>
            <ItemContent>
              <ItemTitle
                className={cn(
                  isError && "text-destructive",
                  upsertSucceeded && "text-emerald-600 dark:text-emerald-400"
                )}
              >
                {label}
                {isPending ? "…" : ""}
              </ItemTitle>
              {upsert?.subtitle ? <ItemDescription>{upsert.subtitle}</ItemDescription> : null}
            </ItemContent>
            {diffStats ? (
              <span className="shrink-0 bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{diffStats.added}</span>{" "}
                <span className="text-red-500 dark:text-red-400">-{diffStats.removed}</span>
              </span>
            ) : null}
            <CaretDownIcon
              className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
            />
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="mt-2.5 flex flex-col gap-2.5 border-t border-border pt-2.5">
            {/* An upsert gets its form-shaped summary instead of the raw
                Input/Result every other tool shows below — AgentUpsertBody
                already surfaces every field (name, tags, model, systemPrompt
                as rendered markdown, ...), so the raw JSON would just repeat
                the same systemPrompt/description text a second time as an
                escaped string. */}
            {isUpsert && upsert ? <AgentUpsertBody summary={upsert} /> : null}
            {isLs ? (
              <LsDirectoryCard toolCall={toolCall} />
            ) : isReadFile ? (
              <ReadFileCard toolCall={toolCall} />
            ) : diffStats ? (
              <FileDiffCard toolCall={toolCall} />
            ) : isGrep ? (
              <GrepResultsView toolCall={toolCall} />
            ) : isUpsert && upsert ? null : (
              <>
                <RequestResponsePanel label="Input" text={toolCall.args} />
                <RequestResponsePanel label="Result" text={toolCall.result} isError={isError} />
              </>
            )}
            {isTask && onOpenSubagent && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="self-start"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSubagent(toolCall.toolCallId);
                }}
              >
                <RobotIcon /> View subagent
              </Button>
            )}
          </div>
        </CollapsibleContent>
      </Item>
    </Collapsible>
  );
}

export { ToolCallCard, humanizeToolName };
