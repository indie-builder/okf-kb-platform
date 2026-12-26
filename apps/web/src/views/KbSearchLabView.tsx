import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Link2,
  Loader2,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { readKbSections, searchKb } from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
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
  { value: "hybrid", label: "混合检索" },
  { value: "lexical", label: "关键词检索" },
  { value: "semantic", label: "语义检索" },
];

const SEARCH_MODE_LABELS: Record<KbSearchMode, string> = {
  hybrid: "混合检索",
  lexical: "关键词检索",
  semantic: "语义检索",
};

const QUICK_QUERIES = ["architecture", "API", "MCP", "Grounded Claims"];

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

  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<KbReadResponse | null>(null);

  const loadSectionPreview = useCallback(
    async (hit: KbSearchResult) => {
      setSelectedHitKey(`${hit.page}#${hit.section}`);
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const data = await readKbSections(config, {
          kbId: kb.id,
          page: hit.page,
          sections: [hit.section],
          includeProvenance: true,
        });
        setPreviewData(data);
      } catch (err) {
        setPreviewError(
          err instanceof Error ? err.message : "加载章节原文与溯源失败",
        );
        setPreviewData(null);
      } finally {
        setPreviewLoading(false);
      }
    },
    [config, kb.id],
  );

  const executeSearch = useCallback(
    async (rawQuery: string, modeOverride?: KbSearchMode) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      const modeToUse = modeOverride ?? searchMode;
      setSearching(true);
      setSearchError(null);
      try {
        const response = await searchKb(config, {
          query: trimmed,
          mode: modeToUse,
          workspaceId: workspace?.id,
          kbId: kb.id,
          limit: 20,
        });
        setResults(response.results);
        setTotalHits(response.total);
        if (response.results.length > 0) {
          void loadSectionPreview(response.results[0]);
        } else {
          setSelectedHitKey(null);
          setPreviewData(null);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : "检索请求失败");
        setResults([]);
        setTotalHits(null);
        setSelectedHitKey(null);
        setPreviewData(null);
      } finally {
        setSearching(false);
      }
    },
    [config, kb.id, workspace?.id, searchMode, loadSectionPreview],
  );

  useEffect(() => {
    setResults([]);
    setTotalHits(null);
    setSelectedHitKey(null);
    setPreviewData(null);
    setSearchError(null);
  }, [kb.id]);

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault();
    void executeSearch(query);
  };

  const selectedHit =
    results.find((r) => `${r.page}#${r.section}` === selectedHitKey) ?? null;

  return (
    <PageShell>
      <PageHeader
        icon={<FileSearch size={16} />}
        title="检索实验室"
        count={totalHits !== null ? `${totalHits} 命中` : undefined}
        meta={
          <span className="text-[12px] text-[#6B7280]">
            {kb.name} · H2 章节召回与 Grounded Claims 溯源
          </span>
        }
      />

      <PageToolbar
        left={
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={handleSearch}
          >
            <InputGroup className="h-7 min-w-0 max-w-lg flex-1 bg-white">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="检索当前知识库 H2 章节"
                className="h-7 text-[12.5px]"
                value={query}
                onValueChange={setQuery}
                placeholder={`在「${kb.name}」中输入关键词或技术问题，验证召回排序...`}
              />
              <InputClear aria-label="清空单库检索输入">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Button
              type="submit"
              size="xs"
              className="h-7 px-3"
              disabled={searching}
            >
              {searching ? (
                <Loader2
                  size={12}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              {searching ? "检索中..." : "运行检索"}
            </Button>
          </form>
        }
        right={
          <Select
            items={SEARCH_MODES}
            value={searchMode}
            onValueChange={(val) => {
              if (val === "hybrid" || val === "lexical" || val === "semantic") {
                setSearchMode(val);
                if (query.trim()) {
                  void executeSearch(query, val);
                }
              }
            }}
          >
            <SelectTrigger
              aria-label="单库检索模式"
              className="h-7 w-[124px] bg-white text-[12.5px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SEARCH_MODES.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      {searchError && (
        <div className="shrink-0 border-b border-[#fecdca] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]">
          {searchError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[960px]:flex-col">
        <aside className="flex w-[44%] min-w-[320px] shrink-0 flex-col border-r border-[#EAECEF] bg-white max-[960px]:h-[45%] max-[960px]:w-full max-[960px]:border-r-0 max-[960px]:border-b">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11.5px] font-medium text-[#6B7280]">
            <span>排序召回结果</span>
            <span className="font-mono tabular-nums">
              {totalHits !== null
                ? `${results.length} / ${totalHits} 章节 · ${SEARCH_MODE_LABELS[searchMode]}`
                : SEARCH_MODE_LABELS[searchMode]}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {searching ? (
              <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-[#6B7280]">
                <Loader2
                  size={15}
                  className="animate-spin text-[#3782FF]"
                  aria-hidden="true"
                />
                正在计算章节相关度排序...
              </div>
            ) : results.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
                <div className="flex size-10 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                  <Search size={18} aria-hidden="true" />
                </div>
                <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                  {totalHits === 0
                    ? "未命中匹配的 H2 章节"
                    : "输入测试语句验证召回排序"}
                </div>
                <p className="m-0 max-w-sm text-[12.5px] leading-relaxed text-[#6B7280]">
                  支持英文 BM25、中文三元组与向量 RRF
                  融合检索；点击左侧任一结果即可在右侧即时预览原文与 Grounded
                  Claims。
                </p>
                <div className="mt-1 flex flex-wrap justify-center gap-1.5">
                  {QUICK_QUERIES.map((sample) => (
                    <Button
                      key={sample}
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setQuery(sample);
                        void executeSearch(sample);
                      }}
                    >
                      {sample}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {results.map((hit, idx) => {
                  const key = `${hit.page}#${hit.section}`;
                  const active = key === selectedHitKey;
                  return (
                    <Button
                      key={key}
                      variant="ghost"
                      className={cn(
                        "flex h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-5 py-3.5 text-left whitespace-normal transition-colors duration-100 hover:bg-[#F8FAFC]",
                        active && "bg-[#E6F0FF]/55 hover:bg-[#E6F0FF]/70",
                      )}
                      onClick={() => void loadSectionPreview(hit)}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div
                            className={cn(
                              "truncate text-[13.5px] font-semibold",
                              active ? "text-[#1B5FD6]" : "text-[#0F0F10]",
                            )}
                          >
                            <span className="mr-1.5 font-mono text-[11.5px] font-normal text-[#6B7280]">
                              #{idx + 1}
                            </span>
                            {hit.title}
                            {hit.heading ? ` / ${hit.heading}` : ""}
                          </div>
                          <code className="block truncate font-mono text-[11.5px] text-[#6B7280]">
                            {hit.page}#{hit.section}
                          </code>
                        </div>
                        <Badge
                          variant={active ? "accent" : "secondary"}
                          className="shrink-0 font-mono tabular-nums"
                        >
                          {hit.score.toFixed(3)}
                        </Badge>
                      </div>

                      <p className="m-0 line-clamp-2 text-[12.5px] font-normal leading-relaxed text-[#4B5563]">
                        {hit.content}
                      </p>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#FAFAFB]/40">
          {!selectedHit ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center text-[#6B7280]">
              <BookOpen
                size={24}
                className="text-[#9CA3AF]"
                aria-hidden="true"
              />
              <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                章节原文与溯源预览
              </div>
              <p className="m-0 max-w-sm text-[12.5px]">
                运行检索后，右侧面板将直接展示命中 H2 章节的完整 Markdown
                渲染内容、源文件路径及 Grounded Claims 证据校验状态。
              </p>
            </div>
          ) : (
            <>
              <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6">
                <div className="flex min-w-0 items-center gap-2">
                  <code className="truncate font-mono text-[12px] text-[#4B5563]">
                    {selectedHit.page}#{selectedHit.section}
                  </code>
                  <Badge variant="accent" className="font-mono tabular-nums">
                    score {selectedHit.score.toFixed(3)}
                  </Badge>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    onOpenInWiki(selectedHit.page, selectedHit.section)
                  }
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  在文档中打开
                </Button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6 max-[860px]:px-4">
                {previewLoading ? (
                  <div className="flex items-center gap-2 py-12 text-[13px] text-[#6B7280]">
                    <Loader2
                      size={15}
                      className="animate-spin text-[#3782FF]"
                      aria-hidden="true"
                    />
                    正在读取完整章节与 Grounded Claims 溯源...
                  </div>
                ) : previewError ? (
                  <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                    {previewError}
                  </div>
                ) : previewData ? (
                  <div className="mx-auto flex max-w-[72ch] flex-col gap-6">
                    <div className="border-b border-[#EAECEF] pb-4">
                      <h2 className="m-0 text-[18px] font-bold tracking-[-0.02em] text-[#0F0F10]">
                        {previewData.title ?? previewData.page}
                        {selectedHit.heading ? ` · ${selectedHit.heading}` : ""}
                      </h2>
                      {selectedHit.description && (
                        <p className="m-0 mt-1.5 text-[13.5px] leading-relaxed text-[#4B5563]">
                          {selectedHit.description}
                        </p>
                      )}
                      {previewData.provenance &&
                        previewData.provenance.sources.length > 0 && (
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <Link2
                              size={12}
                              className="text-[#6B7280]"
                              aria-hidden="true"
                            />
                            {previewData.provenance.sources.map((src) => (
                              <code
                                key={`${src.id ?? ""}-${src.resource}`}
                                className="rounded-md border border-[#EAECEF] bg-white px-2 py-0.5 font-mono text-[11px] text-[#4B5563]"
                              >
                                {src.resource}
                              </code>
                            ))}
                          </div>
                        )}
                    </div>

                    <div className="flex flex-col gap-5">
                      {previewData.sections.map((sec) => (
                        <div key={sec.section} className="flex flex-col gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[14px] font-semibold text-[#0F0F10]">
                              {sec.heading ?? sec.section}
                            </span>
                            <code className="font-mono text-[11px] text-[#6B7280]">
                              #{sec.section}
                            </code>
                          </div>
                          <MarkdownView
                            markdown={sec.content}
                            currentPath={previewData.page}
                            compact
                            onNavigateWiki={(page, section) =>
                              onOpenInWiki(page, section)
                            }
                          />
                        </div>
                      ))}
                    </div>

                    {previewData.provenance && (
                      <div className="border-t border-[#EAECEF] pt-5">
                        <div className="mb-3 flex items-center justify-between">
                          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0F0F10]">
                            <ShieldCheck
                              size={15}
                              className="text-[#00C352]"
                              aria-hidden="true"
                            />
                            <span>
                              Grounded Claims 溯源 (
                              {previewData.provenance.claims.length})
                            </span>
                          </div>
                          <Badge variant="success">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            已校验
                          </Badge>
                        </div>

                        {previewData.provenance.claims.length === 0 ? (
                          <p className="m-0 text-[12.5px] text-[#6B7280]">
                            该页面暂无显式 Grounded Claims 断言条目。
                          </p>
                        ) : (
                          <div className="divide-y divide-[#ECEEF2] rounded-xl border border-[#EAECEF] bg-white">
                            {previewData.provenance.claims.map((claim) => (
                              <div
                                key={claim.id}
                                className="flex flex-col gap-1.5 px-4 py-3"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#0F0F10]">
                                    {claim.id}
                                  </code>
                                  {claim.statement && (
                                    <span className="text-[13px] text-[#0F0F10]">
                                      {claim.statement}
                                    </span>
                                  )}
                                </div>
                                {claim.evidence.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {claim.evidence.map((ev) => (
                                      <code
                                        key={`${ev.resource}-${ev.version}`}
                                        title={`Version: ${ev.version}`}
                                        className="rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]"
                                      >
                                        {ev.resource}
                                      </code>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </section>
      </div>
    </PageShell>
  );
}
