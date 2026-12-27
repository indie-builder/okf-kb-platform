import {
  Code2,
  FileText,
  FolderPlus,
  Layers,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  ConversationEmptyState,
  Suggestion,
  Suggestions,
} from "@/components/ai-elements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  EffectiveQaProfile,
  KbQaProfileResponse,
  KnowledgeBase,
} from "@/types";

interface KbAdaptiveEmptyHeroProps {
  kbs: KnowledgeBase[];
  activeProfile: EffectiveQaProfile;
  singleKbProfile: KbQaProfileResponse | null;
  busy: boolean;
  canCreateKb: boolean;
  onSelectPrompt: (prompt: string) => void;
  onOpenCreateKb?: () => void;
  onOpenKbJobs?: (kbId: string) => void;
}

const CROSS_KB_STARTERS = [
  "对比当前各知识库中的鉴权、权限与安全实现差异",
  "串联产品业务文档与核心代码实现，梳理主流程与关键边界",
  "汇总各知识库中的核心架构模块、接口约定与常见故障排查路径",
  "检查多个知识库之间是否存在版本或口径不一致的规则定义",
];

const CODE_FALLBACK_STARTERS = [
  "梳理核心代码架构与关键模块之间的调用链路",
  "画出主要业务请求从入口到持久化层的时序图 (Mermaid)",
  "定位鉴权、限流与错误处理的核心源码路径与关键符号",
];

const DOCS_FALLBACK_STARTERS = [
  "总结该知识库的核心业务流程与标准操作规范 (SOP)",
  "列出当前最新生效的规则条文、审批条件与例外说明",
  "排查常见业务异常的处理步骤与责任分工",
];

export function KbAdaptiveEmptyHero({
  kbs,
  activeProfile,
  singleKbProfile,
  busy,
  canCreateKb,
  onSelectPrompt,
  onOpenCreateKb,
  onOpenKbJobs,
}: KbAdaptiveEmptyHeroProps) {
  if (kbs.length === 0) {
    return (
      <ConversationEmptyState className="mx-auto max-w-[680px]">
        <div className="flex flex-col items-center gap-4">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-[#EAECEF] bg-[#FAFAFB] text-[#256FE8]">
            <FolderPlus size={22} aria-hidden="true" />
          </div>
          <div className="space-y-1.5 text-center">
            <h2 className="m-0 text-[18px] font-semibold tracking-tight text-[#0F0F10]">
              当前项目尚未创建知识库
            </h2>
            <p className="m-0 max-w-[440px] text-[13.5px] leading-relaxed text-[#6B7280]">
              先创建首个 OKF v0.3 知识库并导入文档或代码仓库，即可启用带
              Grounded Claims 溯源的智能问答工作台。
            </p>
          </div>
          {canCreateKb && onOpenCreateKb && (
            <Button size="sm" onClick={onOpenCreateKb}>
              <FolderPlus size={14} aria-hidden="true" />
              创建首个知识库
            </Button>
          )}
        </div>
      </ConversationEmptyState>
    );
  }

  const isCode = activeProfile === "code";
  const isDocs = activeProfile === "docs";

  const title =
    singleKbProfile?.welcomeTitle ||
    (isCode
      ? "源码与架构级深度问答"
      : isDocs
        ? "业务规则与 SOP 合规问答"
        : "跨知识库协同智能问答");

  const subtitle =
    singleKbProfile?.welcomeSubtitle ||
    (isCode
      ? "围绕代码架构、调用链、接口定义与源码符号精确作答，支持路径提权与 Mermaid 架构图输出。"
      : isDocs
        ? "基于已编译 OKF 文档与 Grounded Claims 提供可核验的流程与制度解答，自动标注人工校验与漂移状态。"
        : "跨越多个知识库联合检索与精读，自动标注每条结论归属的知识库并高亮口径差异。");

  const starters =
    singleKbProfile && singleKbProfile.starterQuestions.length > 0
      ? singleKbProfile.starterQuestions
      : isCode
        ? CODE_FALLBACK_STARTERS
        : isDocs
          ? DOCS_FALLBACK_STARTERS
          : CROSS_KB_STARTERS;

  const HeroIcon = isCode ? Code2 : isDocs ? FileText : Layers;

  return (
    <ConversationEmptyState className="mx-auto max-w-[780px] px-6 py-10">
      <div className="flex w-full flex-col items-center gap-5">
        <div className="flex size-12 items-center justify-center rounded-2xl border border-[#EAECEF] bg-[#FAFAFB] text-[#256FE8]">
          <HeroIcon size={22} aria-hidden="true" />
        </div>

        <div className="space-y-1.5 text-center">
          <h2 className="m-0 text-[20px] font-bold tracking-tight text-[#0F0F10]">
            {title}
          </h2>
          <p className="m-0 max-w-[560px] text-[13.5px] leading-relaxed text-[#6B7280]">
            {subtitle}
          </p>
        </div>

        {singleKbProfile && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Badge variant="secondary" className="font-mono tabular-nums">
              {singleKbProfile.readiness.pageCount} 篇 OKF 文档
            </Badge>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {singleKbProfile.sourceStats.totalSources} 份原始资料
            </Badge>
            {singleKbProfile.readiness.verifiedPageCount > 0 && (
              <Badge variant="success" className="gap-1 font-mono tabular-nums">
                <ShieldCheck size={12} aria-hidden="true" />
                {singleKbProfile.readiness.verifiedPageCount} 篇已校验
              </Badge>
            )}
            {!singleKbProfile.readiness.compiled && onOpenKbJobs && (
              <Button
                variant="outline"
                size="xs"
                className="border-[#FCD99B] bg-[#FFF7E6] text-[#9A4A00] hover:bg-[#FEF3C7]"
                onClick={() => onOpenKbJobs(singleKbProfile.kbId)}
              >
                <Wrench size={12} aria-hidden="true" />
                前往编译知识库
              </Button>
            )}
          </div>
        )}

        <div className="w-full max-w-[720px] space-y-2.5 pt-2">
          <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-[#6B7280]">
            <Sparkles size={12} className="text-[#3782FF]" aria-hidden="true" />
            <span>推荐提问（基于当前知识库内容自动生成）</span>
          </div>
          <Suggestions className="flex-wrap justify-center whitespace-normal">
            {starters.map((prompt) => (
              <Suggestion
                key={prompt}
                suggestion={prompt}
                disabled={busy}
                className="h-auto max-w-full rounded-xl border-[#E5E7EB] bg-white px-3.5 py-2 text-left text-[12.5px] font-normal whitespace-normal text-[#1F2937] hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/50 hover:text-[#1B5FD6]"
                onClick={onSelectPrompt}
              />
            ))}
          </Suggestions>
        </div>
      </div>
    </ConversationEmptyState>
  );
}
