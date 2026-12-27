import { ExternalLink, FileCheck2, Link2, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { verifyPage } from "@/api";
import { MarkdownView } from "@/components/MarkdownView";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Separator } from "@/components/ui/separator";
import type { ApiConfig, KbReadResponse } from "@/types";

interface ProvenanceDrawerProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  data: KbReadResponse | null;
  config?: ApiConfig;
  onOpenChange: (open: boolean) => void;
  onOpenInWiki: (kbId: string, page: string, section?: string) => void;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

function extractDocSourceId(resource: string): string | null {
  const base = resource.split("#")[0] ?? "";
  const match = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(base);
  return match ? match[1] : null;
}

export function ProvenanceDrawer({
  open,
  loading,
  error,
  data,
  config,
  onOpenChange,
  onOpenInWiki,
  onNotify,
}: ProvenanceDrawerProps) {
  const [verifying, setVerifying] = useState(false);
  const [chunkTarget, setChunkTarget] = useState<{
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const handleVerifyPage = async () => {
    if (!config || !data) return;
    setVerifying(true);
    try {
      await verifyPage(config, data.kbId, { path: data.page });
      onNotify?.(
        `已将「${data.title ?? data.page}」标记为人工已校验`,
        "success",
      );
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : "标记人工校验失败",
        "error",
      );
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <Drawer
        side="right"
        open={open}
        onOpenChange={(next) => onOpenChange(next)}
      >
        <DrawerBackdrop />
        <DrawerContent initialFocus="content">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="truncate">
                {data?.title ?? data?.page ?? "章节溯源与证据"}
              </DrawerTitle>
              <DrawerDescription className="truncate">
                {data
                  ? `${data.page}${data.sections[0]?.section ? `#${data.sections[0].section}` : ""}`
                  : "查看完整 H2 章节内容与 Grounded Claims 证据"}
              </DrawerDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {data && config && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={verifying}
                  onClick={() => void handleVerifyPage()}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  {verifying ? "校验中..." : "标记已校验"}
                </Button>
              )}
              {data && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenInWiki(
                      data.kbId,
                      data.page,
                      data.sections[0]?.section,
                    );
                    onOpenChange(false);
                  }}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  在文档中打开
                </Button>
              )}
              <DrawerClose
                aria-label="关闭溯源抽屉"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X size={16} aria-hidden="true" />
              </DrawerClose>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {loading && (
              <div className="py-12 text-center text-[13px] text-muted-foreground">
                正在加载完整章节与溯源证据...
              </div>
            )}
            {error && (
              <div className="mb-4 rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[13px] text-[#b91c1c]">
                {error}
              </div>
            )}
            {!loading && !error && data && (
              <div className="flex flex-col gap-5">
                <div className="flex flex-col gap-4">
                  {data.sections.map((sec) => (
                    <section
                      key={sec.section}
                      className="border-b border-border pb-4 last:border-b-0"
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <h3 className="m-0 text-[15px] font-bold text-foreground">
                          {sec.heading ?? sec.section}
                        </h3>
                        <code className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700">
                          #{sec.section}
                        </code>
                      </div>
                      <MarkdownView
                        markdown={sec.content}
                        currentPath={data.page}
                        compact
                        onNavigateWiki={(page, section) => {
                          onOpenInWiki(data.kbId, page, section);
                          onOpenChange(false);
                        }}
                      />
                    </section>
                  ))}
                </div>

                {data.provenance && (
                  <>
                    <Separator />
                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                          <Link2 size={14} aria-hidden="true" />
                          <span>
                            OKF 证据源 ({data.provenance.sources.length})
                          </span>
                        </div>
                        {data.provenance.sources.length === 0 ? (
                          <p className="m-0 text-[13px] text-muted-foreground">
                            该页面未声明外部证据源条目。
                          </p>
                        ) : (
                          <ul className="m-0 flex list-none flex-col gap-2 p-0">
                            {data.provenance.sources.map((src) => {
                              const sourceId = extractDocSourceId(src.resource);
                              return (
                                <li
                                  key={`${src.id ?? ""}-${src.resource}`}
                                  className="flex flex-wrap items-center gap-2"
                                >
                                  {config && sourceId ? (
                                    <button
                                      type="button"
                                      className="cursor-pointer rounded border border-[#b8d4ff] bg-[#E6F0FF]/50 px-1.5 py-0.5 font-mono text-xs text-[#1B5FD6] hover:bg-[#E6F0FF]"
                                      onClick={() =>
                                        setChunkTarget({
                                          sourceId,
                                          highlightLines:
                                            parseEvidenceLineRange(
                                              src.resource,
                                            ),
                                        })
                                      }
                                    >
                                      {src.resource}
                                    </button>
                                  ) : (
                                    <code className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700">
                                      {src.resource}
                                    </code>
                                  )}
                                  {src.label && (
                                    <span className="text-[13px] text-muted-foreground">
                                      {src.label}
                                    </span>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                          <FileCheck2 size={14} aria-hidden="true" />
                          <span>
                            Grounded Claims ({data.provenance.claims.length})
                          </span>
                        </div>
                        {data.provenance.claims.length === 0 ? (
                          <p className="m-0 text-[13px] text-muted-foreground">
                            该页面尚未关联 Grounded Claims。
                          </p>
                        ) : (
                          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                            {data.provenance.claims.map((claim) => (
                              <li
                                key={claim.id}
                                className="rounded-lg border border-border bg-background p-3"
                              >
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                  <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700">
                                    {claim.id}
                                  </code>
                                  <Badge variant="secondary">有证据支撑</Badge>
                                </div>
                                {claim.statement && (
                                  <p className="m-0 mb-2 text-sm text-foreground">
                                    {claim.statement}
                                  </p>
                                )}
                                <div className="flex flex-wrap gap-1.5">
                                  {claim.evidence.map((ev) => {
                                    const sourceId = extractDocSourceId(
                                      ev.resource,
                                    );
                                    if (config && sourceId) {
                                      return (
                                        <button
                                          key={`${ev.resource}-${ev.version}`}
                                          type="button"
                                          className="cursor-pointer rounded border border-[#b8d4ff] bg-[#E6F0FF]/50 px-1.5 py-0.5 font-mono text-xs text-[#1B5FD6] hover:bg-[#E6F0FF]"
                                          title={`查看源码切片 (Version: ${ev.version})`}
                                          onClick={() =>
                                            setChunkTarget({
                                              sourceId,
                                              highlightLines:
                                                parseEvidenceLineRange(
                                                  ev.resource,
                                                ),
                                            })
                                          }
                                        >
                                          {ev.resource}
                                        </button>
                                      );
                                    }
                                    return (
                                      <code
                                        key={`${ev.resource}-${ev.version}`}
                                        className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700"
                                        title={`Version: ${ev.version}`}
                                      >
                                        {ev.resource}
                                      </code>
                                    );
                                  })}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </DrawerContent>
      </Drawer>

      {config && data && (
        <SourceChunkDrawer
          config={config}
          kbId={data.kbId}
          sourceId={chunkTarget?.sourceId ?? null}
          highlightLines={chunkTarget?.highlightLines}
          onClose={() => setChunkTarget(null)}
        />
      )}
    </>
  );
}
