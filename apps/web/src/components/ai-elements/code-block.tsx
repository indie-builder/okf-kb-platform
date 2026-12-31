"use client";

import {
  code as streamdownCode,
  type HighlightOptions,
  type HighlightResult,
} from "@streamdown/code";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon } from "lucide-react";
import type { ComponentProps, CSSProperties, HTMLAttributes } from "react";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type CodeLanguage = HighlightOptions["language"];
type CodeToken = HighlightResult["tokens"][number][number];

interface TokenizedCode {
  tokens: CodeToken[][];
  fg: string;
  bg: string;
}

const CodeBlockContext = createContext({ code: "" });

const LINE_NUM_CLS =
  "block before:content-[counter(line)] before:inline-block before:[counter-increment:line] before:w-8 before:mr-4 before:text-right before:text-muted-foreground/50 before:font-mono before:select-none";

const rawTokens = (code: string): TokenizedCode => ({
  bg: "transparent",
  fg: "inherit",
  tokens: code
    .split("\n")
    .map((line) =>
      line === "" ? [] : [{ color: "inherit", content: line, offset: 0 }],
    ),
});

const CodeBlockBody = memo(
  ({
    tokenized: t,
    showLineNumbers: nums,
  }: {
    tokenized: TokenizedCode;
    showLineNumbers: boolean;
  }) => (
    <pre
      className="dark:!bg-[var(--shiki-dark-bg)] dark:!text-[var(--shiki-dark)] m-0 p-4 text-sm"
      style={{ backgroundColor: t.bg, color: t.fg }}
    >
      <code
        className={cn(
          "font-mono text-sm",
          nums && "[counter-increment:line_0] [counter-reset:line]",
        )}
      >
        {t.tokens.map((line, li) => (
          <span key={`l-${li}`} className={nums ? LINE_NUM_CLS : "block"}>
            {line.length === 0
              ? "\n"
              : line.map((tk, ti) => (
                  <span
                    key={`t-${li}-${ti}`}
                    className="dark:!bg-[var(--shiki-dark-bg)] dark:!text-[var(--shiki-dark)]"
                    style={
                      {
                        backgroundColor: tk.bgColor,
                        color: tk.color,
                        fontStyle:
                          tk.fontStyle && tk.fontStyle & 1
                            ? "italic"
                            : undefined,
                        fontWeight:
                          tk.fontStyle && tk.fontStyle & 2 ? "bold" : undefined,
                        textDecoration:
                          tk.fontStyle && tk.fontStyle & 4
                            ? "underline"
                            : undefined,
                        ...tk.htmlStyle,
                      } as CSSProperties
                    }
                  >
                    {tk.content}
                  </span>
                ))}
          </span>
        ))}
      </code>
    </pre>
  ),
);
CodeBlockBody.displayName = "CodeBlockBody";

export const CodeBlockHeader = ({
  className,
  ...p
}: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex items-center justify-between border-b bg-muted/80 px-3 py-2 text-muted-foreground text-xs",
      className,
    )}
    {...p}
  />
);
export const CodeBlockTitle = ({
  className,
  ...p
}: HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex items-center gap-2", className)} {...p} />
);
export const CodeBlockFilename = ({
  className,
  ...p
}: HTMLAttributes<HTMLSpanElement>) => (
  <span className={cn("font-mono", className)} {...p} />
);
export const CodeBlockActions = ({
  className,
  ...p
}: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("-my-1 -mr-1 flex items-center gap-2", className)}
    {...p}
  />
);

export const CodeBlock = ({
  code,
  language,
  showLineNumbers = false,
  className,
  style,
  children,
  ...p
}: HTMLAttributes<HTMLDivElement> & {
  code: string;
  language: CodeLanguage;
  showLineNumbers?: boolean;
}) => {
  const fallback = useMemo(() => rawTokens(code), [code]);
  const [highlighted, setHighlighted] = useState<{
    code: string;
    language: CodeLanguage;
    tokenized: TokenizedCode;
  } | null>(null);
  const requestIdRef = useRef(0);

  useLayoutEffect(() => {
    const requestId = ++requestIdRef.current;
    let active = true;
    const apply = (result: HighlightResult) => {
      if (!active || requestIdRef.current !== requestId) return;
      setHighlighted((prev) =>
        prev?.code === code &&
        prev.language === language &&
        prev.tokenized.tokens === result.tokens
          ? prev
          : {
              code,
              language,
              tokenized: {
                bg: result.bg ?? "transparent",
                fg: result.fg ?? "inherit",
                tokens: result.tokens,
              },
            },
      );
    };
    const sync = streamdownCode.highlight(
      { code, language, themes: streamdownCode.getThemes() },
      apply,
    );
    if (sync) apply(sync);
    return () => {
      active = false;
    };
  }, [code, language]);

  const tokenized =
    highlighted?.code === code && highlighted.language === language
      ? highlighted.tokenized
      : fallback;

  return (
    <CodeBlockContext.Provider value={useMemo(() => ({ code }), [code])}>
      <div
        className={cn(
          "group relative w-full overflow-hidden rounded-md border bg-background text-foreground",
          className,
        )}
        data-language={language}
        style={{
          containIntrinsicSize: "auto 200px",
          contentVisibility: "auto",
          ...style,
        }}
        {...p}
      >
        {children}
        <div className="relative overflow-auto">
          <CodeBlockBody
            showLineNumbers={showLineNumbers}
            tokenized={tokenized}
          />
        </div>
      </div>
    </CodeBlockContext.Provider>
  );
};

export const CodeBlockCopyButton = ({
  onCopy,
  onError,
  timeout = 2000,
  children,
  className,
  ...p
}: ComponentProps<typeof Button> & {
  onCopy?: () => void;
  onError?: (err: Error) => void;
  timeout?: number;
}) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(0);
  const { code } = useContext(CodeBlockContext);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const copy = async () => {
    if (typeof window === "undefined" || !navigator?.clipboard?.writeText) {
      onError?.(new Error("Clipboard API not available"));
      return;
    }
    try {
      if (!copied) {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        onCopy?.();
        timerRef.current = window.setTimeout(() => setCopied(false), timeout);
      }
    } catch (err) {
      onError?.(err as Error);
    }
  };
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <Button
      className={cn("shrink-0", className)}
      onClick={copy}
      size="icon"
      variant="ghost"
      {...p}
    >
      {children ?? <Icon size={14} />}
    </Button>
  );
};
