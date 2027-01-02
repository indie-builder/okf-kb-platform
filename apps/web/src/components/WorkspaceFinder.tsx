import {
  ArrowRight,
  BookOpen,
  Cable,
  CornerDownLeft,
  FileText,
  FlaskConical,
  GitPullRequest,
  HelpCircle,
  MessageCircleQuestion,
  MessageSquare,
  Network,
  RefreshCw,
  Route,
  Search,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { LibraryMark } from "@/components/BrandEmblem";
import * as C from "@/components/ui/command";
import * as D from "@/components/ui/dialog";
import type { AppRoute } from "@/lib/router";
import { useShell } from "@/lib/shell-context";
import { formatShortcut } from "@/lib/utils";
import {
  matchesKb,
  resolveWorkspaceHitRoute,
  useWorkspaceSearch,
} from "@/lib/workspace-search";
import type { ApiConfig, KnowledgeBase, Workspace } from "@/types";
import { highlight } from "@/utils/search-text";

type QuickAction = {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
  icon: typeof BookOpen;
  run: () => void;
};

const KBD_CLS =
  "inline-flex h-[19px] items-center justify-center rounded-[5px] border border-border bg-surface px-1.5 font-mono text-[12px] leading-none font-medium text-text-secondary shadow-[0_1px_0_rgba(15,39,92,0.06)]";

const ITEM_CLS =
  "cursor-pointer gap-3 rounded-[8px] px-3 py-2 text-[13px] text-foreground transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] data-highlighted:bg-accent/75 data-highlighted:text-accent-foreground data-highlighted:[&_svg]:text-accent-foreground";

export function WorkspaceFinder({
  config,
  workspace,
  kbs,
  activeKb,
  lastRead,
  canBrowseKb = true,
  canReview = true,
  canSync = true,
  canAsk = true,
  navigate,
  onClose,
}: {
  config: ApiConfig;
  workspace: Workspace;
  kbs: KnowledgeBase[];
  activeKb?: KnowledgeBase | null;
  lastRead?: { kbId: string; title: string; page: string };
  canBrowseKb?: boolean;
  canReview?: boolean;
  canSync?: boolean;
  canAsk?: boolean;
  navigate: (route: AppRoute) => void;
  onClose: () => void;
}) {
  const { openAskDrawer } = useShell();
  const [text, setText] = useState("");
  const [committedText, setCommittedText] = useState("");
  const rawQuery = committedText.trim();
  const commandMode = rawQuery.startsWith(">");
  const query = commandMode ? rawQuery.slice(1).trim() : rawQuery;
  const wsId = workspace.id;
  const allowAsk = canAsk && (!activeKb || canBrowseKb);
  const { search, retry } = useWorkspaceSearch(
    config,
    wsId,
    commandMode || !canBrowseKb ? "" : query,
  );
  const matches =
    commandMode || !canBrowseKb ? [] : kbs.filter((kb) => matchesKb(kb, query));
  const loading = Boolean(!commandMode && canBrowseKb && query && !search);
  const failed = Boolean(!commandMode && canBrowseKb && query && search?.error);
  const hits = !commandMode && canBrowseKb && query ? (search?.hits ?? []) : [];

  const open = useCallback(
    (route: AppRoute) => {
      onClose();
      navigate(route);
    },
    [onClose, navigate],
  );

  const quickActions = useMemo<QuickAction[]>(() => {
    const list: QuickAction[] = [];
    if (activeKb) {
      const kbId = activeKb.id;
      if (canBrowseKb) {
        list.push(
          {
            id: "go:wiki",
            label: `打开 ${activeKb.name} · 文档`,
            hint: "知识",
            keywords: ["wiki", "文档", "okf", "知识"],
            icon: BookOpen,
            run: () => open({ section: "kb", wsId, kbId, kbView: "wiki" }),
          },
          {
            id: "go:scenarios",
            label: `打开 ${activeKb.name} · 业务场景`,
            hint: "知识",
            keywords: ["scenarios", "场景", "链路"],
            icon: Route,
            run: () => open({ section: "kb", wsId, kbId, kbView: "scenarios" }),
          },
          {
            id: "go:faq",
            label: `打开 ${activeKb.name} · 常见问题`,
            hint: "知识",
            keywords: ["faq", "标准问答", "问答", "常见问题"],
            icon: HelpCircle,
            run: () => open({ section: "kb", wsId, kbId, kbView: "faq" }),
          },
          {
            id: "go:graph",
            label: `打开 ${activeKb.name} · 知识图谱`,
            hint: "图谱",
            keywords: ["graph", "图谱", "影响"],
            icon: Network,
            run: () => open({ section: "kb", wsId, kbId, kbView: "graph" }),
          },
          {
            id: "go:search",
            label: `打开 ${activeKb.name} · 全文检索`,
            hint: "检索",
            keywords: [
              "search",
              "高级全文检索",
              "检索",
              "全文",
              "bm25",
              "exact",
            ],
            icon: Search,
            run: () => open({ section: "kb", wsId, kbId, kbView: "search" }),
          },
        );
        if (canReview) {
          list.push({
            id: "go:review",
            label: `打开 ${activeKb.name} · 修订审批`,
            hint: "治理",
            keywords: [
              "review",
              "修订审批",
              "修订提案与治理",
              "治理",
              "提案",
              "quality",
            ],
            icon: GitPullRequest,
            run: () => open({ section: "kb", wsId, kbId, kbView: "review" }),
          });
        }
        list.push({
          id: "go:evals",
          label: `打开 ${activeKb.name} · 效果评测`,
          hint: "评测",
          keywords: [
            "eval",
            "audit",
            "ledger",
            "效果评测",
            "评测",
            "自查",
            "台账",
          ],
          icon: FlaskConical,
          run: () => open({ section: "kb", wsId, kbId, kbView: "evals" }),
        });
      }
      if (canSync) {
        list.push({
          id: "go:sync",
          label: `打开 ${activeKb.name} · 数据源连接`,
          hint: "同步",
          keywords: [
            "sync",
            "sources",
            "jobs",
            "数据源连接",
            "同步遥测",
            "同步",
            "资料",
            "编译",
          ],
          icon: Cable,
          run: () => open({ section: "kb", wsId, kbId, kbView: "sync" }),
        });
      }
    }
    if (allowAsk) {
      list.push({
        id: "cmd:ask",
        label: "打开知识问答",
        hint: formatShortcut("I"),
        keywords: ["ask", "ai", "问答", "知识问答", "抽屉", "chat", "助手"],
        icon: MessageSquare,
        run: () => {
          onClose();
          openAskDrawer();
        },
      });
    }
    return list;
  }, [
    activeKb,
    allowAsk,
    canBrowseKb,
    canReview,
    canSync,
    wsId,
    openAskDrawer,
    onClose,
    open,
  ]);

  const filteredActions = useMemo(() => {
    if (!commandMode && query) return [];
    const q = query.toLowerCase();
    if (!q) return commandMode ? quickActions : quickActions.slice(0, 4);
    return quickActions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.hint.toLowerCase().includes(q) ||
        a.keywords.some((k) => k.toLowerCase().includes(q)),
    );
  }, [commandMode, query, quickActions]);

  const showRecent = Boolean(!rawQuery && canBrowseKb && lastRead);
  const showFurtherAsk =
    !commandMode && Boolean(query) && allowAsk && !loading && !failed;
  const showFurtherAll = !commandMode && Boolean(query) && canBrowseKb;
  const hasResults =
    matches.length > 0 ||
    hits.length > 0 ||
    filteredActions.length > 0 ||
    showRecent ||
    showFurtherAsk ||
    showFurtherAll;
  const status = loading ? "loading" : failed ? "error" : "idle";

  return (
    <D.Dialog open onOpenChange={(o) => !o && onClose()}>
      <D.DialogBackdrop instant />
      <D.DialogContent
        instant
        onKeyDownCapture={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (
            allowAsk &&
            (e.metaKey || e.ctrlKey) &&
            !e.altKey &&
            e.key.toLowerCase() === "i"
          ) {
            e.preventDefault();
            e.stopPropagation();
            const trimmed = commandMode ? "" : query;
            onClose();
            openAskDrawer(trimmed ? { prompt: trimmed } : undefined);
          }
        }}
        className="top-[min(14dvh,128px)] max-h-[78dvh] max-w-[640px] translate-y-0 gap-0 overflow-hidden rounded-[14px] border border-border-strong/60 bg-surface p-0 shadow-[var(--shadow-popover)]"
      >
        <D.DialogTitle className="sr-only">快速查找与命令面板</D.DialogTitle>
        <D.DialogDescription className="sr-only">
          搜索当前工作区的知识库、常见问题、文档章节，或输入 &gt; 执行快捷命令
        </D.DialogDescription>
        <C.Command
          query={text}
          onQueryChange={(next, details) => {
            setText(next);
            if (!details.composing) setCommittedText(next);
          }}
          filter={false}
          status={status}
          className="h-auto min-h-0 rounded-none bg-surface [&_[data-slot=command-input-wrapper]]:h-12 [&_[data-slot=command-input-wrapper]]:shrink-0 [&_[data-slot=command-input-wrapper]]:gap-3 [&_[data-slot=command-input-wrapper]]:border-border-subtle [&_[data-slot=command-input-wrapper]]:px-4 [&_[data-slot=command-input-wrapper]]:pr-14"
        >
          <C.CommandInput
            autoFocus
            data-autofocus=""
            enterKeyHint="search"
            aria-label="输入知识库名称或文档关键词"
            placeholder="搜索知识库、文档或输入 > 执行快捷操作…"
            className="min-w-0 text-[15px] tracking-normal"
          />
          <D.DialogClose
            className="absolute top-2 right-3 flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-muted-foreground outline-none transition-[background-color,color,transform,scale] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)]"
            aria-label="关闭快速查找"
          >
            <X size={16} aria-hidden />
          </D.DialogClose>
          <C.CommandList className="min-h-0 max-h-[min(58dvh,480px)] px-2 py-2 empty:p-0 [&_mark]:rounded-[4px] [&_mark]:bg-accent [&_mark]:px-1 [&_mark]:font-medium [&_mark]:text-accent-foreground">
            {showRecent && lastRead && (
              <C.CommandGroup heading="最近阅读">
                <C.CommandItem
                  value={`recent:${lastRead.kbId}:${lastRead.page}`}
                  label={lastRead.title}
                  className={ITEM_CLS}
                  onSelect={() =>
                    open({
                      section: "kb",
                      wsId,
                      kbId: lastRead.kbId,
                      kbView: "wiki",
                      page: lastRead.page,
                    })
                  }
                >
                  <FileText aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {lastRead.title}
                  </span>
                  <span className="font-mono text-[12px] text-muted-foreground">
                    {lastRead.page}
                  </span>
                </C.CommandItem>
              </C.CommandGroup>
            )}
            {matches.length > 0 && (
              <C.CommandGroup heading="知识库">
                {matches.map((kb) => (
                  <C.CommandItem
                    key={kb.id}
                    value={`kb:${kb.id}`}
                    label={kb.name}
                    className="cursor-pointer gap-3 rounded-[8px] px-3 py-2 text-[13px] text-foreground transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] data-highlighted:bg-accent/75 data-highlighted:text-accent-foreground"
                    onSelect={() =>
                      open({ section: "kb", wsId, kbId: kb.id, kbView: "wiki" })
                    }
                  >
                    <span className="inline-flex size-[18px] shrink-0 items-center justify-center [&_svg]:size-[18px]!">
                      <LibraryMark mode={kb.mode} size={18} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {highlight(kb.name, query)}
                    </span>
                    <span className="text-[12px] tabular-nums text-muted-foreground">
                      {kb.pageCount ? `${kb.pageCount} 篇文档` : "暂无文档"}
                    </span>
                  </C.CommandItem>
                ))}
              </C.CommandGroup>
            )}
            {failed && (
              <C.CommandItem
                value="retry"
                label="文档检索失败，点击重试"
                className="cursor-pointer gap-3 rounded-[8px] px-3 py-2 text-[13px] text-err data-highlighted:bg-err-bg data-highlighted:text-err [&_svg]:text-err"
                onSelect={() => retry()}
              >
                <RefreshCw aria-hidden />
                文档检索失败，点击重试
              </C.CommandItem>
            )}
            {hits.length > 0 && (
              <C.CommandGroup heading="文档与常见问题">
                {hits.map((hit) => {
                  const route = resolveWorkspaceHitRoute(wsId, hit);
                  const faq =
                    route.section === "kb" && route.kbView === "search";
                  const scenario =
                    route.section === "kb" && route.kbView === "scenarios";
                  const Icon = faq
                    ? MessageCircleQuestion
                    : scenario
                      ? Route
                      : FileText;
                  const key = [hit.kbId, hit.page, hit.section].join("/");
                  return (
                    <C.CommandItem
                      key={key}
                      value={`hit:${key}`}
                      label={hit.title}
                      className={ITEM_CLS}
                      onSelect={() => open(route)}
                    >
                      <Icon aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium">
                          {highlight(hit.title, query)}
                        </span>
                        <span className="truncate text-[12px] text-muted-foreground">
                          {hit.kbName}
                          {faq
                            ? " · 常见问题"
                            : scenario
                              ? " · 业务场景"
                              : hit.heading && hit.heading !== hit.title
                                ? ` · ${hit.heading}`
                                : ""}
                        </span>
                      </span>
                      {hit.status === "deprecated" && (
                        <span className="rounded-[6px] border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[12px] font-medium text-warn">
                          已弃用
                        </span>
                      )}
                    </C.CommandItem>
                  );
                })}
              </C.CommandGroup>
            )}
            {filteredActions.length > 0 && (
              <C.CommandGroup heading={commandMode ? "快捷命令" : "快捷操作"}>
                {filteredActions.map((action) => {
                  const Icon = action.icon;
                  return (
                    <C.CommandItem
                      key={action.id}
                      value={action.id}
                      label={action.label}
                      className={ITEM_CLS}
                      onSelect={action.run}
                    >
                      <Icon aria-hidden />
                      <span className="min-w-0 flex-1 truncate">
                        {action.label}
                      </span>
                      {action.id === "cmd:ask" ? (
                        <kbd className={KBD_CLS}>{action.hint}</kbd>
                      ) : (
                        <span className="text-[12px] text-muted-foreground">
                          {action.hint}
                        </span>
                      )}
                    </C.CommandItem>
                  );
                })}
              </C.CommandGroup>
            )}
            {(showFurtherAsk || showFurtherAll) && (
              <C.CommandGroup heading="进一步操作">
                {showFurtherAsk && (
                  <C.CommandItem
                    value={`ask:${query}`}
                    label={`基于知识库提问「${query}」`}
                    className="cursor-pointer gap-3 rounded-[8px] px-3 py-2 text-[13px] text-accent-foreground transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] data-highlighted:bg-accent/75 data-highlighted:text-accent-foreground [&_svg]:text-accent-foreground"
                    onSelect={() => {
                      onClose();
                      openAskDrawer({ prompt: query });
                    }}
                  >
                    <MessageSquare aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      基于知识库提问「{query}」
                    </span>
                    <kbd className={KBD_CLS}>{formatShortcut("I")}</kbd>
                  </C.CommandItem>
                )}
                {showFurtherAll && activeKb && (
                  <C.CommandItem
                    className={`${ITEM_CLS} font-medium`}
                    value={`kb-search:${query}`}
                    label={`在「${activeKb.name}」高级检索「${query}」`}
                    onSelect={() =>
                      open({
                        section: "kb",
                        wsId,
                        kbId: activeKb.id,
                        kbView: "search",
                        searchQuery: query,
                      })
                    }
                  >
                    <Search aria-hidden />
                    <span className="min-w-0 flex-1 truncate">
                      在「{activeKb.name}」高级检索「{query}」
                    </span>
                  </C.CommandItem>
                )}
                {showFurtherAll && (
                  <C.CommandItem
                    className={`${ITEM_CLS} font-medium text-accent-foreground [&_svg]:text-accent-foreground`}
                    value="all"
                    label="在工作区查看全部结果"
                    onSelect={() =>
                      open({ section: "kbs", wsId, searchQuery: query })
                    }
                  >
                    <ArrowRight aria-hidden />
                    在工作区查看全部结果
                  </C.CommandItem>
                )}
              </C.CommandGroup>
            )}
          </C.CommandList>
          <C.CommandStatus className="hidden data-loading:block">
            {(state) => (state.loading ? "正在检索文档…" : null)}
          </C.CommandStatus>
          {!hasResults && !loading && (
            <C.CommandEmpty className="px-4 py-10 text-center text-[13px] text-muted-foreground data-loading:hidden">
              {query
                ? "没有匹配结果，试试更短的关键词或基于知识库提问。"
                : "此工作区还没有知识库"}
            </C.CommandEmpty>
          )}
        </C.Command>
        <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border-subtle bg-surface-subtle/60 px-4 py-2.5 text-[12px] text-muted-foreground">
          <span className="truncate">
            范围 ·{" "}
            {activeKb ? `${workspace.name} / ${activeKb.name}` : workspace.name}
          </span>
          <span className="flex shrink-0 items-center gap-3.5">
            <span className="inline-flex items-center gap-1.5">
              <kbd className={KBD_CLS}>&gt;</kbd>
              命令
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className={`${KBD_CLS} min-w-[19px] px-1`}>
                <CornerDownLeft size={11} aria-hidden />
              </kbd>
              打开
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className={KBD_CLS}>Esc</kbd>
              关闭
            </span>
          </span>
        </div>
      </D.DialogContent>
    </D.Dialog>
  );
}
