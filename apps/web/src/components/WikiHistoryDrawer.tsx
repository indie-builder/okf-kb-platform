import {
  AlertTriangle,
  Clock,
  GitCommitHorizontal,
  MoreHorizontal,
  RotateCcw,
  X,
} from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { PageDiff, PageRevision } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface WikiHistoryDrawerProps {
  open: boolean;
  pagePath: string;
  revisions: PageRevision[];
  loadingHistory: boolean;
  fromSha: string;
  toSha: string;
  diff: PageDiff | null;
  diffError?: string | null;
  loadingDiff: boolean;
  rollingBack: boolean;
  canWrite?: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectFromSha: (sha: string) => void;
  onSelectToSha: (sha: string) => void;
  onRequestRollback: (rev: PageRevision) => void;
}

interface ParsedDiffLine {
  kind: "meta" | "hunk" | "add" | "del" | "context";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

function parseUnifiedDiffLines(unifiedDiff: string): ParsedDiffLine[] {
  const rawLines = unifiedDiff.split("\n");
  let oldNum: number | null = null;
  let newNum: number | null = null;

  return rawLines.map((line) => {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ")
    ) {
      return { kind: "meta", oldLine: null, newLine: null, text: line };
    }
    if (line.startsWith("@@")) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNum = match ? Number(match[1]) : null;
      newNum = match ? Number(match[2]) : null;
      return { kind: "hunk", oldLine: null, newLine: null, text: line };
    }
    if (line.startsWith("+")) {
      const currentNew = newNum;
      if (newNum !== null) newNum += 1;
      return { kind: "add", oldLine: null, newLine: currentNew, text: line };
    }
    if (line.startsWith("-")) {
      const currentOld = oldNum;
      if (oldNum !== null) oldNum += 1;
      return { kind: "del", oldLine: currentOld, newLine: null, text: line };
    }
    const currentOld = oldNum;
    const currentNew = newNum;
    if (oldNum !== null) oldNum += 1;
    if (newNum !== null) newNum += 1;
    return {
      kind: "context",
      oldLine: currentOld,
      newLine: currentNew,
      text: line,
    };
  });
}

export function WikiHistoryDrawer({
  open,
  pagePath,
  revisions,
  loadingHistory,
  fromSha,
  toSha,
  diff,
  diffError,
  loadingDiff,
  rollingBack,
  canWrite = true,
  onOpenChange,
  onSelectFromSha,
  onSelectToSha,
  onRequestRollback,
}: WikiHistoryDrawerProps) {
  const revisionOptions = useMemo(
    () =>
      revisions.map((r) => ({
        value: r.sha,
        label: `${r.sha.slice(0, 8)} · ${r.message.slice(0, 40)}`,
      })),
    [revisions],
  );

  const parsedDiffLines = useMemo(
    () => (diff?.unifiedDiff ? parseUnifiedDiffLines(diff.unifiedDiff) : []),
    [diff?.unifiedDiff],
  );

  return (
    <Drawer side="right" open={open} onOpenChange={onOpenChange}>
      <DrawerBackdrop />
      <DrawerContent initialFocus="content">
        <div className="flex items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <DrawerTitle>Git 版本历史与 Diff</DrawerTitle>
            <DrawerDescription className="truncate font-mono text-[12px]">
              {pagePath}
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="关闭 Git 历史抽屉"
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-[#EAECEF] bg-white text-[#6B7280] transition-colors hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
          >
            <X size={16} aria-hidden="true" />
          </DrawerClose>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[272px_1fr] bg-white max-[860px]:grid-cols-1">
          <div className="flex min-h-0 flex-col border-r border-[#EAECEF] bg-[#FAFAFB] max-[860px]:max-h-[220px] max-[860px]:border-r-0 max-[860px]:border-b">
            <div className="border-b border-[#EAECEF] px-3.5 py-2.5 text-[12px] font-semibold text-[#4B5563]">
              提交记录 ({revisions.length})
            </div>
            {loadingHistory ? (
              <div className="flex flex-col gap-3 p-3.5">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : revisions.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[#6B7280]">
                该页面尚无 Git 提交记录。
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1">
                <ul className="m-0 flex list-none flex-col divide-y divide-[#ECEEF2] p-0">
                  {revisions.map((rev, index) => {
                    const isTarget = rev.sha === toSha;
                    const parent =
                      rev.parentSha ?? revisions[index + 1]?.sha ?? rev.sha;
                    return (
                      <li
                        key={rev.sha}
                        className={cn(
                          "group relative flex items-start gap-1 px-3 py-2.5 transition-colors hover:bg-[#F1F2F4]/80",
                          isTarget && "bg-[#ECEFF4]/90",
                        )}
                      >
                        <Button
                          variant="ghost"
                          className="h-auto min-w-0 flex-1 flex-col items-stretch gap-1 p-0 text-left whitespace-normal hover:bg-transparent"
                          onClick={() => {
                            onSelectToSha(rev.sha);
                            onSelectFromSha(parent);
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11.5px]">
                            <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#1B5FD6]">
                              <GitCommitHorizontal
                                size={12}
                                aria-hidden="true"
                              />
                              {rev.sha.slice(0, 8)}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-[#6B7280]">
                              <Clock size={10.5} aria-hidden="true" />
                              {formatRelativeTime(rev.committedAt)}
                            </span>
                          </div>
                          <div className="line-clamp-2 text-[12.5px] font-medium text-[#0F0F10]">
                            {rev.message}
                          </div>
                          <div className="truncate text-[11.5px] font-normal text-[#6B7280]">
                            {rev.authorName}
                          </div>
                        </Button>

                        {canWrite && index > 0 && pagePath && (
                          <div className="shrink-0 opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-open]]:opacity-100">
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                disabled={rollingBack}
                                aria-label={`更多版本操作 ${rev.sha.slice(0, 8)}`}
                              >
                                <MoreHorizontal size={14} aria-hidden="true" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                <DropdownMenuItem
                                  destructive
                                  disabled={rollingBack}
                                  onSelect={() => onRequestRollback(rev)}
                                >
                                  <RotateCcw size={13} aria-hidden="true" />
                                  回滚到此版本 ({rev.sha.slice(0, 7)})
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </ScrollArea>
            )}
          </div>

          <div className="flex min-h-0 flex-col bg-white">
            <div className="flex flex-wrap items-center gap-2.5 border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Select
                  items={revisionOptions}
                  value={fromSha || null}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) onSelectFromSha(val);
                  }}
                >
                  <SelectLabel>基线</SelectLabel>
                  <SelectTrigger className="w-[230px] max-w-[260px] bg-white text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {revisionOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex min-w-0 items-center gap-1.5">
                <Select
                  items={revisionOptions}
                  value={toSha || null}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) onSelectToSha(val);
                  }}
                >
                  <SelectLabel>目标</SelectLabel>
                  <SelectTrigger className="w-[230px] max-w-[260px] bg-white text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {revisionOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {diff && !diffError && (
                <span className="ml-auto inline-flex gap-2 font-mono text-xs font-semibold tabular-nums">
                  <span className="text-[#007A33]">+{diff.additions}</span>
                  <span className="text-[#B42318]">-{diff.deletions}</span>
                </span>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-auto bg-white">
              {loadingDiff ? (
                <div className="flex flex-col gap-2 p-5">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ) : diffError ? (
                <div className="p-5">
                  <div className="flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                    <AlertTriangle
                      size={15}
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>加载版本差异失败：{diffError}</span>
                  </div>
                </div>
              ) : !diff ? (
                <div className="py-8 text-center text-[13px] text-[#6B7280]">
                  请选择两个版本以查看变更差异。
                </div>
              ) : !diff.unifiedDiff.trim() ? (
                <div className="py-8 text-center text-[13px] text-[#6B7280]">
                  版本 {diff.fromSha.slice(0, 8)} 与 {diff.toSha.slice(0, 8)}{" "}
                  无内容差异。
                </div>
              ) : (
                <div className="py-2 font-mono text-[12px] leading-[1.6]">
                  {parsedDiffLines.map((line, i) => (
                    <div
                      key={`${diff.fromSha}-${diff.toSha}-${i}`}
                      className={cn(
                        "flex min-w-max items-stretch",
                        line.kind === "meta" &&
                          "bg-[#FAFAFB] font-semibold text-[#6B7280]",
                        line.kind === "hunk" &&
                          "bg-[#E6F0FF]/70 font-semibold text-[#1B5FD6]",
                        line.kind === "add" && "bg-[#E6F9EE] text-[#007A33]",
                        line.kind === "del" && "bg-[#FEF3F2] text-[#B42318]",
                        line.kind === "context" && "text-[#0F0F10]",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="w-10 shrink-0 select-none border-r border-[#F1F2F4] pr-2 text-right text-[11px] tabular-nums text-[#9CA3AF]"
                      >
                        {line.oldLine ?? ""}
                      </span>
                      <span
                        aria-hidden="true"
                        className="w-10 shrink-0 select-none border-r border-[#EAECEF] pr-2 text-right text-[11px] tabular-nums text-[#9CA3AF]"
                      >
                        {line.newLine ?? ""}
                      </span>
                      <span className="flex-1 whitespace-pre px-3">
                        {line.text || " "}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
