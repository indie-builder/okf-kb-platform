import { FileText } from "lucide-react";
import { useMemo } from "react";
import * as C from "@/components/ui/command";
import type * as T from "@/types";
import { KbModeIcon } from "./OkfInlineCitationTag";

const WRAP =
  "absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-[10px] border border-border bg-surface shadow-[0_0_0_1px_rgba(15,15,16,0.04),0_12px_32px_-8px_rgba(15,15,16,0.14)]";
const KB_HEADING = "知识库（选择后定向范围并插入提及）";
const PAGE_HEADING = "当前知识库页面（插入路径线索）";

export function KbMentionCommand(p: {
  open: boolean;
  kbs: T.KnowledgeBase[];
  pages: T.OkfPageSummary[];
  onSelectKb: (kb: T.KnowledgeBase) => void;
  onSelectPage?: (page: T.OkfPageSummary) => void;
  onClose: () => void;
}) {
  const pages = useMemo(
    () => (p.onSelectPage ? p.pages.slice(0, 20) : []),
    [p.pages, p.onSelectPage],
  );
  const commandData = useMemo<C.CommandData>(() => {
    const groups: C.CommandData = [];
    if (p.kbs.length > 0) {
      groups.push({
        type: "group",
        label: KB_HEADING,
        items: p.kbs.map((kb) => ({
          value: `kb:${kb.id}`,
          label: kb.name,
          keywords: [kb.slug, kb.mode].filter(Boolean),
        })),
      });
    }
    if (pages.length > 0) {
      groups.push({
        type: "group",
        label: PAGE_HEADING,
        items: pages.map((pg) => ({
          value: `page:${pg.path}`,
          label: pg.title,
          keywords: [pg.path],
        })),
      });
    }
    return groups;
  }, [p.kbs, pages]);
  const kbByValue = useMemo(
    () => new Map(p.kbs.map((kb) => [`kb:${kb.id}`, kb])),
    [p.kbs],
  );
  const pageByValue = useMemo(
    () => new Map(pages.map((pg) => [`page:${pg.path}`, pg])),
    [pages],
  );
  if (!p.open) return null;
  return (
    <div
      className={WRAP}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          p.onClose();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
    >
      <C.Command
        className="max-h-[280px] bg-surface"
        items={commandData}
        onAction={(value) => {
          const kb = kbByValue.get(value);
          if (kb) {
            p.onSelectKb(kb);
            p.onClose();
            return;
          }
          const pg = pageByValue.get(value);
          if (pg && p.onSelectPage) {
            p.onSelectPage(pg);
            p.onClose();
          }
        }}
      >
        <C.CommandInput
          autoFocus
          aria-label="检索知识库或文档页面进行 @ 提及"
          placeholder="检索知识库或文档页面进行 @ 提及..."
        />
        <C.CommandEmpty>未找到匹配的知识库或页面。</C.CommandEmpty>
        <C.CommandList>
          {(state) =>
            state.items.map((entry) => {
              if (
                typeof entry === "string" ||
                !("type" in entry) ||
                entry.type !== "group"
              )
                return null;
              return (
                <C.CommandGroup key={entry.label} heading={entry.label}>
                  {entry.items.map((raw) => {
                    const cmd =
                      typeof raw === "string"
                        ? { value: raw, label: raw }
                        : raw;
                    const kb = kbByValue.get(cmd.value);
                    if (kb) {
                      return (
                        <C.CommandItem
                          key={cmd.value}
                          value={cmd.value}
                          label={cmd.label}
                          keywords={cmd.keywords}
                        >
                          <KbModeIcon
                            mode={kb.mode}
                            size={14}
                            className="shrink-0 text-accent-foreground"
                          />
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                            {kb.name}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {kb.mode}
                          </span>
                        </C.CommandItem>
                      );
                    }
                    const pg = pageByValue.get(cmd.value);
                    if (!pg) return null;
                    return (
                      <C.CommandItem
                        key={cmd.value}
                        value={cmd.value}
                        label={cmd.label}
                        keywords={cmd.keywords}
                      >
                        <FileText
                          size={13}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {pg.title}
                        </span>
                        <span className="max-w-[160px] truncate font-mono text-[11px] text-muted-foreground">
                          {pg.path}
                        </span>
                      </C.CommandItem>
                    );
                  })}
                </C.CommandGroup>
              );
            })
          }
        </C.CommandList>
      </C.Command>
    </div>
  );
}
