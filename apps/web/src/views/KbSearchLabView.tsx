import { BookOpen, ExternalLink, FileSearch, Search, X } from "lucide-react";
import { useState } from "react";
import { readKbSections, searchKb } from "@/api";
import { ProvenanceDrawer } from "@/components/ProvenanceDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import type {
  ApiConfig,
  KbReadResponse,
  KbSearchMode,
  KbSearchResult,
  KnowledgeBase,
  Workspace,
} from "@/types";

interface KbSearchLabViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string, section?: string) => void;
}

const SEARCH_MODES: Array<{ value: KbSearchMode; label: string }> = [
  { value: "hybrid", label: "Hybrid" },
  { value: "lexical", label: "BM25" },
  { value: "semantic", label: "Vector" },
];

export function KbSearchLabView({
  config,
  workspace,
  kb,
  onOpenInWiki,
}: KbSearchLabViewProps) {
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<KbSearchMode>("hybrid");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [totalHits, setTotalHits] = useState<number | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<KbReadResponse | null>(null);

  const handleSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchError(null);
    try {
      const response = await searchKb(config, {
        query: trimmed,
        mode: searchMode,
        workspaceId: workspace?.id,
        kbId: kb.id,
        limit: 15,
      });
      setResults(response.results);
      setTotalHits(response.total);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "检索请求失败");
      setResults([]);
      setTotalHits(null);
    } finally {
      setSearching(false);
    }
  };

  const openProvenance = async (page: string, section: string) => {
    setDrawerOpen(true);
    setDrawerLoading(true);
    setDrawerError(null);
    setDrawerData(null);
    try {
      const data = await readKbSections(config, {
        kbId: kb.id,
        page,
        sections: [section],
        includeProvenance: true,
      });
      setDrawerData(data);
    } catch (err) {
      setDrawerError(
        err instanceof Error ? err.message : "加载章节原文与溯源失败",
      );
    } finally {
      setDrawerLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background px-7 py-6 max-[860px]:px-4">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <Card className="gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2">
              <FileSearch
                size={16}
                className="text-[#3782FF]"
                aria-hidden="true"
              />
              <h2 className="m-0 text-[15px] font-semibold text-foreground">
                单库检索实验室 · {kb.name}
              </h2>
            </div>

            <SegmentedControl
              aria-label="单库检索模式"
              value={searchMode}
              onValueChange={(val) => {
                if (
                  val === "hybrid" ||
                  val === "lexical" ||
                  val === "semantic"
                ) {
                  setSearchMode(val);
                }
              }}
            >
              {SEARCH_MODES.map((m) => (
                <SegmentedControlItem key={m.value} value={m.value}>
                  {m.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          <form className="flex items-center gap-2" onSubmit={handleSearch}>
            <InputGroup className="min-w-0 flex-1">
              <Search
                size={14}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="检索当前知识库 H2 章节"
                value={query}
                onValueChange={setQuery}
                placeholder={`在「${kb.name}」中测试 Hybrid / BM25 / Vector 召回效果...`}
              />
              <InputClear aria-label="清空单库检索输入">
                <X size={12} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Button type="submit" size="sm" disabled={searching}>
              {searching ? "检索中..." : "运行检索"}
            </Button>
          </form>
        </Card>

        {searchError && (
          <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
            {searchError}
          </div>
        )}

        {totalHits !== null && !searching && (
          <div className="text-xs font-medium tabular-nums text-muted-foreground">
            共命中 {totalHits} 个 H2 章节（模式：{searchMode}）
          </div>
        )}

        {results.length === 0 && !searching ? (
          <Card className="items-center py-12 text-center text-muted-foreground">
            <Search size={24} aria-hidden="true" />
            <p className="m-0 text-sm font-medium text-foreground">
              输入测试语句以验证当前知识库的章节级召回质量
            </p>
            <p className="m-0 text-xs">
              支持英文 BM25、中文三元组（Trigram）与向量 RRF
              融合排序，并可一键核验 Grounded Claims 溯源。
            </p>
          </Card>
        ) : (
          <div className="flex flex-col gap-3">
            {results.map((hit) => (
              <Card key={`${hit.page}#${hit.section}`} className="gap-2.5 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="m-0 mb-0.5 text-sm font-semibold text-foreground">
                      {hit.title}
                      {hit.heading ? ` / ${hit.heading}` : ""}
                    </h3>
                    <code className="font-mono text-xs text-muted-foreground">
                      {hit.page}#{hit.section}
                    </code>
                  </div>
                  <Badge variant="accent" className="font-mono tabular-nums">
                    {hit.score.toFixed(3)}
                  </Badge>
                </div>

                {hit.description && (
                  <p className="m-0 text-[13px] text-muted-foreground">
                    {hit.description}
                  </p>
                )}

                <p className="m-0 line-clamp-4 text-[13px] leading-relaxed text-foreground/80">
                  {hit.content}
                </p>

                {hit.sources && hit.sources.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {hit.sources.slice(0, 4).map((src) => (
                      <code
                        key={src}
                        className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-foreground/80"
                      >
                        {src}
                      </code>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void openProvenance(hit.page, hit.section)}
                  >
                    <BookOpen size={13} aria-hidden="true" />
                    查看完整章节 + 溯源
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onOpenInWiki(hit.page, hit.section)}
                  >
                    <ExternalLink size={13} aria-hidden="true" />在 OKF
                    知识体系中打开
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      <ProvenanceDrawer
        open={drawerOpen}
        loading={drawerLoading}
        error={drawerError}
        data={drawerData}
        onOpenChange={setDrawerOpen}
        onOpenInWiki={(_targetKbId, page, section) =>
          onOpenInWiki(page, section)
        }
      />
    </div>
  );
}
