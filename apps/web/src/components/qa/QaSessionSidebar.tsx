import {
  History,
  Link2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ChatSession, KnowledgeBase } from "@/types";

interface QaSessionSidebarProps {
  sessions: ChatSession[];
  loading: boolean;
  activeSessionId: string | null;
  searchQuery: string;
  kbs: KnowledgeBase[];
  legacySessionCount: number;
  importingLegacy: boolean;
  busy: boolean;
  onSearchChange: (q: string) => void;
  onSelectSession: (session: ChatSession) => void;
  onNewSession: () => void;
  onTogglePin: (session: ChatSession) => Promise<void>;
  onRenameSession: (session: ChatSession, title: string) => Promise<void>;
  onDeleteSession: (session: ChatSession) => Promise<void>;
  onImportLegacy: () => Promise<void>;
}

function groupSessions(sessions: ChatSession[]) {
  const pinned: ChatSession[] = [];
  const today: ChatSession[] = [];
  const last7d: ChatSession[] = [];
  const older: ChatSession[] = [];

  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const sevenDaysAgo = startOfToday - 7 * 24 * 60 * 60 * 1000;

  for (const session of sessions) {
    if (session.pinned) {
      pinned.push(session);
      continue;
    }
    const ts = Date.parse(session.lastMessageAt ?? session.updatedAt);
    if (!Number.isNaN(ts) && ts >= startOfToday) {
      today.push(session);
    } else if (!Number.isNaN(ts) && ts >= sevenDaysAgo) {
      last7d.push(session);
    } else {
      older.push(session);
    }
  }

  return [
    { key: "pinned", label: "置顶", items: pinned },
    { key: "today", label: "今天", items: today },
    { key: "7d", label: "近 7 天", items: last7d },
    { key: "older", label: "更早", items: older },
  ].filter((group) => group.items.length > 0);
}

export function QaSessionSidebar({
  sessions,
  loading,
  activeSessionId,
  searchQuery,
  kbs,
  legacySessionCount,
  importingLegacy,
  busy,
  onSearchChange,
  onSelectSession,
  onNewSession,
  onTogglePin,
  onRenameSession,
  onDeleteSession,
  onImportLegacy,
}: QaSessionSidebarProps) {
  const [renamingSession, setRenamingSession] = useState<ChatSession | null>(
    null,
  );
  const [renameTitle, setRenameTitle] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [deletingSession, setDeletingSession] = useState<ChatSession | null>(
    null,
  );

  const kbNameMap = new Map(kbs.map((kb) => [kb.id, kb.name]));
  const groups = groupSessions(sessions);

  const handleRenameSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!renamingSession || !renameTitle.trim()) return;
    setSavingRename(true);
    try {
      await onRenameSession(renamingSession, renameTitle.trim());
      setRenamingSession(null);
    } finally {
      setSavingRename(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#FAFAFB]">
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
        <Button
          variant="outline"
          size="sm"
          className="h-8 w-full justify-start gap-2 rounded-[10px] border-[#E5E7EB] bg-white px-2.5 text-[13px] font-medium text-[#0F0F10] shadow-none hover:border-[#D8DCE3] hover:bg-[#F3F4F6]"
          disabled={busy}
          aria-label="新建问答会话"
          onClick={onNewSession}
        >
          <Plus size={14} className="text-[#6B7280]" aria-hidden="true" />
          <span>新建会话</span>
          <span className="ml-auto font-mono text-[10.5px] font-normal text-[#9CA3AF]">
            ⌘⇧O
          </span>
        </Button>

        <InputGroup className="h-8 border-transparent bg-[#F1F2F4]/80 px-2.5 shadow-none hover:border-transparent hover:bg-[#ECEFF4]/80 focus-within:border-[#3782FF] focus-within:bg-white">
          <Search
            size={13}
            className="shrink-0 text-[#9CA3AF]"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索历史会话"
            value={searchQuery}
            onValueChange={onSearchChange}
            placeholder="搜索会话..."
            className="h-8 text-[12.5px]"
          />
          {searchQuery && (
            <InputClear
              aria-label="清空会话搜索"
              onClick={() => onSearchChange("")}
            />
          )}
        </InputGroup>

        {legacySessionCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-[9px] bg-[#EBF2FF]/80 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-[#1B5FD6]">
              <History size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">
                {legacySessionCount} 条本地历史会话
              </span>
            </div>
            <Button
              size="xs"
              variant="default"
              className="h-6 shrink-0 px-2 text-[11px]"
              disabled={importingLegacy}
              onClick={() => void onImportLegacy()}
            >
              {importingLegacy ? "导入中..." : "导入"}
            </Button>
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div[style*='table']]:!block [&_[data-slot=scroll-area-viewport]>div[style*='table']]:w-full [&_[data-slot=scroll-area-viewport]>div[style*='table']]:min-w-0">
        <div className="flex w-full min-w-0 flex-col gap-2 px-2 pt-1 pb-4">
          {loading && sessions.length === 0 ? (
            <div className="flex flex-col gap-2 px-1 pt-2">
              <Skeleton className="h-9 w-full rounded-[9px]" />
              <Skeleton className="h-9 w-full rounded-[9px]" />
              <Skeleton className="h-9 w-full rounded-[9px]" />
            </div>
          ) : groups.length === 0 ? (
            <div className="px-3 py-10 text-center text-xs text-[#9CA3AF]">
              {searchQuery.trim() ? "未找到匹配的会话" : "暂无历史会话"}
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="flex flex-col gap-0.5">
                <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[#9CA3AF]">
                  {group.label}
                </div>
                {group.items.map((session) => {
                  const isActive = session.id === activeSessionId;
                  const scopeLabel =
                    session.kbIds.length === 0
                      ? "跨库"
                      : session.kbIds.length === 1
                        ? (kbNameMap.get(session.kbIds[0] ?? "") ?? "单库")
                        : `${session.kbIds.length} 个知识库`;

                  return (
                    <div
                      key={session.id}
                      className={cn(
                        "group relative flex items-center rounded-[9px] px-2.5 py-2 transition-colors duration-150",
                        isActive
                          ? "bg-[#ECEFF4]/90 text-[#0F0F10]"
                          : "text-[#374151] hover:bg-[#F1F2F4]",
                      )}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onSelectSession(session)}
                        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 overflow-hidden text-left outline-none disabled:cursor-not-allowed"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {session.pinned && (
                            <Pin
                              size={11}
                              className="shrink-0 text-[#6B7280]"
                              aria-hidden="true"
                            />
                          )}
                          <span
                            className={cn(
                              "truncate text-[13px] leading-snug",
                              isActive
                                ? "font-medium text-[#0F0F10]"
                                : "font-normal text-[#1F2937]",
                            )}
                          >
                            {session.title}
                          </span>
                          {session.shareToken && (
                            <Link2
                              size={11}
                              className="shrink-0 text-[#9CA3AF]"
                              aria-label="已开启只读分享"
                            />
                          )}
                        </div>
                        <span className="truncate text-[11px] leading-tight text-[#9CA3AF]">
                          {scopeLabel}
                        </span>
                      </button>

                      <div
                        className={cn(
                          "pointer-events-none absolute top-0 right-0 bottom-0 flex items-center rounded-r-[9px] pr-1.5 pl-6 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-open]]:pointer-events-auto has-[[data-open]]:opacity-100",
                          isActive
                            ? "bg-gradient-to-l from-[#ECEFF4] via-[#ECEFF4]/95 to-transparent"
                            : "bg-gradient-to-l from-[#F1F2F4] via-[#F1F2F4]/95 to-transparent",
                        )}
                      >
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`会话操作 ${session.title}`}
                            className="size-6 rounded-md text-[#6B7280] hover:bg-white/80 hover:text-[#0F0F10]"
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() => void onTogglePin(session)}
                            >
                              {session.pinned ? (
                                <>
                                  <PinOff size={13} aria-hidden="true" />
                                  取消置顶
                                </>
                              ) : (
                                <>
                                  <Pin size={13} aria-hidden="true" />
                                  置顶会话
                                </>
                              )}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                setRenamingSession(session);
                                setRenameTitle(session.title);
                              }}
                            >
                              <Pencil size={13} aria-hidden="true" />
                              重命名
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setDeletingSession(session)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              删除会话
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </ScrollArea>

      <Dialog
        open={renamingSession !== null}
        onOpenChange={(open) => {
          if (!open) setRenamingSession(null);
        }}
      >
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>重命名会话</DialogTitle>
              <DialogDescription>
                修改该问答会话在侧边栏和分享页中的展示标题。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭重命名弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>
          <form className="flex flex-col gap-3" onSubmit={handleRenameSubmit}>
            <Input
              aria-label="会话新标题"
              value={renameTitle}
              onValueChange={setRenameTitle}
              placeholder="输入会话标题..."
              required
            />
            <div className="flex justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                取消
              </DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={savingRename || !renameTitle.trim()}
              >
                {savingRename ? "保存中..." : "保存"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deletingSession !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingSession(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认删除会话「{deletingSession?.title ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将永久删除该服务端会话及其所有消息分支、引用记录与反馈，且对应的分享链接将失效。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除会话 ${deletingSession?.title ?? ""} 及其消息与分享链接`}
              onClick={() => {
                if (deletingSession) {
                  void onDeleteSession(deletingSession);
                }
                setDeletingSession(null);
              }}
            >
              确认删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
