import {
  AlertTriangle,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  FileText,
  Layers,
  Link2,
  MessageSquarePlus,
  MessageSquareText,
  PanelLeft,
  PanelRight,
  ShieldCheck,
  Unlink2,
  Wrench,
  X,
} from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageShell";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type {
  ChatSession,
  EffectiveQaProfile,
  KbQaProfileResponse,
  KnowledgeBase,
} from "@/types";
import { formatRelativeTime } from "./qa-helpers";

interface KbAdaptiveHeaderBarProps {
  workspaceId: string;
  kbs: KnowledgeBase[];
  allKbsSelected: boolean;
  selectedKbIds: string[];
  activeProfile: EffectiveQaProfile;
  singleKbProfile: KbQaProfileResponse | null;
  activeSession: ChatSession | null;
  hasMessages: boolean;
  isBusy: boolean;
  canShare: boolean;
  isMobile: boolean;
  inspectorOpen: boolean;
  citationCount: number;
  onSelectAllKbs: () => void;
  onToggleKb: (kbId: string, checked: boolean) => void;
  onRemoveKb: (kbId: string) => void;
  onNewSession: () => void;
  onExportMarkdown: () => void;
  onCreateShare: () => Promise<string | null>;
  onRevokeShare: () => Promise<void>;
  onOpenSessionsSheet: () => void;
  onToggleInspector: () => void;
  onOpenKbJobs: (kbId: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbAdaptiveHeaderBar({
  workspaceId,
  kbs,
  allKbsSelected,
  selectedKbIds,
  activeProfile,
  singleKbProfile,
  activeSession,
  hasMessages,
  isBusy,
  canShare,
  isMobile,
  inspectorOpen,
  citationCount,
  onSelectAllKbs,
  onToggleKb,
  onRemoveKb,
  onNewSession,
  onExportMarkdown,
  onCreateShare,
  onRevokeShare,
  onOpenSessionsSheet,
  onToggleInspector,
  onOpenKbJobs,
  onNotify,
}: KbAdaptiveHeaderBarProps) {
  const [shareOpen, setShareOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false);

  const selectedKbs = allKbsSelected
    ? kbs
    : kbs.filter((kb) => selectedKbIds.includes(kb.id));

  const scopeLabel =
    allKbsSelected || selectedKbIds.length === 0
      ? `全部知识库 (${kbs.length})`
      : selectedKbs.length === 1
        ? (selectedKbs[0]?.name ?? "单库")
        : `已选 ${selectedKbs.length} 个知识库`;

  const shareUrl = activeSession?.shareToken
    ? `${window.location.origin}/projects/${encodeURIComponent(workspaceId)}/chat/shared/${encodeURIComponent(activeSession.shareToken)}`
    : null;

  const handleGenerateShare = async () => {
    setSharing(true);
    try {
      const token = await onCreateShare();
      if (token) {
        const url = `${window.location.origin}/projects/${encodeURIComponent(workspaceId)}/chat/shared/${encodeURIComponent(token)}`;
        await navigator.clipboard.writeText(url).catch(() => undefined);
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 1800);
      }
    } finally {
      setSharing(false);
    }
  };

  const handleCopyShareUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      onNotify("已复制只读分享链接", "success");
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onNotify("复制失败，请手动复制链接", "error");
    }
  };

  const profileBadge =
    activeProfile === "code" ? (
      <Badge variant="accent" className="gap-1">
        <Code2 size={12} aria-hidden="true" />
        代码库模式
      </Badge>
    ) : activeProfile === "docs" ? (
      <Badge variant="secondary" className="gap-1">
        <FileText size={12} aria-hidden="true" />
        业务文档模式
      </Badge>
    ) : (
      <Badge variant="secondary" className="gap-1">
        <Layers size={12} aria-hidden="true" />
        跨库协同
      </Badge>
    );

  const singleKbUncompiled =
    !allKbsSelected &&
    selectedKbs.length === 1 &&
    singleKbProfile &&
    !singleKbProfile.readiness.compiled;

  return (
    <>
      <PageHeader
        icon={
          isMobile ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="-ml-1 size-7"
              aria-label="打开会话列表"
              onClick={onOpenSessionsSheet}
            >
              <PanelLeft size={16} aria-hidden="true" />
            </Button>
          ) : (
            <MessageSquareText size={16} />
          )
        }
        title="智能问答"
        meta={
          <div className="flex items-center gap-2">
            {profileBadge}
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-7 gap-1.5 rounded-lg bg-white text-xs font-medium text-[#0F0F10]"
                    aria-label="选择检索知识库范围"
                  >
                    <span className="max-w-[160px] truncate">{scopeLabel}</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </Button>
                }
              />
              <PopoverContent align="start" className="w-[300px] p-3">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <PopoverTitle>检索知识库范围</PopoverTitle>
                    <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                      {selectedKbs.length}/{kbs.length}
                    </span>
                  </div>
                  <PopoverDescription>
                    勾选单个知识库自动激活专属 Profile，多选或全选进入跨库协同。
                  </PopoverDescription>

                  {kbs.length === 0 ? (
                    <p className="m-0 py-2 text-xs text-[#6B7280]">
                      当前项目暂无知识库。
                    </p>
                  ) : (
                    <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto pt-1">
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-[#0F0F10] hover:bg-[#F5F7FA]">
                        <Checkbox
                          checked={allKbsSelected || selectedKbIds.length === 0}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              onSelectAllKbs();
                            } else if (kbs[0]) {
                              onToggleKb(kbs[0].id, true);
                            }
                          }}
                        />
                        <span>全部知识库 ({kbs.length})</span>
                      </label>
                      {kbs.map((kb) => {
                        const checked =
                          !allKbsSelected && selectedKbIds.includes(kb.id);
                        return (
                          <label
                            key={kb.id}
                            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-[#374151] hover:bg-[#F5F7FA]"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(next) =>
                                onToggleKb(kb.id, Boolean(next))
                              }
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {kb.name}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-[#9CA3AF]">
                              {kb.mode}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        }
        actions={
          <div className="flex items-center gap-1.5">
            {canShare && activeSession && hasMessages && (
              <Popover open={shareOpen} onOpenChange={setShareOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="分享只读会话链接"
                    >
                      <Link2 size={13} aria-hidden="true" />
                      <span className="max-[1024px]:hidden">分享</span>
                    </Button>
                  }
                />
                <PopoverContent align="end" className="w-[340px] p-4">
                  <div className="flex flex-col gap-3">
                    <div>
                      <PopoverTitle>只读分享链接</PopoverTitle>
                      <PopoverDescription>
                        项目成员可通过该链接只读查看完整问答与证据溯源，隐藏内部调用凭据。
                      </PopoverDescription>
                    </div>
                    {shareUrl ? (
                      <>
                        <div className="flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1.5">
                          <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#374151]">
                            {shareUrl}
                          </code>
                          <Button
                            variant="outline"
                            size="xs"
                            className="shrink-0 bg-white"
                            onClick={() => void handleCopyShareUrl()}
                          >
                            {copiedLink ? (
                              <>
                                <Check
                                  size={12}
                                  className="text-[#00C352]"
                                  aria-hidden="true"
                                />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy size={12} aria-hidden="true" />
                                复制
                              </>
                            )}
                          </Button>
                        </div>
                        <div className="flex justify-end">
                          <Button
                            variant="outline"
                            size="xs"
                            className="border-[#FECDCA] text-[#B42318] hover:bg-[#FEF3F2]"
                            onClick={() => setConfirmRevokeOpen(true)}
                          >
                            <Unlink2 size={12} aria-hidden="true" />
                            吊销分享链接
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        disabled={sharing}
                        onClick={() => void handleGenerateShare()}
                      >
                        <Link2 size={13} aria-hidden="true" />
                        {sharing ? "生成中..." : "生成并复制只读分享链接"}
                      </Button>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
            )}

            {hasMessages && (
              <Button
                variant="outline"
                size="sm"
                aria-label="导出对话为 Markdown"
                onClick={onExportMarkdown}
              >
                <Download size={13} aria-hidden="true" />
                <span className="max-[1024px]:hidden">导出</span>
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              disabled={isBusy}
              onClick={onNewSession}
            >
              <MessageSquarePlus size={13} aria-hidden="true" />
              <span className="max-[960px]:hidden">新建会话</span>
            </Button>

            <Button
              variant={inspectorOpen ? "secondary" : "outline"}
              size="sm"
              aria-label="切换右侧证据与溯源面板"
              className={cn(
                inspectorOpen &&
                  "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#D6E7FF]",
              )}
              onClick={onToggleInspector}
            >
              <PanelRight size={14} aria-hidden="true" />
              <span className="max-[1100px]:hidden">证据</span>
              {citationCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums">
                  {citationCount}
                </span>
              )}
            </Button>
          </div>
        }
      />

      <div className="flex min-h-[40px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-1.5 text-xs max-[860px]:px-4">
        {activeProfile === "code" && singleKbProfile ? (
          <div className="flex flex-wrap items-center gap-3 text-[#4B5563]">
            <span className="font-medium text-[#0F0F10]">
              {singleKbProfile.kbName}
            </span>
            <span className="font-mono tabular-nums">
              代码源 {singleKbProfile.sourceStats.codeSources} /{" "}
              {singleKbProfile.sourceStats.totalSources}
            </span>
            <span className="font-mono tabular-nums">
              {singleKbProfile.readiness.pageCount} 篇 OKF 文档
            </span>
            {singleKbProfile.readiness.lastCompiledAt && (
              <span className="font-mono tabular-nums text-[#6B7280]">
                最近编译{" "}
                {formatRelativeTime(singleKbProfile.readiness.lastCompiledAt)}
              </span>
            )}
          </div>
        ) : activeProfile === "docs" && singleKbProfile ? (
          <div className="flex flex-wrap items-center gap-3 text-[#4B5563]">
            <span className="font-medium text-[#0F0F10]">
              {singleKbProfile.kbName}
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <ShieldCheck
                size={13}
                className={
                  singleKbProfile.readiness.verifiedPageCount > 0
                    ? "text-[#00C352]"
                    : "text-[#9CA3AF]"
                }
                aria-hidden="true"
              />
              已校验 {singleKbProfile.readiness.verifiedPageCount}/
              {singleKbProfile.readiness.pageCount} 篇
            </span>
            {singleKbProfile.readiness.driftIssueCount > 0 && (
              <Badge variant="warning" className="gap-1 font-mono tabular-nums">
                <AlertTriangle size={11} aria-hidden="true" />
                {singleKbProfile.readiness.driftIssueCount} 处漂移待核验
              </Badge>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {allKbsSelected || selectedKbIds.length === 0 ? (
              <span className="text-[#4B5563]">
                当前检索全部{" "}
                <strong className="font-mono tabular-nums text-[#0F0F10]">
                  {kbs.length}
                </strong>{" "}
                个知识库，自动识别跨库口径差异
              </span>
            ) : (
              <>
                {selectedKbs.slice(0, 5).map((kb) => (
                  <span
                    key={kb.id}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-2 py-0.5 text-[11.5px] font-medium text-[#374151]"
                  >
                    <span className="max-w-[120px] truncate">{kb.name}</span>
                    <button
                      type="button"
                      aria-label={`移除知识库 ${kb.name}`}
                      className="cursor-pointer text-[#9CA3AF] hover:text-[#0F0F10]"
                      onClick={() => onRemoveKb(kb.id)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                {selectedKbs.length > 5 && (
                  <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                    +{selectedKbs.length - 5}
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-2 text-[11.5px] text-[#1B5FD6]"
                  onClick={onSelectAllKbs}
                >
                  切回全部知识库
                </Button>
              </>
            )}
          </div>
        )}

        {singleKbUncompiled && singleKbProfile && (
          <div className="flex items-center gap-2 rounded-lg border border-[#FCD99B] bg-[#FFF7E6] px-2.5 py-1 text-[#9A4A00]">
            <AlertTriangle size={12} aria-hidden="true" />
            <span>该知识库尚未完成 OKF 编译（0 篇文档）</span>
            <Button
              variant="outline"
              size="xs"
              className="h-6 border-[#FCD99B] bg-white px-2 text-[11px] text-[#9A4A00] hover:bg-[#FFFBEB]"
              onClick={() => onOpenKbJobs(singleKbProfile.kbId)}
            >
              <Wrench size={11} aria-hidden="true" />
              前往编译
            </Button>
          </div>
        )}
      </div>

      <AlertDialog open={confirmRevokeOpen} onOpenChange={setConfirmRevokeOpen}>
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>确认吊销当前分享链接？</AlertDialogTitle>
          <AlertDialogDescription>
            吊销后，先前生成的只读分享链接将立即失效，其他人将无法再通过旧链接访问该会话。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`吊销会话 ${activeSession?.title ?? ""} 的只读分享链接`}
              onClick={() => {
                setConfirmRevokeOpen(false);
                setShareOpen(false);
                void onRevokeShare();
              }}
            >
              确认吊销
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
