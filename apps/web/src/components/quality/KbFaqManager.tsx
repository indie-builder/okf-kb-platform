import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  MessageCircleQuestion,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  createKbFaq,
  deleteKbFaq,
  getAuthSessionEpoch,
  updateKbFaq,
} from "@/api";
import { PageState } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  captureCacheGuard,
  invalidateQueryFamily,
  kbFaqsQuery,
  purgeKbCache,
  qk,
} from "@/lib/queries";
import type { ApiConfig, KbFaq, KbFaqListResponse } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

interface KbFaqManagerProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  onNavigateWiki?: (pagePath: string) => void;
  onKbAccessDenied?: () => void;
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
  ["src", "关联文档路径（可选）", "例如：architecture/deployment.md", "mono"],
];

const isPermissionError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

export function KbFaqManager(p: KbFaqManagerProps) {
  const { config, kbId, canWritePages, onNotify } = p;
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<KbFaq | "new" | null>(null);
  const [busyId, runBusy] = Q.useBusy(onNotify);
  const [pendingDelete, setPendingDelete] = useState<KbFaq | null>(null);
  const [modalResetKey, setModalResetKey] = useState(0);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  useEffect(() => {
    setExpandedIds(new Set());
  }, [kbId]);

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const queue = Q.useQueue(
    p,
    "常见问题",
    "",
    (opts) => kbFaqsQuery(config, kbId, opts),
    undefined,
    {
      familyKey: qk.kbFaqs(config, kbId),
      onError: (error) => {
        if (!isPermissionError(error)) return;
        purgeKbCache(queryClient, config, kbId);
        setEditor(null);
        setPendingDelete(null);
        setModalResetKey((k) => k + 1);
        p.onKbAccessDenied?.();
      },
    },
  );
  const queuePermissionDenied =
    !queue.isFetching && isPermissionError(queue.error);
  const activeEditor = queuePermissionDenied ? null : editor;
  const editing = activeEditor && activeEditor !== "new" ? activeEditor : null;
  const lastEditorRef = useRef<KbFaq | "new" | null>(null);
  if (activeEditor !== null) lastEditorRef.current = activeEditor;
  const displayEditor = activeEditor ?? lastEditorRef.current;
  const displayEditing =
    displayEditor && displayEditor !== "new" ? displayEditor : null;
  const activeDelete = queuePermissionDenied ? null : pendingDelete;

  const patchKbFaqCaches = (updated: KbFaq) => {
    queryClient
      .getQueryCache()
      .findAll({ queryKey: qk.kbFaqs(config, kbId) })
      .forEach((q) => {
        const rawParams = q.queryKey[4];
        const enabledOnly =
          typeof rawParams === "object" &&
          rawParams !== null &&
          "enabledOnly" in rawParams &&
          rawParams.enabledOnly === true;
        queryClient.setQueryData<KbFaqListResponse>(q.queryKey, (old) => {
          if (!old) return old;
          if (enabledOnly && !updated.enabled) {
            const items = old.items.filter((row) => row.id !== updated.id);
            if (items.length === old.items.length) return old;
            const removed = old.items.length - items.length;
            return {
              ...old,
              items,
              pagination: old.pagination
                ? {
                    ...old.pagination,
                    total: Math.max(0, old.pagination.total - removed),
                  }
                : old.pagination,
            };
          }
          return {
            ...old,
            items: old.items.map((row) =>
              row.id === updated.id ? updated : row,
            ),
          };
        });
      });
  };

  const onSave = (v: Record<string, string>) => {
    if (!canWritePages || !activeEditor) return;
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
        const canPublishCache = captureCacheGuard(config, kbId);
        const authEpoch = getAuthSessionEpoch();
        if (editing) {
          const updated = await updateKbFaq(config, kbId, editing.id, {
            ...base,
            sourcePage: src || null,
          });
          if (canPublishCache()) patchKbFaqCaches(updated);
          if (getAuthSessionEpoch() === authEpoch) {
            void invalidateQueryFamily(queryClient, qk.kbFaqs(config, kbId));
          }
          if (!canPublishCache()) return;
          onNotify("已更新常见问题", "success");
          setEditor(null);
          return;
        }
        await createKbFaq(config, kbId, {
          ...base,
          ...(src ? { sourcePage: src } : {}),
        });
        if (canPublishCache()) queue.reset();
        if (getAuthSessionEpoch() === authEpoch) {
          void invalidateQueryFamily(queryClient, qk.kbFaqs(config, kbId));
        }
        if (!canPublishCache()) return;
        onNotify("已新增常见问题", "success");
        setEditor(null);
      },
      "保存常见问题失败",
    );
  };

  const toggle = (faq: KbFaq, enabled: boolean) =>
    void runBusy(
      faq.id,
      async () => {
        const canPublishCache = captureCacheGuard(config, kbId);
        const authEpoch = getAuthSessionEpoch();
        const updated = await updateKbFaq(config, kbId, faq.id, { enabled });
        if (canPublishCache()) patchKbFaqCaches(updated);
        if (getAuthSessionEpoch() === authEpoch) {
          void invalidateQueryFamily(queryClient, qk.kbFaqs(config, kbId));
        }
        if (!canPublishCache()) return;
        onNotify(enabled ? "已启用该问题" : "已停用该问题", "success");
      },
      "更新状态失败",
    );

  const onConfirmDelete = () => {
    const t = activeDelete;
    setPendingDelete(null);
    if (!t) return;
    void runBusy(
      t.id,
      async () => {
        const canPublishCache = captureCacheGuard(config, kbId);
        const authEpoch = getAuthSessionEpoch();
        await deleteKbFaq(config, kbId, t.id);
        if (getAuthSessionEpoch() === authEpoch) {
          void invalidateQueryFamily(queryClient, qk.kbFaqs(config, kbId));
        }
        if (!canPublishCache()) return;
        onNotify("已删除常见问题", "info");
      },
      "删除常见问题失败",
    );
  };

  const renderItem = (faq: KbFaq) => {
    const busy = busyId === faq.id;
    const expanded = expandedIds.has(faq.id);
    const src = faq.sourcePage?.trim() || null;
    const srcEl =
      src &&
      (p.onNavigateWiki ? (
        Q.pageLink(
          src.split("/").at(-1)?.replace(/\.md$/iu, "") || src,
          () => p.onNavigateWiki?.(src),
          "font-mono text-[12px] font-normal text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline",
        )
      ) : (
        <span className="truncate font-mono text-[12px] text-muted-foreground">
          {src}
        </span>
      ));
    return (
      <div key={faq.id} className={Q.CLS.row}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => toggleExpand(faq.id)}
              className={`inline-flex max-w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-[4px] text-left text-[13px] leading-5 font-semibold tracking-[-0.01em] wrap-anywhere decoration-border-strong underline-offset-[3px] transition-colors duration-[140ms] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline ${faq.enabled ? "text-foreground" : "text-muted-foreground"}`}
            >
              <ChevronRight
                size={13}
                aria-hidden
                className={`mt-[3px] shrink-0 text-muted-foreground transition-transform duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none ${expanded ? "rotate-90 text-foreground" : ""}`}
              />
              <span>{faq.question}</span>
            </button>
            {!faq.enabled &&
              Q.dot("bg-muted-foreground", "已停用", "text-muted-foreground")}
          </div>
          <p
            className={
              expanded
                ? "pl-[19px] text-[13px] leading-6 whitespace-pre-wrap wrap-anywhere text-text-secondary"
                : "line-clamp-2 pl-[19px] text-[13px] leading-5 wrap-anywhere text-text-secondary"
            }
          >
            {faq.answer}
          </p>
          {expanded && faq.similarQuestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 pl-[19px]">
              <span className="text-[12px] text-muted-foreground">
                相似问：
              </span>
              {faq.similarQuestions.map((sq) => (
                <span
                  key={sq}
                  className="max-w-full rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 text-[12px] wrap-anywhere text-text-secondary"
                >
                  {sq}
                </span>
              ))}
            </div>
          )}
          <div className="pl-[19px]">
            {Q.meta([
              faq.similarQuestions.length > 0 && (
                <span className="tabular-nums">
                  {faq.similarQuestions.length} 条相似问
                </span>
              ),
              faq.hitCount > 0 && (
                <span className={Q.CLS.mono}>命中 {faq.hitCount} 次</span>
              ),
              srcEl,
              <span className={`${Q.CLS.mono} text-muted-foreground`}>
                {formatRelativeTime(faq.updatedAt)}
              </span>,
            ])}
          </div>
        </div>
        {canWritePages && (
          <div className="flex shrink-0 items-center gap-2">
            <Switch
              size="sm"
              aria-label={`启用或停用问题：${faq.question}`}
              checked={faq.enabled}
              disabled={busy}
              onCheckedChange={(v) => toggle(faq, v)}
            />
            {Q.btn("编辑", () => setEditor(faq), Pencil, busy, "ghost")}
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
    <Button variant="default" size="sm" onClick={() => setEditor("new")}>
      <Plus size={13} />
      新增问题
    </Button>
  );
  const initVals: Record<string, string> = editing
    ? {
        q: editing.question,
        sim: editing.similarQuestions.join("\n"),
        a: editing.answer,
        src: editing.sourcePage ?? "",
      }
    : {};
  const isEmpty =
    !queuePermissionDenied &&
    !queue.failure &&
    !queue.loading &&
    !queue.query &&
    queue.data?.pagination?.total === 0;
  return (
    <>
      {queue.toolbar(null, isEmpty ? null : createBtn)}
      {isEmpty ? (
        <PageState
          className="min-h-72"
          icon={<MessageCircleQuestion size={20} aria-hidden />}
          title="暂无常见问题"
          description={
            canWritePages
              ? "沉淀高频问题与标准答复，问答时将优先引用已启用条目。"
              : "当前知识库尚未配置常见问题，可浏览左侧文档或发起提问。"
          }
        >
          {createBtn}
        </PageState>
      ) : (
        queue.state ||
        ((queue.data?.items.length ?? 0) > 0 && (
          <div className="bg-surface-subtle/40 px-6 py-5">
            <div className="divide-y divide-border-subtle overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
              {queue.data?.items.map(renderItem)}
            </div>
          </div>
        ))
      )}
      <Q.Modal
        key={modalResetKey}
        open={activeEditor !== null}
        onClose={() => setEditor(null)}
        title={displayEditing ? "编辑常见问题" : "新增常见问题"}
        desc="配置高频问题与答复后，检索与问答将优先返回标准答案。"
        closeLabel="关闭常见问题编辑弹窗"
        specs={FAQ_F}
        initial={initVals}
        onSubmit={onSave}
        busy={saving}
        submitLabel={
          saving ? "保存中..." : displayEditing ? "保存修改" : "创建问题"
        }
      />

      <Q.Confirm
        open={activeDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="确认删除该常见问题？"
        confirmLabel="确认删除"
        disabled={busyId !== null}
        desc={`将永久删除「${activeDelete?.question ?? ""}」，删除后不可恢复。`}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
