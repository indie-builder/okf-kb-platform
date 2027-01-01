import { AlertTriangle, Clock, GitCommitHorizontal, X } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import * as Drw from "@/components/ui/drawer";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { PageDiff, PageRevision } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface WikiHistoryDrawerProps {
  open: boolean;
  pagePath: string;
  revisions: PageRevision[];
  historyError?: string | null;
  loadingHistory: boolean;
  fromSha: string;
  toSha: string;
  diff: PageDiff | null;
  diffError?: string | null;
  loadingDiff: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectFromSha: (sha: string) => void;
  onSelectToSha: (sha: string) => void;
}

type DiffKind = "meta" | "hunk" | "add" | "del" | "context";

const DIFF_CLS: Record<DiffKind, string> = {
  meta: "bg-surface-subtle font-semibold text-muted-foreground",
  hunk: "bg-accent font-semibold text-accent-foreground",
  add: "bg-ok-bg text-ok",
  del: "bg-err-bg text-err",
  context: "text-foreground",
};

const CLS = {
  closeBtn:
    "inline-flex size-8 cursor-pointer items-center justify-center rounded-[6px] border border-border bg-surface text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground",
  revBtn:
    "h-auto min-w-0 flex-1 flex-col items-stretch gap-1 p-0 text-left whitespace-normal hover:bg-transparent",
  gutter:
    "w-10 shrink-0 select-none pr-2 text-right text-[11px] tabular-nums text-muted-foreground",
  empty: "py-8 text-center text-[13px] text-muted-foreground",
};

function parseDiff(unified: string) {
  let oldNum: number | null = null;
  let newNum: number | null = null;
  return unified.split("\n").map((text) => {
    if (/^(?:\+\+\+|---|diff |index )/.test(text))
      return { kind: "meta" as DiffKind, oldLine: null, newLine: null, text };
    if (text.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      oldNum = m ? Number(m[1]) : null;
      newNum = m ? Number(m[2]) : null;
      return { kind: "hunk" as DiffKind, oldLine: null, newLine: null, text };
    }
    const isAdd = text.startsWith("+");
    const isDel = !isAdd && text.startsWith("-");
    const oldLine = isAdd ? null : oldNum;
    const newLine = isDel ? null : newNum;
    if (!isAdd && oldNum !== null) oldNum += 1;
    if (!isDel && newNum !== null) newNum += 1;
    const kind: DiffKind = isAdd ? "add" : isDel ? "del" : "context";
    return { kind, oldLine, newLine, text };
  });
}

export function WikiHistoryDrawer(p: WikiHistoryDrawerProps) {
  const options = useMemo(
    () =>
      p.revisions.map((r) => ({
        value: r.sha,
        label: `${r.sha.slice(0, 8)} · ${r.message.slice(0, 40)}`,
      })),
    [p.revisions],
  );
  const lines = useMemo(
    () => (p.diff?.unifiedDiff ? parseDiff(p.diff.unifiedDiff) : []),
    [p.diff?.unifiedDiff],
  );
  const pickers: [string, string, (sha: string) => void][] = [
    ["基线", p.fromSha, p.onSelectFromSha],
    ["目标", p.toSha, p.onSelectToSha],
  ];

  const diffBody = p.loadingDiff ? (
    <div className="flex flex-col gap-2 p-5">
      {["w-1/3", "w-5/6", "w-4/5", "w-2/3", "w-3/4"].map((w) => (
        <Skeleton key={w} className={`h-4 ${w}`} />
      ))}
    </div>
  ) : !p.diff ? (
    p.diffError ? (
      <div className="p-5">
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[8px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err"
        >
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            加载版本差异失败：{p.diffError}
          </span>
        </div>
      </div>
    ) : (
      <div className={CLS.empty}>请选择两个版本以查看变更差异。</div>
    )
  ) : !p.diff.unifiedDiff.trim() ? (
    <div className={CLS.empty}>
      版本 {p.diff.fromSha.slice(0, 8)} 与 {p.diff.toSha.slice(0, 8)}{" "}
      无内容差异。
    </div>
  ) : (
    <div className="py-2 font-mono text-[12px] leading-[1.6]">
      {lines.map((l, i) => (
        <div
          key={`${p.diff?.fromSha}-${p.diff?.toSha}-${i}`}
          className={cn("flex min-w-max items-stretch", DIFF_CLS[l.kind])}
        >
          <span
            aria-hidden
            className={`${CLS.gutter} border-r border-border-subtle`}
          >
            {l.oldLine ?? ""}
          </span>
          <span aria-hidden className={`${CLS.gutter} border-r border-border`}>
            {l.newLine ?? ""}
          </span>
          <span className="flex-1 whitespace-pre px-3">{l.text || " "}</span>
        </div>
      ))}
    </div>
  );

  return (
    <Drw.Drawer side="right" open={p.open} onOpenChange={p.onOpenChange}>
      <Drw.DrawerBackdrop />
      <Drw.DrawerContent initialFocus="content">
        <div className="flex items-center justify-between gap-3 border-b border-border bg-surface px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <Drw.DrawerTitle>Git 版本历史与 Diff</Drw.DrawerTitle>
            <Drw.DrawerDescription
              className="truncate font-mono text-[12px]"
              title={p.pagePath}
            >
              {p.pagePath}
            </Drw.DrawerDescription>
          </div>
          <Drw.DrawerClose
            aria-label="关闭 Git 历史抽屉"
            className={CLS.closeBtn}
          >
            <X size={16} aria-hidden />
          </Drw.DrawerClose>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[272px_1fr] bg-surface max-[860px]:grid-cols-1">
          <div className="flex min-h-0 flex-col border-r border-border bg-surface-subtle max-[860px]:max-h-[220px] max-[860px]:border-r-0 max-[860px]:border-b">
            <div className="border-b border-border px-3.5 py-2.5 text-[12px] font-semibold tabular-nums text-text-secondary">
              提交记录 ({p.revisions.length})
            </div>
            {p.loadingHistory ? (
              <div className="flex flex-col gap-3 p-3.5">
                {[0, 1, 2].map((k) => (
                  <Skeleton key={k} className="h-12 w-full" />
                ))}
              </div>
            ) : !p.revisions.length ? (
              p.historyError ? (
                <div className="p-3.5">
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[8px] border border-err-border bg-err-bg px-3 py-2.5 text-[12.5px] text-err"
                  >
                    <AlertTriangle
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden
                    />
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                      加载提交历史失败：{p.historyError}
                    </span>
                  </div>
                </div>
              ) : (
                <div className={CLS.empty}>该页面尚无 Git 提交记录。</div>
              )
            ) : (
              <>
                {p.historyError && (
                  <div
                    role="alert"
                    className="border-b border-warn-border bg-warn-bg px-3.5 py-2 text-xs text-warn"
                  >
                    <span className="break-words [overflow-wrap:anywhere]">
                      刷新失败，当前展示上次加载记录：{p.historyError}
                    </span>
                  </div>
                )}
                <ScrollArea className="min-h-0 flex-1">
                  <ul className="m-0 flex list-none flex-col divide-y divide-border-subtle p-0">
                    {p.revisions.map((rev, i) => {
                      const parent =
                        rev.parentSha ?? p.revisions[i + 1]?.sha ?? rev.sha;
                      return (
                        <li
                          key={rev.sha}
                          className={cn(
                            "group relative flex items-start gap-1 px-3 py-2.5 transition-colors hover:bg-surface-hover/70",
                            rev.sha === p.toSha && "bg-accent hover:bg-accent",
                          )}
                        >
                          <Button
                            variant="ghost"
                            className={CLS.revBtn}
                            onClick={() => {
                              p.onSelectToSha(rev.sha);
                              p.onSelectFromSha(parent);
                            }}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11.5px]">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold text-accent-foreground">
                                <GitCommitHorizontal size={12} aria-hidden />
                                {rev.sha.slice(0, 8)}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
                                <Clock size={10.5} aria-hidden />
                                {formatRelativeTime(rev.committedAt)}
                              </span>
                            </div>
                            <div
                              className="line-clamp-2 text-[12.5px] font-medium text-foreground"
                              title={rev.message}
                            >
                              {rev.message}
                            </div>
                            <div
                              className="truncate text-[11.5px] font-normal text-muted-foreground"
                              title={rev.authorName}
                            >
                              {rev.authorName}
                            </div>
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </ScrollArea>
              </>
            )}
          </div>

          <div className="flex min-h-0 flex-col bg-surface">
            <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-surface-subtle px-4 py-2.5">
              {pickers.map(([label, val, onSel]) => (
                <div key={label} className="flex min-w-0 items-center gap-1.5">
                  <Sel.Select
                    items={options}
                    value={val || null}
                    onValueChange={(v) => {
                      if (typeof v === "string" && v) onSel(v);
                    }}
                  >
                    <Sel.SelectLabel>{label}</Sel.SelectLabel>
                    <Sel.SelectTrigger className="w-[230px] max-w-[260px] bg-surface text-[12px]">
                      <Sel.SelectValue />
                    </Sel.SelectTrigger>
                    <Sel.SelectContent>
                      {options.map((o) => (
                        <Sel.SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </Sel.SelectItem>
                      ))}
                    </Sel.SelectContent>
                  </Sel.Select>
                </div>
              ))}
              {p.diff && (
                <span className="ml-auto inline-flex gap-2 font-mono text-xs font-semibold tabular-nums">
                  <span className="text-ok">+{p.diff.additions}</span>
                  <span className="text-err">-{p.diff.deletions}</span>
                </span>
              )}
            </div>
            {p.diff && p.diffError && !p.loadingDiff && (
              <div
                role="alert"
                className="flex items-start gap-2 border-b border-warn-border bg-warn-bg px-4 py-2 text-xs text-warn"
              >
                <AlertTriangle
                  size={13}
                  className="mt-0.5 shrink-0"
                  aria-hidden
                />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  刷新失败，当前展示上次加载的版本差异：{p.diffError}
                </span>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto bg-surface">
              {diffBody}
            </div>
          </div>
        </div>
      </Drw.DrawerContent>
    </Drw.Drawer>
  );
}
