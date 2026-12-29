import { Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useState } from "react";
import { createKbFaq, deleteKbFaq, listKbFaqs, updateKbFaq } from "@/api";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ApiConfig, KbFaq } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

interface KbFaqManagerProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  onNavigateWiki?: (pagePath: string) => void;
  onNotify: Q.NotifyFn;
}

const FAQ_F: Q.FieldSpec[] = [
  ["q", "标准问题", "例如：如何配置私有化部署的环境变量？", "req"],
  [
    "sim",
    "相似问法（每行一条）",
    "私有化部署需要配哪些 env？\n环境变量怎么设置",
    "r3",
  ],
  ["a", "标准答案", "填写准确、可直接复用的标准回复内容...", "r5 req"],
  [
    "src",
    "关联 OKF 文档路径（可选）",
    "例如：architecture/deployment.md",
    "mono",
  ],
];
const EMPTY: KbFaq[] = [];

export function KbFaqManager(p: KbFaqManagerProps) {
  const { config, kbId, canWritePages, onNotify } = p;
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<KbFaq | "new" | null>(null);
  const [busyId, runBusy] = Q.useBusy(onNotify);
  const [pendingDelete, setPendingDelete] = useState<KbFaq | null>(null);

  const [items, setItems, loading] = Q.useLoad(
    p,
    EMPTY,
    async () => (await listKbFaqs(config, kbId, { pageSize: 100 })).items,
    "加载标准问答 FAQ 失败",
  );
  const trimmed = query.trim().toLowerCase();
  const visible = trimmed
    ? items.filter((i) =>
        [i.question, ...i.similarQuestions, i.answer, i.sourcePage ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(trimmed),
      )
    : items;
  const editing = editor && editor !== "new" ? editor : null;

  const onSave = (v: Record<string, string>) => {
    if (!canWritePages || !editor) return;
    const similarQuestions = Array.from(
      new Set(
        (v.sim ?? "")
          .split(/\r?\n/u)
          .map((l) => l.trim())
          .filter(Boolean),
      ),
    );
    const src = (v.src ?? "").trim();
    const base = { question: v.q.trim(), similarQuestions, answer: v.a.trim() };
    void runBusy(
      "save",
      async () => {
        const saved = editing
          ? await updateKbFaq(config, kbId, editing.id, {
              ...base,
              sourcePage: src || null,
            })
          : await createKbFaq(config, kbId, {
              ...base,
              ...(src ? { sourcePage: src } : {}),
            });
        setItems((prev) =>
          editing
            ? prev.map((i) => (i.id === saved.id ? saved : i))
            : [saved, ...prev],
        );
        onNotify(
          editing ? "已更新标准问答 FAQ" : "已新增标准问答 FAQ",
          "success",
        );
        setEditor(null);
      },
      "保存标准问答 FAQ 失败",
    );
  };

  const toggle = (faq: KbFaq, enabled: boolean) =>
    void runBusy(
      faq.id,
      async () => {
        const u = await updateKbFaq(config, kbId, faq.id, { enabled });
        setItems((prev) => prev.map((i) => (i.id === u.id ? u : i)));
        onNotify(enabled ? "已启用该 FAQ" : "已停用该 FAQ", "success");
      },
      "更新 FAQ 状态失败",
    );

  const onConfirmDelete = () => {
    const t = pendingDelete;
    setPendingDelete(null);
    if (!t) return;
    void runBusy(
      t.id,
      async () => {
        await deleteKbFaq(config, kbId, t.id);
        setItems((prev) => prev.filter((i) => i.id !== t.id));
        onNotify("已删除标准问答 FAQ", "info");
      },
      "删除 FAQ 失败",
    );
  };

  const renderItem = (faq: KbFaq) => {
    const busy = busyId === faq.id;
    const src = faq.sourcePage?.trim() || null;
    const srcEl =
      src &&
      (p.onNavigateWiki ? (
        Q.pageLink(
          src,
          () => p.onNavigateWiki?.(src),
          "font-mono text-xs font-normal text-blue-600 hover:underline",
        )
      ) : (
        <span className="truncate font-mono text-xs text-slate-500">{src}</span>
      ));
    return (
      <div key={faq.id} className={Q.CLS.row}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`text-[13.5px] font-medium ${faq.enabled ? "text-slate-900" : "text-slate-500"}`}
            >
              {faq.question}
            </span>
            {!faq.enabled && Q.dot("bg-slate-300", "已停用", "text-slate-400")}
          </div>
          <p className="line-clamp-2 text-xs text-slate-600">{faq.answer}</p>
          {Q.meta([
            faq.similarQuestions.length > 0 &&
              `${faq.similarQuestions.length} 条相似问`,
            <span className={Q.CLS.mono}>命中 {faq.hitCount} 次</span>,
            srcEl,
            <span className={`${Q.CLS.mono} text-slate-400`}>
              {formatRelativeTime(faq.updatedAt)}
            </span>,
          ])}
        </div>
        {canWritePages && (
          <div className="flex shrink-0 items-center gap-2">
            <Switch
              size="sm"
              aria-label={`启用或停用 FAQ：${faq.question}`}
              checked={faq.enabled}
              disabled={busy}
              onCheckedChange={(v) => toggle(faq, v)}
            />
            {Q.btn("编辑", () => setEditor(faq), Pencil, busy, "muted")}
            {Q.btn(
              "删除",
              () => setPendingDelete(faq),
              Trash2,
              busy,
              "gDanger",
            )}
          </div>
        )}
      </div>
    );
  };

  const saving = busyId === "save";
  const createBtn = canWritePages && (
    <Button
      variant="outline"
      size="sm"
      className="h-7 bg-white text-xs"
      onClick={() => setEditor("new")}
    >
      <Plus size={13} />
      新增 FAQ
    </Button>
  );
  const isEmpty = items.length === 0 && !trimmed;
  const initVals: Record<string, string> = editing
    ? {
        q: editing.question,
        sim: editing.similarQuestions.join("\n"),
        a: editing.answer,
        src: editing.sourcePage ?? "",
      }
    : {};
  const ctrl = isEmpty ? (
    createBtn
  ) : (
    <div className="flex items-center gap-2">
      <InputGroup className="h-7 w-40 bg-white sm:w-[200px]">
        <Search size={12} className="shrink-0 text-slate-500" />
        <Input
          aria-label="筛选标准问答 FAQ"
          className="h-7 text-xs"
          value={query}
          onValueChange={setQuery}
          placeholder="搜索问题或答案..."
        />
        <InputClear aria-label="清空 FAQ 搜索">
          <X size={11} />
        </InputClear>
      </InputGroup>
      {createBtn}
    </div>
  );

  return (
    <>
      <Q.QualitySectionShell
        title="标准问答 FAQ"
        loading={loading && isEmpty}
        collapsed={isEmpty}
        empty="暂无 FAQ 条目"
        summary={`${items.filter((i) => i.enabled).length} 条已启用 · 共 ${items.length} 条`}
        controls={ctrl}
      >
        {visible.length === 0 ? (
          <div className="flex min-h-[44px] items-center justify-between gap-3 px-4 text-xs text-slate-500 md:px-6">
            <span>未找到匹配的 FAQ 条目</span>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="cursor-pointer text-blue-600 hover:underline"
            >
              清空搜索
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {visible.map(renderItem)}
          </div>
        )}
      </Q.QualitySectionShell>

      <Q.Modal
        open={editor !== null}
        onClose={() => setEditor(null)}
        title={editing ? "编辑标准问答 FAQ" : "新增标准问答 FAQ"}
        desc="配置高频标准问答后，检索与智能问答将优先匹配并返回标准答案。"
        closeLabel="关闭 FAQ 编辑弹窗"
        specs={FAQ_F}
        initial={initVals}
        onSubmit={onSave}
        busy={saving}
        submitLabel={saving ? "保存中..." : editing ? "保存修改" : "创建 FAQ"}
      />

      <Q.Confirm
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="确认删除该标准问答 FAQ？"
        confirmLabel="确认删除"
        disabled={busyId !== null}
        desc={`将永久删除「${pendingDelete?.question ?? ""}」，删除后不可恢复。`}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
