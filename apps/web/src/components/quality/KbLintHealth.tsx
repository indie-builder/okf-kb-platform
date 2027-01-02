import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PageState } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import {
  isTerminalAccessError,
  kbLintQuery,
  purgeQueryData,
  qk,
} from "@/lib/queries";
import type { ApiConfig, OkfLintWarningCode } from "@/types";
import { normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

const WARNING_META: Record<OkfLintWarningCode, [string, string, string]> = {
  dlp_leak: ["敏感信息风险", "bg-err-dot", "text-err"],
  invalid_mermaid: ["Mermaid 语法错误", "bg-err-dot", "text-err"],
  invalid_attested_computation: [
    "可验证计算格式错误",
    "bg-err-dot",
    "text-err",
  ],
  broken_link: ["失效内部链接", "bg-warn-dot", "text-warn"],
  dangling_footnote: ["悬空脚注引用", "bg-warn-dot", "text-warn"],
  reserved_file_frontmatter: [
    "保留文件含 Frontmatter",
    "bg-warn-dot",
    "text-warn",
  ],
  expired_stale_after: ["内容已过有效期", "bg-warn-dot", "text-warn"],
  stale_verification: ["验证记录过期", "bg-warn-dot", "text-warn"],
  orphan_page: ["孤立文档", "bg-muted-foreground", "text-text-secondary"],
  table_escaped_pipe: [
    "表格转义提醒",
    "bg-muted-foreground",
    "text-text-secondary",
  ],
};
const WARNING_ORDER = Object.keys(WARNING_META) as OkfLintWarningCode[];
const SUB_HDR =
  "flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/60 px-4 py-2 text-xs min-[860px]:px-6";
const SUB_ROW =
  "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs transition-colors duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-hover min-[860px]:px-6";

interface KbLintHealthProps {
  config: ApiConfig;
  kbId: string;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onIssueCountChange?: (count: number) => void;
  onNotify: Q.NotifyFn;
}

export function KbLintHealth(p: KbLintHealthProps) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const issueCb = useRef(p.onIssueCountChange);
  issueCb.current = p.onIssueCountChange;
  const lintQuery = useQuery(kbLintQuery(p.config, p.kbId));
  const terminalError = isTerminalAccessError(lintQuery.error);
  const report = terminalError ? null : (lintQuery.data ?? null);
  const loading = lintQuery.isPending;

  useEffect(() => {
    if (terminalError) {
      purgeQueryData(queryClient, qk.kbLint(p.config, p.kbId));
    }
  }, [queryClient, p.config, p.kbId, terminalError]);

  useEffect(() => {
    if (report) {
      issueCb.current?.(report.warnings.length + report.wantedPages.length);
    }
  }, [report]);

  const prevRefreshRef = useRef(p.refreshSignal);
  const refetchRef = useRef(lintQuery.refetch);
  refetchRef.current = lintQuery.refetch;
  useEffect(() => {
    if (prevRefreshRef.current === p.refreshSignal) return;
    prevRefreshRef.current = p.refreshSignal;
    void refetchRef.current();
  }, [p.refreshSignal]);

  const warnings = report?.warnings ?? [];
  const wanted = report?.wantedPages ?? [];
  const pageCount = report?.pageCount ?? 0;
  const titleOf = (path: string) =>
    p.pageTitleMap.get(normalizeWikiPath(path)) ?? path;

  const row = (key: string, top: ReactNode, sub: ReactNode, act: ReactNode) => (
    <div key={key} className={SUB_ROW}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">{top}</div>
        {sub}
      </div>
      {act}
    </div>
  );

  const groups: Array<[string, ReactNode, string, ReactNode]> =
    WARNING_ORDER.flatMap((code) => {
      const items = warnings.filter((w) => w.code === code);
      if (!items.length) return [];
      const [label, dotCls, txtCls] = WARNING_META[code];
      return [
        [
          code,
          Q.dot(dotCls, label, `font-medium ${txtCls}`),
          `${items.length} 项`,
          items.map((w, i) =>
            row(
              `${w.code}-${w.page}-${w.target ?? i}`,
              <>
                {Q.pageLink(titleOf(w.page), () => p.onNavigateWiki(w.page))}
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {w.page}
                </span>
              </>,
              <p className="text-text-secondary">{w.message}</p>,
              Q.btn(
                "查看文档",
                () => p.onNavigateWiki(w.page),
                null,
                false,
                "ghost",
              ),
            ),
          ),
        ],
      ];
    });

  if (wanted.length > 0) {
    groups.push([
      "wanted",
      <span className="font-medium text-foreground">
        待补充主题（被引用但尚未创建）
      </span>,
      `${wanted.length} 篇`,
      wanted.map((it) => {
        const refs = it.referencedBy.slice(0, 3);
        const hidden = Math.max(0, it.referencedBy.length - refs.length);
        return row(
          it.target,
          <>
            <code className="truncate font-mono font-medium text-foreground">
              {it.target}
            </code>
            <span className={`${Q.CLS.mono} text-muted-foreground`}>
              被引用 {it.count} 次
            </span>
          </>,
          refs.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
              <span>引用来源：</span>
              {refs.map((r, i) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => p.onNavigateWiki(r)}
                  className="cursor-pointer font-mono text-xs text-text-secondary transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-accent-foreground hover:underline"
                >
                  {titleOf(r)}
                  {i < refs.length - 1 ? "、" : ""}
                </button>
              ))}
              {hidden > 0 && (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  +{hidden}
                </span>
              )}
            </div>
          ),
          null,
        );
      }),
    ]);
  }

  const hasCritical = warnings.some(
    (w) =>
      w.code === "dlp_leak" ||
      w.code === "invalid_mermaid" ||
      w.code === "invalid_attested_computation",
  );
  const summary = [
    warnings.length > 0 && `${warnings.length} 项规范提醒`,
    wanted.length > 0 && `${wanted.length} 篇待补充主题`,
    pageCount > 0 && `共 ${pageCount} 篇文档`,
  ]
    .filter(Boolean)
    .join(" · ");
  const chev = (
    <ChevronRight
      size={14}
      className={`shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
    />
  );

  if (lintQuery.isError && (!report || terminalError)) {
    return (
      <PageState
        className="border-b border-border-subtle py-6"
        title="加载规范体检结果失败"
        retry={() => void lintQuery.refetch()}
      />
    );
  }

  const refreshWarning =
    lintQuery.isError && report && !terminalError ? (
      <div
        role="alert"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-4 py-2 text-xs text-warn min-[860px]:px-6"
      >
        <span
          className="min-w-0 truncate"
          title={Q.errMsg(lintQuery.error, "加载规范体检结果失败")}
        >
          规范体检刷新失败，当前保留上次内容
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-6 shrink-0 bg-surface px-2"
          onClick={() => void lintQuery.refetch()}
        >
          重试
        </Button>
      </div>
    ) : null;

  return (
    <>
      {refreshWarning}
      <Q.QualitySectionShell
        title="规范体检"
        loading={loading && report === null}
        collapsed={!warnings.length && !wanted.length}
        leadDot="bg-ok-dot"
        empty={
          <>
            全部通过（
            <span className="font-mono tabular-nums">{pageCount}</span> 篇文档）
          </>
        }
        summary={summary}
        toggle={[
          expanded,
          () => setExpanded((v) => !v),
          hasCritical ? "bg-err-dot" : "bg-warn-dot",
          chev,
        ]}
      >
        {expanded && (
          <div className="divide-y divide-border-subtle border-t border-border-subtle">
            {groups.map(([key, hdr, count, rows]) => (
              <div key={key} className="bg-surface">
                <div className={SUB_HDR}>
                  {hdr}
                  <span className={`${Q.CLS.mono} text-muted-foreground`}>
                    {count}
                  </span>
                </div>
                <div className="divide-y divide-border-subtle">{rows}</div>
              </div>
            ))}
          </div>
        )}
      </Q.QualitySectionShell>
    </>
  );
}
