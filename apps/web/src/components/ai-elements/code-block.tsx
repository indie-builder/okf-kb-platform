"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon } from "lucide-react";
import type { ComponentProps, CSSProperties, HTMLAttributes } from "react";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  BundledLanguage,
  BundledTheme,
  HighlighterGeneric,
  ThemedToken,
} from "shiki";
import { createHighlighter } from "shiki";

interface TokenizedCode {
  tokens: ThemedToken[][];
  fg: string;
  bg: string;
}

const CodeBlockContext = createContext({ code: "" });
const hlCache = new Map<
  string,
  Promise<HighlighterGeneric<BundledLanguage, BundledTheme>>
>();
const tokCache = new Map<string, TokenizedCode>();
const subs = new Map<string, Set<(r: TokenizedCode) => void>>();

const LINE_NUM_CLS =
  "block before:content-[counter(line)] before:inline-block before:[counter-increment:line] before:w-8 before:mr-4 before:text-right before:text-muted-foreground/50 before:font-mono before:select-none";

const rawTokens = (code: string): TokenizedCode => ({
  bg: "transparent",
  fg: "inherit",
  tokens: code
    .split("\n")
    .map((l) =>
      l === "" ? [] : [{ color: "inherit", content: l } as ThemedToken],
    ),
});

export const highlightCode = (
  code: string,
  language: BundledLanguage,
  cb?: (r: TokenizedCode) => void,
): TokenizedCode | null => {
  const key = `${language}:${code.length}:${code.slice(0, 100)}:${code.length > 100 ? code.slice(-100) : ""}`;
  const cached = tokCache.get(key);
  if (cached) return cached;
  if (cb) {
    let s = subs.get(key);
    if (!s) subs.set(key, (s = new Set()));
    s.add(cb);
  }
  let hl = hlCache.get(language);
  if (!hl)
    hlCache.set(
      language,
      (hl = createHighlighter({
        langs: [language],
        themes: ["github-light", "github-dark"],
      })),
    );
  hl.then((h) => {
    const lang = h.getLoadedLanguages().includes(language) ? language : "text";
    const r = h.codeToTokens(code, {
      lang,
      themes: { dark: "github-dark", light: "github-light" },
    });
    const out: TokenizedCode = {
      bg: r.bg ?? "transparent",
      fg: r.fg ?? "inherit",
      tokens: r.tokens,
    };
    tokCache.set(key, out);
    for (const fn of subs.get(key) ?? []) fn(out);
    subs.delete(key);
  }).catch((err) => {
    console.error("Failed to highlight code:", err);
    subs.delete(key);
  });
  return null;
};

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
  language: BundledLanguage;
  showLineNumbers?: boolean;
}) => {
  const sync = useMemo(
    () => highlightCode(code, language) ?? rawTokens(code),
    [code, language],
  );
  const [asyncTok, setAsyncTok] = useState<TokenizedCode | null>(null);
  const keyRef = useRef({ code, language });
  if (keyRef.current.code !== code || keyRef.current.language !== language) {
    keyRef.current = { code, language };
    setAsyncTok(null);
  }
  useEffect(() => {
    let off = false;
    highlightCode(code, language, (r) => {
      if (!off) setAsyncTok(r);
    });
    return () => {
      off = true;
    };
  }, [code, language]);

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
            tokenized={asyncTok ?? sync}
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
