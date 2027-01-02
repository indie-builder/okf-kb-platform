import { Check, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { runFactSweep } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import type { ApiConfig, FactSweepResponse, OkfPageSummary } from "@/types";
import * as Q from "./QualitySectionShell";

interface KbFactSweepDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  kbId: string;
  pages: OkfPageSummary[];
  onProposalsCreated: () => void;
  onNotify: Q.NotifyFn;
}

const CLAIMS: Q.FieldSpec[] = [
  ["stale", "旧表述（待替换）", "例如：默认超时时间为 30 秒", "r2 req"],
  ["fact", "新事实", "例如：默认超时时间为 120 秒", "r2 req"],
];
const SUMMARY: Q.FieldSpec[] = [
  ["sum", "提案说明（可选）", "留空则自动生成纠偏变更摘要"],
];

export function KbFactSweepDialog(p: KbFactSweepDialogProps) {
  const { config, kbId, pages, onNotify, onOpenChange } = p;
  const [form, setForm] = useState<Record<string, string>>({});
  const [replaceWithLink, setReplaceWithLink] = useState(false);
  const [phase, runBusy] = Q.useBusy(onNotify);
  const [preview, setPreview] = useState<FactSweepResponse | null>(null);
  const busy = phase !== null;
  const targetPath = form.path ?? "";

  useEffect(() => {
    if (!p.open) return;
    if (
      (!targetPath && pages.length > 0) ||
      (targetPath && !pages.some((pg) => pg.path === targetPath))
    )
      setForm((prev) => ({ ...prev, path: pages[0]?.path ?? "" }));
  }, [p.open, pages, targetPath]);

  const staleClaim = (form.stale ?? "").trim();
  const newFact = (form.fact ?? "").trim();
  const summary = (form.sum ?? "").trim();
  const canPreview =
    Boolean(targetPath) && staleClaim.length > 0 && newFact.length > 0 && !busy;

  const runSweep = (apply: boolean) =>
    void runBusy(
      apply ? "apply" : "preview",
      async () => {
        const res = await runFactSweep(config, kbId, {
          targetPath,
          staleClaim,
          newFact,
          applyAsProposals: apply,
          ...(replaceWithLink ? { replaceRestatementsWithLink: true } : {}),
          ...(summary ? { summary } : {}),
        });
        if (!apply) return setPreview(res);
        p.onProposalsCreated();
        onNotify(
          `已提交 ${res.createdProposals.length} 条事实纠偏提案至审批队列`,
          "success",
        );
        setPreview(null);
        setForm({});
        setReplaceWithLink(false);
        onOpenChange(false);
      },
      apply ? "提交审批提案失败" : "预览事实纠偏失败",
    );

  const setField = (k: string, v: string) => {
    setForm((prev) => ({ ...prev, [k]: v }));
    if (k !== "sum") setPreview(null);
  };
  const pageOpts = pages.map(
    (pg) => [pg.path, pg.title ? `${pg.title} (${pg.path})` : pg.path] as const,
  );

  const renderPreview = (pv: FactSweepResponse) => {
    const stats = [
      ["权威页", pv.authoritative ? 1 : 0, "text-foreground"],
      ["关联重构", pv.restatements.length, "text-accent-foreground"],
      [
        "历史保留（不改动）",
        pv.historicalPreserved.length,
        "text-text-secondary",
      ],
    ] as const;
    return (
      <div className="flex flex-col gap-3 border-t border-border-subtle pt-3.5">
        <div
          className={`grid divide-y divide-border-subtle text-center text-[12px] sm:grid-cols-3 sm:divide-x sm:divide-y-0 ${Q.CLS.box}`}
        >
          {stats.map(([l, c, cls]) => (
            <div key={l} className="px-3 py-2">
              <div className="text-muted-foreground">{l}</div>
              <div
                className={`mt-0.5 font-mono text-[13px] font-semibold tabular-nums ${cls}`}
              >
                {c} 篇
              </div>
            </div>
          ))}
        </div>
        {pv.plannedEdits.length === 0 ? (
          <div
            className={`px-3.5 py-3 text-[12px] text-muted-foreground ${Q.CLS.box}`}
          >
            扫描{" "}
            <span className="font-mono tabular-nums">{pv.totalScanned}</span>{" "}
            篇文档后，未发现包含该旧表述的待变更内容。
          </div>
        ) : (
          <div className="flex max-h-[260px] flex-col gap-2.5 overflow-y-auto">
            {pv.plannedEdits.map((ed) => {
              const auth = ed.classification === "authoritative";
              return (
                <div
                  key={ed.path}
                  className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/60 px-3 py-1.5 text-[12px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`shrink-0 font-medium ${auth ? "text-foreground" : "text-accent-foreground"}`}
                      >
                        {auth ? "权威页" : "关联重构"}
                      </span>
                      <code className="truncate font-mono text-text-secondary">
                        {ed.path}
                      </code>
                    </div>
                    <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                      命中 {ed.matchCount} 处
                    </span>
                  </div>
                  <Q.DiffView
                    lines={Q.parseDiff(ed.diffText)[0]}
                    keyPrefix={ed.path}
                    cls="max-h-[160px] py-1 text-[12px] leading-snug"
                  />
                </div>
              );
            })}
          </div>
        )}
        {pv.historicalPreserved.length > 0 && (
          <div className={`px-3 py-2 text-[12px] ${Q.CLS.box}`}>
            <div className="font-medium text-text-secondary">
              历史保留文档（不改动）
            </div>
            <div className="mt-1 flex flex-col gap-1">
              {pv.historicalPreserved.map((it) => (
                <div
                  key={it.path}
                  className="flex items-center justify-between gap-2 text-muted-foreground"
                >
                  <code className="truncate font-mono text-foreground">
                    {it.path}
                  </code>
                  <span className="shrink-0 tabular-nums">
                    {it.reason}（{it.matchCount} 处）
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <Q.Modal
      open={p.open}
      busy={busy}
      onClose={() => {
        onOpenChange(false);
        setPreview(null);
        setForm({});
        setReplaceWithLink(false);
      }}
      title="事实纠偏"
      desc="指定权威文档并替换过时表述，自动区分权威页更新、关联页重构与历史记录保留。"
      closeLabel="关闭事实纠偏弹窗"
      cls="max-h-[86vh] max-w-2xl overflow-hidden"
    >
      <form
        className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (canPreview) runSweep(false);
        }}
      >
        <Field name="factSweepTargetPath">
          <FieldLabel>权威目标文档</FieldLabel>
          {Q.filterSelect(
            targetPath,
            (v) => v && setField("path", v),
            pageOpts,
            "选择权威目标文档",
            "",
            pages.length === 0 || busy,
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {Q.fields(CLAIMS, form, setField, busy)}
        </div>
        {Q.fields(SUMMARY, form, setField, busy)}
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-text-secondary">
          <Checkbox
            checked={replaceWithLink}
            disabled={busy}
            onCheckedChange={(checked) => {
              setReplaceWithLink(Boolean(checked));
              setPreview(null);
            }}
          />
          <span>将冗余复述自动替换为权威页相对链接</span>
        </label>
        {preview && renderPreview(preview)}
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={!canPreview}
          >
            {phase === "preview" && (
              <Loader2 size={12} className="animate-spin" />
            )}
            {phase === "preview" ? "扫描预览中..." : "预览影响"}
          </Button>
          <div className="flex items-center gap-2">
            <DialogClose
              render={<Button variant="ghost" size="sm" disabled={busy} />}
            >
              取消
            </DialogClose>
            <Button
              type="button"
              size="sm"
              disabled={!preview || preview.plannedEdits.length === 0 || busy}
              onClick={() => runSweep(true)}
            >
              {phase === "apply" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              {phase === "apply" ? "提交中..." : "提交审批提案"}
            </Button>
          </div>
        </div>
      </form>
    </Q.Modal>
  );
}
