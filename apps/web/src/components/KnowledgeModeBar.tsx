import { BookOpen, HelpCircle, Route, Search } from "lucide-react";
import type { KbSubView } from "@/lib/router";
import { useShell } from "@/lib/shell-context";
import { cn } from "@/lib/utils";

const MODES = [
  { key: "wiki" as const, label: "文档", icon: BookOpen },
  { key: "scenarios" as const, label: "场景", icon: Route },
  { key: "faq" as const, label: "问答", icon: HelpCircle },
];

export function KnowledgeModeBar({
  active,
  variant = "sidebar",
}: {
  active: "wiki" | "scenarios" | "faq" | "search";
  variant?: "sidebar" | "strip";
}) {
  const { navigateKbView } = useShell();
  const go = (v: KbSubView) => {
    if (v !== active) navigateKbView(v);
  };

  if (variant === "strip") {
    return (
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-4 min-[860px]:px-6">
        <nav
          aria-label="知识浏览视图"
          className="flex h-full items-stretch gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {[
            ...MODES,
            { key: "search" as const, label: "全文检索", icon: Search },
          ].map(({ key, label, icon: Icon }) => {
            const on = active === key;
            return (
              <button
                key={key}
                type="button"
                aria-current={on ? "page" : undefined}
                onClick={() => go(key)}
                className={cn(
                  "relative inline-flex h-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground",
                  on &&
                    "font-semibold text-foreground after:absolute after:right-2 after:bottom-0 after:left-2 after:h-[2px] after:rounded-t-full after:bg-primary",
                )}
              >
                <Icon size={14} aria-hidden />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  return (
    <div
      role="navigation"
      aria-label="知识浏览模式"
      className="flex items-center gap-1"
    >
      <div className="grid flex-1 grid-cols-3 gap-0.5 rounded-[7px] border border-border bg-surface-subtle p-0.5">
        {MODES.map(({ key, label, icon: Icon }) => {
          const on = active === key;
          return (
            <button
              key={key}
              type="button"
              aria-current={on ? "page" : undefined}
              onClick={() => go(key)}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground",
                on &&
                  "bg-surface font-semibold text-foreground shadow-[0_1px_2px_rgba(20,21,23,0.06)]",
              )}
            >
              <Icon size={12.5} aria-hidden />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        title="全文检索"
        aria-label="打开全文检索"
        onClick={() => go("search")}
        className={cn(
          "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border border-border bg-surface text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground",
          active === "search" &&
            "border-accent-border bg-accent text-accent-foreground",
        )}
      >
        <Search size={13.5} aria-hidden />
      </button>
    </div>
  );
}
