import { FileText } from "lucide-react";
import * as C from "@/components/ui/command";
import type * as T from "@/types";
import { KbModeIcon } from "./OkfInlineCitationTag";

const WRAP =
  "absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-[0_14px_36px_-6px_rgba(15,15,16,0.20)]";

export function KbMentionCommand(p: {
  open: boolean;
  kbs: T.KnowledgeBase[];
  pages: T.OkfPageSummary[];
  onSelectKb: (kb: T.KnowledgeBase) => void;
  onSelectPage?: (page: T.OkfPageSummary) => void;
  onClose: () => void;
}) {
  if (!p.open) return null;
  const pick =
    <V,>(fn: ((v: V) => void) | undefined, v: V) =>
    () => {
      fn?.(v);
      p.onClose();
    };
  return (
    <div className={WRAP}>
      <C.Command
        className="max-h-[280px] bg-white"
        onKeyDown={(e) =>
          e.key === "Escape" && (e.preventDefault(), p.onClose())
        }
      >
        <C.CommandInput
          autoFocus
          placeholder="检索知识库或文档页面进行 @ 提及..."
        />
        <C.CommandList>
          <C.CommandEmpty>未找到匹配的知识库或页面。</C.CommandEmpty>
          <C.CommandGroup heading="知识库（选择后定向范围并插入提及）">
            {p.kbs.map((kb) => (
              <C.CommandItem
                key={kb.id}
                value={`${kb.name} ${kb.slug} ${kb.mode}`}
                onSelect={pick(p.onSelectKb, kb)}
              >
                <KbModeIcon
                  mode={kb.mode}
                  size={14}
                  className="shrink-0 text-[#256FE8]"
                />
                <span className="min-w-0 flex-1 truncate font-medium text-[#0F0F10]">
                  {kb.name}
                </span>
                <span className="font-mono text-[11px] text-[#6B7280]">
                  {kb.mode}
                </span>
              </C.CommandItem>
            ))}
          </C.CommandGroup>
          {p.pages.length > 0 && p.onSelectPage && (
            <C.CommandGroup heading="当前知识库页面（插入路径线索）">
              {p.pages.slice(0, 20).map((pg) => (
                <C.CommandItem
                  key={pg.path}
                  value={`${pg.title} ${pg.path}`}
                  onSelect={pick(p.onSelectPage, pg)}
                >
                  <FileText
                    size={13}
                    className="shrink-0 text-[#6B7280]"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-[#0F0F10]">
                    {pg.title}
                  </span>
                  <span className="max-w-[160px] truncate font-mono text-[11px] text-[#9CA3AF]">
                    {pg.path}
                  </span>
                </C.CommandItem>
              ))}
            </C.CommandGroup>
          )}
        </C.CommandList>
      </C.Command>
    </div>
  );
}
