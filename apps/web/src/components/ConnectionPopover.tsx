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
  onSave: (next: ApiConfig) => void;
  onRecheck: () => void;
}

function renderProbeBadge(probe?: HealthCheckStatus) {
  if (!probe) {
    return (
      <span className="font-mono text-[11px] font-semibold text-muted-foreground">
        Unknown
      </span>
    );
  }
  if (probe.configured === false) {
    return (
      <span className="font-mono text-[11px] font-semibold text-muted-foreground">
        Not configured
      </span>
    );
  }
  const latency =
    probe.latencyMs !== undefined ? ` (${Math.round(probe.latencyMs)}ms)` : "";
  return probe.ok ? (
    <span className="font-mono text-[11px] font-semibold tabular-nums text-[#007A33]">
      Ready{latency}
    </span>
  ) : (
    <span
      className="font-mono text-[11px] font-semibold tabular-nums text-[#B42318]"
      title={probe.detail}
    >
      Down{latency}
    </span>
  );
}

export function ConnectionPopover({
  config,
  health,
  healthError,
  checkingHealth,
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
        aria-label="API connection and readiness"
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border bg-background px-2.5 text-[13px] font-medium text-foreground/80 outline-none transition-[border-color,background-color,color] duration-150 hover:border-input hover:bg-card hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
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
        <KeyRound size={13} aria-hidden="true" />
        <span>
          {config.apiKey
            ? `${config.apiKey.slice(0, 12)}...`
            : "Local Dev Auth"}
        </span>
      </PopoverTrigger>

      <PopoverContent align="end">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>
            <Server size={14} aria-hidden="true" />
            <span>API Connection & Readiness</span>
          </PopoverTitle>
          <PopoverClose
            aria-label="Close API connection panel"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X size={14} aria-hidden="true" />
          </PopoverClose>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs">
          <div className="min-w-0">
            <div className="text-muted-foreground">
              Server ({health?.runtime ?? "bun"} · role: {health?.role ?? "all"}{" "}
              · {health?.storageMode ?? "sqlite"})
            </div>
            <div className="mt-1">
              {isHealthy ? (
                <Badge variant="success">Ready</Badge>
              ) : isDegraded ? (
                <Badge variant="warning">Degraded</Badge>
              ) : (
                <Badge variant="destructive">
                  {healthError ?? "Checking..."}
                </Badge>
              )}
            </div>
          </div>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onRecheck}
            disabled={checkingHealth}
            aria-label="Recheck readiness probes"
          >
            <RefreshCw
              size={13}
              className={checkingHealth ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </Button>
        </div>

        {health?.checks && (
          <div className="flex flex-col gap-1.5 rounded-md border border-border bg-background px-2.5 py-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-700">Database</span>
              {renderProbeBadge(health.checks.database)}
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-700">Redis</span>
              {renderProbeBadge(health.checks.redis)}
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-700">
                Python Docreader
              </span>
              {renderProbeBadge(health.checks.docreader)}
            </div>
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
            OpenAPI Explorer (/docs)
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
          <Field name="apiKey">
            <FieldLabel>API key</FieldLabel>
            <Input
              type="password"
              data-agent-secret
              value={apiKey}
              onValueChange={setApiKey}
              placeholder="okf_dev_local_key"
            />
          </Field>
          <Field name="serverUrl">
            <FieldLabel>
              Server URL override (blank = same-origin proxy)
            </FieldLabel>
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
              Reset defaults
            </Button>
            <Button type="submit" size="sm">
              <Check size={14} aria-hidden="true" />
              Apply connection
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
