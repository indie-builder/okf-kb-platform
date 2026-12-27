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
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import type { HealthCheckStatus, HealthReadyResponse } from "@/types";

interface ConnectionPopoverProps {
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  tone?: "default" | "sidebar";
  compact?: boolean;
  onRecheck: () => void;
  onOpenSystemMonitor?: () => void;
}

function renderProbeBadge(probe?: HealthCheckStatus) {
  if (!probe) {
    return (
      <span className="font-mono text-[11px] font-semibold text-muted-foreground">
        未知
      </span>
    );
  }
  if (probe.configured === false) {
    return (
      <span className="font-mono text-[11px] font-semibold text-muted-foreground">
        未启用
      </span>
    );
  }
  const latency =
    probe.latencyMs !== undefined ? ` (${Math.round(probe.latencyMs)}ms)` : "";
  const extra = probe.backend ? ` ${probe.backend}` : "";
  return probe.ok ? (
    <span className="font-mono text-[11px] font-semibold tabular-nums text-[#007A33]">
      正常{extra}
      {latency}
    </span>
  ) : (
    <span
      className="font-mono text-[11px] font-semibold tabular-nums text-[#B42318]"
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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="服务运行状态与健康探针"
        className={cn(
          "inline-flex cursor-pointer items-center rounded-[8px] border text-[13px] font-medium outline-none transition-[border-color,background-color,color,box-shadow] duration-150 focus-visible:border-[#3782FF] focus-visible:shadow-[inset_0_0_0_1px_#3782FF] data-open:border-[#3782FF] data-open:shadow-[inset_0_0_0_1px_#3782FF]",
          compact
            ? "size-8 justify-center border-[#303032] bg-[#161617] text-white/85 hover:border-[#4A4A4D] hover:bg-[#1C1C1D]"
            : tone === "sidebar"
              ? "h-8 w-full justify-between gap-2 border-[#303032] bg-[#161617] px-2.5 text-white/85 hover:border-[#4A4A4D] hover:bg-[#1C1C1D] hover:text-white"
              : "h-8 justify-between gap-2 border-[#D8DCE3] bg-white px-2.5 text-[#0F0F10] hover:border-[#B8C0CC]",
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <span
            className={
              isHealthy
                ? "size-2 shrink-0 rounded-full bg-[#00C352]"
                : isDegraded
                  ? "size-2 shrink-0 rounded-full bg-[#F59E0B]"
                  : healthError
                    ? "size-2 shrink-0 rounded-full bg-[#D92D20]"
                    : "size-2 shrink-0 rounded-full bg-[#9CA3AF]"
            }
            aria-hidden="true"
          />
          {!compact && (
            <span className="truncate">
              {isHealthy
                ? "服务就绪"
                : isDegraded
                  ? "服务降级"
                  : healthError
                    ? "连接异常"
                    : "检测中..."}
            </span>
          )}
        </span>
        {!compact && (
          <span className="shrink-0 font-mono text-[11px] opacity-65">
            {health?.storageMode ?? "api"}
          </span>
        )}
      </PopoverTrigger>

      <PopoverContent
        align={compact ? "end" : tone === "sidebar" ? "start" : "end"}
        side={compact ? "right" : tone === "sidebar" ? "top" : "bottom"}
        className="w-[300px]"
      >
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>
            <Server size={14} aria-hidden="true" />
            <span>服务健康探针</span>
          </PopoverTitle>
          <PopoverClose
            aria-label="关闭服务健康面板"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X size={14} aria-hidden="true" />
          </PopoverClose>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2 text-xs">
          <div className="min-w-0">
            <div className="text-muted-foreground">
              {health?.runtime ?? "bun"} · {health?.storageMode ?? "sqlite"} · v
              {health?.version ?? "0.1.0"}
            </div>
            <div className="mt-1">
              {isHealthy ? (
                <Badge variant="success">运行正常</Badge>
              ) : isDegraded ? (
                <Badge variant="warning">部分降级</Badge>
              ) : healthError ? (
                <Badge variant="destructive">{healthError}</Badge>
              ) : (
                <Badge variant="secondary">检测中</Badge>
              )}
            </div>
          </div>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onRecheck}
            disabled={checkingHealth}
            aria-label="重新检测服务探针"
          >
            <RefreshCw
              size={13}
              className={checkingHealth ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </Button>
        </div>

        {health?.checks && (
          <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-background px-3 py-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground/80">Database</span>
              {renderProbeBadge(health.checks.database)}
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground/80">Redis</span>
              {renderProbeBadge(health.checks.redis)}
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground/80">
                Python Docreader
              </span>
              {renderProbeBadge(health.checks.docreader)}
            </div>
            {health.checks.objectStore && (
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground/80">
                  ObjectStore
                </span>
                {renderProbeBadge(health.checks.objectStore)}
              </div>
            )}
          </div>
        )}

        {onOpenSystemMonitor && (
          <>
            <Separator />
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-between"
              onClick={() => {
                setOpen(false);
                onOpenSystemMonitor();
              }}
            >
              <span>前往系统与监控配置</span>
              <ArrowRight size={13} aria-hidden="true" />
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
