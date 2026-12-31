import {
  ArrowRight,
  BookOpen,
  CornerDownLeft,
  FileText,
  MessageCircleQuestion,
  RefreshCw,
  X,
} from "lucide-react";
import { useState } from "react";
import * as C from "@/components/ui/command";
import * as D from "@/components/ui/dialog";
import type { AppRoute } from "@/lib/router";
import { cn } from "@/lib/utils";
import { matchesKb, useWorkspaceSearch } from "@/lib/workspace-search";
import type { ApiConfig, KnowledgeBase, Workspace } from "@/types";
import { highlight } from "@/utils/search-text";

export function WorkspaceFinder({
  config,
  workspace,
  kbs,
  navigate,
  onClose,
}: {
  config: ApiConfig;
  workspace: Workspace;
  kbs: KnowledgeBase[];
  navigate: (route: AppRoute) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [committedText, setCommittedText] = useState("");
  const query = committedText.trim();
  const wsId = workspace.id;
  const { search, retry } = useWorkspaceSearch(config, wsId, query);
  const matches = kbs.filter((kb) => matchesKb(kb, query));
  const loading = Boolean(query && !search);
  const failed = Boolean(query && search?.error);
  const hits = query ? (search?.hits ?? []) : [];
  const hasResults = matches.length > 0 || hits.length > 0;
  const status = loading ? "loading" : failed ? "error" : "idle";
  const open = (route: AppRoute) => {
    onClose();
    navigate(route);
  };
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
          }
        }}
        className="top-[min(14dvh,132px)] max-h-[78dvh] max-w-[620px] translate-y-0 gap-0 overflow-hidden rounded-xl p-0 max-[520px]:top-3 max-[520px]:max-h-[calc(100dvh-1.5rem)] max-[520px]:p-0"
      >
        <D.DialogTitle className="sr-only">快速查找</D.DialogTitle>
        <D.DialogDescription className="sr-only">
          搜索当前工作区的知识库、常见问题和文档章节
        </D.DialogDescription>
        <C.Command
          query={text}
          onQueryChange={(next, details) => {
            setText(next);
            if (!details.composing) setCommittedText(next);
          }}
          filter={false}
          status={status}
          className="h-auto min-h-0 [&_[data-slot=command-input-wrapper]]:h-14 [&_[data-slot=command-input-wrapper]]:shrink-0 [&_[data-slot=command-input-wrapper]]:gap-3 [&_[data-slot=command-input-wrapper]]:px-4 [&_[data-slot=command-input-wrapper]]:pr-14"
        >
          <C.CommandInput
            autoFocus
            aria-label="输入知识库名称或文档关键词"
            placeholder="输入知识库名称或文档关键词"
            className="min-w-0 text-[15px]"
          />
          <D.DialogClose
            className="absolute top-3 right-3 flex size-8 items-center justify-center rounded-lg text-[#59667A] hover:bg-muted"
            aria-label="关闭快速查找"
          >
            <X size={17} aria-hidden />
          </D.DialogClose>
          <C.CommandList className="min-h-0 max-h-[min(58dvh,480px)] px-1.5 py-1 empty:p-0">
            {matches.length > 0 && (
              <C.CommandGroup heading="知识库">
                {matches.map((kb) => (
                  <C.CommandItem
                    key={kb.id}
                    value={`kb:${kb.id}`}
                    label={kb.name}
                    className="cursor-pointer gap-3 rounded-lg px-3 py-2.5"
                    onSelect={() =>
                      open({ section: "kb", wsId, kbId: kb.id, kbView: "wiki" })
                    }
                  >
                    <BookOpen aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {highlight(kb.name, query)}
                    </span>
                    <span className="text-xs text-muted-foreground">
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
                className="cursor-pointer p-3 text-[13px]"
                onSelect={() => retry()}
              >
                <RefreshCw aria-hidden />
                文档检索失败，点击重试
              </C.CommandItem>
            )}
            {hits.length > 0 && (
              <C.CommandGroup heading="文档与常见问题">
                {hits.map((hit) => {
                  const faq = hit.page.startsWith("faq/");
                  const Icon = faq ? MessageCircleQuestion : FileText;
                  const key = [hit.kbId, hit.page, hit.section].join("/");
                  return (
                    <C.CommandItem
                      key={key}
                      value={`hit:${key}`}
                      label={hit.title}
                      className="cursor-pointer gap-3 rounded-lg px-3 py-2.5"
                      onSelect={() =>
                        open(
                          faq
                            ? {
                                section: "kb",
                                wsId,
                                kbId: hit.kbId,
                                kbView: "search",
                                searchQuery: hit.title,
                              }
                            : {
                                section: "kb",
                                wsId,
                                kbId: hit.kbId,
                                kbView: "wiki",
                                page: hit.page,
                                pageSection: hit.section,
                              },
                        )
                      }
                    >
                      <Icon aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium">
                          {highlight(hit.title, query)}
                        </span>
                        <span className="truncate text-xs text-[#5F6B7B]">
                          {hit.kbName}{" "}
                          {faq
                            ? " · 常见问题"
                            : hit.heading && hit.heading !== hit.title
                              ? ` · ${hit.heading}`
                              : ""}
                        </span>
                      </span>
                      {hit.status === "deprecated" && (
                        <span className="text-xs text-[#924D0A]">已弃用</span>
                      )}
                    </C.CommandItem>
                  );
                })}
              </C.CommandGroup>
            )}
            {query && hasResults && (
              <C.CommandItem
                className="cursor-pointer p-3 text-[13px] text-[#1B5FD6]"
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
          </C.CommandList>
          <C.CommandStatus className="hidden data-loading:block">
            {(state) => (state.loading ? "正在检索文档…" : null)}
          </C.CommandStatus>
          <C.CommandEmpty
            className={cn(
              "px-4 py-8 text-center text-sm data-loading:hidden",
              query ? "text-[#5F6B7B]" : "text-muted-foreground",
            )}
          >
            {(state) =>
              state.loading
                ? null
                : query
                  ? "没有匹配结果，试试更短的关键词。"
                  : "此工作区还没有知识库"
            }
          </C.CommandEmpty>
        </C.Command>
        <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border bg-[#FAFBFC] px-4 py-2.5 text-xs text-[#59667A]">
          <span className="truncate">范围 · {workspace.name}</span>
          <span className="flex shrink-0 items-center gap-1 max-[520px]:hidden">
            <CornerDownLeft size={13} aria-hidden /> 回车打开
          </span>
        </div>
      </D.DialogContent>
    </D.Dialog>
  );
}
