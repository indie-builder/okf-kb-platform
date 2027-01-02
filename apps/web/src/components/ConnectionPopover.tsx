import { ArrowRight, RefreshCw, Server, X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { HealthCheckStatus, HealthReadyResponse } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface ConnectionPopoverProps {
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  lastCheckedAt?: string | null;
  tone?: "default" | "sidebar" | "rail";
  compact?: boolean;
  onRecheck: () => void;
  onOpenSystemMonitor?: () => void;
}

function renderProbeValue(probe?: HealthCheckStatus) {
  if (!probe) {
    return (
      <span className="font-mono text-xs font-medium text-muted-foreground">
        未知
      </span>
    );
  }
  if (probe.configured === false) {
    return (
      <span className="font-mono text-xs font-medium text-muted-foreground">
        未配置
      </span>
    );
  }
  const latency =
    probe.latencyMs !== undefined ? ` · ${Math.round(probe.latencyMs)}ms` : "";
  const extra = probe.backend ? ` ${probe.backend}` : "";
  return probe.ok ? (
    <span className="font-mono text-xs font-medium tabular-nums text-ok">
      就绪{extra}
      {latency}
    </span>
  ) : (
    <span
      className="font-mono text-xs font-medium tabular-nums text-err"
      title={probe.detail}
    >
      异常{latency}
    </span>
  );
}

function probeDotClass(probe?: HealthCheckStatus) {
  if (!probe || probe.configured === false) return "bg-muted-foreground/50";
  return probe.ok ? "bg-ok-dot" : "bg-err-dot";
}

export function ConnectionPopover({
  health,
  healthError,
  checkingHealth,
  lastCheckedAt,
  tone = "default",
  compact = false,
  onRecheck,
  onOpenSystemMonitor,
}: ConnectionPopoverProps) {
  const [open, setOpen] = useState(false);

  const isHealthy = Boolean(health && health.status === "ok" && !healthError);
  const isDegraded = Boolean(
    health && health.status === "degraded" && !healthError,
  );

  const statusLabel = isHealthy
    ? "服务就绪"
    : isDegraded
      ? "服务降级"
      : healthError
        ? "连接异常"
        : "检测中...";

  const inSidebar = tone === "sidebar" || tone === "rail";
  const statusDotClass = isHealthy
    ? "bg-ok-dot"
    : isDegraded
      ? "bg-warn-dot"
      : healthError
        ? "bg-err-dot"
        : "bg-muted-foreground";
  const statusIconClass = isHealthy
    ? "text-ok"
    : isDegraded
      ? "text-warn"
      : healthError
        ? "text-err"
        : "text-sidebar-muted";
  const statusHaloClass = isHealthy
    ? "ring-2 ring-ok-dot/20"
    : isDegraded
      ? "ring-2 ring-warn-dot/20"
      : healthError
        ? "ring-2 ring-err-dot/20"
        : "";

  const triggerNode = (
    <PopoverTrigger
      aria-label={`服务运行状态：${statusLabel}`}
      className={cn(
        "inline-flex cursor-pointer items-center text-[12.5px] font-medium outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]",
        compact
          ? "relative size-9 justify-center rounded-[8px] text-sidebar-muted transition-[background-color,color,border-color,transform,scale,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:scale-[0.97] motion-reduce:active:scale-100 data-open:bg-sidebar-hover data-open:text-sidebar-foreground"
          : inSidebar
            ? "h-8 w-full justify-start gap-2 rounded-[8px] px-2.5 text-sidebar-muted transition-[background-color,color,border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:bg-sidebar-hover data-open:bg-sidebar-hover data-open:text-sidebar-foreground"
            : "h-8 justify-between gap-2 rounded-[8px] border border-border bg-surface px-2.5 text-foreground shadow-[var(--shadow-pill)] transition-[background-color,color,border-color,transform,scale,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:border-border-strong active:scale-[0.97] motion-reduce:active:scale-100",
      )}
    >
      {compact ? (
        <>
          <Server size={15} className={statusIconClass} aria-hidden="true" />
          <span
            className={cn(
              "absolute top-1.5 right-1.5 size-1.5 rounded-full ring-[1.5px] ring-sidebar",
              statusDotClass,
            )}
            aria-hidden="true"
          />
        </>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              statusDotClass,
              statusHaloClass,
            )}
            aria-hidden="true"
          />
          <span className="truncate">{statusLabel}</span>
        </span>
      )}
    </PopoverTrigger>
  );

  const probeRows: Array<{ label: string; probe?: HealthCheckStatus }> =
    health?.checks
      ? [
          { label: "Database", probe: health.checks.database },
          { label: "Redis", probe: health.checks.redis },
          { label: "Python Docreader", probe: health.checks.docreader },
          ...(health.checks.objectStore
            ? [{ label: "ObjectStore", probe: health.checks.objectStore }]
            : []),
        ]
      : [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {compact ? (
        <Tooltip>
          <TooltipTrigger render={triggerNode} />
          <TooltipContent side="right">{statusLabel}</TooltipContent>
        </Tooltip>
      ) : (
        triggerNode
      )}

      <PopoverContent
        align={compact ? "end" : inSidebar ? "start" : "end"}
        side={compact ? "right" : inSidebar ? "top" : "bottom"}
        className="w-[312px] gap-0 overflow-hidden rounded-[12px] p-0"
      >
        <div className="flex items-center justify-between gap-2 bg-surface-subtle/60 px-3.5 py-2.5">
          <PopoverTitle>
            <Server
              size={13.5}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            <span>服务健康探针</span>
          </PopoverTitle>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 rounded-[6px] text-muted-foreground"
              onClick={onRecheck}
              disabled={checkingHealth}
              aria-label="重新检测服务探针"
            >
              <RefreshCw
                size={12}
                className={checkingHealth ? "animate-spin" : ""}
                aria-hidden="true"
              />
            </Button>
            <PopoverClose
              aria-label="关闭服务健康面板"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground outline-none transition-[background-color,color,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)]"
            >
              <X size={13} aria-hidden="true" />
            </PopoverClose>
          </div>
        </div>

        <div className="border-t border-border-subtle px-3.5 py-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[11.5px] text-muted-foreground">
              {health?.runtime ?? "bun"} · {health?.storageMode ?? "postgres"} ·
              v{health?.version ?? "0.1.0"}
            </span>
            {isHealthy ? (
              <Badge variant="success">就绪</Badge>
            ) : isDegraded ? (
              <Badge variant="warning">降级</Badge>
            ) : healthError ? (
              <Badge variant="destructive">连接异常</Badge>
            ) : (
              <Badge variant="secondary">检测中</Badge>
            )}
          </div>
          {healthError && (
            <p
              role="alert"
              className="m-0 mt-2 break-words rounded-[8px] border border-err-border bg-err-bg px-2.5 py-1.5 text-[12px] leading-relaxed text-err"
            >
              {healthError}
            </p>
          )}
          {lastCheckedAt && (
            <div className="mt-1.5 font-mono text-[11.5px] tabular-nums text-muted-foreground">
              上次检测：{formatRelativeTime(lastCheckedAt)}
            </div>
          )}
        </div>

        {probeRows.length > 0 && (
          <div className="divide-y divide-border-subtle border-t border-border-subtle px-3.5 text-xs">
            {probeRows.map(({ label, probe }) => (
              <div key={label} className="flex flex-col gap-0.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-[12.5px] text-text-secondary">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        probeDotClass(probe),
                      )}
                      aria-hidden="true"
                    />
                    {label}
                  </span>
                  {renderProbeValue(probe)}
                </div>
                {probe &&
                  probe.configured !== false &&
                  !probe.ok &&
                  probe.detail && (
                    <p className="m-0 pl-3.5 break-words text-xs leading-snug text-err">
                      {probe.detail}
                    </p>
                  )}
              </div>
            ))}
          </div>
        )}

        {onOpenSystemMonitor && (
          <div className="border-t border-border-subtle bg-surface-subtle/40 p-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-between rounded-[8px] px-2.5 text-[12.5px] text-foreground"
              onClick={() => {
                setOpen(false);
                onOpenSystemMonitor();
              }}
            >
              <span>前往系统与监控配置</span>
              <ArrowRight
                size={13}
                className="text-muted-foreground"
                aria-hidden="true"
              />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
