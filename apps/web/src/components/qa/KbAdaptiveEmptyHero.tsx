import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  CornerDownLeft,
  Terminal,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type * as T from "@/types";
import { KbModeIcon } from "./OkfInlineCitationTag";

export function KbAdaptiveEmptyHero(p: {
  workspaceId?: string;
  kbs: T.KnowledgeBase[];
  singleKb?: T.KnowledgeBase | null;
  profile: T.KbQaProfileResponse | null;
  faqs: T.KbFaq[];
  onSelectPrompt: (prompt: string) => void;
  onClearScope?: () => void;
  onOpenKbJobs?: (kbId: string) => void;
  onOpenKbSources?: (kbId: string) => void;
  onOpenPage: (kbId: string, page: string) => void;
  onFocusKb: (id: string) => void;
  children: ReactNode;
}) {
  const wsTarget = p.workspaceId || "<workspace-id>";
  const provisionCmd = `okfkb sync provision github --workspace ${wsTarget} --repo-url <repo> --wait`;
  const webCrawlCmd = `okfkb sync provision web-crawl --workspace ${wsTarget} --seed-url <url> --wait`;
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );
  const onCopyCmd = async () => {
    const ok = await navigator.clipboard.writeText(provisionCmd).then(
      () => true,
      () => false,
    );
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      setCopied(false);
      copyTimer.current = null;
    }, 1800);
  };
  const kb = p.singleKb;
  const profile = p.profile;
  const empty = profile && !profile.readiness.pageCount && !p.faqs.length;
  const hasSources = !!profile?.sourceStats.totalSources;
  const prompts = profile?.starterQuestions ?? [];
  const header = profile?.qaConfig.welcomeTitle || kb?.name || "跨库问答";
  const detail =
    profile?.qaConfig.welcomeSubtitle ||
    (kb
      ? profile
        ? profile.readiness.pageCount +
          " 篇文档" +
          (profile.readiness.driftIssueCount
            ? " · " + profile.readiness.driftIssueCount + " 项依据需要核对"
            : "")
        : kb.description
      : "当前范围包含 " + p.kbs.length + " 个知识库");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[740px] flex-col gap-6 py-12 max-[860px]:py-6">
        <div className="space-y-2.5 px-6 max-[860px]:px-4">
          <h2 className="m-0 text-2xl leading-snug font-semibold tracking-normal text-foreground">
            {!p.kbs.length ? "工作区中还没有知识库" : header}
          </h2>
          <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">
            {!p.kbs.length
              ? "通过 CLI 或 MCP（kb_sync_provision）接入外部仓库、飞书或网页文档，系统会自动建库并编译知识。"
              : empty
                ? hasSources
                  ? "资料还没有编译成知识文档，可前往流水线遥测查看编译进度。"
                  : "库中暂时没有可供引用的文档，可查看原始资料与流水线状态。"
                : detail}
          </p>
          {!p.kbs.length && (
            <div className="mt-2 flex flex-col gap-2 rounded-[12px] border border-border-subtle bg-surface-subtle/70 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <Terminal
                  size={14}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12.5px] text-foreground select-all">
                  {provisionCmd}
                </code>
                <Button
                  size="xs"
                  variant="outline"
                  className="h-7 shrink-0 gap-1.5 bg-surface px-2.5 text-[12px]"
                  onClick={() => void onCopyCmd()}
                >
                  {copied ? (
                    <Check size={12} className="text-ok" aria-hidden />
                  ) : (
                    <Copy
                      size={12}
                      className="text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  {copied ? "已复制" : "复制命令"}
                </Button>
              </div>
              <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                也支持{" "}
                <code className="rounded-[5px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
                  {webCrawlCmd}
                </code>{" "}
                或 MCP 工具{" "}
                <code className="rounded-[5px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
                  kb_sync_provision
                </code>
                。
              </p>
            </div>
          )}
          {empty && p.onClearScope && (
            <Button
              size="sm"
              className="mr-2"
              variant="outline"
              onClick={p.onClearScope}
            >
              切回全部知识库
            </Button>
          )}
          {empty && (hasSources ? p.onOpenKbJobs : p.onOpenKbSources) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                (hasSources ? p.onOpenKbJobs : p.onOpenKbSources)?.(
                  profile.kbId,
                )
              }
            >
              {hasSources ? "查看编译任务" : "查看流水线与资料"}
              <ArrowUpRight size={14} aria-hidden />
            </Button>
          )}
        </div>
        {p.kbs.length > 0 && (!empty || hasSources) && p.children}
        {kb && profile && !empty && (
          <div className="space-y-7 px-6 max-[860px]:px-4">
            {p.faqs.length > 0 && (
              <section>
                <h3 className="mb-2 text-[12.5px] font-medium tracking-normal text-muted-foreground">
                  常见问题
                </h3>
                <div className="divide-y divide-border-subtle border-y border-border-subtle">
                  {p.faqs.map((item) => (
                    <details key={item.id} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 text-[14px] font-medium text-foreground transition-colors duration-[140ms] ease-[var(--ease-out)] hover:text-accent-foreground">
                        {item.question}
                        <ChevronDown
                          size={14}
                          className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-open:rotate-180"
                          aria-hidden
                        />
                      </summary>
                      <p className="m-0 pb-3 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-text-secondary">
                        {item.answer}
                      </p>
                      {item.sourcePage && (
                        <Button
                          size="xs"
                          variant="link"
                          className="mb-3 px-0 text-accent-foreground"
                          onClick={() => p.onOpenPage(kb.id, item.sourcePage!)}
                        >
                          <BookOpen size={13} aria-hidden />
                          查看依据
                        </Button>
                      )}
                    </details>
                  ))}
                </div>
              </section>
            )}
            {prompts.length > 0 && (
              <section>
                <h3 className="mb-2.5 text-[12.5px] font-medium tracking-normal text-muted-foreground">
                  推荐提问
                </h3>
                <div className="flex flex-wrap gap-2">
                  {prompts.map((prompt) => (
                    <Button
                      key={prompt}
                      variant="outline"
                      className="h-auto rounded-[18px] border-border bg-surface px-3.5 py-2 text-left text-[13px] leading-snug font-normal whitespace-normal text-text-secondary shadow-[var(--shadow-card)] hover:border-accent-border hover:bg-accent hover:text-accent-foreground"
                      onClick={() => p.onSelectPrompt(prompt)}
                    >
                      <span>{prompt}</span>
                      <CornerDownLeft
                        size={13}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    </Button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
        {!kb && p.kbs.length > 0 && (
          <section className="px-6 max-[860px]:px-4">
            <h3 className="mb-2 text-[12.5px] font-medium tracking-normal text-muted-foreground">
              限定到一个知识库
            </h3>
            <div className="divide-y divide-border-subtle border-y border-border-subtle">
              {p.kbs.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="h-auto w-full justify-start gap-3 rounded-[8px] px-2.5 py-3 text-left text-foreground hover:bg-surface-hover active:scale-100"
                  onClick={() => p.onFocusKb(item.id)}
                >
                  <KbModeIcon
                    mode={item.mode === "code" ? "code" : "docs"}
                    size={16}
                    className={
                      item.mode === "code"
                        ? "text-accent-foreground"
                        : "text-muted-foreground"
                    }
                  />
                  <span className="min-w-0 flex-1 truncate text-[14px]">
                    {item.name}
                  </span>
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">
                    {item.pageCount ?? 0} 篇文档
                  </span>
                  <ArrowUpRight
                    size={14}
                    className="text-muted-foreground"
                    aria-hidden
                  />
                </Button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
