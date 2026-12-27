import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Link2,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Unlink2,
  X,
} from "lucide-react";
import { useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { ChatSession, KbQaProfileResponse } from "@/types";

interface KbAdaptiveHeaderBarProps {
  workspaceId: string;
  lockedKbId?: string;
  allKbsSelected: boolean;
  selectedKbCount: number;
  singleKbProfile: KbQaProfileResponse | null;
  activeSession: ChatSession | null;
  hasMessages: boolean;
  isBusy: boolean;
  canShare: boolean;
  isMobile: boolean;
  sidebarCollapsed: boolean;
  inspectorOpen: boolean;
  citationCount: number;
  onNewSession: () => void;
  onExportMarkdown: () => void;
  onCreateShare: () => Promise<string | null>;
  onRevokeShare: () => Promise<void>;
  onToggleSidebar: () => void;
  onOpenSessionsSheet: () => void;
  onToggleInspector: () => void;
  onOpenKbJobs: (kbId: string) => void;
  onOpenKbSources?: (kbId: string) => void;
  onExpandToCrossKb?: (kbId: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbAdaptiveHeaderBar({
  workspaceId,
  lockedKbId,
  allKbsSelected,
  selectedKbCount,
  singleKbProfile,
  activeSession,
  hasMessages,
  isBusy,
  canShare,
  isMobile,
  sidebarCollapsed,
  inspectorOpen,
  citationCount,
  onNewSession,
  onExportMarkdown,
  onCreateShare,
  onRevokeShare,
  onToggleSidebar,
  onOpenSessionsSheet,
  onToggleInspector,
  onOpenKbJobs,
  onOpenKbSources,
  onExpandToCrossKb,
  onNotify,
}: KbAdaptiveHeaderBarProps) {
  const [shareOpen, setShareOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false);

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

  const singleKbUncompiled =
    !allKbsSelected &&
    selectedKbCount === 1 &&
    singleKbProfile &&
    !singleKbProfile.readiness.compiled;

  const singleKbNoSources = Boolean(
    singleKbUncompiled &&
    singleKbProfile &&
    singleKbProfile.sourceStats.totalSources === 0,
  );

  const showNewSessionBtn = sidebarCollapsed || isMobile;
  const showMoreMenu = hasMessages;
  const showInspectorBtn = citationCount > 0 || inspectorOpen;
  const headerTitle = activeSession?.title || "智能问答";

  return (
    <>
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 text-[#6B7280] hover:text-[#0F0F10]"
            aria-label={
              isMobile
                ? "打开会话列表"
                : sidebarCollapsed
                  ? "展开会话列表"
                  : "收起会话列表"
            }
            onClick={isMobile ? onOpenSessionsSheet : onToggleSidebar}
          >
            <PanelLeft size={16} aria-hidden="true" />
          </Button>

          <h1
            className={cn(
              "m-0 max-w-[360px] truncate tracking-[-0.015em] text-[#0F0F10]",
              activeSession
                ? "text-[14px] font-medium"
                : "text-[14.5px] font-semibold",
            )}
          >
            {headerTitle}
          </h1>

          {singleKbUncompiled && singleKbProfile && (
            <button
              type="button"
              onClick={() => {
                if (singleKbNoSources && onOpenKbSources) {
                  onOpenKbSources(singleKbProfile.kbId);
                  return;
                }
                onOpenKbJobs(singleKbProfile.kbId);
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[#FCD99B] bg-[#FFF7E6] px-2.5 py-0.5 text-[11.5px] font-medium text-[#9A4A00] transition-colors duration-150 hover:bg-[#FEF3C7]"
            >
              <AlertTriangle size={11} aria-hidden="true" />
              <span>
                {singleKbNoSources
                  ? "暂无资料 · 前往接入"
                  : "未编译 · 前往编译"}
              </span>
              <ArrowUpRight size={11} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {lockedKbId && onExpandToCrossKb && (
            <Button
              variant="ghost"
              size="xs"
              className="h-7 gap-1 rounded-[8px] px-2 text-xs font-medium text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
              onClick={() => onExpandToCrossKb(lockedKbId)}
            >
              <span>跨库问答</span>
              <ArrowUpRight size={12.5} aria-hidden="true" />
            </Button>
          )}
          {showNewSessionBtn && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-7 text-[#6B7280] hover:text-[#0F0F10]"
              disabled={isBusy}
              aria-label="新建会话"
              onClick={onNewSession}
            >
              <MessageSquarePlus size={15} aria-hidden="true" />
            </Button>
          )}

          {showMoreMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="更多会话操作"
                className="size-7 rounded-[7px] text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
              >
                <MoreHorizontal size={15} aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canShare && activeSession && (
                  <DropdownMenuItem onSelect={() => setShareOpen(true)}>
                    <Link2 size={13} aria-hidden="true" />
                    {shareUrl ? "管理只读分享链接" : "分享只读链接"}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={onExportMarkdown}>
                  <Download size={13} aria-hidden="true" />
                  导出 Markdown
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {showInspectorBtn && (
            <Button
              variant={inspectorOpen ? "secondary" : "outline"}
              size="xs"
              aria-label="切换右侧证据与溯源面板"
              className={cn(
                "h-7 gap-1.5 rounded-[8px] px-2.5 text-xs font-medium",
                inspectorOpen
                  ? "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#D6E7FF]"
                  : "border-[#EAECEF] bg-white text-[#374151] hover:border-[#D8DCE3] hover:bg-[#F5F7FA] hover:text-[#0F0F10]",
              )}
              onClick={onToggleInspector}
            >
              <PanelRight size={13} aria-hidden="true" />
              <span>来源</span>
              {citationCount > 0 && (
                <>
                  <span
                    className={
                      inspectorOpen ? "text-[#7AAEFF]" : "text-[#D1D5DB]"
                    }
                  >
                    ·
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {citationCount}
                  </span>
                </>
              )}
            </Button>
          )}
        </div>
      </header>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogBackdrop />
        <DialogContent className="max-w-[420px]">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>只读分享链接</DialogTitle>
              <DialogDescription>
                项目成员可通过该链接只读查看完整问答与证据溯源，隐藏内部调用凭据。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭分享弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          {shareUrl ? (
            <div className="flex flex-col gap-3">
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
            </div>
          ) : (
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={sharing}
                onClick={() => void handleGenerateShare()}
              >
                <Link2 size={13} aria-hidden="true" />
                {sharing ? "生成中..." : "生成并复制只读分享链接"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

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
