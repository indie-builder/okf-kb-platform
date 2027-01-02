import { Activity, RefreshCw } from "lucide-react";
import {
  PageHeader,
  PageSettingBody,
  PageSettingSection,
  PageShell,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { HealthCheckStatus, HealthReadyResponse } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface SystemMonitorViewProps {
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  lastCheckedAt?: string | null;
  onRecheckHealth: () => void;
}

function probeDotClass(probe?: HealthCheckStatus) {
  if (!probe || probe.configured === false) return "bg-muted-foreground/40";
  return probe.ok ? "bg-ok-dot" : "bg-err-dot";
}

function probeStatusText(probe?: HealthCheckStatus) {
  if (!probe) return { label: "未知", className: "text-muted-foreground" };
  if (probe.configured === false) {
    return { label: "未配置", className: "text-muted-foreground" };
  }
  return probe.ok
    ? { label: "就绪", className: "text-ok" }
    : { label: "异常", className: "text-err" };
}

function ProbeRow({
  label,
  description,
  probe,
  loading,
  fallbackText,
}: {
  label: string;
  description: string;
  probe?: HealthCheckStatus;
  loading: boolean;
  fallbackText: string;
}) {
  const showErrorDetail = Boolean(
    probe && probe.configured !== false && !probe.ok && probe.detail,
  );
  const hasLatency = probe?.latencyMs !== undefined;
  const metricText = hasLatency
    ? `${Math.round(probe.latencyMs ?? 0)} ms`
    : fallbackText;
  const statusInfo = probeStatusText(probe);

  return (
    <div className="flex items-center justify-between gap-6 px-5 py-3.5">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {loading ? (
          <Skeleton className="mt-[7px] size-2 shrink-0 rounded-full" />
        ) : (
          <span
            className={cn(
              "mt-[7px] size-2 shrink-0 rounded-full",
              probeDotClass(probe),
            )}
            aria-hidden="true"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-snug text-foreground">
            {label}
          </div>
          <p className="m-0 mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
            {description}
          </p>
          {!loading && showErrorDetail && (
            <p className="m-0 mt-1 text-[12px] leading-snug break-words text-err">
              {probe?.detail}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-4">
        {loading ? (
          <>
            <Skeleton className="h-4 w-14" />
            <Skeleton className="h-4 w-10" />
          </>
        ) : (
          <>
            {metricText && (
              <span
                className={cn(
                  "max-w-[220px] truncate font-mono text-[13px] tabular-nums",
                  hasLatency ? "text-foreground" : "text-muted-foreground",
                )}
                title={metricText}
              >
                {metricText}
              </span>
            )}
            <span
              className={cn(
                "w-11 text-right text-[13px] font-medium",
                statusInfo.className,
              )}
            >
              {statusInfo.label}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export function SystemMonitorView({
  health,
  healthError,
  checkingHealth,
  lastCheckedAt,
  onRecheckHealth,
}: SystemMonitorViewProps) {
  const initialProbeLoading = checkingHealth && !health;

  const overallDotClass = !health
    ? healthError
      ? "bg-err-dot"
      : "bg-muted-foreground/40"
    : health.status === "ok"
      ? "bg-ok-dot"
      : "bg-warn-dot";

  const overallStatus = !health
    ? healthError
      ? { label: "异常", className: "text-err" }
      : { label: "检测中", className: "text-muted-foreground" }
    : health.status === "ok"
      ? { label: "就绪", className: "text-ok" }
      : { label: "降级", className: "text-warn" };

  const overallSubtitle = !health
    ? healthError
      ? "无法连接至核心知识库服务"
      : "正在检查核心知识库服务状态"
    : health.status === "ok"
      ? "核心知识库服务运行正常"
      : "部分依赖组件处于降级状态";

  const objectStore = health?.checks?.objectStore;
  const objectStoreBackend = objectStore?.backend;
  const objectStoreDescription =
    !objectStoreBackend || objectStoreBackend === "local"
      ? "本地存储"
      : objectStore.bucket
        ? `${objectStoreBackend} (${objectStore.bucket})`
        : objectStoreBackend;

  return (
    <PageShell>
      <PageHeader
        icon={<Activity size={16} />}
        title="系统状态"
        meta={
          initialProbeLoading ? (
            <Skeleton className="h-5 w-14 rounded-[6px]" />
          ) : health ? (
            <Badge
              variant={health.status === "ok" ? "success" : "warning"}
              className="gap-1.5"
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  health.status === "ok" ? "bg-ok-dot" : "bg-warn-dot",
                )}
                aria-hidden="true"
              />
              {health.status === "ok" ? "就绪" : "降级"}
            </Badge>
          ) : healthError ? (
            <Badge variant="destructive" className="gap-1.5">
              <span
                className="size-1.5 shrink-0 rounded-full bg-err-dot"
                aria-hidden="true"
              />
              异常
            </Badge>
          ) : undefined
        }
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新状态"
            disabled={checkingHealth}
            onClick={onRecheckHealth}
          >
            <RefreshCw
              size={14}
              className={checkingHealth ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </Button>
        }
      />

      <PageSettingBody>
        {healthError && (
          <div
            role="alert"
            className="rounded-[10px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err"
          >
            服务状态检查异常：{healthError}
          </div>
        )}

        <PageSettingSection
          title="服务运行状态"
          description="核心存储与解析组件的当前运行健康状态。"
          actions={
            lastCheckedAt ? (
              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                上次检测：{formatRelativeTime(lastCheckedAt)}
              </span>
            ) : undefined
          }
        >
          <div className="divide-y divide-border-subtle">
            <div className="flex items-center justify-between gap-6 px-5 py-3.5">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                {initialProbeLoading ? (
                  <Skeleton className="mt-[7px] size-2 shrink-0 rounded-full" />
                ) : (
                  <span
                    className={cn(
                      "mt-[7px] size-2 shrink-0 rounded-full",
                      overallDotClass,
                    )}
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-medium leading-snug text-foreground">
                      平台服务
                    </span>
                    {!initialProbeLoading && (
                      <code className="font-mono text-[12px] tabular-nums text-muted-foreground">
                        v{health?.version ?? "0.1.0"}
                      </code>
                    )}
                  </div>
                  <p className="m-0 mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
                    {overallSubtitle}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-4">
                {initialProbeLoading ? (
                  <>
                    <Skeleton className="h-4 w-12" />
                    <Skeleton className="h-4 w-10" />
                  </>
                ) : (
                  <span
                    className={cn(
                      "w-11 text-right text-[13px] font-medium",
                      overallStatus.className,
                    )}
                  >
                    {overallStatus.label}
                  </span>
                )}
              </div>
            </div>

            <ProbeRow
              label="PostgreSQL 数据库"
              description="核心元数据、权限、同步任务与检索索引存储。"
              probe={health?.checks?.database}
              loading={initialProbeLoading}
              fallbackText="等待检查"
            />
            <ProbeRow
              label="缓存服务 (Redis)"
              description="分布式队列、速率限制与热数据缓存（未配置时自动回退本地内存）。"
              probe={health?.checks?.redis}
              loading={initialProbeLoading}
              fallbackText={
                health?.checks?.redis?.configured === false
                  ? "本地内存"
                  : "等待检查"
              }
            />
            <ProbeRow
              label="文档解析服务"
              description="PDF / DOCX / XLSX / PPTX 多格式文档结构化解析服务。"
              probe={health?.checks?.docreader}
              loading={initialProbeLoading}
              fallbackText={
                health?.checks?.docreader?.configured !== false &&
                health?.checks?.docreader?.ok !== false &&
                health?.checks?.docreader?.detail
                  ? health.checks.docreader.detail
                  : "内置解析"
              }
            />
            <ProbeRow
              label="文件与对象存储"
              description={objectStoreDescription}
              probe={objectStore}
              loading={initialProbeLoading}
              fallbackText=""
            />
          </div>
        </PageSettingSection>
      </PageSettingBody>
    </PageShell>
  );
}
