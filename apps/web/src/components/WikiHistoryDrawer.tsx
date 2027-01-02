import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  GitCommitHorizontal,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as AD from "@/components/ui/alert-dialog";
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
  canWrite?: boolean;
  onRollback?: (revisionSha: string) => Promise<void>;
  onOpenChange: (open: boolean) => void;
  onSelectFromSha: (sha: string) => void;
  onSelectToSha: (sha: string) => void;
}

type DiffKind = "hunk" | "add" | "del" | "context";

const DIFF_CLS: Record<DiffKind, { row: string; gutter: string }> = {
  hunk: {
    row: "bg-accent/70 font-medium text-accent-foreground",
    gutter: "bg-accent/90 text-accent-foreground/70",
  },
  add: {
    row: "bg-ok-bg/75 text-ok shadow-[inset_2px_0_0_var(--ok-dot)]",
    gutter: "bg-ok-bg text-ok/75",
  },
  del: {
    row: "bg-err-bg/75 text-err shadow-[inset_2px_0_0_var(--err-dot)]",
    gutter: "bg-err-bg text-err/75",
  },
  context: {
    row: "text-foreground/90",
    gutter: "text-muted-foreground/75",
  },
};

const CLS = {
  revBtn:
    "h-auto min-w-0 flex-1 flex-col items-stretch gap-1 p-0 text-left whitespace-normal [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent active:scale-100",
  gutter:
    "w-11 shrink-0 select-none pr-2.5 text-right text-[12px] tabular-nums",
  empty: "py-10 text-center text-[13px] text-muted-foreground",
};

function parseDiff(unified: string) {
  let oldNum: number | null = null;
  let newNum: number | null = null;
  let seenHunk = false;
  return unified
    .split("\n")
    .filter((text) => {
      if (text.startsWith("@@")) {
        seenHunk = true;
        return true;
      }
      if (!seenHunk && /^(?:\+\+\+|---|diff |index )/.test(text)) return false;
      return true;
    })
    .map((text) => {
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
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [rollbackError, setRollbackError] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    setRollbackOpen(false);
    setRollbackError("");
  }, [p.open, p.toSha]);

  const selectedRev = useMemo(
    () => p.revisions.find((r) => r.sha === p.toSha) ?? null,
    [p.revisions, p.toSha],
  );
  const canRollbackSelected = Boolean(
    p.canWrite &&
    p.onRollback &&
    selectedRev &&
    p.revisions.length > 1 &&
    selectedRev.sha !== p.revisions[0]?.sha,
  );
  const rollbackTarget =
    rollbackOpen && canRollbackSelected ? selectedRev : null;
  const lastRollbackTargetRef = useRef<PageRevision | null>(null);
  if (rollbackTarget) {
    lastRollbackTargetRef.current = rollbackTarget;
  }
  const displayRollbackTarget = rollbackTarget ?? lastRollbackTargetRef.current;

  const handleRollback = async () => {
    if (!p.onRollback || !rollbackTarget || rollingBack) return;
    setRollingBack(true);
    setRollbackError("");
    try {
      await p.onRollback(rollbackTarget.sha);
      setRollbackOpen(false);
    } catch (err) {
      setRollbackError(err instanceof Error ? err.message : "回滚版本失败");
    } finally {
      setRollingBack(false);
    }
  };

  const copySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(sha);
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(
        () => setCopiedSha((cur) => (cur === sha ? null : cur)),
        1600,
      );
    } catch {
      return;
    }
  };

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
    <div className="py-2 font-mono text-[12px] leading-[1.65]">
      {lines.map((l, i) => (
        <div
          key={`${p.diff?.fromSha}-${p.diff?.toSha}-${i}`}
          className={cn("flex min-w-max items-stretch", DIFF_CLS[l.kind].row)}
        >
          <span
            aria-hidden
            className={cn(
              CLS.gutter,
              "border-r border-border-subtle",
              DIFF_CLS[l.kind].gutter,
            )}
          >
            {l.oldLine ?? ""}
          </span>
          <span
            aria-hidden
            className={cn(
              CLS.gutter,
              "border-r border-border",
              DIFF_CLS[l.kind].gutter,
            )}
          >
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
      <Drw.DrawerContent initialFocus="content" className="w-[960px]">
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle bg-surface px-6 py-3.5">
          <div className="min-w-0 flex-1">
            <Drw.DrawerTitle className="tracking-normal">
              版本历史
            </Drw.DrawerTitle>
            <Drw.DrawerDescription className="mt-1 flex min-w-0 items-center">
              <span
                className="inline-flex max-w-full items-center truncate rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[12px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                title={p.pagePath}
              >
                {p.pagePath}
              </span>
            </Drw.DrawerDescription>
          </div>
          <Drw.DrawerClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="关闭版本历史抽屉"
                className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              />
            }
          >
            <X size={16} aria-hidden />
          </Drw.DrawerClose>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[256px_minmax(0,1fr)] bg-surface">
          <div className="flex min-h-0 flex-col border-r border-border-subtle bg-surface-subtle/60">
            <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2.5 text-[12px] font-semibold text-text-secondary">
              <span>提交记录</span>
              <span className="rounded-[6px] bg-surface-muted px-1.5 py-0.5 text-[12px] font-medium tabular-nums text-text-secondary">
                {p.revisions.length}
              </span>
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
                    className="flex items-start gap-2 rounded-[8px] border border-err-border bg-err-bg px-3 py-2.5 text-[13px] text-err"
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
                <div className={CLS.empty}>该文档尚无版本记录。</div>
              )
            ) : (
              <>
                {p.historyError && (
                  <div
                    role="alert"
                    className="border-b border-warn-border bg-warn-bg px-3.5 py-2 text-[12px] text-warn"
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
                      const copied = copiedSha === rev.sha;
                      return (
                        <li
                          key={rev.sha}
                          className={cn(
                            "group relative flex items-start gap-1.5 px-3.5 py-3 transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/65",
                            rev.sha === p.toSha &&
                              "bg-accent/70 shadow-[inset_2px_0_0_var(--primary)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/80",
                          )}
                        >
                          <Button
                            variant="ghost"
                            aria-current={
                              rev.sha === p.toSha ? "true" : undefined
                            }
                            className={CLS.revBtn}
                            onClick={() => {
                              p.onSelectToSha(rev.sha);
                              p.onSelectFromSha(parent);
                            }}
                          >
                            <div className="flex items-center justify-between gap-2 text-[12px]">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold tabular-nums text-accent-foreground">
                                <GitCommitHorizontal size={12} aria-hidden />
                                {rev.sha.slice(0, 8)}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
                                <Clock size={12} aria-hidden />
                                {formatRelativeTime(rev.committedAt)}
                              </span>
                            </div>
                            <div
                              className="line-clamp-2 text-[13px] font-medium text-foreground"
                              title={rev.message}
                            >
                              {rev.message}
                            </div>
                            <div
                              className="truncate text-[12px] font-normal text-muted-foreground"
                              title={rev.authorName}
                            >
                              {rev.authorName}
                            </div>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`复制提交 SHA ${rev.sha.slice(0, 8)}`}
                            className={cn(
                              "mt-0.5 size-6 shrink-0 rounded-[6px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                              copied
                                ? "opacity-100 text-ok"
                                : "okf-hover-reveal",
                            )}
                            onClick={() => void copySha(rev.sha)}
                          >
                            {copied ? (
                              <Check size={12} aria-hidden />
                            ) : (
                              <Copy size={12} aria-hidden />
                            )}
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
            <div className="flex items-center gap-2 border-b border-border-subtle bg-surface-subtle/60 px-5 py-2.5">
              {pickers.map(([label, val, onSel]) => (
                <div key={label} className="flex shrink-0 items-center gap-1.5">
                  <Sel.Select
                    items={options}
                    value={val || null}
                    onValueChange={(v) => {
                      if (typeof v === "string" && v) onSel(v);
                    }}
                  >
                    <Sel.SelectLabel className="shrink-0 whitespace-nowrap">
                      {label}
                    </Sel.SelectLabel>
                    <Sel.SelectTrigger className="w-[184px] bg-surface text-[12px]">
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
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {p.diff && (
                  <span className="inline-flex shrink-0 gap-1.5 pr-1 font-mono text-[12px] font-semibold tabular-nums">
                    <span className="rounded-[5px] bg-ok-bg px-1.5 py-0.5 text-ok">
                      +{p.diff.additions}
                    </span>
                    <span className="rounded-[5px] bg-err-bg px-1.5 py-0.5 text-err">
                      -{p.diff.deletions}
                    </span>
                  </span>
                )}
                {canRollbackSelected && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="shrink-0 bg-surface transition-[transform,scale,background-color,border-color,color] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                    disabled={rollingBack}
                    onClick={() => {
                      setRollbackError("");
                      setRollbackOpen(true);
                    }}
                  >
                    <RotateCcw size={12} aria-hidden />
                    回滚到此版本
                  </Button>
                )}
              </div>
            </div>
            {p.diff && p.diffError && !p.loadingDiff && (
              <div
                role="alert"
                className="flex items-start gap-2 border-b border-warn-border bg-warn-bg px-4 py-2 text-[12px] text-warn"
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

      <AD.AlertDialog
        open={rollbackTarget !== null}
        onOpenChange={(o) => !rollingBack && setRollbackOpen(o)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>回滚到此版本</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            {displayRollbackTarget
              ? `确定将「${p.pagePath}」回滚到版本 ${displayRollbackTarget.sha.slice(0, 8)}（${displayRollbackTarget.message}）？这会创建一条新的提交记录。`
              : ""}
          </AD.AlertDialogDescription>
          {rollbackError && (
            <p role="alert" className="m-0 text-[13px] wrap-anywhere text-err">
              {rollbackError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={rollingBack}>
              取消
            </AD.AlertDialogClose>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={rollingBack}
              onClick={() => {
                if (rollbackTarget) void handleRollback();
              }}
            >
              {rollingBack ? "回滚中…" : "确认回滚"}
            </Button>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </Drw.Drawer>
  );
}
