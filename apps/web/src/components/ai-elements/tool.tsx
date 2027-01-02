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
      "group not-prose mb-4 w-full rounded-[10px] border border-border-subtle bg-surface",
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
      "space-y-3 p-3 text-foreground outline-none transition-[opacity,transform,translate] duration-[160ms] ease-[var(--ease-out)] data-starting-style:-translate-y-1 data-starting-style:opacity-0 data-ending-style:-translate-y-1 data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
      className,
    )}
    {...props}
  />
);

const TOOL_CODE_CLS =
  "rounded-[8px] border-border-subtle bg-surface-subtle/60 [&_pre]:p-2.5 [&_code]:text-[12px] [&_code]:leading-relaxed";

export const ToolInput = ({
  className,
  input,
  ...props
}: ComponentProps<"div"> & { input: ToolPart["input"] }) => (
  <div className={cn("space-y-1.5 overflow-hidden", className)} {...props}>
    <h4 className="m-0 text-[12px] font-medium text-muted-foreground">参数</h4>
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
      <h4 className="m-0 text-[12px] font-medium text-muted-foreground">
        {errorText ? "错误" : "返回结果"}
      </h4>
      {errorText ? (
        <div className="overflow-x-auto rounded-[8px] border border-err-border bg-err-bg px-2.5 py-2 text-[12px] text-err">
          {errorText}
        </div>
      ) : (
        body
      )}
    </div>
  );
};
