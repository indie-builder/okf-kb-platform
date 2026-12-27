import {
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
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
  loadingDiff: boolean;
  rollingBack: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectFromSha: (sha: string) => void;
  onSelectToSha: (sha: string) => void;
  onRequestRollback: (rev: PageRevision) => void;
}

export function WikiHistoryDrawer({
  open,
  pagePath,
  revisions,
  loadingHistory,
  fromSha,
  toSha,
  diff,
  loadingDiff,
  rollingBack,
  onOpenChange,
  onSelectFromSha,
  onSelectToSha,
  onRequestRollback,
}: WikiHistoryDrawerProps) {
  const revisionOptions = useMemo(
    () =>
      revisions.map((r) => ({
        value: r.sha,
        label: `${r.sha.slice(0, 8)} - ${r.message.slice(0, 32)}`,
      })),
    [revisions],
  );

  return (
    <Drawer side="right" open={open} onOpenChange={onOpenChange}>
      <DrawerBackdrop />
      <DrawerContent initialFocus="content">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <DrawerTitle>Git 版本历史与 Diff</DrawerTitle>
            <DrawerDescription className="truncate">
              {pagePath}
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="关闭 Git 历史抽屉"
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X size={16} aria-hidden="true" />
          </DrawerClose>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[280px_1fr] max-[860px]:grid-cols-1">
          <div className="flex min-h-0 flex-col border-r border-border bg-background max-[860px]:border-r-0 max-[860px]:border-b">
            <div className="border-b border-border px-3.5 py-2.5 text-xs font-semibold text-muted-foreground">
              提交记录 ({revisions.length})
            </div>
            {loadingHistory ? (
              <div className="py-7 text-center text-[13px] text-muted-foreground">
                正在加载 Git 日志...
              </div>
            ) : revisions.length === 0 ? (
              <div className="py-7 text-center text-[13px] text-muted-foreground">
                该页面尚无 Git 提交记录。
              </div>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 overflow-y-auto p-2">
                {revisions.map((rev, index) => {
                  const isTarget = rev.sha === toSha;
                  const parent =
                    rev.parentSha ?? revisions[index + 1]?.sha ?? rev.sha;
                  return (
                    <li
                      key={rev.sha}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-xl border bg-card p-2.5",
                        isTarget
                          ? "border-[#3782FF] bg-[#E6F0FF]"
                          : "border-border",
                      )}
                    >
                      <Button
                        variant="ghost"
                        className="h-auto w-full flex-col items-stretch gap-1 p-0 text-left hover:bg-transparent"
                        onClick={() => {
                          onSelectToSha(rev.sha);
                          onSelectFromSha(parent);
                        }}
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#1B5FD6]">
                            <GitCommitHorizontal size={13} aria-hidden="true" />
                            {rev.sha.slice(0, 8)}
                          </span>
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <Clock size={11} aria-hidden="true" />
                            {formatRelativeTime(rev.committedAt)}
                          </span>
                        </div>
                        <div className="text-[13px] font-medium text-foreground">
                          {rev.message}
                        </div>
                        <div className="text-xs font-normal text-muted-foreground">
                          {rev.authorName}
                        </div>
                      </Button>

                      {index > 0 && pagePath && (
                        <div className="flex justify-end">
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
            )}
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <Select
                  items={revisionOptions}
                  value={fromSha || null}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) onSelectFromSha(val);
                  }}
                >
                  <SelectLabel>基线</SelectLabel>
                  <SelectTrigger className="w-[180px]">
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

              <div className="flex items-center gap-1.5">
                <Select
                  items={revisionOptions}
                  value={toSha || null}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) onSelectToSha(val);
                  }}
                >
                  <SelectLabel>目标</SelectLabel>
                  <SelectTrigger className="w-[180px]">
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

              {diff && (
                <span className="ml-auto inline-flex gap-2 font-mono text-xs font-semibold tabular-nums">
                  <span className="text-[#007A33]">+{diff.additions}</span>
                  <span className="text-[#B42318]">-{diff.deletions}</span>
                </span>
              )}
            </div>

            <Separator />

            <div className="min-h-0 flex-1 overflow-auto bg-background">
              {loadingDiff ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  正在计算差异...
                </div>
              ) : !diff ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  请选择两个版本以查看变更差异。
                </div>
              ) : !diff.unifiedDiff.trim() ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  版本 {diff.fromSha.slice(0, 8)} 与 {diff.toSha.slice(0, 8)}{" "}
                  无内容差异。
                </div>
              ) : (
                <pre className="m-0 py-3 font-mono text-xs leading-relaxed">
                  {diff.unifiedDiff.split("\n").map((line, i) => {
                    let cls = "whitespace-pre px-3.5";
                    if (line.startsWith("+++") || line.startsWith("---")) {
                      cls =
                        "whitespace-pre px-3.5 font-semibold text-muted-foreground";
                    } else if (line.startsWith("@@")) {
                      cls =
                        "whitespace-pre bg-[#E6F0FF] px-3.5 font-semibold text-[#1B5FD6]";
                    } else if (line.startsWith("+")) {
                      cls = "whitespace-pre bg-[#E6F9EE] px-3.5 text-[#007A33]";
                    } else if (line.startsWith("-")) {
                      cls = "whitespace-pre bg-[#FEF3F2] px-3.5 text-[#B42318]";
                    }
                    return (
                      <div
                        key={`${diff.fromSha}-${diff.toSha}-${i}`}
                        className={cls}
                      >
                        {line || " "}
                      </div>
                    );
                  })}
                </pre>
              )}
            </div>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
