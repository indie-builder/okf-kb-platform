import { Menu } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MobileNavContext = createContext<(() => void) | null>(null);

interface MobileNavProviderProps {
  onOpen: (() => void) | null;
  children: ReactNode;
}

export function MobileNavProvider({
  onOpen,
  children,
}: MobileNavProviderProps) {
  return (
    <MobileNavContext.Provider value={onOpen}>
      {children}
    </MobileNavContext.Provider>
  );
}

interface PageShellProps {
  children: ReactNode;
  className?: string;
}

export function PageShell({ children, className }: PageShellProps) {
  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface PageHeaderProps {
  icon?: ReactNode;
  title: string;
  count?: number | string;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  icon,
  title,
  count,
  meta,
  actions,
  className,
}: PageHeaderProps) {
  const openMobileNav = useContext(MobileNavContext);

  return (
    <header
      className={cn(
        "flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {openMobileNav && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="-ml-1 hidden shrink-0 text-[#4B5563] max-[860px]:inline-flex"
            onClick={openMobileNav}
            aria-label="打开项目导航栏"
          >
            <Menu size={18} aria-hidden="true" />
          </Button>
        )}
        {icon && (
          <span
            className="flex shrink-0 items-center text-[#6B7280]"
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
        <h1 className="m-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-[#0F0F10]">
          {title}
        </h1>
        {count !== undefined && (
          <span className="shrink-0 rounded-md bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11.5px] font-medium tabular-nums text-[#6B7280]">
            {count}
          </span>
        )}
        {meta && (
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-[#6B7280] max-[640px]:hidden">
            {meta}
          </div>
        )}
      </div>

      {actions && (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

interface PageToolbarProps {
  left?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function PageToolbar({
  left,
  right,
  children,
  className,
}: PageToolbarProps) {
  return (
    <div
      className={cn(
        "flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 text-[13px] max-[860px]:h-auto max-[860px]:flex-wrap max-[860px]:px-4 max-[860px]:py-2",
        className,
      )}
    >
      {children ?? (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">{left}</div>
          {right && (
            <div className="flex shrink-0 items-center gap-2">{right}</div>
          )}
        </>
      )}
    </div>
  );
}

interface PageSettingBodyProps {
  children: ReactNode;
  className?: string;
}

export function PageSettingBody({ children, className }: PageSettingBodyProps) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white">
      <div
        className={cn(
          "mx-auto flex w-full max-w-[840px] flex-col gap-9 px-8 py-7 max-[860px]:px-4 max-[860px]:py-5",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

interface PageSettingSectionProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function PageSettingSection({
  title,
  description,
  actions,
  children,
  className,
}: PageSettingSectionProps) {
  return (
    <section className={cn("flex flex-col", className)}>
      <div className="flex items-end justify-between gap-4 pb-3 max-[640px]:flex-wrap">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            {title}
          </h2>
          {description && (
            <p className="m-0 mt-0.5 text-[12px] leading-relaxed text-[#6B7280]">
              {description}
            </p>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        )}
      </div>
      <div className="flex flex-col border-t border-[#EAECEF]">{children}</div>
    </section>
  );
}

interface PageSettingRowProps {
  label: string;
  description?: string;
  children: ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}

export function PageSettingRow({
  label,
  description,
  children,
  align = "center",
  className,
}: PageSettingRowProps) {
  return (
    <div
      className={cn(
        "grid grid-cols-[minmax(200px,280px)_1fr] gap-6 border-b border-[#F1F2F4] py-4 last:border-b-0 max-[720px]:grid-cols-1 max-[720px]:gap-2",
        align === "start"
          ? "items-start"
          : align === "end"
            ? "items-end"
            : "items-center",
        className,
      )}
    >
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-[#0F0F10]">{label}</div>
        {description && (
          <p className="m-0 mt-0.5 text-[12px] leading-relaxed text-[#6B7280]">
            {description}
          </p>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
