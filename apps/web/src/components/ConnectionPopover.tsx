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
      <span className="font-mono text-[11px] font-medium text-[#6B7280]">
        未知
      </span>
    );
  }
  if (probe.configured === false) {
    return (
      <span className="font-mono text-[11px] font-medium text-[#6B7280]">
        未配置
      </span>
    );
  }
  const latency =
    probe.latencyMs !== undefined ? ` · ${Math.round(probe.latencyMs)}ms` : "";
  const extra = probe.backend ? ` ${probe.backend}` : "";
  return probe.ok ? (
    <span className="font-mono text-[11px] font-medium tabular-nums text-[#007A33]">
      就绪{extra}
      {latency}
    </span>
  ) : (
    <span
      className="font-mono text-[11px] font-medium tabular-nums text-[#B42318]"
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
          ? "size-9 justify-center rounded-[10px] text-white/75 hover:bg-[#1C1C1D] hover:text-white data-open:bg-[#1C1C1D] data-open:text-white"
          : tone === "sidebar"
            ? "h-8 w-full justify-start gap-2 rounded-[8px] px-2.5 text-white/65 hover:bg-[#1C1C1D] hover:text-white data-open:bg-[#1C1C1D] data-open:text-white"
            : "h-8 justify-between gap-2 rounded-[8px] border border-[#D8DCE3] bg-white px-2.5 text-[#0F0F10] hover:border-[#B8C0CC]",
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            isHealthy
              ? "bg-[#00C352]"
              : isDegraded
                ? "bg-[#F59E0B]"
                : healthError
                  ? "bg-[#D92D20]"
                  : "bg-[#9CA3AF]",
          )}
          aria-hidden="true"
        />
        {!compact && <span className="truncate">{statusLabel}</span>}
      </span>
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
            <Server size={13} className="text-[#6B7280]" aria-hidden="true" />
            <span>服务健康探针</span>
          </PopoverTitle>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 text-[#6B7280]"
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
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[7px] text-[#6B7280] outline-none transition-colors duration-100 hover:bg-[#F3F4F6] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]"
            >
              <X size={13} aria-hidden="true" />
            </PopoverClose>
          </div>
        </div>

        <div className="border-t border-[#F1F2F4] px-3.5 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[11.5px] text-[#6B7280]">
              {health?.runtime ?? "bun"} · {health?.storageMode ?? "sqlite"} · v
              {health?.version ?? "0.1.0"}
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
            <div className="mt-1 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
              上次检测：{formatRelativeTime(lastCheckedAt)}
            </div>
          )}
        </div>

        {probeRows.length > 0 && (
          <div className="divide-y divide-[#F1F2F4] border-t border-[#F1F2F4] px-3.5 text-xs">
            {probeRows.map(({ label, probe }) => (
              <div key={label} className="flex flex-col gap-0.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[#4B5563]">{label}</span>
                  {renderProbeValue(probe)}
                </div>
                {probe &&
                  probe.configured !== false &&
                  !probe.ok &&
                  probe.detail && (
                    <p className="m-0 break-words text-[11px] leading-snug text-[#B42318]">
                      {probe.detail}
                    </p>
                  )}
              </div>
            ))}
          </div>
        )}

        {onOpenSystemMonitor && (
          <div className="border-t border-[#F1F2F4] p-1.5">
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
                className="text-[#6B7280]"
                aria-hidden="true"
              />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
