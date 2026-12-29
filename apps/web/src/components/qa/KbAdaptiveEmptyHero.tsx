import { ArrowUpRight, FolderPlus } from "lucide-react";
import { ConversationEmptyState } from "@/components/ai-elements/conversation";
import { Suggestion } from "@/components/ai-elements/suggestion";
import { Button } from "@/components/ui/button";
import type * as T from "@/types";
import { dotSep, KbModeIcon } from "./OkfInlineCitationTag";

const DOC_SUB =
  "基于知识库文档解答业务规则、操作流程与常见问题，并附带原文依据。";
const COPY = {
  code: [
    "text-[#256FE8]",
    "源码与架构级深度问答",
    "围绕代码架构、调用链路与源码符号精确解答，支持路径定位与架构图。",
    "梳理调用链路、解析接口实现，并附带精确的源码位置与引用依据。",
    [
      "梳理核心代码架构与关键模块之间的调用链路",
      "画出主要业务请求从入口到持久化层的时序图 (Mermaid)",
      "定位鉴权、限流与错误处理的核心源码路径与关键符号",
      "总结当前仓库的关键目录职责与数据流边界",
    ],
  ],
  docs: [
    "text-[#1F2937]",
    "业务规则与流程问答",
    "基于已整理文档提供可溯源的业务规则与流程解答。",
    DOC_SUB,
    [
      "总结该知识库的核心业务流程与标准操作规范 (SOP)",
      "列出当前最新生效的规则条文、审批条件与例外说明",
      "排查常见业务异常的处理步骤与责任分工",
      "梳理关键角色权限与跨团队协作节点",
    ],
  ],
  "cross-kb": [
    "text-[#6B7280]",
    "有什么可以帮你？",
    "联合检索多个知识库，自动标注结论来源并识别跨库口径差异。",
    DOC_SUB,
    [
      "对比当前各知识库中的鉴权、权限与安全实现差异",
      "串联产品业务文档与核心代码实现，梳理主流程与关键边界",
      "汇总各知识库中的核心架构模块、接口约定与常见故障排查路径",
      "检查多个知识库之间是否存在版本或口径不一致的规则定义",
    ],
  ],
} as const;
const CHIP =
  "group/chip h-auto w-full items-start justify-between gap-2.5 rounded-xl border-[#EAECEF] bg-white px-3.5 py-2.5 text-left text-[13px] font-normal leading-snug whitespace-normal text-[#374151] shadow-none transition-[border-color,background-color,color] hover:border-[#C7DCFF] hover:bg-[#F8FBFF] hover:text-[#0F0F10]";
const ARR =
  "mt-0.5 shrink-0 text-[#9CA3AF] opacity-0 transition-[opacity,transform,color] group-hover/chip:translate-x-0.5 group-hover/chip:-translate-y-0.5 group-hover/chip:text-[#256FE8] group-hover/chip:opacity-100";

export function KbAdaptiveEmptyHero(p: {
  kbs: T.KnowledgeBase[];
  activeProfile: T.EffectiveQaProfile;
  singleKbProfile: T.KbQaProfileResponse | null;
  busy: boolean;
  canCreateKb: boolean;
  onSelectPrompt: (prompt: string) => void;
  onOpenCreateKb?: () => void;
  onOpenKbJobs?: (kbId: string) => void;
}) {
  if (!p.kbs.length) {
    return (
      <ConversationEmptyState className="mx-auto max-w-[640px] px-6 py-12">
        <div className="flex flex-col items-center gap-4">
          <div className="flex size-10 items-center justify-center rounded-xl bg-[#F5F7FA] text-[#256FE8]">
            <FolderPlus size={19} aria-hidden />
          </div>
          <div className="space-y-1.5 text-center">
            <h2 className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0F0F10]">
              当前项目尚未创建知识库
            </h2>
            <p className="m-0 max-w-[420px] text-[13.5px] leading-relaxed text-[#6B7280]">
              创建知识库并导入文档或代码仓库后，即可在此进行带原文溯源的智能问答。
            </p>
          </div>
          {p.canCreateKb && p.onOpenCreateKb && (
            <Button size="sm" onClick={p.onOpenCreateKb}>
              <FolderPlus size={14} aria-hidden />
              创建首个知识库
            </Button>
          )}
        </div>
      </ConversationEmptyState>
    );
  }
  const sp = p.singleKbProfile;
  const [tone, fbTitle, fbSub, singleSub, fbStarters] = COPY[p.activeProfile];
  const title =
    sp?.qaConfig?.welcomeTitle?.trim() ||
    (sp
      ? p.activeProfile === "code"
        ? `探索「${sp.kbName}」代码与架构`
        : `关于「${sp.kbName}」，想了解什么？`
      : fbTitle);
  const subtitle =
    sp?.qaConfig?.welcomeSubtitle?.trim() || (sp ? singleSub : fbSub);
  const starters = (
    sp?.starterQuestions.length ? sp.starterQuestions : fbStarters
  ).slice(0, 4);
  return (
    <ConversationEmptyState className="mx-auto max-w-[680px] px-6 py-10">
      <div className="flex w-full flex-col items-center gap-5">
        <div className="flex flex-col items-center gap-2.5">
          <div
            className={`flex size-10 items-center justify-center rounded-xl bg-[#F5F7FA] ${tone}`}
          >
            <KbModeIcon mode={p.activeProfile} size={19} />
          </div>
          {sp &&
            dotSep(
              [
                <span key="n" className="inline-flex items-center gap-1.5">
                  {sp.readiness.verifiedPageCount > 0 && (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-[#00C352]"
                      title={`已确认 ${sp.readiness.verifiedPageCount} 篇`}
                      aria-hidden
                    />
                  )}
                  <span className="font-medium text-[#374151]">
                    {sp.kbName}
                  </span>
                </span>,
                <span key="p" className="font-mono tabular-nums">
                  {sp.readiness.pageCount} 篇文档
                </span>,
                sp.readiness.driftIssueCount > 0 && (
                  <span key="d" className="text-[#9A4A00]">
                    {sp.readiness.driftIssueCount} 项待更新
                  </span>
                ),
                !sp.readiness.compiled && p.onOpenKbJobs && (
                  <button
                    key="c"
                    type="button"
                    onClick={() => p.onOpenKbJobs?.(sp.kbId)}
                    className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-[#9A4A00] hover:underline"
                  >
                    前往编译
                    <ArrowUpRight size={11} aria-hidden />
                  </button>
                ),
              ],
              "flex flex-wrap items-center justify-center gap-1.5 text-[12px] text-[#6B7280]",
            )}
        </div>
        <div className="space-y-1.5 text-center">
          <h2 className="m-0 text-[22px] font-semibold tracking-[-0.025em] text-[#0F0F10]">
            {title}
          </h2>
          <p className="m-0 max-w-[480px] text-[13.5px] leading-relaxed text-[#6B7280]">
            {subtitle}
          </p>
        </div>
        <div className="grid w-full max-w-[640px] grid-cols-1 gap-2.5 pt-2 sm:grid-cols-2">
          {starters.map((prompt) => (
            <Suggestion
              key={prompt}
              suggestion={prompt}
              disabled={p.busy}
              className={CHIP}
              onClick={p.onSelectPrompt}
            >
              <span className="line-clamp-2 flex-1">{prompt}</span>
              <ArrowUpRight size={14} className={ARR} aria-hidden />
            </Suggestion>
          ))}
        </div>
      </div>
    </ConversationEmptyState>
  );
}
