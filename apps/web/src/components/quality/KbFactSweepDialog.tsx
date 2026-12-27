import { Check, Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { runFactSweep } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ApiConfig, FactSweepResponse, OkfPageSummary } from "@/types";

interface ParsedDiffLine {
  id: string;
  kind: "meta" | "hunk" | "add" | "del" | "context";
  text: string;
}

function parsePreviewDiff(diffText: string): ParsedDiffLine[] {
  if (!diffText.trim()) return [];
  return diffText.split("\n").map((line, idx) => {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ")
    ) {
      return { id: `m-${idx}`, kind: "meta", text: line };
    }
    if (line.startsWith("@@")) {
      return { id: `h-${idx}`, kind: "hunk", text: line };
    }
    if (line.startsWith("+")) {
      return { id: `a-${idx}`, kind: "add", text: line };
    }
    if (line.startsWith("-")) {
      return { id: `d-${idx}`, kind: "del", text: line };
    }
    return { id: `c-${idx}`, kind: "context", text: line };
  });
}

interface KbFactSweepDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  kbId: string;
  pages: OkfPageSummary[];
  onProposalsCreated: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbFactSweepDialog({
  open,
  onOpenChange,
  config,
  kbId,
  pages,
  onProposalsCreated,
  onNotify,
}: KbFactSweepDialogProps) {
  const [targetPath, setTargetPath] = useState("");
  const [staleClaim, setStaleClaim] = useState("");
  const [newFact, setNewFact] = useState("");
  const [summary, setSummary] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<FactSweepResponse | null>(null);

  const pageOptions = useMemo(
    () =>
      pages.map((page) => ({
        value: page.path,
        label: page.title ? `${page.title} (${page.path})` : page.path,
      })),
    [pages],
  );

  useEffect(() => {
    if (!open) return;
    if (!targetPath && pages.length > 0) {
      setTargetPath(pages[0].path);
    } else if (targetPath && !pages.some((p) => p.path === targetPath)) {
      setTargetPath(pages[0]?.path ?? "");
    }
  }, [open, pages, targetPath]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (previewing || applying) return;
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setPreview(null);
      setStaleClaim("");
      setNewFact("");
      setSummary("");
    }
  };

  const canPreview =
    Boolean(targetPath) &&
    staleClaim.trim().length > 0 &&
    newFact.trim().length > 0 &&
    !previewing &&
    !applying;

  const handlePreview = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canPreview) return;
    setPreviewing(true);
    try {
      const res = await runFactSweep(config, kbId, {
        targetPath,
        staleClaim: staleClaim.trim(),
        newFact: newFact.trim(),
        applyAsProposals: false,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
      });
      setPreview(res);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "预览事实纠偏失败",
        "error",
      );
    } finally {
      setPreviewing(false);
    }
  };

  const handleSubmitProposals = async () => {
    if (!preview || preview.plannedEdits.length === 0 || applying) return;
    setApplying(true);
    try {
      const res = await runFactSweep(config, kbId, {
        targetPath,
        staleClaim: staleClaim.trim(),
        newFact: newFact.trim(),
        applyAsProposals: true,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
      });
      onProposalsCreated();
      onNotify(
        `已提交 ${res.createdProposals.length} 条事实纠偏提案至审批队列`,
        "success",
      );
      setPreview(null);
      setStaleClaim("");
      setNewFact("");
      setSummary("");
      onOpenChange(false);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "提交审批提案失败",
        "error",
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogBackdrop />
      <DialogContent className="max-h-[86vh] max-w-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <DialogTitle>事实纠偏（三态传播）</DialogTitle>
            <DialogDescription>
              指定权威文档并替换过时表述，自动区分权威页更新、关联页重构与历史记录保留。
            </DialogDescription>
          </div>
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="关闭事实纠偏弹窗"
                className="text-[#6B7280] hover:text-[#0F0F10]"
              />
            }
          >
            <X size={15} aria-hidden="true" />
          </DialogClose>
        </div>

        <form
          className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5"
          onSubmit={handlePreview}
        >
          <Field name="factSweepTargetPath">
            <FieldLabel>权威目标文档</FieldLabel>
            <Select
              items={pageOptions}
              value={targetPath}
              disabled={pages.length === 0 || previewing || applying}
              onValueChange={(val) => {
                if (typeof val === "string" && val) {
                  setTargetPath(val);
                  setPreview(null);
                }
              }}
            >
              <SelectTrigger aria-label="选择权威目标文档">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {pageOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
            <Field name="factSweepStaleClaim">
              <FieldLabel>旧表述（待替换）</FieldLabel>
              <Textarea
                rows={2}
                value={staleClaim}
                disabled={previewing || applying}
                onValueChange={(val) => {
                  setStaleClaim(val);
                  setPreview(null);
                }}
                placeholder="例如：默认超时时间为 30 秒"
                required
              />
            </Field>

            <Field name="factSweepNewFact">
              <FieldLabel>新事实</FieldLabel>
              <Textarea
                rows={2}
                value={newFact}
                disabled={previewing || applying}
                onValueChange={(val) => {
                  setNewFact(val);
                  setPreview(null);
                }}
                placeholder="例如：默认超时时间为 120 秒"
                required
              />
            </Field>
          </div>

          <Field name="factSweepSummary">
            <FieldLabel>提案说明（可选）</FieldLabel>
            <Input
              value={summary}
              disabled={previewing || applying}
              onValueChange={setSummary}
              placeholder="留空则自动生成纠偏变更摘要"
            />
          </Field>

          {preview && (
            <div className="flex flex-col gap-3 border-t border-[#EAECEF] pt-3.5">
              <div className="grid grid-cols-3 divide-x divide-[#EAECEF] rounded-lg border border-[#EAECEF] bg-[#FAFAFB] text-center text-[12px] max-[520px]:grid-cols-1 max-[520px]:divide-x-0 max-[520px]:divide-y">
                <div className="px-3 py-2">
                  <div className="text-[#6B7280]">权威页</div>
                  <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums text-[#0F0F10]">
                    {preview.authoritative ? 1 : 0} 篇
                  </div>
                </div>
                <div className="px-3 py-2">
                  <div className="text-[#6B7280]">关联重构</div>
                  <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums text-[#1B5FD6]">
                    {preview.restatements.length} 篇
                  </div>
                </div>
                <div className="px-3 py-2">
                  <div className="text-[#6B7280]">历史保留（不改动）</div>
                  <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums text-[#4B5563]">
                    {preview.historicalPreserved.length} 篇
                  </div>
                </div>
              </div>

              {preview.plannedEdits.length === 0 ? (
                <div className="rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-3 text-[12.5px] text-[#6B7280]">
                  扫描 {preview.totalScanned}{" "}
                  篇文档后，未发现包含该旧表述的待变更内容。
                </div>
              ) : (
                <div className="flex max-h-[260px] flex-col gap-2.5 overflow-y-auto">
                  {preview.plannedEdits.map((edit) => {
                    const diffLines = parsePreviewDiff(edit.diffText);
                    return (
                      <div
                        key={edit.path}
                        className="overflow-hidden rounded-lg border border-[#EAECEF] bg-white"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px]">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                "shrink-0 font-medium",
                                edit.classification === "authoritative"
                                  ? "text-[#0F0F10]"
                                  : "text-[#1B5FD6]",
                              )}
                            >
                              {edit.classification === "authoritative"
                                ? "权威页"
                                : "关联重构"}
                            </span>
                            <code className="truncate font-mono text-[11.5px] text-[#4B5563]">
                              {edit.path}
                            </code>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#6B7280]">
                            命中 {edit.matchCount} 处
                          </span>
                        </div>
                        <div className="max-h-[160px] overflow-auto py-1 font-mono text-[11.5px] leading-[1.55]">
                          {diffLines.map((line) => (
                            <div
                              key={`${edit.path}:${line.id}`}
                              className={cn(
                                "whitespace-pre px-3",
                                line.kind === "meta" &&
                                  "bg-[#FAFAFB] font-semibold text-[#6B7280]",
                                line.kind === "hunk" &&
                                  "bg-[#E6F0FF]/70 font-semibold text-[#1B5FD6]",
                                line.kind === "add" &&
                                  "bg-[#E6F9EE] text-[#007A33]",
                                line.kind === "del" &&
                                  "bg-[#FEF3F2] text-[#B42318]",
                                line.kind === "context" && "text-[#0F0F10]",
                              )}
                            >
                              {line.text || " "}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {preview.historicalPreserved.length > 0 && (
                <div className="rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2 text-[12px]">
                  <div className="font-medium text-[#4B5563]">
                    历史保留文档（不改动）
                  </div>
                  <div className="mt-1 flex flex-col gap-1">
                    {preview.historicalPreserved.map((item) => (
                      <div
                        key={item.path}
                        className="flex items-center justify-between gap-2 text-[11.5px] text-[#6B7280]"
                      >
                        <code className="truncate font-mono text-[#0F0F10]">
                          {item.path}
                        </code>
                        <span className="shrink-0">
                          {item.reason}（{item.matchCount} 处）
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="mt-1 flex items-center justify-between gap-2 border-t border-[#EAECEF] pt-3">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={!canPreview}
            >
              {previewing && (
                <Loader2
                  size={12}
                  className="animate-spin"
                  aria-hidden="true"
                />
              )}
              {previewing ? "扫描预览中..." : "预览影响"}
            </Button>

            <div className="flex items-center gap-2">
              <DialogClose
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={previewing || applying}
                  />
                }
              >
                取消
              </DialogClose>
              <Button
                type="button"
                size="sm"
                disabled={
                  !preview ||
                  preview.plannedEdits.length === 0 ||
                  previewing ||
                  applying
                }
                onClick={() => void handleSubmitProposals()}
              >
                {applying ? (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Check size={12} aria-hidden="true" />
                )}
                {applying ? "提交中..." : "提交审批提案"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
