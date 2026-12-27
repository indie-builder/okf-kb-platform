import { ChevronRight, FilePlus2, FileText } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lintKnowledgeBase } from "@/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  OkfLintReportResponse,
  OkfLintWarningCode,
  OkfLintWarningDto,
} from "@/types";
import { normalizeWikiPath } from "@/utils/markdown";

const WARNING_CODE_ORDER: OkfLintWarningCode[] = [
  "dlp_leak",
  "invalid_mermaid",
  "broken_link",
  "expired_stale_after",
  "stale_verification",
  "orphan_page",
  "table_escaped_pipe",
];

const WARNING_CODE_META: Record<
  OkfLintWarningCode,
  { label: string; dotClass: string; textClass: string }
> = {
  dlp_leak: {
    label: "敏感信息风险",
    dotClass: "bg-[#D92D20]",
    textClass: "text-[#B42318]",
  },
  invalid_mermaid: {
    label: "Mermaid 语法错误",
    dotClass: "bg-[#D92D20]",
    textClass: "text-[#B42318]",
  },
  broken_link: {
    label: "失效内部链接",
    dotClass: "bg-[#F59E0B]",
    textClass: "text-[#9A4A00]",
  },
  expired_stale_after: {
    label: "内容已过有效期",
    dotClass: "bg-[#F59E0B]",
    textClass: "text-[#9A4A00]",
  },
  stale_verification: {
    label: "验证记录过期",
    dotClass: "bg-[#F59E0B]",
    textClass: "text-[#9A4A00]",
  },
  orphan_page: {
    label: "孤立文档",
    dotClass: "bg-[#9CA3AF]",
    textClass: "text-[#4B5563]",
  },
  table_escaped_pipe: {
    label: "表格转义提醒",
    dotClass: "bg-[#9CA3AF]",
    textClass: "text-[#4B5563]",
  },
};

interface KbLintHealthProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onCreatePage?: (targetPath: string) => void;
  onIssueCountChange?: (count: number) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbLintHealth({
  config,
  kbId,
  canWritePages,
  refreshSignal,
  pageTitleMap,
  onNavigateWiki,
  onCreatePage,
  onIssueCountChange,
  onNotify,
}: KbLintHealthProps) {
  const [report, setReport] = useState<OkfLintReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const onIssueCountChangeRef = useRef(onIssueCountChange);
  onIssueCountChangeRef.current = onIssueCountChange;

  const loadLint = useCallback(async () => {
    setLoading(true);
    try {
      const data = await lintKnowledgeBase(config, kbId);
      setReport(data);
      const count = data.warnings.length + data.wantedPages.length;
      onIssueCountChangeRef.current?.(count);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载规范体检结果失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kbId, onNotify]);

  useEffect(() => {
    void loadLint();
  }, [loadLint, refreshSignal]);

  const groupedWarnings = useMemo(() => {
    const warnings = report?.warnings ?? [];
    const byCode = new Map<OkfLintWarningCode, OkfLintWarningDto[]>();
    for (const warning of warnings) {
      const list = byCode.get(warning.code);
      if (list) {
        list.push(warning);
      } else {
        byCode.set(warning.code, [warning]);
      }
    }
    return WARNING_CODE_ORDER.filter((code) => byCode.has(code)).map(
      (code) => ({
        code,
        meta: WARNING_CODE_META[code],
        items: byCode.get(code) ?? [],
      }),
    );
  }, [report]);

  if (loading && report === null) {
    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-3.5 w-36" />
        </div>
      </section>
    );
  }

  const warnings = report?.warnings ?? [];
  const wantedPages = report?.wantedPages ?? [];
  const pageCount = report?.pageCount ?? 0;

  if (warnings.length === 0 && wantedPages.length === 0) {
    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
        <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
          <span
            className="size-1.5 shrink-0 rounded-full bg-[#00C352]"
            aria-hidden="true"
          />
          <span className="shrink-0 font-medium text-[#0F0F10]">规范体检</span>
          <span className="text-[#D1D5DB]" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-[#6B7280]">
            全部通过（
            <span className="font-mono tabular-nums">{pageCount}</span> 篇文档）
          </span>
        </div>
      </section>
    );
  }

  const hasCritical = warnings.some(
    (w) => w.code === "dlp_leak" || w.code === "invalid_mermaid",
  );

  return (
    <section className="flex flex-col border-b border-[#EAECEF] bg-white">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 bg-[#FAFAFB] px-6 py-2.5 text-left transition-colors hover:bg-[#F3F4F6]/70 max-[860px]:px-4"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12.5px]">
          <ChevronRight
            size={14}
            className={cn(
              "shrink-0 text-[#6B7280] transition-transform duration-150",
              expanded && "rotate-90",
            )}
            aria-hidden="true"
          />
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              hasCritical ? "bg-[#D92D20]" : "bg-[#F59E0B]",
            )}
            aria-hidden="true"
          />
          <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            规范体检
          </span>
          <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
            {warnings.length > 0 && `${warnings.length} 项规范提醒`}
            {warnings.length > 0 && wantedPages.length > 0 && " · "}
            {wantedPages.length > 0 && `${wantedPages.length} 篇待补充主题`}
            {pageCount > 0 && ` · 共 ${pageCount} 篇文档`}
          </span>
        </div>
        <span className="shrink-0 text-[12px] text-[#6B7280]">
          {expanded ? "收起" : "展开详情"}
        </span>
      </button>

      {expanded && (
        <div className="divide-y divide-[#ECEEF2] border-t border-[#EAECEF]">
          {groupedWarnings.map((group) => (
            <div key={group.code} className="bg-white">
              <div className="flex items-center justify-between gap-2 border-b border-[#F1F2F4] bg-[#FAFAFB]/70 px-6 py-2 text-[12px] max-[860px]:px-4">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 font-medium",
                    group.meta.textClass,
                  )}
                >
                  <span
                    className={cn("size-1.5 rounded-full", group.meta.dotClass)}
                    aria-hidden="true"
                  />
                  {group.meta.label}
                </span>
                <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                  {group.items.length} 项
                </span>
              </div>

              <div className="divide-y divide-[#F1F2F4]">
                {group.items.map((warn, idx) => {
                  const normalized = normalizeWikiPath(warn.page);
                  const title = pageTitleMap.get(normalized) ?? warn.page;
                  return (
                    <div
                      key={`${warn.code}-${warn.page}-${warn.target ?? idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-6 py-2.5 text-[12.5px] transition-colors hover:bg-[#F8FAFC] max-[860px]:px-4"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onNavigateWiki(warn.page)}
                            className="inline-flex max-w-full cursor-pointer items-center gap-1.5 text-left font-medium text-[#0F0F10] transition-colors hover:text-[#1B5FD6]"
                          >
                            <FileText
                              size={12.5}
                              className="shrink-0 text-[#9CA3AF]"
                              aria-hidden="true"
                            />
                            <span className="truncate">{title}</span>
                          </button>
                          <span className="truncate font-mono text-[11px] text-[#9CA3AF]">
                            {warn.page}
                          </span>
                        </div>
                        <p className="m-0 text-[12px] leading-snug text-[#4B5563]">
                          {warn.message}
                        </p>
                      </div>

                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-6 shrink-0 px-2 text-[11.5px] text-[#4B5563] hover:text-[#1B5FD6]"
                        onClick={() => onNavigateWiki(warn.page)}
                      >
                        查看文档
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {wantedPages.length > 0 && (
            <div className="bg-white">
              <div className="flex items-center justify-between gap-2 border-b border-[#F1F2F4] bg-[#FAFAFB]/70 px-6 py-2 text-[12px] max-[860px]:px-4">
                <span className="font-medium text-[#0F0F10]">
                  待补充主题（被引用但尚未创建）
                </span>
                <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                  {wantedPages.length} 篇
                </span>
              </div>

              <div className="divide-y divide-[#F1F2F4]">
                {wantedPages.map((item) => {
                  const visibleRefs = item.referencedBy.slice(0, 3);
                  const hiddenCount = Math.max(
                    0,
                    item.referencedBy.length - visibleRefs.length,
                  );
                  return (
                    <div
                      key={item.target}
                      className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 text-[12.5px] transition-colors hover:bg-[#F8FAFC] max-[860px]:px-4"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="truncate font-mono text-[12px] font-medium text-[#0F0F10]">
                            {item.target}
                          </code>
                          <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                            被引用 {item.count} 次
                          </span>
                        </div>
                        {visibleRefs.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-[#6B7280]">
                            <span>引用来源：</span>
                            {visibleRefs.map((refPath, index) => (
                              <span
                                key={refPath}
                                className="inline-flex items-center gap-1"
                              >
                                <button
                                  type="button"
                                  onClick={() => onNavigateWiki(refPath)}
                                  className="cursor-pointer font-mono text-[11px] text-[#4B5563] hover:text-[#1B5FD6] hover:underline"
                                >
                                  {pageTitleMap.get(
                                    normalizeWikiPath(refPath),
                                  ) ?? refPath}
                                </button>
                                {index < visibleRefs.length - 1 && (
                                  <span aria-hidden="true">、</span>
                                )}
                              </span>
                            ))}
                            {hiddenCount > 0 && (
                              <span className="font-mono text-[11px] text-[#9CA3AF]">
                                +{hiddenCount}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {canWritePages && onCreatePage && (
                        <Button
                          variant="outline"
                          size="xs"
                          className="h-7 shrink-0 bg-white text-[12px]"
                          onClick={() => onCreatePage(item.target)}
                        >
                          <FilePlus2 size={12} aria-hidden="true" />
                          去创建
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
