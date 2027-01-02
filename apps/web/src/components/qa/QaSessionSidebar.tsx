import * as I from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose } from "@/components/ui/dialog";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import type * as T from "@/types";
import { confirmDlg, menuBtn, modalDlg } from "./OkfInlineCitationTag";

const GROUPS = [
  ["pinned", "置顶"],
  ["today", "今天"],
  ["7d", "近 7 天"],
  ["older", "更早"],
] as const;
function groupSessions(sessions: T.ChatSession[]) {
  const b: Record<string, T.ChatSession[]> = {
    pinned: [],
    today: [],
    "7d": [],
    older: [],
  };
  const n = new Date();
  const t0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  for (const s of sessions) {
    const ts = Date.parse(s.lastMessageAt ?? s.updatedAt);
    b[
      s.pinned
        ? "pinned"
        : !Number.isNaN(ts) && ts >= t0
          ? "today"
          : !Number.isNaN(ts) && ts >= t0 - 604_800_000
            ? "7d"
            : "older"
    ].push(s);
  }
  return GROUPS.map(([key, label]) => ({ key, label, items: b[key] })).filter(
    (g) => g.items.length > 0,
  );
}

const MENU_WRAP =
  "okf-hover-reveal pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 flex items-center has-[[data-open]]:opacity-100!";

export function QaSessionSidebar(p: {
  sessions: T.ChatSession[];
  loading: boolean;
  failed: boolean;
  onLoadNext?: () => void;
  activeSessionId: string | null;
  searchQuery: string;
  kbs: T.KnowledgeBase[];
  legacySessionCount: number;
  importingLegacy: boolean;
  busy: boolean;
  onSearchChange: (q: string) => void;
  onSelectSession: (session: T.ChatSession) => void;
  onNewSession: () => void;
  onTogglePin: (session: T.ChatSession) => Promise<void> | void;
  onRenameSession: (
    session: T.ChatSession,
    title: string,
  ) => Promise<void> | void;
  onDeleteSession: (session: T.ChatSession) => Promise<void> | void;
  onImportLegacy: () => Promise<void> | void;
}) {
  const [renaming, setRenaming] = useState<T.ChatSession | null>(null);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<T.ChatSession | null>(null);
  const [searchLatched, setSearchLatched] = useState(false);

  const hasSearchTrigger =
    p.sessions.length > 5 || Boolean(p.onLoadNext) || p.searchQuery.length > 0;

  useEffect(() => {
    if (hasSearchTrigger) setSearchLatched(true);
  }, [hasSearchTrigger]);

  const kbNames = new Map(p.kbs.map((k) => [k.id, k.name]));
  const groups = groupSessions(p.sessions);

  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renaming || !title.trim()) return;
    setSaving(true);
    try {
      await p.onRenameSession(renaming, title.trim());
      setRenaming(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col border-r border-border-subtle/70 bg-surface-subtle/50">
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 self-start justify-start gap-1.5 rounded-[7px] border border-transparent px-2 text-[13px] font-medium text-text-secondary transition-[background-color,border-color,color,transform,scale] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-subtle [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          disabled={p.busy}
          aria-label="新建问答会话"
          onClick={p.onNewSession}
        >
          <I.Plus size={14} className="text-muted-foreground" aria-hidden />
          新建会话
        </Button>
        {(searchLatched || hasSearchTrigger) && (
          <InputGroup className="h-8 rounded-[8px] border-[var(--border-control)] bg-surface px-2.5 shadow-none [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] focus-within:border-[var(--ring)] focus-within:shadow-[0_0_0_3px_rgba(55,130,255,0.14)]">
            <I.Search
              size={13}
              className="shrink-0 text-muted-foreground"
              aria-hidden
            />
            <Input
              aria-label="搜索历史会话"
              value={p.searchQuery}
              onValueChange={p.onSearchChange}
              placeholder="搜索会话..."
              className="text-[13px]"
            />
            {p.searchQuery && (
              <InputClear
                aria-label="清空会话搜索"
                onClick={() => p.onSearchChange("")}
              />
            )}
          </InputGroup>
        )}
        {p.legacySessionCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-[8px] border border-accent-border bg-accent px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-accent-foreground">
              <I.History size={13} className="shrink-0" aria-hidden />
              <span className="truncate tabular-nums">
                {p.legacySessionCount} 条本地历史会话
              </span>
            </div>
            <Button
              size="xs"
              variant="default"
              className="h-6 min-w-[58px] shrink-0 justify-center px-2 text-[12px]"
              disabled={p.importingLegacy}
              onClick={() => void p.onImportLegacy()}
            >
              {p.importingLegacy ? "导入中..." : "导入"}
            </Button>
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div[style*='table']]:!block [&_[data-slot=scroll-area-viewport]>div[style*='table']]:w-full [&_[data-slot=scroll-area-viewport]>div[style*='table']]:min-w-0">
        <div className="flex w-full min-w-0 flex-col gap-2 px-2 pt-1 pb-4">
          {p.failed ? (
            <div
              role="alert"
              className="flex flex-col items-center gap-2 py-7 text-center text-[13px] text-muted-foreground"
            >
              未能加载会话列表
              <Button variant="outline" size="xs" onClick={p.onLoadNext}>
                重试
              </Button>
            </div>
          ) : null}
          {p.loading && !p.sessions.length ? (
            <div className="flex flex-col gap-2 px-1 pt-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-9 w-full rounded-[8px]" />
              ))}
            </div>
          ) : !p.sessions.length && !p.failed ? (
            <div className="px-3 py-10 text-center text-[12px] text-muted-foreground">
              {p.searchQuery.trim() ? "未找到匹配的会话" : "暂无历史会话"}
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.key} className="flex flex-col gap-0.5">
                <div className="px-2.5 pt-2.5 pb-1 text-[12px] font-medium text-muted-foreground">
                  {g.label}
                </div>
                {g.items.map((s) => {
                  const active = s.id === p.activeSessionId;
                  const scope = !s.kbIds.length
                    ? "跨库"
                    : s.kbIds.length === 1
                      ? (kbNames.get(s.kbIds[0] ?? "") ?? "单库")
                      : `${s.kbIds.length} 个知识库`;
                  return (
                    <div
                      key={s.id}
                      className={`group relative flex items-center rounded-[7px] px-2.5 py-1.5 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] ${active ? "bg-accent text-accent-foreground" : "text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"}`}
                    >
                      <button
                        type="button"
                        aria-current={active ? "true" : undefined}
                        disabled={p.busy}
                        onClick={() => p.onSelectSession(s)}
                        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 overflow-hidden text-left outline-none disabled:cursor-not-allowed"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {s.pinned && (
                            <I.Pin
                              size={11}
                              className={`shrink-0 ${active ? "text-accent-foreground" : "text-muted-foreground"}`}
                              aria-hidden
                            />
                          )}
                          <span
                            title={s.title}
                            className={`truncate text-[13px] leading-snug ${active ? "font-medium text-accent-foreground" : "font-normal text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"}`}
                          >
                            {s.title}
                          </span>
                          {(s.hasShareLink || s.shareToken) && (
                            <I.Link2
                              size={11}
                              className={`shrink-0 ${active ? "text-accent-foreground" : "text-muted-foreground"}`}
                              aria-label="已开启只读分享"
                            />
                          )}
                        </div>
                        <span
                          title={scope}
                          className="truncate text-[12px] leading-tight tabular-nums text-muted-foreground"
                        >
                          {scope}
                        </span>
                      </button>
                      <div className={MENU_WRAP}>
                        {menuBtn(
                          [
                            [
                              s.pinned ? I.PinOff : I.Pin,
                              s.pinned ? "取消置顶" : "置顶会话",
                              () => void p.onTogglePin(s),
                            ],
                            [
                              I.Pencil,
                              "重命名",
                              () => {
                                setRenaming(s);
                                setTitle(s.title);
                              },
                            ],
                            "-",
                            [I.Trash2, "删除会话", () => setDeleting(s), true],
                          ],
                          "end",
                          <DropdownMenuTrigger
                            aria-label={`会话操作 ${s.title}`}
                            className="pointer-events-auto size-6 rounded-[6px] bg-surface/95 text-muted-foreground shadow-[var(--shadow-pill)] backdrop-blur-xs [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground data-open:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:pointer-events-auto group-focus-within:pointer-events-auto"
                          >
                            <I.MoreHorizontal size={13} aria-hidden />
                          </DropdownMenuTrigger>,
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
          {p.onLoadNext && !p.failed && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full active:scale-100"
              disabled={p.loading}
              onClick={p.onLoadNext}
            >
              {p.loading ? "加载中…" : "加载更多会话"}
            </Button>
          )}
        </div>
      </ScrollArea>

      {modalDlg(
        renaming !== null,
        (o) => !o && setRenaming(null),
        "重命名会话",
        "修改该问答会话在侧边栏和分享页中的展示标题。",
        "关闭重命名弹窗",
        <form className="flex flex-col gap-3" onSubmit={submitRename}>
          <Input
            autoFocus
            data-autofocus=""
            aria-label="会话新标题"
            value={title}
            onValueChange={setTitle}
            placeholder="输入会话标题..."
            required
          />
          <div className="flex justify-end gap-2 border-t border-border-subtle pt-3">
            <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[8px] px-3 text-[13px] font-medium text-text-secondary transition-[transform,scale,background-color,color] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
              取消
            </DialogClose>
            <Button type="submit" size="sm" disabled={saving || !title.trim()}>
              {saving ? "保存中..." : "保存"}
            </Button>
          </div>
        </form>,
      )}

      {confirmDlg(
        deleting !== null,
        (o) => !o && setDeleting(null),
        `确认删除会话「${deleting?.title ?? ""}」？`,
        "将永久删除该服务端会话及其所有消息分支、引用记录与反馈，且对应的分享链接将失效。",
        "确认删除",
        `永久删除会话 ${deleting?.title ?? ""} 及其消息与分享链接`,
        () => {
          if (deleting) void p.onDeleteSession(deleting);
          setDeleting(null);
        },
      )}
    </div>
  );
}
