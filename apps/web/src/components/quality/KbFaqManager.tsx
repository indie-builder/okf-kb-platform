import {
  FileText,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createKbFaq, deleteKbFaq, listKbFaqs, updateKbFaq } from "@/api";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ApiConfig, KbFaq } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface KbFaqManagerProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  onNavigateWiki?: (pagePath: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

function parseSimilarQuestions(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    ),
  );
}

export function KbFaqManager({
  config,
  kbId,
  canWritePages,
  refreshSignal,
  onNavigateWiki,
  onNotify,
}: KbFaqManagerProps) {
  const [items, setItems] = useState<KbFaq[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<KbFaq | null>(null);
  const [question, setQuestion] = useState("");
  const [similarText, setSimilarText] = useState("");
  const [answer, setAnswer] = useState("");
  const [sourcePage, setSourcePage] = useState("");
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<KbFaq | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadFaqs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listKbFaqs(config, kbId, { pageSize: 100 });
      setItems(res.items);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载标准问答 FAQ 失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kbId, onNotify]);

  useEffect(() => {
    void loadFaqs();
  }, [loadFaqs, refreshSignal]);

  const trimmedQuery = query.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;

  const visibleItems = useMemo(() => {
    if (!trimmedQuery) return items;
    return items.filter((item) => {
      const haystack = [
        item.question,
        ...item.similarQuestions,
        item.answer,
        item.sourcePage ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(trimmedQuery);
    });
  }, [items, trimmedQuery]);

  const enabledCount = useMemo(
    () => items.filter((item) => item.enabled).length,
    [items],
  );

  const openCreateDialog = () => {
    setEditingFaq(null);
    setQuestion("");
    setSimilarText("");
    setAnswer("");
    setSourcePage("");
    setEditorOpen(true);
  };

  const openEditDialog = (faq: KbFaq) => {
    setEditingFaq(faq);
    setQuestion(faq.question);
    setSimilarText(faq.similarQuestions.join("\n"));
    setAnswer(faq.answer);
    setSourcePage(faq.sourcePage ?? "");
    setEditorOpen(true);
  };

  const handleEditorOpenChange = (open: boolean) => {
    if (!saving) {
      setEditorOpen(open);
    }
  };

  const handleSaveFaq = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWritePages || saving) return;
    const trimmedQuestion = question.trim();
    const trimmedAnswer = answer.trim();
    if (!trimmedQuestion || !trimmedAnswer) return;
    const similarQuestions = parseSimilarQuestions(similarText);
    const trimmedSourcePage = sourcePage.trim();

    setSaving(true);
    try {
      if (editingFaq) {
        const updated = await updateKbFaq(config, kbId, editingFaq.id, {
          question: trimmedQuestion,
          similarQuestions,
          answer: trimmedAnswer,
          sourcePage: trimmedSourcePage || null,
        });
        setItems((prev) =>
          prev.map((entry) => (entry.id === updated.id ? updated : entry)),
        );
        onNotify("已更新标准问答 FAQ", "success");
      } else {
        const created = await createKbFaq(config, kbId, {
          question: trimmedQuestion,
          similarQuestions,
          answer: trimmedAnswer,
          ...(trimmedSourcePage ? { sourcePage: trimmedSourcePage } : {}),
        });
        setItems((prev) => [created, ...prev]);
        onNotify("已新增标准问答 FAQ", "success");
      }
      setEditorOpen(false);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "保存标准问答 FAQ 失败",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (faq: KbFaq, enabled: boolean) => {
    if (!canWritePages || togglingId) return;
    setTogglingId(faq.id);
    try {
      const updated = await updateKbFaq(config, kbId, faq.id, { enabled });
      setItems((prev) =>
        prev.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      onNotify(enabled ? "已启用该 FAQ" : "已停用该 FAQ", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "更新 FAQ 状态失败",
        "error",
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteFaq = async (faq: KbFaq) => {
    if (!canWritePages || deletingId) return;
    setDeletingId(faq.id);
    try {
      await deleteKbFaq(config, kbId, faq.id);
      setItems((prev) => prev.filter((entry) => entry.id !== faq.id));
      onNotify("已删除标准问答 FAQ", "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除 FAQ 失败", "error");
    } finally {
      setDeletingId(null);
    }
  };

  const dialogs = (
    <>
      <Dialog open={editorOpen} onOpenChange={handleEditorOpenChange}>
        <DialogBackdrop />
        <DialogContent className="max-w-lg">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>
                {editingFaq ? "编辑标准问答 FAQ" : "新增标准问答 FAQ"}
              </DialogTitle>
              <DialogDescription>
                配置高频标准问答后，检索与智能问答将优先匹配并返回标准答案。
              </DialogDescription>
            </div>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭 FAQ 编辑弹窗"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form className="flex flex-col gap-3" onSubmit={handleSaveFaq}>
            <Field name="faqQuestion">
              <FieldLabel>标准问题</FieldLabel>
              <Input
                value={question}
                onValueChange={setQuestion}
                placeholder="例如：如何配置私有化部署的环境变量？"
                required
              />
            </Field>

            <Field name="faqSimilarQuestions">
              <FieldLabel>相似问法（每行一条）</FieldLabel>
              <Textarea
                rows={3}
                value={similarText}
                onValueChange={setSimilarText}
                placeholder={"私有化部署需要配哪些 env？\n环境变量怎么设置"}
              />
            </Field>

            <Field name="faqAnswer">
              <FieldLabel>标准答案</FieldLabel>
              <Textarea
                rows={5}
                value={answer}
                onValueChange={setAnswer}
                placeholder="填写准确、可直接复用的标准回复内容..."
                required
              />
            </Field>

            <Field name="faqSourcePage">
              <FieldLabel>关联 OKF 文档路径（可选）</FieldLabel>
              <Input
                className="font-mono"
                value={sourcePage}
                onValueChange={setSourcePage}
                placeholder="例如：architecture/deployment.md"
              />
            </Field>

            <div className="mt-1 flex justify-end gap-2">
              <DialogClose
                render={<Button variant="ghost" size="sm" disabled={saving} />}
              >
                取消
              </DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={saving || !question.trim() || !answer.trim()}
              >
                {saving && (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {saving ? "保存中..." : editingFaq ? "保存修改" : "创建 FAQ"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deletingId) setPendingDelete(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>确认删除该标准问答 FAQ？</AlertDialogTitle>
          <AlertDialogDescription>
            将永久删除「{pendingDelete?.question ?? ""}」，删除后不可恢复。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose disabled={deletingId !== null}>
              取消
            </AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (target) void handleDeleteFaq(target);
              }}
            >
              确认删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  if (loading && items.length === 0 && !isSearching) {
    return (
      <>
        <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-3.5 w-28" />
          </div>
          {canWritePages && <Skeleton className="h-7 w-[88px] rounded-md" />}
        </section>
        {dialogs}
      </>
    );
  }

  if (items.length === 0 && !isSearching) {
    return (
      <>
        <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
            <span className="shrink-0 font-medium text-[#0F0F10]">
              标准问答 FAQ
            </span>
            <span className="text-[#D1D5DB]" aria-hidden="true">
              ·
            </span>
            <span className="truncate text-[#6B7280]">暂无 FAQ 条目</span>
          </div>
          {canWritePages && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 bg-white text-[12.5px]"
              onClick={openCreateDialog}
            >
              <Plus size={13} aria-hidden="true" />
              新增 FAQ
            </Button>
          )}
        </section>
        {dialogs}
      </>
    );
  }

  return (
    <>
      <section className="flex flex-col border-b border-[#EAECEF] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5 max-[860px]:px-4">
          <div className="flex items-center gap-2.5">
            <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
              标准问答 FAQ
            </h2>
            <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
              {enabledCount} 条已启用 · 共 {items.length} 条
            </span>
          </div>

          <div className="flex items-center gap-2">
            <InputGroup className="h-7 w-[200px] bg-white max-[640px]:w-[160px]">
              <Search
                size={12}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="筛选标准问答 FAQ"
                className="h-7 text-[12.5px]"
                value={query}
                onValueChange={setQuery}
                placeholder="搜索问题或答案..."
              />
              <InputClear aria-label="清空 FAQ 搜索">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            {canWritePages && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 bg-white text-[12.5px]"
                onClick={openCreateDialog}
              >
                <Plus size={13} aria-hidden="true" />
                新增 FAQ
              </Button>
            )}
          </div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="flex min-h-[44px] items-center justify-between gap-3 px-6 text-[12.5px] text-[#6B7280] max-[860px]:px-4">
            <span>未找到匹配的 FAQ 条目</span>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="cursor-pointer text-[12px] text-[#1B5FD6] hover:underline"
            >
              清空搜索
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#ECEEF2]">
            {visibleItems.map((faq) => {
              const isToggling = togglingId === faq.id;
              const isDeleting = deletingId === faq.id;
              const sourcePath = faq.sourcePage?.trim() || null;

              return (
                <div
                  key={faq.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-6 py-3.5 transition-colors duration-150 hover:bg-[#F8FAFC] max-[860px]:px-4"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "text-[13.5px] font-medium",
                          faq.enabled ? "text-[#0F0F10]" : "text-[#6B7280]",
                        )}
                      >
                        {faq.question}
                      </span>
                      {!faq.enabled && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11.5px] text-[#9CA3AF]">
                          <span
                            className="size-1.5 rounded-full bg-[#D1D5DB]"
                            aria-hidden="true"
                          />
                          已停用
                        </span>
                      )}
                    </div>

                    <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#4B5563]">
                      {faq.answer}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#6B7280]">
                      {faq.similarQuestions.length > 0 && (
                        <>
                          <span>{faq.similarQuestions.length} 条相似问</span>
                          <span className="text-[#D1D5DB]" aria-hidden="true">
                            ·
                          </span>
                        </>
                      )}
                      <span className="font-mono text-[11.5px] tabular-nums">
                        命中 {faq.hitCount} 次
                      </span>
                      {sourcePath && (
                        <>
                          <span className="text-[#D1D5DB]" aria-hidden="true">
                            ·
                          </span>
                          {onNavigateWiki ? (
                            <button
                              type="button"
                              onClick={() => onNavigateWiki(sourcePath)}
                              className="inline-flex max-w-full cursor-pointer items-center gap-1 font-mono text-[11.5px] text-[#1B5FD6] hover:underline"
                            >
                              <FileText
                                size={11}
                                className="shrink-0"
                                aria-hidden="true"
                              />
                              <span className="truncate">{sourcePath}</span>
                            </button>
                          ) : (
                            <span className="truncate font-mono text-[11.5px] text-[#6B7280]">
                              {sourcePath}
                            </span>
                          )}
                        </>
                      )}
                      <span className="text-[#D1D5DB]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
                        {formatRelativeTime(faq.updatedAt)}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {canWritePages && (
                      <>
                        <Switch
                          size="sm"
                          aria-label={`启用或停用 FAQ：${faq.question}`}
                          checked={faq.enabled}
                          disabled={isToggling || isDeleting}
                          onCheckedChange={(checked) =>
                            void handleToggleEnabled(faq, checked)
                          }
                        />
                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white text-[#4B5563] hover:text-[#0F0F10]"
                          disabled={isDeleting}
                          onClick={() => openEditDialog(faq)}
                        >
                          <Pencil size={11} aria-hidden="true" />
                          编辑
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="text-[#6B7280] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                          disabled={isDeleting}
                          onClick={() => setPendingDelete(faq)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          删除
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      {dialogs}
    </>
  );
}
