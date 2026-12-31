import { publicationState } from "@okf-kb/shared";
import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  MessageCircleQuestion,
  RefreshCw,
  Reply,
} from "lucide-react";
import { useEffect, useState } from "react";
import * as api from "@/api";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  PageHeader,
  PageShell,
  PageState,
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  useQueue,
  filterSelect,
  Modal,
  useBusy,
  type NotifyFn,
} from "@/components/quality/QualitySectionShell";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

export function KnowledgeRequestsView(p: {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  canReply: boolean;
  mine?: boolean;
  onScopeChange: (mine: boolean) => void;
  onOpenPage: (path: string) => void;
  onChanged: () => void;
  onNotify: NotifyFn;
}) {
  const { config, kb, canReply, onNotify } = p;
  const scope = canReply && !p.mine ? "team" : "mine";
  const [status, setStatus] = useState<T.RequestStatus | "all">(
    scope === "team" ? "open" : "all",
  );
  const queue = useQueue(
    { config, kbId: kb.id },
    "知识需求",
    scope + "-" + status,
    (opts) =>
      api.listKnowledgeRequests(config, kb.id, {
        ...opts,
        scope,
        status: status === "all" ? undefined : status,
      }),
  );
  const { data, refresh } = queue;
  const [item, setItem] = useState<T.KnowledgeRequest | null>(null);
  const [pages, setPages] = useState<T.OkfPageSummary[]>();
  const [sourcePage, select] = useState("");
  const [busy, run] = useBusy(onNotify);
  useEffect(() => {
    if (!item) return;
    let active = true;
    void api.listPages(config, kb.id).then(
      (list) => {
        if (active)
          setPages(list.filter((x) => publicationState(x) === "current"));
      },
      () => {
        if (active) {
          setPages([]);
          onNotify("暂时无法加载文档，可关闭后重试", "error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [config, kb.id, item, onNotify]);
  const pager = data?.pagination;
  const waiting = scope === "team" && status === "open";
  return (
    <PageShell>
      <PageHeader
        title="知识需求"
        icon={<MessageCircleQuestion size={17} />}
        count={
          pager &&
          `${pager.total} 条${status === "open" ? "待回复" : status === "answered" ? "已回复" : "需求"}`
        }
        actions={
          <>
            <Button
              aria-label="刷新知识需求"
              size="icon"
              variant="ghost"
              onClick={() => {
                refresh();
                p.onChanged();
              }}
            >
              <RefreshCw size={15} />
            </Button>
            <KnowledgeRequestButton
              config={config}
              kbs={[kb]}
              onNotify={onNotify}
              onCreated={() => {
                p.onScopeChange(true);
                setStatus("all");
                queue.reset();
                p.onChanged();
              }}
            />
          </>
        }
      />
      <PageToolbar
        left={
          <>
            {canReply &&
              filterSelect(
                scope,
                (v) => {
                  p.onScopeChange(v === "mine");
                  setStatus(v === "mine" ? "all" : "open");
                },
                [
                  ["team", "全库需求"],
                  ["mine", "我提交的"],
                ],
                "查看范围",
                "h-9 w-30",
              )}
            {filterSelect(
              status,
              setStatus,
              [
                ["all", "全部状态"],
                ["open", "待回复"],
                ["answered", "已回复"],
              ],
              "需求状态",
              "h-9 w-30",
            )}
            {queue.search}
          </>
        }
        right={queue.controls}
      />
      {!queue.loading &&
      !queue.failure &&
      data &&
      !data.items.length &&
      !queue.query ? (
        <PageState
          icon={
            waiting ? (
              <CheckCircle2 size={20} />
            ) : (
              <MessageCircleQuestion size={20} />
            )
          }
          title={
            status === "open"
              ? "暂无待回复的问题"
              : status === "answered"
                ? "暂无已回复的问题"
                : "还没有知识需求"
          }
          description={
            waiting
              ? "读者通过搜索、CLI 或 MCP 提交的问题会出现在这里。"
              : scope === "mine"
                ? "查不到需要的内容时，可提交问题，在这里查看维护者的回复。"
                : "可在这里查看本库收到的问题和回复。"
          }
        />
      ) : (
        queue.state ||
        (data && (
          <ScrollArea className="min-h-0 flex-1" key={pager?.page}>
            <div className="mx-auto max-w-[1120px] divide-y divide-[#E4EAF1] px-7 max-[860px]:px-4">
              {data.items.map((r) => (
                <article key={r.id} className="flex items-start gap-4 py-5">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex items-center gap-3 text-xs">
                      {r.answer ? (
                        <span className="inline-flex items-center gap-1 text-[#067461]">
                          <CheckCircle2 size={13} />
                          已回复
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[#945304]">
                          <Clock3 size={13} />
                          待回复
                        </span>
                      )}
                      <time
                        dateTime={r.createdAt}
                        title={new Date(r.createdAt).toLocaleString()}
                        className="text-[#63718A]"
                      >
                        {formatRelativeTime(r.createdAt)} 提交
                      </time>
                    </div>
                    <h2 className="text-[15px] font-semibold whitespace-pre-wrap wrap-anywhere text-[#18283E]">
                      {r.question}
                    </h2>
                    {r.answer && (
                      <div className="mt-3 border-l-2 border-[#CCDBF2] pl-3.5">
                        <p className="mb-1 text-xs text-[#63718A]">
                          维护者回复 · {formatRelativeTime(r.updatedAt)}
                        </p>
                        <p className="text-sm leading-6 whitespace-pre-wrap wrap-anywhere text-[#273954]">
                          {r.answer}
                        </p>
                        {r.sourcePage && (
                          <Button
                            size="sm"
                            variant="link"
                            className="mt-1 h-auto max-w-full px-0 text-left whitespace-normal wrap-anywhere"
                            onClick={() => p.onOpenPage(r.sourcePage!)}
                          >
                            {r.sourcePage
                              .split("/")
                              .at(-1)
                              ?.replace(/\.md$/iu, "")}
                            <ArrowUpRight size={14} />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  {canReply && !r.answer && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => {
                        setPages(undefined);
                        select("");
                        setItem(r);
                      }}
                    >
                      <Reply size={14} />
                      回复
                    </Button>
                  )}
                </article>
              ))}
            </div>
          </ScrollArea>
        ))
      )}
      {item && (
        <Modal
          open
          onClose={() => setItem(null)}
          title="回复知识需求"
          closeLabel="关闭回复"
          busy={!!busy}
          desc="回复对提交人和本库维护者可见。需要让所有成员检索到的知识，请另行整理为文档或标准问答。"
          specs={[
            [
              "answer",
              "回复内容",
              "写明处理结果、适用条件或下一步。",
              "r5 req",
            ],
          ]}
          submitLabel="提交回复"
          onSubmit={(values) =>
            void run(
              item.id,
              async () => {
                await api.replyToRequest(config, kb.id, item.id, {
                  answer: values.answer!.trim(),
                  sourcePage: sourcePage || undefined,
                });
                setItem(null);
                onNotify("已回复知识需求", "success");
                refresh();
                p.onChanged();
              },
              "提交回复失败",
            )
          }
        >
          <p className="max-h-32 overflow-auto rounded-md bg-[#F4F7FB] px-3 py-2.5 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {item.question}
          </p>
          <div className="flex flex-col gap-1.5 text-[13px] font-medium">
            关联现行文档（可选）
            {filterSelect(
              sourcePage,
              select,
              [
                [
                  "",
                  !pages
                    ? "正在加载文档…"
                    : pages.length
                      ? "不关联文档"
                      : "暂无现行文档",
                ],
                ...(pages ?? []).map((pg) => [pg.path, pg.title] as const),
              ],
              "关联现行文档",
              "h-9 w-full",
              !!busy || !pages?.length,
            )}
            {sourcePage && (
              <span className="text-xs wrap-anywhere text-[#63718A]">
                {sourcePage}
              </span>
            )}
          </div>
        </Modal>
      )}
    </PageShell>
  );
}
