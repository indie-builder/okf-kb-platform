import { Menu, RefreshCw, Unplug } from "lucide-react";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
} from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type N = ReactNode;
type Box = { children: N; className?: string };
export type PageLoadingVariant = "list" | "cards" | "split" | "wiki" | "table";
type Navigation = {
  onOpen: (() => void) | null;
  group?: {
    label: string;
    items: Array<{
      key: string;
      label: string;
      active: boolean;
      href?: string;
      onClick: () => void;
      pending?: number;
    }>;
  };
};
const NavCtx = createContext<Navigation>({ onOpen: null });
const ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
};
const S = {
  shell: "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white",
  hdr: "flex min-h-[56px] max-[860px]:min-h-[48px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 bg-white px-7 py-2 max-[860px]:pl-[max(1rem,env(safe-area-inset-left))] max-[860px]:pr-4",
  nav: "-ml-1 hidden shrink-0 text-[#4B5563] max-[860px]:inline-flex",
  h1: "m-0 min-w-0 text-[16px] font-semibold leading-snug tracking-[-0.015em] text-[#17212F] break-words min-[861px]:truncate",
  cnt: "shrink-0 rounded-md bg-[#F0F3F7] px-2 py-0.5 text-xs font-medium tabular-nums text-[#566579]",
  meta: "flex min-w-0 items-center gap-2 text-[13px] text-[#657285] max-[640px]:hidden",
  bar: "flex min-h-[54px] shrink-0 flex-wrap items-center justify-between gap-2 py-2 border-b border-[#EAECEF] bg-[#F8FAFC] px-7 text-[13px] max-[860px]:px-4",
  body: "mx-auto flex w-full max-w-[898px] flex-col gap-10 px-8 py-8 max-[860px]:px-4 max-[860px]:py-5",
  secH: "m-0 text-base font-semibold tracking-[-0.01em] text-[#0F0F10]",
  row: "grid grid-cols-[minmax(200px,280px)_1fr] gap-6 border-b border-[#F1F2F4] py-4 last:border-b-0 max-[720px]:grid-cols-1 max-[720px]:gap-2",
  desc: "m-0 mt-0.5 text-[13px] leading-relaxed text-[#637083]",
  act: "ml-auto flex max-w-full flex-wrap items-center justify-end gap-2",
};

const isPlainLeftClick = (event: MouseEvent<HTMLElement>) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

export const PageNavProvider = NavCtx.Provider;
export const PageShell = (p: Box) => (
  <div className={cn(S.shell, p.className)}>{p.children}</div>
);
export const PageLoading = ({
  label = "正在加载",
  variant = "list",
}: {
  label?: string;
  variant?: PageLoadingVariant;
}) => {
  if (variant === "cards")
    return (
      <div
        role="status"
        className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col gap-5 p-6 max-[640px]:p-4"
      >
        <span className="sr-only">{label}</span>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Skeleton className="h-10 w-full max-w-md" />
          <Skeleton className="h-9 w-28" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <div
              key={key}
              className="flex flex-col gap-3 rounded-xl border border-border p-5"
            >
              <div className="flex items-center gap-3">
                <Skeleton className="size-9 shrink-0 rounded-lg" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
              <div className="mt-1 flex items-center justify-between border-t border-border pt-3">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-3 w-16" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );

  if (variant === "split")
    return (
      <div role="status" className="flex min-h-0 flex-1 overflow-hidden">
        <span className="sr-only">{label}</span>
        <div className="hidden w-[280px] shrink-0 flex-col gap-3 border-r border-border p-4 md:flex">
          <Skeleton className="h-9 w-full" />
          {[0, 1, 2, 3, 4].map((key) => (
            <div key={key} className="flex flex-col gap-1.5 py-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-5 p-6 max-[640px]:p-4">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-7 w-1/3 max-w-64" />
            <Skeleton className="h-8 w-24" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-24 rounded-full" />
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </div>
    );

  if (variant === "wiki")
    return (
      <div role="status" className="flex min-h-0 flex-1 overflow-hidden">
        <span className="sr-only">{label}</span>
        <div className="hidden w-[248px] shrink-0 flex-col gap-2.5 border-r border-border p-4 md:flex">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="mt-2 h-4 w-4/5" />
          <Skeleton className="ml-3 h-3.5 w-3/4" />
          <Skeleton className="ml-3 h-3.5 w-2/3" />
          <Skeleton className="mt-1 h-4 w-3/5" />
          <Skeleton className="ml-3 h-3.5 w-4/5" />
          <Skeleton className="ml-3 h-3.5 w-1/2" />
        </div>
        <div className="mx-auto flex w-full max-w-[780px] flex-1 flex-col gap-4 px-8 py-7 max-[640px]:px-4">
          <Skeleton className="h-8 w-1/2" />
          <div className="flex gap-2">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-24 rounded-full" />
          </div>
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="mt-3 h-32 w-full rounded-xl" />
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
    );

  if (variant === "table")
    return (
      <div
        role="status"
        className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col gap-4 p-6 max-[640px]:p-4"
      >
        <span className="sr-only">{label}</span>
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-9 w-64 max-w-full" />
          <Skeleton className="h-9 w-24" />
        </div>
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="grid grid-cols-[2fr_1fr_1fr_100px] gap-4 border-b border-border bg-[#F8FAFC] px-4 py-3">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="ml-auto h-3.5 w-12" />
          </div>
          {[0, 1, 2, 3, 4].map((key) => (
            <div
              key={key}
              className="grid grid-cols-[2fr_1fr_1fr_100px] items-center gap-4 border-b border-border px-4 py-3.5 last:border-b-0"
            >
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="ml-auto h-6 w-14 rounded-md" />
            </div>
          ))}
        </div>
      </div>
    );

  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col gap-5 p-6 max-[640px]:p-4"
    >
      <span className="sr-only">{label}</span>
      <Skeleton className="h-8 w-2/5 max-w-60" />
      <Skeleton className="h-10 w-full" />
      {[0, 1, 2].map((key) => (
        <div
          key={key}
          className="flex items-center gap-3 border-b border-border pb-5"
        >
          <Skeleton className="size-9 shrink-0" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
};

export const PageState = (p: {
  icon?: N;
  title: string;
  description?: N;
  children?: N;
  retry?: () => void;
  className?: string;
}) => (
  <div
    role={p.retry ? "alert" : "status"}
    className={cn(
      "flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-2 overflow-y-auto px-5 py-10 text-center",
      p.className,
    )}
  >
    {(p.icon || p.retry) && (
      <div
        className="mb-2 flex size-11 shrink-0 items-center justify-center rounded-xl bg-[#F1F4F8] text-[#54647B]"
        aria-hidden
      >
        {p.icon ?? <Unplug size={20} />}
      </div>
    )}
    <h2 className="text-base font-semibold text-[#17202F]">{p.title}</h2>
    {p.description && (
      <p className="m-0 max-w-sm text-[13px] leading-relaxed text-[#59667A]">
        {p.description}
      </p>
    )}
    {(p.retry || p.children) && (
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
        {p.retry && (
          <Button size="sm" variant="outline" onClick={p.retry}>
            <RefreshCw size={14} aria-hidden />
            重试
          </Button>
        )}
        {p.children}
      </div>
    )}
  </div>
);

export function PageHeader(p: {
  icon?: N;
  title: string;
  count?: number | string;
  meta?: N;
  actions?: N;
  className?: string;
}) {
  const { onOpen: nav, group } = useContext(NavCtx);
  const hasSubNav = Boolean(group && group.items.length > 1);
  return (
    <header
      className={cn(
        "@container/navigation shrink-0 bg-white",
        !hasSubNav && "border-b border-[#E5EAF0]",
      )}
    >
      <div
        className={cn(
          S.hdr,
          nav && "max-[860px]:pt-[max(0.5rem,env(safe-area-inset-top))]",
          hasSubNav && "border-b border-[#EEF1F5]",
          p.className,
        )}
      >
        <div className="flex min-w-0 max-w-full items-center gap-2.5">
          {nav && (
            <Button
              variant="ghost"
              size="icon-sm"
              className={S.nav}
              onClick={nav}
              aria-label="打开工作区导航栏"
            >
              <Menu size={18} aria-hidden />
            </Button>
          )}
          {p.icon && (
            <span
              className="flex shrink-0 items-center text-[#506581] [&>svg]:size-[18px] max-[640px]:hidden"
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
      </div>
      {hasSubNav && group && (
        <nav
          aria-label={group.label}
          className="flex min-h-[40px] w-full items-stretch gap-5 overflow-x-auto overscroll-x-contain border-b border-[#E5EAF0] bg-[#FAFBFD] px-7 max-[860px]:gap-4 max-[860px]:pl-[max(1rem,env(safe-area-inset-left))] max-[860px]:pr-4"
        >
          {group.items.map((item) => (
            <Button
              key={item.key}
              variant="ghost"
              render={item.href ? <a href={item.href} /> : undefined}
              aria-current={item.active ? "page" : undefined}
              className={cn(
                "relative h-auto min-h-[40px] rounded-none bg-transparent px-0 py-2 text-[13px] font-medium no-underline transition-colors duration-150 hover:bg-transparent active:scale-100 focus-visible:outline-offset-[-2px]",
                item.active
                  ? "text-[#1B5FD6] hover:text-[#1B5FD6] after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-t after:bg-[#1B5FD6]"
                  : "text-[#59687C] hover:text-[#17212F]",
              )}
              onClick={(event) => {
                if (item.href) {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                }
                item.onClick();
              }}
            >
              <span>{item.label}</span>
              {!!item.pending && (
                <span
                  aria-hidden
                  className={cn(
                    "rounded-md px-1.5 py-0.5 text-[11px] leading-none font-medium tabular-nums",
                    item.active
                      ? "bg-[#E6F0FF] text-[#1B5FD6]"
                      : "bg-[#FFF2D8] text-[#875014]",
                  )}
                >
                  {item.pending}
                </span>
              )}
            </Button>
          ))}
        </nav>
      )}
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
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5 max-[640px]:basis-full">
          {p.left}
        </div>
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
      <div className="text-sm font-medium text-[#17212F]">{p.label}</div>
      {p.description && <p className={S.desc}>{p.description}</p>}
    </div>
    <div className="min-w-0">{p.children}</div>
  </div>
);
