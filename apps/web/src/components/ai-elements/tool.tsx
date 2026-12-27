import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type ToolExecutionState =
  "input-streaming" | "input-available" | "output-available" | "output-error";

const TOOL_LABELS: Record<string, string> = {
  kb_list_kbs: "列出知识库目录",
  kb_search: "检索知识库章节",
  kb_read: "精读 OKF 章节原文",
  kb_ask: "执行知识库推理",
};

interface ToolProps {
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

export function Tool({ defaultOpen = false, className, children }: ToolProps) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className={cn(
        "overflow-hidden rounded-[10px] border border-[#EAECEF] bg-[#FAFAFB]",
        className,
      )}
    >
      {children}
    </Collapsible>
  );
}

interface ToolHeaderProps {
  toolName: string;
  state: ToolExecutionState;
  summary?: string;
  className?: string;
}

export function ToolHeader({
  toolName,
  state,
  summary,
  className,
}: ToolHeaderProps) {
  const isDone = state === "output-available";
  const isError = state === "output-error";
  const isRunning = state === "input-streaming" || state === "input-available";
  const shortName = toolName.replace(/^mcp__[^_]+__/u, "");
  const displayName = TOOL_LABELS[shortName] ?? shortName;

  return (
    <CollapsibleTrigger
      className={cn(
        "group flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F3F4F6]",
        className,
      )}
    >
      <ChevronRight
        size={13}
        className="shrink-0 text-[#6B7280] transition-transform duration-150 group-data-open:rotate-90"
        aria-hidden="true"
      />
      {isDone ? (
        <CheckCircle2
          size={13}
          className="shrink-0 text-[#00C352]"
          aria-hidden="true"
        />
      ) : isError ? (
        <AlertCircle
          size={13}
          className="shrink-0 text-[#D92D20]"
          aria-hidden="true"
        />
      ) : (
        <Loader2
          size={13}
          className="shrink-0 animate-spin text-[#3782FF]"
          aria-hidden="true"
        />
      )}
      <Wrench
        size={12}
        className="shrink-0 text-[#6B7280]"
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium text-[#0F0F10]">{displayName}</span>
      {displayName !== shortName && (
        <code className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280] ring-1 ring-[#EAECEF]">
          {shortName}
        </code>
      )}
      {summary && (
        <span className="min-w-0 flex-1 truncate text-[#6B7280]">
          {summary}
        </span>
      )}
      <Badge
        variant={isDone ? "success" : isError ? "destructive" : "accent"}
        className="ml-auto shrink-0"
      >
        {isRunning ? "执行中" : isError ? "失败" : "已完成"}
      </Badge>
    </CollapsibleTrigger>
  );
}

interface ToolContentProps {
  className?: string;
  children: ReactNode;
}

export function ToolContent({ className, children }: ToolContentProps) {
  return (
    <CollapsiblePanel
      className={cn(
        "flex flex-col gap-2.5 border-t border-[#EAECEF] bg-white px-3.5 py-3",
        className,
      )}
    >
      {children}
    </CollapsiblePanel>
  );
}

interface ToolInputProps {
  input: unknown;
}

export function ToolInput({ input }: ToolInputProps) {
  if (input === undefined || input === null) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold text-[#6B7280]">调用参数</span>
      <pre className="m-0 overflow-x-auto rounded-lg border border-[#EAECEF] bg-[#FAFAFB] p-2.5 font-mono text-[11.5px] leading-relaxed text-[#0F0F10]">
        {JSON.stringify(input, null, 2)}
      </pre>
    </div>
  );
}

interface ToolOutputProps {
  output?: unknown;
  errorText?: string;
}

export function ToolOutput({ output, errorText }: ToolOutputProps) {
  if (!output && !errorText) return null;

  const summary =
    typeof output === "object" &&
    output !== null &&
    "summary" in output &&
    typeof (output as { summary?: unknown }).summary === "string"
      ? (output as { summary: string }).summary
      : null;

  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold text-[#6B7280]">
        {errorText ? "错误信息" : "返回结果"}
      </span>
      {errorText ? (
        <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-2.5 py-2 text-xs text-[#B42318]">
          {errorText}
        </div>
      ) : summary ? (
        <p className="m-0 text-xs leading-relaxed text-[#374151]">{summary}</p>
      ) : (
        <pre className="m-0 overflow-x-auto rounded-lg border border-[#EAECEF] bg-[#FAFAFB] p-2.5 font-mono text-[11.5px] leading-relaxed text-[#0F0F10]">
          {JSON.stringify(output, null, 2)}
        </pre>
      )}
    </div>
  );
}
