import { Menu } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type N = ReactNode;
type Box = { children: N; className?: string };
const NavCtx = createContext<(() => void) | null>(null);
const ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
};
const S = {
  shell: "flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white",
  hdr: "flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4",
  nav: "-ml-1 hidden shrink-0 text-[#4B5563] max-[860px]:inline-flex",
  h1: "m-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-[#0F0F10]",
  cnt: "shrink-0 rounded-md bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11.5px] font-medium tabular-nums text-[#6B7280]",
  meta: "flex min-w-0 items-center gap-2 text-[12px] text-[#6B7280] max-[640px]:hidden",
  bar: "flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 text-[13px] max-[860px]:h-auto max-[860px]:flex-wrap max-[860px]:px-4 max-[860px]:py-2",
  body: "mx-auto flex w-full max-w-[840px] flex-col gap-9 px-8 py-7 max-[860px]:px-4 max-[860px]:py-5",
  secH: "m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]",
  row: "grid grid-cols-[minmax(200px,280px)_1fr] gap-6 border-b border-[#F1F2F4] py-4 last:border-b-0 max-[720px]:grid-cols-1 max-[720px]:gap-2",
  desc: "m-0 mt-0.5 text-[12px] leading-relaxed text-[#6B7280]",
  act: "flex shrink-0 items-center gap-2",
};

export const MobileNavProvider = (p: {
  onOpen: (() => void) | null;
  children: N;
}) => <NavCtx.Provider value={p.onOpen}>{p.children}</NavCtx.Provider>;
export const PageShell = (p: Box) => (
  <div className={cn(S.shell, p.className)}>{p.children}</div>
);
export function PageHeader(p: {
  icon?: N;
  title: string;
  count?: number | string;
  meta?: N;
  actions?: N;
  className?: string;
}) {
  const nav = useContext(NavCtx);
  return (
    <header className={cn(S.hdr, p.className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        {nav && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={S.nav}
            onClick={nav}
            aria-label="打开项目导航栏"
          >
            <Menu size={18} aria-hidden />
          </Button>
        )}
        {p.icon && (
          <span
            className="flex shrink-0 items-center text-[#6B7280]"
            aria-hidden
          >
            {p.icon}
          </span>
        )}
        <h1 className={S.h1}>{p.title}</h1>
        {p.count !== undefined && <span className={S.cnt}>{p.count}</span>}
        {p.meta && <div className={S.meta}>{p.meta}</div>}
      </div>
      {p.actions && <div className={S.act}>{p.actions}</div>}
    </header>
  );
}
export const PageToolbar = (p: {
  left?: N;
  right?: N;
  children?: N;
  className?: string;
}) => (
  <div className={cn(S.bar, p.className)}>
    {p.children ?? (
      <>
        <div className="flex min-w-0 flex-1 items-center gap-2.5">{p.left}</div>
        {p.right && <div className={S.act}>{p.right}</div>}
      </>
    )}
  </div>
);
export const PageSettingBody = (p: Box) => (
  <div className="min-h-0 flex-1 overflow-y-auto bg-white">
    <div className={cn(S.body, p.className)}>{p.children}</div>
  </div>
);
export const PageSettingSection = (p: {
  title: string;
  description?: string;
  actions?: N;
  children: N;
  className?: string;
}) => (
  <section className={cn("flex flex-col", p.className)}>
    <div className="flex items-end justify-between gap-4 pb-3 max-[640px]:flex-wrap">
      <div className="min-w-0 flex-1">
        <h2 className={S.secH}>{p.title}</h2>
        {p.description && <p className={S.desc}>{p.description}</p>}
      </div>
      {p.actions && <div className={S.act}>{p.actions}</div>}
    </div>
    <div className="flex flex-col border-t border-[#EAECEF]">{p.children}</div>
  </section>
);
export const PageSettingRow = (p: {
  label: string;
  description?: string;
  children: N;
  align?: "start" | "center" | "end";
  className?: string;
}) => (
  <div className={cn(S.row, ALIGN[p.align ?? "center"], p.className)}>
    <div className="min-w-0">
      <div className="text-[13px] font-medium text-[#0F0F10]">{p.label}</div>
      {p.description && <p className={S.desc}>{p.description}</p>}
    </div>
    <div className="min-w-0">{p.children}</div>
  </div>
);
