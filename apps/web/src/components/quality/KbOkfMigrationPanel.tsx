import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Play,
} from "lucide-react";
import { useState } from "react";
import { migrateOkfV03 } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ApiConfig, MigrateOkfV03Response } from "@/types";
import * as Q from "./QualitySectionShell";

interface KbOkfMigrationPanelProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  onNavigateWiki: (pagePath: string) => void;
  onMigrated: () => void;
  onNotify: Q.NotifyFn;
}

export function KbOkfMigrationPanel(p: KbOkfMigrationPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [portableLinks, setPortableLinks] = useState(true);
  const [commitMessage, setCommitMessage] = useState("");
  const [result, setResult] = useState<MigrateOkfV03Response | null>(null);
  const [busyId, runBusy] = Q.useBusy(p.onNotify);
  const busy = busyId !== null;

  const execute = (dryRun: boolean) =>
    void runBusy(
      dryRun ? "preview" : "apply",
      async () => {
        const res = await migrateOkfV03(p.config, p.kbId, {
          dryRun,
          portableLinks,
          ...(!dryRun && commitMessage.trim()
            ? { commitMessage: commitMessage.trim() }
            : {}),
        });
        setResult(res);
        if (dryRun) {
          p.onNotify(
            `预览完成：预计迁移 ${res.migratedPages.length} 篇文档，转换 ${res.portableLinksConverted} 处便携链接`,
            "info",
          );
          return;
        }
        p.onNotify(
          `OKF v0.3 迁移完成：已更新 ${res.migratedPages.length} 篇文档、转换 ${res.portableLinksConverted} 处便携链接`,
          "success",
        );
        setCommitMessage("");
        p.onMigrated();
      },
      dryRun ? "预览 OKF v0.3 迁移失败" : "执行 OKF v0.3 迁移失败",
    );

  const summary = result
    ? `${result.dryRun ? "上次预览" : "上次执行"}：${result.migratedPages.length} 篇文档 · ${result.portableLinksConverted} 处链接`
    : "更新文档元数据，可将双链转换为相对路径";

  return (
    <Q.QualitySectionShell
      title="迁移到 OKF v0.3"
      summary={summary}
      toggle={[
        expanded,
        () => setExpanded((v) => !v),
        result?.warnings.length ? "bg-[#F59E0B]" : "bg-[#3782FF]",
        <ChevronRight
          size={14}
          className={`shrink-0 text-[#5C626E] transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
        />,
      ]}
    >
      {expanded && (
        <div className="flex flex-col gap-4 border-t border-[#E4E6EB] bg-white px-4 py-4 md:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex min-w-[240px] flex-1 flex-col gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#474B54]">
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
              {p.canWritePages && (
                <Field name="migrateV03CommitMessage" className="max-w-md">
                  <FieldLabel>提交说明（可选）</FieldLabel>
                  <Input
                    value={commitMessage}
                    disabled={busy}
                    onValueChange={setCommitMessage}
                    placeholder="留空默认记录 OKF v0.3 迁移变更"
                  />
                </Field>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => execute(true)}
              >
                {busyId === "preview" ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                ) : (
                  <ArrowRightLeft size={12} aria-hidden />
                )}
                {busyId === "preview" ? "预览中..." : "预览变更"}
              </Button>
              {p.canWritePages && (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => execute(false)}
                >
                  {busyId === "apply" ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden />
                  ) : (
                    <Play size={12} aria-hidden />
                  )}
                  {busyId === "apply" ? "迁移中..." : "执行迁移"}
                </Button>
              )}
            </div>
          </div>

          {result && (
            <div className={`flex flex-col gap-3 p-3.5 text-xs ${Q.CLS.box}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={result.dryRun ? "accent" : "success"}>
                    <CheckCircle2 size={11} aria-hidden />
                    {result.dryRun ? "预览变更结果" : "迁移已提交"}
                  </Badge>
                  <span className="font-mono tabular-nums text-[#474B54]">
                    迁移文档 {result.migratedPages.length} 篇
                  </span>
                  <span className="text-[#C8CDD8]">·</span>
                  <span className="font-mono tabular-nums text-[#474B54]">
                    转换便携链接 {result.portableLinksConverted} 处
                  </span>
                </div>
                {result.commitSha && (
                  <code className="font-mono text-xs tabular-nums text-[#5C626E]">
                    commit {result.commitSha.slice(0, 8)}
                  </code>
                )}
              </div>

              {result.migratedPages.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {result.migratedPages.map((pg) => (
                    <button
                      key={pg}
                      type="button"
                      onClick={() => p.onNavigateWiki(pg)}
                      className="cursor-pointer rounded-[5px] border border-[#E4E6EB] bg-white px-2 py-0.5 font-mono text-xs text-[#1D63DF] transition-colors duration-150 hover:border-[#C9DDFE] hover:bg-[#EEF4FF]"
                    >
                      {pg}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="text-[#5C626E]">
                  当前知识库文档均已符合 OKF v0.3 规范，无需迁移。
                </div>
              )}

              {result.warnings.length > 0 && (
                <div className="flex flex-col gap-1 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-3 py-2 text-[#9A4A00]">
                  <div className="flex items-center gap-1.5 font-medium tabular-nums">
                    <AlertTriangle
                      size={12}
                      className="shrink-0 text-[#F59E0B]"
                      aria-hidden
                    />
                    <span>迁移提醒 ({result.warnings.length})</span>
                  </div>
                  {result.warnings.map((w, i) => (
                    <div key={`${w}-${i}`} className="text-xs">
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
