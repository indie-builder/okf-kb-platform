"use client";

import {
  Collapsible,
  CollapsiblePanel as CollapsibleContent,
} from "@ui-sdk/react/collapsible";
import { cn } from "@/lib/utils";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";

import { CodeBlock } from "./code-block";

export type ToolPart = ToolUIPart | DynamicToolUIPart;

export const Tool = ({
  className,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "className"> & {
  className?: string;
}) => (
  <Collapsible
    className={cn(
      "group not-prose mb-4 w-full rounded-xl border border-[#EAECEF] bg-white",
      className,
    )}
    {...props}
  />
);

export const ToolContent = ({
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & {
  className?: string;
}) => (
  <CollapsibleContent
    className={cn(
      "space-y-3 p-3 text-popover-foreground outline-none transition-[opacity,transform,translate] duration-[160ms] ease-[var(--ease-out)] data-starting-style:-translate-y-1 data-starting-style:opacity-0 data-ending-style:-translate-y-1 data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
      className,
    )}
    {...props}
  />
);

const TOOL_CODE_CLS =
  "rounded-lg border-[#EAECEF] bg-white [&_pre]:!bg-transparent [&_pre]:p-2.5 [&_code]:text-[11.5px] [&_code]:leading-relaxed";

export const ToolInput = ({
  className,
  input,
  ...props
}: ComponentProps<"div"> & { input: ToolPart["input"] }) => (
  <div className={cn("space-y-1.5 overflow-hidden", className)} {...props}>
    <h4 className="m-0 text-[11px] font-medium text-[#6B7280]">参数</h4>
    <CodeBlock
      className={cn(TOOL_CODE_CLS, "[&_pre]:max-h-[200px]")}
      code={JSON.stringify(input, null, 2)}
      language="json"
    />
  </div>
);

export const ToolOutput = ({
  className,
  output,
  errorText,
  ...props
}: ComponentProps<"div"> & {
  output: ToolPart["output"];
  errorText: ToolPart["errorText"];
}) => {
  if (!(output || errorText)) return null;
  const body =
    typeof output === "string" ||
    (typeof output === "object" && !isValidElement(output)) ? (
      <CodeBlock
        className={cn(TOOL_CODE_CLS, "[&_pre]:max-h-[220px]")}
        code={
          typeof output === "string" ? output : JSON.stringify(output, null, 2)
        }
        language="json"
      />
    ) : (
      <div>{output as ReactNode}</div>
    );

  return (
    <div className={cn("space-y-1.5 overflow-hidden", className)} {...props}>
      <h4 className="m-0 text-[11px] font-medium text-[#6B7280]">
        {errorText ? "错误" : "返回结果"}
      </h4>
      {errorText ? (
        <div className="overflow-x-auto rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-2.5 py-2 text-xs text-[#B42318]">
          {errorText}
        </div>
      ) : (
        body
      )}
    </div>
  );
};
