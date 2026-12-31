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
  tone?: "default" | "sidebar";
  compact?: boolean;
  onRecheck: () => void;
  onOpenSystemMonitor?: () => void;
}

function renderProbeValue(probe?: HealthCheckStatus) {
  if (!probe) {
    return (
      <span className="font-mono text-xs font-medium text-[#5C626E]">未知</span>
    );
  }
  if (probe.configured === false) {
    return (
      <span className="font-mono text-xs font-medium text-[#5C626E]">
        未配置
      </span>
    );
  }
  const latency =
    probe.latencyMs !== undefined ? ` · ${Math.round(probe.latencyMs)}ms` : "";
  const extra = probe.backend ? ` ${probe.backend}` : "";
  return probe.ok ? (
    <span className="font-mono text-xs font-medium tabular-nums text-[#007A33]">
      就绪{extra}
      {latency}
    </span>
  ) : (
    <span
      className="font-mono text-xs font-medium tabular-nums text-[#B42318]"
      title={probe.detail}
    >
      异常{latency}
    </span>
  );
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

  const triggerNode = (
    <PopoverTrigger
      aria-label={`服务运行状态：${statusLabel}`}
      className={cn(
        "inline-flex cursor-pointer items-center text-[12.5px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
        compact
          ? "relative size-8 justify-center rounded-[7px] hover:bg-sidebar-hover data-open:bg-sidebar-hover"
          : tone === "sidebar"
            ? "h-8 w-full justify-start gap-2 rounded-[7px] px-2 text-[#474B54] hover:bg-sidebar-hover hover:text-[#0F0F10] data-open:bg-sidebar-hover data-open:text-[#0F0F10]"
            : "h-8 justify-between gap-2 rounded-[7px] border border-[#D3D7DF] bg-white px-2.5 text-[#0F0F10] hover:border-[#B2B9C6]",
      )}
    >
      {compact ? (
        <>
          <Server
            size={15}
            className={cn(
              isHealthy
                ? "text-[#007A33]"
                : isDegraded
                  ? "text-[#9A4A00]"
                  : healthError
                    ? "text-[#B42318]"
                    : "text-[#5C626E]",
            )}
            aria-hidden="true"
          />
          <span
            className={cn(
              "absolute top-1.5 right-1.5 size-1.5 rounded-full ring-1 ring-sidebar",
              isHealthy
                ? "bg-[#008A3B]"
                : isDegraded
                  ? "bg-[#B45309]"
                  : healthError
                    ? "bg-[#D92D20]"
                    : "bg-[#5C626E]",
            )}
            aria-hidden="true"
          />
        </>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              isHealthy
                ? "bg-[#008A3B]"
                : isDegraded
                  ? "bg-[#B45309]"
                  : healthError
                    ? "bg-[#D92D20]"
                    : "bg-[#5C626E]",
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
        align={compact ? "end" : tone === "sidebar" ? "start" : "end"}
        side={compact ? "right" : tone === "sidebar" ? "top" : "bottom"}
        className="w-[300px] gap-0 p-0"
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <PopoverTitle>
            <Server size={13} className="text-[#5C626E]" aria-hidden="true" />
            <span>服务健康探针</span>
          </PopoverTitle>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 text-[#5C626E]"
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
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[#5C626E] outline-none transition-colors duration-100 hover:bg-[#ECEEF2] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]"
            >
              <X size={13} aria-hidden="true" />
            </PopoverClose>
          </div>
        </div>

        <div className="border-t border-[#ECEEF2] px-3.5 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-xs text-[#5C626E]">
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
              className="m-0 mt-1.5 break-words text-[12px] leading-relaxed text-[#B42318]"
            >
              {healthError}
            </p>
          )}
          {lastCheckedAt && (
            <div className="mt-1 font-mono text-xs tabular-nums text-[#5C626E]">
              上次检测：{formatRelativeTime(lastCheckedAt)}
            </div>
          )}
        </div>

        {probeRows.length > 0 && (
          <div className="divide-y divide-[#ECEEF2] border-t border-[#ECEEF2] px-3.5 text-xs">
            {probeRows.map(({ label, probe }) => (
              <div key={label} className="flex flex-col gap-0.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[#474B54]">{label}</span>
                  {renderProbeValue(probe)}
                </div>
                {probe &&
                  probe.configured !== false &&
                  !probe.ok &&
                  probe.detail && (
                    <p className="m-0 break-words text-xs leading-snug text-[#B42318]">
                      {probe.detail}
                    </p>
                  )}
              </div>
            ))}
          </div>
        )}

        {onOpenSystemMonitor && (
          <div className="border-t border-[#ECEEF2] p-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-between px-2 text-[12.5px] text-[#0F0F10]"
              onClick={() => {
                setOpen(false);
                onOpenSystemMonitor();
              }}
            >
              <span>前往系统与监控配置</span>
              <ArrowRight
                size={13}
                className="text-[#5C626E]"
                aria-hidden="true"
              />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
