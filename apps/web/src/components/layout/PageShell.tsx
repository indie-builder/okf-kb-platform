import { Menu, RefreshCw, Unplug } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type N = ReactNode;
type Box = { children: N; className?: string };
type Navigation = {
  onOpen: (() => void) | null;
  group?: {
    label: string;
    items: Array<{
      key: string;
      label: string;
      active: boolean;
      onClick: () => void;
      pending?: number;
    }>;
  };
};
const shortTab: Record<string, string> = {
  wiki: "文档",
  scenarios: "场景",
  graph: "图谱",
  search: "检索",
  sources: "资料",
  requests: "需求",
};
const NavCtx = createContext<Navigation>({ onOpen: null });
const ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
};
const S = {
  shell: "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white",
  hdr: "flex min-h-[62px] max-[860px]:min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 border-b border-[#E5EAF0] bg-white px-7 max-[860px]:px-4",
  nav: "-ml-1 hidden shrink-0 text-[#4B5563] max-[860px]:inline-flex",
  h1: "m-0 truncate text-[18px] max-[860px]:text-base font-semibold tracking-[-0.02em] text-[#17212F]",
  cnt: "shrink-0 rounded-md bg-[#F0F3F7] px-2 py-0.5 text-xs font-medium tabular-nums text-[#566579]",
  meta: "flex min-w-0 items-center gap-2 text-[13px] text-[#657285] max-[640px]:hidden",
  bar: "flex min-h-[54px] shrink-0 flex-wrap items-center justify-between gap-2 py-2 border-b border-[#EAECEF] bg-[#F8FAFC] px-7 text-[13px] max-[860px]:px-4",
  body: "mx-auto flex w-full max-w-[898px] flex-col gap-10 px-8 py-8 max-[860px]:px-4 max-[860px]:py-5",
  secH: "m-0 text-base font-semibold tracking-[-0.01em] text-[#0F0F10]",
  row: "grid grid-cols-[minmax(200px,280px)_1fr] gap-6 border-b border-[#F1F2F4] py-4 last:border-b-0 max-[720px]:grid-cols-1 max-[720px]:gap-2",
  desc: "m-0 mt-0.5 text-[13px] leading-relaxed text-[#637083]",
  act: "ml-auto flex max-w-full flex-wrap items-center justify-end gap-2",
};

export const PageNavProvider = NavCtx.Provider;
export const PageShell = (p: Box) => (
  <div className={cn(S.shell, p.className)}>{p.children}</div>
);
export const PageLoading = ({ label = "正在加载" }: { label?: string }) => (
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
  if (group)
    return (
      <header className="@container/navigation shrink-0 border-b border-[#E1E6EE] bg-white">
        <h1 className="sr-only">{p.title}</h1>
        <div className="flex min-h-[61px] items-center justify-between gap-x-3 px-6 @max-[799px]/navigation:flex-col @max-[799px]/navigation:items-stretch @max-[799px]/navigation:px-4">
          <nav
            aria-label={group.label}
            className="flex min-w-0 max-w-full items-stretch gap-5 self-stretch @max-[799px]/navigation:min-h-11 @max-[799px]/navigation:justify-start @max-[420px]/navigation:justify-between @max-[420px]/navigation:gap-2"
          >
            {group.items.map((item) => (
              <Button
                key={item.key}
                variant="ghost"
                aria-current={item.active ? "page" : undefined}
                className={cn(
                  "relative h-auto shrink gap-1.5 rounded-none px-0 text-sm font-medium text-[#59687C] hover:bg-transparent hover:text-[#184FAF] @max-[420px]/navigation:text-[13px] @max-[359px]/navigation:text-xs",
                  item.active &&
                    "font-semibold text-[#1B5FD6] after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-t after:bg-[#286BE1]",
                )}
                onClick={item.onClick}
              >
                {group.items.length > 5 && shortTab[item.key] ? (
                  <>
                    <span className="@max-[420px]/navigation:sr-only">
                      {item.label}
                    </span>
                    <span
                      aria-hidden
                      className="hidden @max-[420px]/navigation:inline"
                    >
                      {shortTab[item.key]}
                    </span>
                  </>
                ) : (
                  item.label
                )}
                {!!item.pending && (
                  <span
                    aria-hidden
                    className="rounded-md bg-[#FFF2D8] px-1.5 text-xs font-medium tabular-nums text-[#875014] @max-[500px]/navigation:hidden"
                  >
                    {item.pending}
                  </span>
                )}
              </Button>
            ))}
          </nav>
          {(p.actions || p.count !== undefined) && (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 py-2 @max-[799px]/navigation:border-t @max-[799px]/navigation:border-[#EBEFF4] @max-[799px]/navigation:py-1.5">
              {p.count !== undefined && (
                <span
                  className={cn(
                    S.cnt,
                    "mr-auto",
                    typeof p.count === "number" &&
                      "@max-[420px]/navigation:hidden",
                  )}
                >
                  {typeof p.count === "number"
                    ? `${p.title} ${p.count}`
                    : p.count}
                </span>
              )}
              {p.actions}
            </div>
          )}
        </div>
      </header>
    );
  return (
    <header className={cn(S.hdr, p.className)}>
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
