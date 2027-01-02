import { Menu, RefreshCw, Unplug } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type N = ReactNode;
type Box = { children: N; className?: string };
export type PageLoadingVariant = "list" | "cards" | "split" | "wiki" | "table";
type Navigation = {
  onOpen: (() => void) | null;
};
const NavCtx = createContext<Navigation>({ onOpen: null });
const ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
};
const S = {
  shell:
    "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface",
  hdr: "flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 bg-surface py-2.5 pr-4 pl-[max(1rem,env(safe-area-inset-left))] min-[860px]:min-h-[54px] min-[860px]:flex-nowrap min-[860px]:px-6",
  nav: "-ml-1 inline-flex shrink-0 text-text-secondary min-[860px]:hidden",
  h1: "m-0 min-w-0 text-[17px] font-semibold leading-snug tracking-normal text-foreground break-words min-[860px]:truncate min-[860px]:text-[18px]",
  cnt: "shrink-0 rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-muted-foreground",
  meta: "flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-[13px] text-muted-foreground max-[640px]:hidden has-[button]:flex-none has-[button]:shrink-0",
  bar: "flex min-h-[46px] shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border-subtle bg-[color-mix(in_srgb,var(--surface-subtle)_55%,var(--background))] px-4 py-2 text-[13px] min-[860px]:px-6",
  body: "mx-auto flex w-full max-w-[900px] flex-col gap-10 px-4 py-6 min-[860px]:px-7 min-[860px]:py-8",
  secH: "m-0 text-[15px] font-semibold tracking-normal text-foreground",
  row: "grid grid-cols-[minmax(200px,280px)_1fr] gap-6 border-b border-border-subtle py-4.5 last:border-b-0 max-[720px]:grid-cols-1 max-[720px]:gap-2",
  desc: "m-0 mt-0.5 text-[13px] leading-relaxed text-muted-foreground",
  act: "ml-auto flex max-w-full flex-wrap items-center justify-end gap-2",
};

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
          <Skeleton className="h-10 w-full max-w-md rounded-[8px]" />
          <Skeleton className="h-9 w-28 rounded-[8px]" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <div
              key={key}
              className="flex flex-col gap-3 rounded-[12px] border border-border-subtle bg-surface p-5"
            >
              <div className="flex items-center gap-3">
                <Skeleton className="size-9 shrink-0 rounded-[8px]" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
              <div className="mt-1 flex items-center justify-between border-t border-border-subtle pt-3">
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
        <div className="hidden w-[280px] shrink-0 flex-col gap-3 border-r border-border-subtle p-4 md:flex">
          <Skeleton className="h-9 w-full rounded-[8px]" />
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
            <Skeleton className="h-8 w-24 rounded-[8px]" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-24 rounded-full" />
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
          <Skeleton className="h-28 w-full rounded-[12px]" />
          <Skeleton className="h-40 w-full rounded-[12px]" />
        </div>
      </div>
    );

  if (variant === "wiki")
    return (
      <div role="status" className="flex min-h-0 flex-1 overflow-hidden">
        <span className="sr-only">{label}</span>
        <div className="hidden w-[244px] shrink-0 flex-col gap-2.5 border-r border-border-subtle p-4 md:flex">
          <Skeleton className="h-8 w-full rounded-[8px]" />
          <Skeleton className="mt-2 h-4 w-4/5" />
          <Skeleton className="ml-3 h-3.5 w-3/4" />
          <Skeleton className="ml-3 h-3.5 w-2/3" />
          <Skeleton className="mt-1 h-4 w-3/5" />
          <Skeleton className="ml-3 h-3.5 w-4/5" />
          <Skeleton className="ml-3 h-3.5 w-1/2" />
        </div>
        <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col gap-4 px-8 py-7 max-[640px]:px-4">
          <Skeleton className="h-8 w-1/2" />
          <div className="flex gap-2">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-24 rounded-full" />
          </div>
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="mt-3 h-32 w-full rounded-[12px]" />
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
          <Skeleton className="h-9 w-64 max-w-full rounded-[8px]" />
          <Skeleton className="h-9 w-24 rounded-[8px]" />
        </div>
        <div className="overflow-hidden rounded-[12px] border border-border-subtle">
          <div className="grid grid-cols-[2fr_1fr_1fr_100px] gap-4 border-b border-border-subtle bg-surface-subtle/60 px-4 py-3">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="ml-auto h-3.5 w-12" />
          </div>
          {[0, 1, 2, 3, 4].map((key) => (
            <div
              key={key}
              className="grid grid-cols-[2fr_1fr_1fr_100px] items-center gap-4 border-b border-border-subtle px-4 py-3.5 last:border-b-0"
            >
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="ml-auto h-6 w-14 rounded-[6px]" />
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
      <Skeleton className="h-10 w-full rounded-[8px]" />
      {[0, 1, 2].map((key) => (
        <div
          key={key}
          className="flex items-center gap-3 border-b border-border-subtle pb-5 last:border-b-0"
        >
          <Skeleton className="size-9 shrink-0 rounded-[8px]" />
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
      "flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-2 overflow-y-auto px-5 py-12 text-center",
      p.className,
    )}
  >
    {(p.icon || p.retry) && (
      <div
        className="mb-2 flex size-12 shrink-0 items-center justify-center rounded-[12px] border border-border-subtle bg-surface-subtle text-muted-foreground shadow-[var(--shadow-pill)]"
        aria-hidden
      >
        {p.icon ?? <Unplug size={20} />}
      </div>
    )}
    <h2 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
      {p.title}
    </h2>
    {p.description && (
      <p className="m-0 max-w-sm text-[13.5px] leading-relaxed text-muted-foreground">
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
  const { onOpen: nav } = useContext(NavCtx);
  return (
    <header className="@container/navigation shrink-0 border-b border-border-subtle bg-surface">
      <div
        className={cn(
          S.hdr,
          nav &&
            "pt-[max(0.625rem,env(safe-area-inset-top))] min-[860px]:pt-2.5",
          p.className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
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
              className="flex shrink-0 items-center text-muted-foreground [&>svg]:size-[18px] max-[640px]:hidden"
              aria-hidden
            >
              {p.icon}
            </span>
          )}
          <h1 className={S.h1} title={p.title}>
            {p.title}
          </h1>
          {p.count !== undefined && <span className={S.cnt}>{p.count}</span>}
          {p.meta && (
            <div className={S.meta}>
              {typeof p.meta === "string" || typeof p.meta === "number" ? (
                <span className="min-w-0 truncate" title={String(p.meta)}>
                  {p.meta}
                </span>
              ) : (
                p.meta
              )}
            </div>
          )}
        </div>
        {p.actions && (
          <div
            className={cn(
              S.act,
              "min-[860px]:shrink-0 min-[860px]:flex-nowrap",
            )}
          >
            {p.actions}
          </div>
        )}
      </div>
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
  <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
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
    <div className="flex items-end justify-between gap-4 pb-3.5 max-[640px]:flex-wrap">
      <div className="min-w-0 flex-1">
        <h2 className={S.secH}>{p.title}</h2>
        {p.description && <p className={S.desc}>{p.description}</p>}
      </div>
      {p.actions && <div className={S.act}>{p.actions}</div>}
    </div>
    <div className="flex flex-col border-t border-border-subtle">
      {p.children}
    </div>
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
      <div className="text-sm font-medium text-foreground">{p.label}</div>
      {p.description && <p className={S.desc}>{p.description}</p>}
    </div>
    <div className="min-w-0">{p.children}</div>
  </div>
);
