import { Code2, FileText, Layers } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import type { KnowledgeBase, OkfPageSummary } from "@/types";

interface KbMentionCommandProps {
  open: boolean;
  kbs: KnowledgeBase[];
  pages: OkfPageSummary[];
  onSelectKb: (kb: KnowledgeBase) => void;
  onSelectPage?: (page: OkfPageSummary) => void;
  onClose: () => void;
}

export function KbMentionCommand({
  open,
  kbs,
  pages,
  onSelectKb,
  onSelectPage,
  onClose,
}: KbMentionCommandProps) {
  if (!open) return null;

  return (
    <div className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-[0_14px_36px_-6px_rgba(15,15,16,0.20)]">
      <Command
        className="max-h-[280px] bg-white"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <CommandInput
          autoFocus
          placeholder="检索知识库或文档页面进行 @ 提及..."
        />
        <CommandList>
          <CommandEmpty>未找到匹配的知识库或页面。</CommandEmpty>
          <CommandGroup heading="知识库（选择后定向范围并插入提及）">
            {kbs.map((kb) => {
              const Icon =
                kb.mode === "code"
                  ? Code2
                  : kb.mode === "docs"
                    ? FileText
                    : Layers;
              return (
                <CommandItem
                  key={kb.id}
                  value={`${kb.name} ${kb.slug} ${kb.mode}`}
                  onSelect={() => {
                    onSelectKb(kb);
                    onClose();
                  }}
                >
                  <Icon
                    size={14}
                    className="shrink-0 text-[#256FE8]"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium text-[#0F0F10]">
                    {kb.name}
                  </span>
                  <span className="font-mono text-[11px] text-[#6B7280]">
                    {kb.mode}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
          {pages.length > 0 && onSelectPage && (
            <CommandGroup heading="当前知识库页面（插入路径线索）">
              {pages.slice(0, 20).map((page) => (
                <CommandItem
                  key={page.path}
                  value={`${page.title} ${page.path}`}
                  onSelect={() => {
                    onSelectPage(page);
                    onClose();
                  }}
                >
                  <FileText
                    size={13}
                    className="shrink-0 text-[#6B7280]"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate text-[#0F0F10]">
                    {page.title}
                  </span>
                  <span className="max-w-[160px] truncate font-mono text-[11px] text-[#9CA3AF]">
                    {page.path}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </div>
  );
}
