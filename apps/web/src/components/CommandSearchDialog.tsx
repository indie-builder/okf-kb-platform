import { ArrowRight, BookOpen, Loader2, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { searchKb } from "@/api";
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
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import type {
  ApiConfig,
  KbSearchMode,
  KbSearchResult,
  Workspace,
} from "@/types";

interface CommandSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  workspace: Workspace | null;
  onSelectHit: (kbId: string, page: string, section?: string) => void;
}

const MODES: Array<{ value: KbSearchMode; label: string }> = [
  { value: "hybrid", label: "Hybrid" },
  { value: "lexical", label: "BM25" },
  { value: "semantic", label: "Vector" },
];

export function CommandSearchDialog({
  open,
  onOpenChange,
  config,
  workspace,
  onSelectHit,
}: CommandSearchDialogProps) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<KbSearchMode>("hybrid");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setError(null);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      searchKb(config, {
        query: trimmed,
        workspaceId: workspace?.id,
        mode,
        limit: 12,
      })
        .then((res) => {
          if (active) setResults(res.results);
        })
        .catch((err) => {
          if (active) {
            setError(err instanceof Error ? err.message : "跨库检索失败");
            setResults([]);
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, query, mode, config, workspace?.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent className="max-w-2xl p-0 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div>
            <DialogTitle>全局跨库检索</DialogTitle>
            <DialogDescription>
              在当前项目「{workspace?.name ?? "默认项目"}」下所有知识库中按 H2
              章节实时检索
            </DialogDescription>
          </div>
          <DialogClose
            aria-label="关闭跨库检索弹窗"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X size={15} aria-hidden="true" />
          </DialogClose>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background px-5 py-3">
          <InputGroup className="min-w-[200px] flex-1">
            <Search
              size={14}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="跨库检索关键词"
              value={query}
              onValueChange={setQuery}
              placeholder="输入关键词、概念名或中文短语（如 分布式缓存、authentication）..."
              autoFocus
            />
            <InputClear aria-label="清空检索关键词">
              <X size={12} aria-hidden="true" />
            </InputClear>
          </InputGroup>

          <SegmentedControl
            aria-label="全局检索模式"
            value={mode}
            onValueChange={(val) => {
              if (val === "hybrid" || val === "lexical" || val === "semantic") {
                setMode(val);
              }
            }}
          >
            {MODES.map((m) => (
              <SegmentedControlItem key={m.value} value={m.value}>
                {m.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>

        <div className="max-h-[420px] overflow-y-auto p-3">
          {error && (
            <div className="mb-2 rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3 py-2 text-[13px] text-[#B42318]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted-foreground">
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              正在跨库检索...
            </div>
          ) : !query.trim() ? (
            <div className="py-10 text-center text-[13px] text-muted-foreground">
              输入关键词以跨知识库检索 OKF v0.3
              章节，点击命中项直接定位到对应页面
            </div>
          ) : results.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-muted-foreground">
              未在当前项目中找到与「{query}」匹配的章节
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {results.map((hit) => (
                <Button
                  key={`${hit.kbId}:${hit.page}#${hit.section}`}
                  variant="ghost"
                  className="h-auto w-full flex-col items-stretch gap-1.5 rounded-xl border border-transparent px-3.5 py-2.5 text-left hover:border-border hover:bg-background"
                  onClick={() => {
                    onSelectHit(hit.kbId, hit.page, hit.section);
                    onOpenChange(false);
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <BookOpen
                        size={13}
                        className="shrink-0 text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span className="truncate text-[13px] font-semibold text-foreground">
                        {hit.title}
                        {hit.heading ? ` / ${hit.heading}` : ""}
                      </span>
                      {hit.kbName && (
                        <Badge variant="secondary">{hit.kbName}</Badge>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge
                        variant="accent"
                        className="font-mono text-[11px] tabular-nums"
                      >
                        {hit.score.toFixed(3)}
                      </Badge>
                      <ArrowRight
                        size={13}
                        className="text-muted-foreground"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {hit.page}#{hit.section}
                  </div>
                  <p className="m-0 line-clamp-2 whitespace-normal text-xs font-normal text-foreground/75">
                    {hit.content}
                  </p>
                </Button>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
