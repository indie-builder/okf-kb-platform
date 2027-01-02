import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  CornerDownLeft,
} from "lucide-react";
import type { ReactNode } from "react";
import { LibraryMark } from "@/components/BrandEmblem";
import { Button } from "@/components/ui/button";
import type * as T from "@/types";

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
  onOpenLibrary?: () => void;
  onOpenPage: (kbId: string, page: string) => void;
  onFocusKb: (id: string) => void;
  children: ReactNode;
}) {
  const kb = p.singleKb;
  const profile = p.profile;
  const empty = profile && !profile.readiness.pageCount && !p.faqs.length;
  const hasSources = !!profile?.sourceStats.totalSources;
  const prompts = profile?.starterQuestions ?? [];
  const header = profile?.qaConfig.welcomeTitle || kb?.name || "知识问答";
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
      <div className="mx-auto flex w-full max-w-[740px] flex-col gap-5 py-14">
        <div className="space-y-2.5 px-6">
          <h2 className="m-0 text-[28px] leading-[1.2] font-semibold tracking-[-0.03em] text-foreground">
            {!p.kbs.length ? "尚无知识库内容" : header}
          </h2>
          <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
            {!p.kbs.length
              ? "当前工作区尚无知识库内容，请先创建知识库或导入文档，再开始知识问答。"
              : empty
                ? hasSources
                  ? "资料尚未更新为知识文档，可前往更新记录查看进度。"
                  : "库中暂时没有可供引用的文档，可前往资料与文件上传或导入文档。"
                : detail}
          </p>
          {!p.kbs.length && (
            <Button
              size="sm"
              variant="outline"
              render={
                <a
                  href={
                    p.workspaceId
                      ? `/projects/${encodeURIComponent(p.workspaceId)}/kbs`
                      : "/"
                  }
                />
              }
              onClick={
                p.onOpenLibrary
                  ? (e) => {
                      if (
                        e.button === 0 &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey
                      ) {
                        e.preventDefault();
                        p.onOpenLibrary?.();
                      }
                    }
                  : undefined
              }
            >
              前往知识库列表
              <ArrowUpRight size={14} aria-hidden />
            </Button>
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
              {hasSources ? "查看更新记录" : "查看资料与文件"}
              <ArrowUpRight size={14} aria-hidden />
            </Button>
          )}
        </div>
        {p.kbs.length > 0 && (!empty || hasSources) && p.children}
        {kb && profile && !empty && (
          <div className="space-y-7 px-6">
            {p.faqs.length > 0 && (
              <section>
                <h3 className="mb-2 text-[13px] font-medium tracking-normal text-muted-foreground">
                  常见问题
                </h3>
                <div className="divide-y divide-border-subtle border-y border-border-subtle">
                  {p.faqs.map((item) => (
                    <details key={item.id} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 text-[13px] font-medium text-foreground transition-colors duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground">
                        {item.question}
                        <ChevronDown
                          size={14}
                          className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-open:rotate-180"
                          aria-hidden
                        />
                      </summary>
                      <p className="m-0 pb-3 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-text-secondary">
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
                <h3 className="mb-2.5 text-[13px] font-medium tracking-normal text-muted-foreground">
                  推荐提问
                </h3>
                <div className="flex flex-wrap gap-2">
                  {prompts.map((prompt) => (
                    <Button
                      key={prompt}
                      variant="outline"
                      className="h-auto rounded-[18px] border-border bg-surface px-3.5 py-2 text-left text-[13px] leading-snug font-normal whitespace-normal text-text-secondary shadow-[var(--shadow-card)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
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
          <section className="px-6">
            <h3 className="mb-2.5 text-[12px] font-medium tracking-normal text-muted-foreground">
              限定到一个知识库
            </h3>
            <div className="flex flex-wrap gap-2">
              {[...p.kbs]
                .sort((a, b) => (b.pageCount ?? 0) - (a.pageCount ?? 0))
                .map((item) => {
                  const count = item.pageCount ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => p.onFocusKb(item.id)}
                      className={`inline-flex max-w-full cursor-pointer items-center gap-2 rounded-[9px] border border-border-subtle bg-surface px-3 py-1.5 text-left text-[13px] transition-[border-color,background-color,color,transform,scale] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] ${count === 0 ? "text-muted-foreground" : "text-foreground"}`}
                    >
                      <LibraryMark mode={item.mode} size={18} />
                      <span className="truncate font-medium">{item.name}</span>
                      {count > 0 && (
                        <span className="shrink-0 font-mono text-[12px] font-normal tabular-nums text-muted-foreground">
                          {count} 篇
                        </span>
                      )}
                    </button>
                  );
                })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
