import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  ApiClientError,
  createKbFaq,
  deleteKbFaq,
  getAuthSessionEpoch,
  updateKbFaq,
} from "@/api";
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
  [
    "src",
    "关联 OKF 文档路径（可选）",
    "例如：architecture/deployment.md",
    "mono",
  ],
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

  const queue = Q.useQueue(
    p,
    "标准问答 FAQ",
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
          onNotify("已更新标准问答", "success");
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
        onNotify("已新增标准问答", "success");
        setEditor(null);
      },
      "保存标准问答 FAQ 失败",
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
        onNotify(enabled ? "已启用该 FAQ" : "已停用该 FAQ", "success");
      },
      "更新 FAQ 状态失败",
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
          src.split("/").at(-1)?.replace(/\.md$/iu, "") || src,
          () => p.onNavigateWiki?.(src),
          "font-mono text-xs font-normal text-accent-foreground hover:underline",
        )
      ) : (
        <span className="truncate font-mono text-xs text-muted-foreground">
          {src}
        </span>
      ));
    return (
      <div key={faq.id} className={Q.CLS.row}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`text-[13.5px] font-semibold tracking-normal wrap-anywhere ${faq.enabled ? "text-foreground" : "text-muted-foreground"}`}
            >
              {faq.question}
            </span>
            {!faq.enabled &&
              Q.dot("bg-muted-foreground", "已停用", "text-muted-foreground")}
          </div>
          <p className="line-clamp-2 text-[13px] leading-5 wrap-anywhere text-text-secondary">
            {faq.answer}
          </p>
          {Q.meta([
            faq.similarQuestions.length > 0 && (
              <span className="tabular-nums">
                {faq.similarQuestions.length} 条相似问
              </span>
            ),
            <span className={Q.CLS.mono}>命中 {faq.hitCount} 次</span>,
            srcEl,
            <span className={`${Q.CLS.mono} text-muted-foreground`}>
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
      className="h-8 text-xs"
      onClick={() => setEditor("new")}
    >
      <Plus size={13} />
      新增 FAQ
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
  return (
    <>
      {queue.toolbar(null, createBtn, queue.refresh)}
      {queue.state || (
        <div className="divide-y divide-border-subtle">
          {queue.data?.items.map(renderItem)}
        </div>
      )}
      <Q.Modal
        key={modalResetKey}
        open={activeEditor !== null}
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
        open={activeDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="确认删除该标准问答 FAQ？"
        confirmLabel="确认删除"
        disabled={busyId !== null}
        desc={`将永久删除「${activeDelete?.question ?? ""}」，删除后不可恢复。`}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
