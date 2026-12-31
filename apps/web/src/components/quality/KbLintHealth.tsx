import { ChevronRight, FilePlus2 } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { lintKnowledgeBase } from "@/api";
import type {
  ApiConfig,
  OkfLintReportResponse,
  OkfLintWarningCode,
} from "@/types";
import { normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

const WARNING_META: Record<OkfLintWarningCode, [string, string, string]> = {
  dlp_leak: ["敏感信息风险", "bg-[#D92D20]", "text-[#B42318]"],
  invalid_mermaid: ["Mermaid 语法错误", "bg-[#D92D20]", "text-[#B42318]"],
  invalid_attested_computation: [
    "可验证计算格式错误",
    "bg-[#D92D20]",
    "text-[#B42318]",
  ],
  broken_link: ["失效内部链接", "bg-[#F59E0B]", "text-[#9A4A00]"],
  dangling_footnote: ["悬空脚注引用", "bg-[#F59E0B]", "text-[#9A4A00]"],
  reserved_file_frontmatter: [
    "保留文件含 Frontmatter",
    "bg-[#F59E0B]",
    "text-[#9A4A00]",
  ],
  expired_stale_after: ["内容已过有效期", "bg-[#F59E0B]", "text-[#9A4A00]"],
  stale_verification: ["验证记录过期", "bg-[#F59E0B]", "text-[#9A4A00]"],
  orphan_page: ["孤立文档", "bg-[#8C93A1]", "text-[#474B54]"],
  table_escaped_pipe: ["表格转义提醒", "bg-[#8C93A1]", "text-[#474B54]"],
};
const WARNING_ORDER = Object.keys(WARNING_META) as OkfLintWarningCode[];
const SUB_HDR =
  "flex items-center justify-between gap-2 border-b border-[#ECEEF2] bg-[#FAFBFD] px-4 py-2 text-xs md:px-6";
const SUB_ROW =
  "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs transition-colors duration-150 hover:bg-[#FAFBFD] md:px-6";

interface KbLintHealthProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onCreatePage?: (targetPath: string) => void;
  onIssueCountChange?: (count: number) => void;
  onNotify: Q.NotifyFn;
}

export function KbLintHealth(p: KbLintHealthProps) {
  const [expanded, setExpanded] = useState(false);
  const issueCb = useRef(p.onIssueCountChange);
  issueCb.current = p.onIssueCountChange;
  const [report, , loading, failure] = Q.useLoad<OkfLintReportResponse | null>(
    p,
    null,
    async () => {
      const r = await lintKnowledgeBase(p.config, p.kbId);
      issueCb.current?.(r.warnings.length + r.wantedPages.length);
      return r;
    },
    "加载规范体检结果失败",
  );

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
                <span className="truncate font-mono text-xs text-[#666B76]">
                  {w.page}
                </span>
              </>,
              <p className="text-[#474B54]">{w.message}</p>,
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
      <span className="font-medium text-[#0F0F10]">
        待补充主题（被引用但尚未创建）
      </span>,
      `${wanted.length} 篇`,
      wanted.map((it) => {
        const refs = it.referencedBy.slice(0, 3);
        const hidden = Math.max(0, it.referencedBy.length - refs.length);
        return row(
          it.target,
          <>
            <code className="truncate font-mono font-medium text-[#0F0F10]">
              {it.target}
            </code>
            <span className={`${Q.CLS.mono} text-[#5C626E]`}>
              被引用 {it.count} 次
            </span>
          </>,
          refs.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-[#5C626E]">
              <span>引用来源：</span>
              {refs.map((r, i) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => p.onNavigateWiki(r)}
                  className="cursor-pointer font-mono text-xs text-[#474B54] transition-colors duration-150 hover:text-[#1D63DF] hover:underline"
                >
                  {titleOf(r)}
                  {i < refs.length - 1 ? "、" : ""}
                </button>
              ))}
              {hidden > 0 && (
                <span className="font-mono text-xs tabular-nums text-[#666B76]">
                  +{hidden}
                </span>
              )}
            </div>
          ),
          p.canWritePages &&
            p.onCreatePage &&
            Q.btn("去创建", () => p.onCreatePage?.(it.target), FilePlus2),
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
      className={`shrink-0 text-[#5C626E] transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
    />
  );

  if (failure) return failure;

  return (
    <Q.QualitySectionShell
      title="规范体检"
      loading={loading && report === null}
      collapsed={!warnings.length && !wanted.length}
      leadDot="bg-[#00C352]"
      empty={
        <>
          全部通过（<span className="font-mono tabular-nums">{pageCount}</span>{" "}
          篇文档）
        </>
      }
      summary={summary}
      toggle={[
        expanded,
        () => setExpanded((v) => !v),
        hasCritical ? "bg-[#D92D20]" : "bg-[#F59E0B]",
        chev,
      ]}
    >
      {expanded && (
        <div className="divide-y divide-[#E4E6EB] border-t border-[#E4E6EB]">
          {groups.map(([key, hdr, count, rows]) => (
            <div key={key} className="bg-white">
              <div className={SUB_HDR}>
                {hdr}
                <span className={`${Q.CLS.mono} text-[#5C626E]`}>{count}</span>
              </div>
              <div className="divide-y divide-[#ECEEF2]">{rows}</div>
            </div>
          ))}
        </div>
      )}
    </Q.QualitySectionShell>
  );
}
