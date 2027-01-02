import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Loader2,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { migrateOkfV03 } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { ApiConfig, MigrateOkfV03Response } from "@/types";
import * as Q from "./QualitySectionShell";

interface KbOkfMigrationPanelProps {
  config: ApiConfig;
  kbId: string;
  canPreview: boolean;
  onNavigateWiki: (pagePath: string) => void;
  onNotify: Q.NotifyFn;
}

export function KbOkfMigrationPanel(p: KbOkfMigrationPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [portableLinks, setPortableLinks] = useState(true);
  const [result, setResult] = useState<MigrateOkfV03Response | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [busyId, runBusy] = Q.useBusy(p.onNotify);
  const busy = busyId !== null;

  const cliCmd = `okfkb kb migrate-v03 ${p.kbId}${portableLinks ? " --portable-links" : ""}`;

  const preview = () => {
    if (!p.canPreview) return;
    void runBusy(
      "preview",
      async () => {
        const res = await migrateOkfV03(p.config, p.kbId, {
          dryRun: true,
          portableLinks,
        });
        setResult(res);
        p.onNotify(
          `预览完成：预计迁移 ${res.migratedPages.length} 篇文档，转换 ${res.portableLinksConverted} 处便携链接`,
          "info",
        );
      },
      "预览 OKF v0.3 迁移失败",
    );
  };

  const copyCli = () =>
    void navigator.clipboard
      .writeText(cliCmd)
      .then(() => {
        setCopiedCmd(true);
        p.onNotify("已复制迁移命令", "success");
        window.setTimeout(() => setCopiedCmd(false), 1800);
      })
      .catch(() => p.onNotify("复制失败，请检查剪贴板权限", "error"));

  const summary = result
    ? `上次预览：${result.migratedPages.length} 篇文档 · ${result.portableLinksConverted} 处链接`
    : "预览迁移范围 · 写入走 CLI / MCP";

  return (
    <Q.QualitySectionShell
      title="迁移到 OKF v0.3"
      summary={summary}
      toggle={[
        expanded,
        () => setExpanded((v) => !v),
        result
          ? result.warnings.length
            ? "bg-warn-dot"
            : "bg-ok-dot"
          : "bg-[var(--brand-blue)]",
        <ChevronRight
          size={14}
          aria-hidden
          className={`shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
        />,
      ]}
    >
      {expanded && (
        <div className="flex flex-col gap-4 border-t border-border-subtle bg-surface px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-text-secondary">
              <Checkbox
                checked={portableLinks}
                disabled={busy}
                onCheckedChange={(checked) => {
                  setPortableLinks(Boolean(checked));
                  setResult(null);
                }}
              />
              <span>
                同时将 [[Wikilink]] 转换为 RFC-3986
                相对路径便携链接（portableLinks）
              </span>
            </label>
            {p.canPreview ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={preview}
              >
                {busyId === "preview" ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                ) : (
                  <ArrowRightLeft size={12} aria-hidden />
                )}
                {busyId === "preview" ? "预览中..." : "预览变更"}
              </Button>
            ) : (
              <span className="text-[12px] text-muted-foreground">
                需具备 kb:update 权限方可在 Web 预览迁移结果
              </span>
            )}
          </div>

          <div className="rounded-[10px] border border-border-subtle bg-surface-subtle/50 px-4 py-3 text-left">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-[13px] font-medium text-foreground">
                <Terminal
                  size={14}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden
                />
                CLI / MCP 执行
              </span>
              <span className="shrink-0 font-mono text-[12px] text-muted-foreground">
                kb_migrate_v03
              </span>
            </div>
            <div className="mt-2.5 flex items-center gap-2 border-t border-border-subtle/70 pt-2.5">
              <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12px] leading-5 text-foreground select-all">
                {cliCmd}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7 shrink-0 gap-1.5 px-2 text-[12px]"
                onClick={copyCli}
              >
                {copiedCmd ? (
                  <Check size={12} className="text-ok" aria-hidden />
                ) : (
                  <Copy
                    size={12}
                    className="text-muted-foreground"
                    aria-hidden
                  />
                )}
                {copiedCmd ? "已复制" : "复制"}
              </Button>
            </div>
          </div>

          {result && (
            <div
              className={`flex flex-col gap-3 p-3.5 text-[12px] ${Q.CLS.box}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="accent">
                  <CheckCircle2 size={11} aria-hidden />
                  预览变更结果
                </Badge>
                <span className="font-mono tabular-nums text-text-secondary">
                  迁移文档 {result.migratedPages.length} 篇
                </span>
                <span className="text-border-strong">·</span>
                <span className="font-mono tabular-nums text-text-secondary">
                  转换便携链接 {result.portableLinksConverted} 处
                </span>
              </div>

              {result.migratedPages.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {result.migratedPages.map((pg) => (
                    <button
                      key={pg}
                      type="button"
                      onClick={() => p.onNavigateWiki(pg)}
                      className="max-w-full cursor-pointer truncate rounded-[6px] border border-border-subtle bg-surface px-2 py-0.5 text-left font-mono text-[12px] text-accent-foreground transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent motion-reduce:active:scale-100"
                    >
                      {pg}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="text-muted-foreground">
                  当前知识库文档均已符合 OKF v0.3 规范，无需迁移。
                </div>
              )}

              {result.warnings.length > 0 && (
                <div className="flex flex-col gap-1 rounded-[10px] border border-warn-border bg-warn-bg/85 px-3 py-2 text-warn">
                  <div className="flex items-center gap-1.5 font-medium tabular-nums">
                    <AlertTriangle
                      size={12}
                      className="shrink-0 text-warn"
                      aria-hidden
                    />
                    <span>迁移提醒 ({result.warnings.length})</span>
                  </div>
                  {result.warnings.map((w, i) => (
                    <div key={`${w}-${i}`} className="text-[12px]">
                      {w}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Q.QualitySectionShell>
  );
}
