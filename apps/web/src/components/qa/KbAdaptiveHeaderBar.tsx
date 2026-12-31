import * as I from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type * as T from "@/types";
import {
  confirmDlg,
  iconBtn,
  inspToggle,
  menuBtn,
  modalDlg,
} from "./OkfInlineCitationTag";
import { copyText, type NotifyFn } from "./qa-helpers";

const CROSS =
  "h-7 gap-1 rounded-[7px] px-2 text-xs font-medium text-[#5C626E] hover:bg-[#ECEEF2] hover:text-[#0F0F10]";

export function KbAdaptiveHeaderBar(p: {
  workspaceId: string;
  lockedKbId?: string;
  activeSession: T.ChatSession | null;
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
  onRevokeShare: () => Promise<void> | void;
  onToggleSidebar: () => void;
  onOpenSessionsSheet: () => void;
  onToggleInspector: () => void;
  onExpandToCrossKb?: (kbId: string) => void;
  onNotify: NotifyFn;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const mkUrl = (tok: string) =>
    `${window.location.origin}/projects/${encodeURIComponent(p.workspaceId)}/chat/shared/${encodeURIComponent(tok)}`;
  const shareUrl = p.activeSession?.shareToken
    ? mkUrl(p.activeSession.shareToken)
    : null;
  const flash = () => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const genShare = async () => {
    setSharing(true);
    try {
      const tok = await p.onCreateShare();
      if (tok) {
        if (await copyText(mkUrl(tok))) flash();
        else p.onNotify("链接已生成，请手动复制。", "info");
      }
    } finally {
      setSharing(false);
    }
  };
  const copyShare = async () => {
    if (!shareUrl) return;
    if (await copyText(shareUrl)) {
      flash();
      p.onNotify("已复制只读分享链接", "success");
    } else p.onNotify("复制失败，请手动复制链接", "error");
  };

  const navLbl = p.isMobile
    ? "打开会话列表"
    : p.sidebarCollapsed
      ? "展开会话列表"
      : "收起会话列表";
  const title =
    p.activeSession?.title || (p.lockedKbId ? "库内问答" : "跨库问答");

  return (
    <>
      <header className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#E4E6EB] bg-white px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {iconBtn(
            I.PanelLeft,
            navLbl,
            p.isMobile ? p.onOpenSessionsSheet : p.onToggleSidebar,
            16,
          )}
          <h1
            title={title}
            className={`m-0 min-w-0 flex-1 truncate tracking-[-0.015em] text-[#0F0F10] ${p.activeSession ? "text-[14px] font-medium" : "text-[14.5px] font-semibold"}`}
          >
            {title}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {p.lockedKbId && p.onExpandToCrossKb && (
            <Button
              variant="ghost"
              size="xs"
              className={CROSS}
              onClick={() => p.onExpandToCrossKb?.(p.lockedKbId!)}
            >
              跨库问答
              <I.ArrowUpRight size={12.5} aria-hidden />
            </Button>
          )}
          {(p.sidebarCollapsed || p.isMobile) &&
            iconBtn(
              I.MessageSquarePlus,
              "新建会话",
              p.onNewSession,
              15,
              "size-7",
              p.isBusy,
            )}
          {p.hasMessages &&
            menuBtn(
              [
                p.canShare &&
                  p.activeSession && [
                    I.Link2,
                    shareUrl ? "管理只读分享链接" : "分享只读链接",
                    () => setShareOpen(true),
                  ],
                [I.Download, "导出 Markdown", p.onExportMarkdown],
              ],
              "end",
              <DropdownMenuTrigger
                aria-label="更多会话操作"
                className="size-7 rounded-[7px] text-[#5C626E] hover:bg-[#ECEEF2] hover:text-[#0F0F10]"
              >
                <I.MoreHorizontal size={15} aria-hidden />
              </DropdownMenuTrigger>,
            )}
          {(p.citationCount > 0 || p.inspectorOpen) &&
            inspToggle(
              p.inspectorOpen,
              p.citationCount,
              p.onToggleInspector,
              "切换右侧证据与溯源面板",
              "h-7 rounded-[7px] px-2.5 text-xs font-medium",
            )}
        </div>
      </header>

      {modalDlg(
        shareOpen,
        setShareOpen,
        "只读分享链接",
        "工作区成员可通过该链接只读查看完整问答与证据溯源，隐藏内部调用凭据。",
        "关闭分享弹窗",
        shareUrl ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-1.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-2.5 py-1.5">
              <code
                title={shareUrl}
                className="min-w-0 flex-1 truncate font-mono text-xs text-[#474B54]"
              >
                {shareUrl}
              </code>
              <Button
                variant="outline"
                size="xs"
                className="min-w-[76px] shrink-0 justify-center bg-white"
                onClick={() => void copyShare()}
              >
                {copied ? (
                  <I.Check size={12} className="text-[#007A33]" aria-hidden />
                ) : (
                  <I.Copy size={12} aria-hidden />
                )}
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
            <div className="flex justify-end">
              <Button
                variant="outline"
                size="xs"
                className="border-[#FECDCA] text-[#B42318] hover:bg-[#FEF3F2]"
                onClick={() => setConfirmRevoke(true)}
              >
                <I.Unlink2 size={12} aria-hidden />
                吊销分享链接
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={sharing}
              onClick={() => void genShare()}
            >
              <I.Link2 size={13} aria-hidden />
              {sharing ? "生成中..." : "生成并复制只读分享链接"}
            </Button>
          </div>
        ),
        "max-w-[420px]",
      )}

      {confirmDlg(
        confirmRevoke,
        setConfirmRevoke,
        "确认吊销当前分享链接？",
        "吊销后，先前生成的只读分享链接将立即失效，其他人将无法再通过旧链接访问该会话。",
        "确认吊销",
        `吊销会话 ${p.activeSession?.title ?? ""} 的只读分享链接`,
        () => {
          setConfirmRevoke(false);
          setShareOpen(false);
          void p.onRevokeShare();
        },
      )}
    </>
  );
}
