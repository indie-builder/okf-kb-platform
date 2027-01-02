import { useState } from "react";
import { submitKnowledgeRequest } from "@/api";
import {
  filterSelect,
  Modal,
  type NotifyFn,
  useBusy,
} from "@/components/quality/QualitySectionShell";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ApiConfig, KnowledgeBase } from "@/types";

export function KnowledgeRequestModal(p: {
  config: ApiConfig;
  kbs: readonly KnowledgeBase[];
  initial?: string;
  onNotify: NotifyFn;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [kbId, select] = useState("");
  const [question, setQuestion] = useState(p.initial ?? "");
  const [busy, run] = useBusy(p.onNotify);
  const target = p.kbs.length === 1 ? p.kbs[0]?.id : kbId;

  return (
    <Modal
      title="提交知识需求"
      open
      busy={!!busy}
      onClose={p.onClose}
      closeLabel="关闭知识需求表单"
      desc="问题会发给所选知识库的维护者。请去掉密钥、客户信息等敏感内容。"
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!target || !question.trim()) return;
          void run(
            "submit",
            async () => {
              await submitKnowledgeRequest(p.config, target, {
                question: question.trim(),
              });
              p.onClose();
              p.onNotify("已提交，可在「知识需求」查看回复", "success");
              p.onCreated(target);
            },
            "提交知识需求失败",
          );
        }}
      >
        <div className="flex flex-col gap-1.5 text-[13px]">
          <span className="font-medium text-foreground">提交到</span>
          {p.kbs.length === 1 ? (
            <span className="rounded-[8px] border border-border-subtle bg-surface-subtle/70 px-3 py-2 font-medium wrap-anywhere text-foreground">
              {p.kbs[0]?.name}
            </span>
          ) : (
            filterSelect(
              kbId,
              select,
              [
                ["", "选择知识库"],
                ...p.kbs.map((k) => [k.id, k.name] as const),
              ],
              "选择知识库",
              "h-9 w-full",
              !!busy,
            )
          )}
        </div>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground">
          <div className="flex items-baseline justify-between gap-2">
            <span>需要补充什么内容？</span>
            <span
              className={
                question.length > 1900
                  ? "text-[11.5px] font-normal tabular-nums text-warn"
                  : "text-[11.5px] font-normal tabular-nums text-muted-foreground"
              }
            >
              {question.length}/2000
            </span>
          </div>
          <Textarea
            aria-label="需要补充什么内容"
            rows={5}
            maxLength={2000}
            value={question}
            onValueChange={setQuestion}
            required
            disabled={!!busy}
            placeholder="描述你想解决的问题，可补充使用场景和适用范围。"
          />
        </label>
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!!busy}
            onClick={p.onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={
              !!busy || !target || !question.trim() || question.length > 2000
            }
          >
            {busy ? "正在提交…" : "提交给维护者"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
