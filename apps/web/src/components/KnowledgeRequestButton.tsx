import { MessageCirclePlus } from "lucide-react";
import { useState } from "react";
import { submitKnowledgeRequest } from "@/api";
import {
  filterSelect,
  Modal,
  useBusy,
  type NotifyFn,
} from "@/components/quality/QualitySectionShell";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ApiConfig, KnowledgeBase } from "@/types";

export function KnowledgeRequestButton(p: {
  config: ApiConfig;
  kbs: readonly KnowledgeBase[];
  initial?: string;
  onNotify: NotifyFn;
  onCreated: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [kbId, select] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, run] = useBusy(p.onNotify);
  const target = p.kbs.length === 1 ? p.kbs[0]?.id : kbId;
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          select("");
          setQuestion(p.initial ?? "");
          setOpen(true);
        }}
        disabled={!p.kbs.length}
      >
        <MessageCirclePlus size={15} aria-hidden />
        提交知识需求
      </Button>
      <Modal
        title="提交知识需求"
        open={open}
        busy={!!busy}
        onClose={() => setOpen(false)}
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
                setOpen(false);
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
              <span className="wrap-anywhere text-text-secondary">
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
            需要补充什么内容？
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
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!busy}
              onClick={() => setOpen(false)}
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
    </>
  );
}
