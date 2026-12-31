import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  CornerDownLeft,
  FolderPlus,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type * as T from "@/types";
import { KbModeIcon } from "./OkfInlineCitationTag";

export function KbAdaptiveEmptyHero(p: {
  kbs: T.KnowledgeBase[];
  singleKb?: T.KnowledgeBase | null;
  profile: T.KbQaProfileResponse | null;
  faqs: T.KbFaq[];
  canCreateKb: boolean;
  onSelectPrompt: (prompt: string) => void;
  onOpenCreateKb?: () => void;
  onClearScope?: () => void;
  onOpenKbJobs?: (kbId: string) => void;
  onOpenKbSources?: (kbId: string) => void;
  onOpenPage: (kbId: string, page: string) => void;
  onFocusKb: (id: string) => void;
  children: ReactNode;
}) {
  const kb = p.singleKb;
  const profile = p.profile;
  const empty = profile && !profile.readiness.pageCount && !p.faqs.length;
  const hasSources = !!profile?.sourceStats.totalSources;
  const prompts = profile?.starterQuestions ?? [];
  const header = profile?.qaConfig.welcomeTitle || kb?.name || "跨库问答";
  const detail =
    profile?.qaConfig.welcomeSubtitle ||
    (kb
      ? profile
        ? profile.readiness.pageCount +
          " 篇文档" +
          (profile.readiness.driftIssueCount
            ? " · " + profile.readiness.driftIssueCount + " 项依据需要核对"
            : "")
        : kb.description
      : "当前范围包含 " + p.kbs.length + " 个知识库");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[740px] flex-col gap-6 py-12 max-[860px]:py-6">
        <div className="space-y-2 px-6 max-[860px]:px-4">
          <h2 className="m-0 text-2xl leading-tight font-semibold tracking-tight text-[#0F0F10]">
            {!p.kbs.length ? "工作区中还没有知识库" : header}
          </h2>
          <p className="m-0 text-[13.5px] leading-relaxed text-[#5C626E]">
            {!p.kbs.length
              ? p.canCreateKb
                ? "先创建知识库，再添加要查阅的文档。"
                : "加入有文档的工作区后即可提问。"
              : empty
                ? hasSources
                  ? "资料还没有编译成知识文档。"
                  : "库中暂时没有可供引用的文档。"
                : detail}
          </p>
          {!p.kbs.length && p.canCreateKb && p.onOpenCreateKb && (
            <Button size="sm" onClick={p.onOpenCreateKb}>
              <FolderPlus size={14} aria-hidden />
              新建知识库
            </Button>
          )}
          {empty && p.onClearScope && (
            <Button
              size="sm"
              className="mr-2"
              variant="outline"
              onClick={p.onClearScope}
            >
              切回全部知识库
            </Button>
          )}
          {empty && (hasSources ? p.onOpenKbJobs : p.onOpenKbSources) && (
            <Button
              size="sm"
              onClick={() =>
                (hasSources ? p.onOpenKbJobs : p.onOpenKbSources)?.(
                  profile.kbId,
                )
              }
            >
              {hasSources ? "查看编译任务" : "接入资料"}
              <ArrowUpRight size={14} aria-hidden />
            </Button>
          )}
        </div>
        {p.kbs.length > 0 && (!empty || hasSources) && p.children}
        {kb && profile && !empty && (
          <div className="space-y-7 px-6 max-[860px]:px-4">
            {p.faqs.length > 0 && (
              <section>
                <h3 className="mb-2 text-[13.5px] font-semibold text-[#0F0F10]">
                  常见问题
                </h3>
                <div className="divide-y divide-[#ECEEF2] border-y border-[#E4E6EB]">
                  {p.faqs.map((item) => (
                    <details key={item.id} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 text-[14px] font-medium text-[#0F0F10] hover:text-[#1D63DF]">
                        {item.question}
                        <ChevronDown
                          size={14}
                          className="shrink-0 text-[#5C626E] group-open:rotate-180"
                          aria-hidden
                        />
                      </summary>
                      <p className="m-0 pb-3 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-[#474B54]">
                        {item.answer}
                      </p>
                      {item.sourcePage && (
                        <Button
                          size="xs"
                          variant="link"
                          className="mb-3 px-0 text-[#1D63DF]"
                          onClick={() => p.onOpenPage(kb.id, item.sourcePage!)}
                        >
                          <BookOpen size={13} aria-hidden />
                          查看依据
                        </Button>
                      )}
                    </details>
                  ))}
                </div>
              </section>
            )}
            {prompts.length > 0 && (
              <section>
                <h3 className="mb-2 text-[13.5px] font-semibold text-[#0F0F10]">
                  推荐提问
                </h3>
                <div className="divide-y divide-[#ECEEF2] border-y border-[#E4E6EB]">
                  {prompts.map((prompt) => (
                    <Button
                      key={prompt}
                      variant="ghost"
                      className="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left text-[13.5px] leading-relaxed font-normal whitespace-normal text-[#474B54] hover:bg-[#FAFBFD] hover:text-[#1D63DF]"
                      onClick={() => p.onSelectPrompt(prompt)}
                    >
                      {prompt}
                      <CornerDownLeft
                        size={14}
                        className="shrink-0 text-[#5C626E]"
                        aria-hidden
                      />
                    </Button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
        {!kb && p.kbs.length > 0 && (
          <section className="px-6 max-[860px]:px-4">
            <h3 className="mb-2 text-[13.5px] font-semibold text-[#0F0F10]">
              限定到一个知识库
            </h3>
            <div className="divide-y divide-[#ECEEF2] border-y border-[#E4E6EB]">
              {p.kbs.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="h-auto w-full justify-start gap-3 rounded-none px-1 py-3.5 text-left text-[#0F0F10] hover:bg-[#FAFBFD]"
                  onClick={() => p.onFocusKb(item.id)}
                >
                  <KbModeIcon
                    mode={item.mode === "code" ? "code" : "docs"}
                    size={16}
                    className={
                      item.mode === "code" ? "text-[#1D63DF]" : "text-[#5C626E]"
                    }
                  />
                  <span className="min-w-0 flex-1 truncate text-[14px]">
                    {item.name}
                  </span>
                  <span className="text-xs font-normal tabular-nums text-[#5C626E]">
                    {item.pageCount ?? 0} 篇文档
                  </span>
                  <ArrowUpRight
                    size={14}
                    className="text-[#5C626E]"
                    aria-hidden
                  />
                </Button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
