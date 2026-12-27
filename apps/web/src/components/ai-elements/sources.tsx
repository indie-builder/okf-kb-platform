import { BookOpen, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

interface SourcesProps {
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

export function Sources({
  defaultOpen = true,
  className,
  children,
}: SourcesProps) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className={cn(
        "overflow-hidden rounded-[10px] border border-[#EAECEF] bg-[#FAFAFB]",
        className,
      )}
    >
      {children}
    </Collapsible>
  );
}

interface SourcesTriggerProps {
  count: number;
  label?: string;
  className?: string;
}

export function SourcesTrigger({
  count,
  label,
  className,
}: SourcesTriggerProps) {
  return (
    <CollapsibleTrigger
      className={cn(
        "group flex w-full items-center gap-2 px-3 py-2 text-xs font-medium text-[#374151] hover:bg-[#F3F4F6]",
        className,
      )}
    >
      <BookOpen
        size={13}
        className="shrink-0 text-[#3782FF]"
        aria-hidden="true"
      />
      <span>{label ?? `引用了 ${count} 处 OKF 知识章节`}</span>
      <ChevronDown
        size={13}
        className="ml-auto shrink-0 text-[#6B7280] transition-transform duration-150 group-data-open:rotate-180"
        aria-hidden="true"
      />
    </CollapsibleTrigger>
  );
}

interface SourcesContentProps {
  className?: string;
  children: ReactNode;
}

export function SourcesContent({ className, children }: SourcesContentProps) {
  return (
    <CollapsiblePanel
      className={cn(
        "flex flex-wrap gap-1.5 border-t border-[#EAECEF] bg-white px-3 py-2.5",
        className,
      )}
    >
      {children}
    </CollapsiblePanel>
  );
}

interface SourceProps {
  title: string;
  section?: string;
  excerpt?: string;
  onClick?: () => void;
  className?: string;
}

export function Source({
  title,
  section,
  excerpt,
  onClick,
  className,
}: SourceProps) {
  return (
    <Button
      variant="outline"
      size="xs"
      className={cn(
        "h-7 border-[#C7DCFF] bg-[#E6F0FF]/70 text-[#1B5FD6] hover:border-[#3782FF] hover:bg-[#E6F0FF]",
        className,
      )}
      title={excerpt ?? title}
      onClick={onClick}
    >
      <BookOpen size={12} aria-hidden="true" />
      <span className="max-w-[200px] truncate">{title}</span>
      {section && (
        <code className="font-mono text-[11px] opacity-85">#{section}</code>
      )}
    </Button>
  );
}
