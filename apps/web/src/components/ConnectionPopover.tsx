import {
  Check,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Server,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  HealthCheckStatus,
  HealthReadyResponse,
} from "@/types";

interface ConnectionPopoverProps {
  config: ApiConfig;
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  tone?: "default" | "sidebar";
  compact?: boolean;
  onSave: (next: ApiConfig) => void;
  onRecheck: () => void;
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
  config,
  health,
  healthError,
  checkingHealth,
  tone = "default",
  compact = false,
  onSave,
  onRecheck,
}: ConnectionPopoverProps) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [serverUrl, setServerUrl] = useState(config.serverUrl);

  useEffect(() => {
    setApiKey(config.apiKey);
    setServerUrl(config.serverUrl);
  }, [config]);

  const isHealthy = Boolean(health && health.status === "ok" && !healthError);
  const isDegraded = Boolean(
    health && health.status === "degraded" && !healthError,
  );
  const baseOrigin = config.serverUrl.trim().replace(/\/+$/, "");
  const docsUrl = `${baseOrigin}/docs`;
  const openApiUrl = `${baseOrigin}/openapi.json`;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    onSave({ apiKey: apiKey.trim(), serverUrl: serverUrl.trim() });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next)}>
      <PopoverTrigger
        aria-label="服务连接与就绪状态"
        className={cn(
          "inline-flex cursor-pointer items-center rounded-[10px] border text-[13px] font-medium outline-none transition-[border-color,background-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
          compact
            ? "size-8 justify-center border-[#303032] bg-[#161617] text-white/85 hover:border-[#3E3E3F] hover:bg-[#1C1C1D]"
            : tone === "sidebar"
              ? "h-8 w-full justify-between gap-2 border-[#303032] bg-[#161617] px-2.5 text-white/85 hover:border-[#3E3E3F] hover:bg-[#1C1C1D] hover:text-white"
              : "h-8 justify-between gap-2 border-border bg-background px-2.5 text-foreground/80 hover:border-input hover:bg-card hover:text-foreground",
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
                    : "size-2 shrink-0 rounded-full bg-[#F59E0B]"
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
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] opacity-70">
            <KeyRound size={11} aria-hidden="true" />
            {health?.storageMode ?? "api"}
          </span>
        )}
      </PopoverTrigger>

      <PopoverContent
        align={compact ? "end" : tone === "sidebar" ? "start" : "end"}
        side={compact ? "right" : tone === "sidebar" ? "top" : "bottom"}
      >
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>
            <Server size={14} aria-hidden="true" />
            <span>服务连接与健康探针</span>
          </PopoverTitle>
          <PopoverClose
            aria-label="关闭服务连接面板"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X size={14} aria-hidden="true" />
          </PopoverClose>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2 text-xs">
          <div className="min-w-0">
            <div className="text-muted-foreground">
              {health?.runtime ?? "bun"} · role: {health?.role ?? "all"} ·{" "}
              {health?.storageMode ?? "sqlite"}
            </div>
            <div className="mt-1">
              {isHealthy ? (
                <Badge variant="success">就绪 (Ready)</Badge>
              ) : isDegraded ? (
                <Badge variant="warning">部分降级 (Degraded)</Badge>
              ) : (
                <Badge variant="destructive">
                  {healthError ?? "检测中..."}
                </Badge>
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

        <div className="flex items-center justify-between gap-2 text-xs">
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0"
            render={
              <a href={docsUrl} target="_blank" rel="noopener noreferrer" />
            }
          >
            <ExternalLink size={12} aria-hidden="true" />
            OpenAPI 3.1 文档 (/docs)
          </Button>
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 font-mono text-muted-foreground"
            render={
              <a href={openApiUrl} target="_blank" rel="noopener noreferrer" />
            }
          >
            openapi.json
          </Button>
        </div>

        <Separator />

        <form onSubmit={handleSubmit} className="flex flex-col gap-2.5">
          <Field name="popoverApiKey">
            <FieldLabel>API Key 鉴权密钥</FieldLabel>
            <Input
              type="password"
              data-agent-secret
              value={apiKey}
              onValueChange={setApiKey}
              placeholder="okf_dev_local_key"
            />
          </Field>
          <Field name="popoverServerUrl">
            <FieldLabel>服务端地址覆盖（留空走同源代理）</FieldLabel>
            <Input
              type="text"
              value={serverUrl}
              onValueChange={setServerUrl}
              placeholder="http://localhost:3100"
            />
          </Field>
          <div className="mt-1 flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setApiKey("okf_dev_local_key");
                setServerUrl("");
              }}
            >
              恢复默认
            </Button>
            <Button type="submit" size="sm">
              <Check size={14} aria-hidden="true" />
              保存连接
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
