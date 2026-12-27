import {
  Code2,
  FileText,
  History,
  Layers,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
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
import { Badge } from "@/components/ui/badge";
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
import type { ChatSession, EffectiveQaProfile, KnowledgeBase } from "@/types";
import { formatRelativeTime } from "./qa-helpers";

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

function ProfileMiniIcon({ profile }: { profile: EffectiveQaProfile }) {
  if (profile === "code") {
    return (
      <Code2 size={12} className="shrink-0 text-[#256FE8]" aria-hidden="true" />
    );
  }
  if (profile === "docs") {
    return (
      <FileText
        size={12}
        className="shrink-0 text-[#4B5563]"
        aria-hidden="true"
      />
    );
  }
  return (
    <Layers size={12} className="shrink-0 text-[#6B7280]" aria-hidden="true" />
  );
}

function groupSessions(sessions: ChatSession[]): Array<{
  key: string;
  label: string;
  items: ChatSession[];
}> {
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
    { key: "pinned", label: "置顶会话", items: pinned },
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
      <div className="flex shrink-0 flex-col gap-2 border-b border-[#EAECEF] p-3">
        <div className="flex items-center gap-1.5">
          <InputGroup className="h-8 flex-1 bg-white">
            <Search
              size={13}
              className="ml-2.5 shrink-0 text-[#9CA3AF]"
              aria-hidden="true"
            />
            <Input
              aria-label="搜索历史会话"
              value={searchQuery}
              onValueChange={onSearchChange}
              placeholder="搜索会话标题或内容..."
              className="h-8 text-[12.5px]"
            />
            {searchQuery && (
              <InputClear
                aria-label="清空会话搜索"
                onClick={() => onSearchChange("")}
              />
            )}
          </InputGroup>
          <Button
            variant="outline"
            size="icon-sm"
            className="size-8 shrink-0 bg-white"
            disabled={busy}
            aria-label="新建问答会话"
            onClick={onNewSession}
          >
            <MessageSquarePlus size={14} aria-hidden="true" />
          </Button>
        </div>

        {legacySessionCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[#B8D4FF] bg-[#E6F0FF]/70 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-[#1B5FD6]">
              <History size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">
                发现 {legacySessionCount} 条本地历史会话
              </span>
            </div>
            <Button
              size="xs"
              variant="default"
              className="shrink-0"
              disabled={importingLegacy}
              onClick={() => void onImportLegacy()}
            >
              {importingLegacy ? "导入中..." : "一键导入"}
            </Button>
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 px-2 py-3">
          {loading && sessions.length === 0 ? (
            <div className="flex flex-col gap-2 px-1">
              <Skeleton className="h-10 w-full rounded-lg" />
              <Skeleton className="h-10 w-full rounded-lg" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          ) : groups.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-[#6B7280]">
              {searchQuery.trim()
                ? "未找到匹配的会话记录。"
                : "暂无历史会话，在右侧提问即可自动创建并保存。"}
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="flex flex-col gap-1">
                <div className="flex items-center justify-between px-2 pb-0.5 text-[11px] font-semibold text-[#6B7280]">
                  <span>{group.label}</span>
                  <span className="font-mono tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                {group.items.map((session) => {
                  const isActive = session.id === activeSessionId;
                  const scopeLabel =
                    session.kbIds.length === 0
                      ? "全部知识库"
                      : session.kbIds.length === 1
                        ? (kbNameMap.get(session.kbIds[0] ?? "") ?? "单库")
                        : `${session.kbIds.length} 个知识库`;

                  return (
                    <div
                      key={session.id}
                      className={cn(
                        "group flex items-start gap-1 rounded-[10px] border px-2.5 py-2 transition-colors",
                        isActive
                          ? "border-[#B8D4FF] bg-[#E6F0FF]"
                          : "border-transparent hover:bg-[#F1F2F4]",
                      )}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onSelectSession(session)}
                        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left outline-none disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center gap-1.5">
                          {session.pinned && (
                            <Pin
                              size={11}
                              className="shrink-0 text-[#256FE8]"
                              aria-hidden="true"
                            />
                          )}
                          <span
                            className={cn(
                              "truncate text-[13px] leading-snug",
                              isActive
                                ? "font-semibold text-[#0F0F10]"
                                : "font-medium text-[#1F2937]",
                            )}
                          >
                            {session.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-[#6B7280]">
                          <ProfileMiniIcon profile={session.activeProfile} />
                          <span className="truncate">{scopeLabel}</span>
                          <span className="text-[#D1D5DB]">·</span>
                          <span className="shrink-0 font-mono tabular-nums">
                            {formatRelativeTime(
                              session.lastMessageAt ?? session.updatedAt,
                            )}
                          </span>
                          {session.shareToken && (
                            <Badge
                              variant="accent"
                              className="px-1 py-0 text-[10px]"
                            >
                              已分享
                            </Badge>
                          )}
                        </div>
                      </button>

                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={`会话操作 ${session.title}`}
                          className="mt-0.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[#6B7280] opacity-70 hover:bg-white hover:text-[#0F0F10] group-hover:opacity-100"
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
