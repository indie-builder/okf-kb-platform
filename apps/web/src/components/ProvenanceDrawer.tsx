import { ExternalLink, FileCheck2, Link2, X } from "lucide-react";
import { MarkdownView } from "@/components/MarkdownView";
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
import type { KbReadResponse } from "@/types";

interface ProvenanceDrawerProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  data: KbReadResponse | null;
  onOpenChange: (open: boolean) => void;
  onOpenInWiki: (kbId: string, page: string, section?: string) => void;
}

export function ProvenanceDrawer({
  open,
  loading,
  error,
  data,
  onOpenChange,
  onOpenInWiki,
}: ProvenanceDrawerProps) {
  return (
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
              {data?.title ?? data?.page ?? "Section provenance"}
            </DrawerTitle>
            <DrawerDescription className="truncate">
              {data
                ? `${data.page}${data.sections[0]?.section ? `#${data.sections[0].section}` : ""}`
                : "Inspect full H2 section and grounded evidence"}
            </DrawerDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {data && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenInWiki(data.kbId, data.page, data.sections[0]?.section);
                  onOpenChange(false);
                }}
              >
                <ExternalLink size={14} aria-hidden="true" />
                Open in Wiki
              </Button>
            )}
            <DrawerClose
              aria-label="Close provenance drawer"
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={16} aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading && (
            <div className="py-12 text-center text-[13px] text-muted-foreground">
              Loading full section and provenance...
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
                          OKF Sources ({data.provenance.sources.length})
                        </span>
                      </div>
                      {data.provenance.sources.length === 0 ? (
                        <p className="m-0 text-[13px] text-muted-foreground">
                          No source entries declared on this page.
                        </p>
                      ) : (
                        <ul className="m-0 flex list-none flex-col gap-2 p-0">
                          {data.provenance.sources.map((src) => (
                            <li
                              key={`${src.id ?? ""}-${src.resource}`}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <code className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700">
                                {src.resource}
                              </code>
                              {src.label && (
                                <span className="text-[13px] text-muted-foreground">
                                  {src.label}
                                </span>
                              )}
                            </li>
                          ))}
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
                          No grounded claims linked to this page yet.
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
                                <Badge variant="success">Grounded</Badge>
                              </div>
                              {claim.statement && (
                                <p className="m-0 mb-2 text-sm text-foreground">
                                  {claim.statement}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-1.5">
                                {claim.evidence.map((ev) => (
                                  <code
                                    key={`${ev.resource}-${ev.version}`}
                                    className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700"
                                    title={`Version: ${ev.version}`}
                                  >
                                    {ev.resource}
                                  </code>
                                ))}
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
  );
}
