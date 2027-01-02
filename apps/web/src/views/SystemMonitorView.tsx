import { useUnsavedChanges } from "@/lib/unsaved";
import {
  Activity,
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  PageHeader,
  PageSettingBody,
  PageSettingRow,
  PageSettingSection,
  PageShell,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, InputGroup } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  HealthCheckStatus,
  HealthReadyResponse,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface SystemMonitorViewProps {
  config: ApiConfig;
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  lastCheckedAt?: string | null;
  onSaveConfig: (next: ApiConfig) => void;
  onRecheckHealth: () => void;
}

const LOCAL_GATEWAY_URL = "https://api.okf-kb.localhost";

type ServerEndpointPreset = "same-origin" | "local-gateway" | "custom";

const SERVER_ENDPOINT_ITEMS: Array<{
  value: ServerEndpointPreset;
  label: string;
}> = [
  { value: "same-origin", label: "同源代理" },
  { value: "local-gateway", label: "本地网关" },
  { value: "custom", label: "自定义地址" },
];

function inferEndpointPreset(url: string): ServerEndpointPreset {
  const trimmed = url.trim();
  if (!trimmed) return "same-origin";
  if (trimmed === LOCAL_GATEWAY_URL) return "local-gateway";
  return "custom";
}

function probeDotClass(probe?: HealthCheckStatus) {
  if (!probe || probe.configured === false) return "bg-muted-foreground/45";
  return probe.ok
    ? "bg-ok-dot ring-2 ring-ok-dot/20"
    : "bg-err-dot ring-2 ring-err-dot/20";
}

function ProbeStatusPill({
  probe,
  loading,
}: {
  probe?: HealthCheckStatus;
  loading?: boolean;
}) {
  if (loading) {
    return <Skeleton className="h-5 w-14 rounded-[6px]" />;
  }
  if (!probe) return <Badge variant="secondary">未知</Badge>;
  if (probe.configured === false) {
    return <Badge variant="secondary">未配置</Badge>;
  }
  return probe.ok ? (
    <Badge variant="success">就绪</Badge>
  ) : (
    <Badge variant="destructive">异常</Badge>
  );
}

function ProbeTile({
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

  return (
    <div className="flex flex-col justify-between gap-3 rounded-[10px] border border-border-subtle bg-surface-subtle/60 p-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {loading ? (
              <Skeleton className="size-2 shrink-0 rounded-full" />
            ) : (
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  probeDotClass(probe),
                )}
                aria-hidden="true"
              />
            )}
            <span className="truncate text-[13.5px] font-medium text-foreground">
              {label}
            </span>
          </div>
          <ProbeStatusPill probe={probe} loading={loading} />
        </div>
        <p className="m-0 text-[12.5px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        {!loading && showErrorDetail && (
          <p className="m-0 rounded-[7px] border border-err-border/70 bg-err-bg/60 px-2.5 py-1.5 text-[12px] leading-snug break-words text-err">
            {probe?.detail}
          </p>
        )}
        <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
          <span className="text-[12px] text-muted-foreground">
            {hasLatency ? "响应耗时" : "状态说明"}
          </span>
          {loading ? (
            <Skeleton className="h-4 w-14" />
          ) : (
            <span
              className={cn(
                "truncate font-mono text-[12.5px] tabular-nums",
                hasLatency
                  ? "font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              title={metricText || undefined}
            >
              {metricText || "—"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function SystemMonitorView({
  config,
  health,
  healthError,
  checkingHealth,
  lastCheckedAt,
  onSaveConfig,
  onRecheckHealth,
}: SystemMonitorViewProps) {
  const { status, principal, user } = useAuth();
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [advancedAuthOpen, setAdvancedAuthOpen] = useState(() =>
    Boolean(config.apiKey.trim()),
  );
  const [endpointPreset, setEndpointPreset] = useState<ServerEndpointPreset>(
    () => inferEndpointPreset(config.serverUrl),
  );
  const [customUrl, setCustomUrl] = useState(() =>
    inferEndpointPreset(config.serverUrl) === "custom" ? config.serverUrl : "",
  );

  useEffect(() => {
    setApiKey(config.apiKey);
    const preset = inferEndpointPreset(config.serverUrl);
    setEndpointPreset(preset);
    if (preset === "custom") {
      setCustomUrl(config.serverUrl);
    }
  }, [config]);

  const baseOrigin = config.serverUrl.trim().replace(/\/+$/, "");
  const docsUrl = `${baseOrigin}/docs`;
  const openApiUrl = `${baseOrigin}/openapi.json`;

  const resolvedServerUrl =
    endpointPreset === "same-origin"
      ? ""
      : endpointPreset === "local-gateway"
        ? LOCAL_GATEWAY_URL
        : customUrl.trim();

  const isDirty =
    apiKey.trim() !== config.apiKey.trim() ||
    resolvedServerUrl !== config.serverUrl.trim();
  useUnsavedChanges(isDirty ? "服务连接设置" : null);
  const isDefaultDraft = !apiKey.trim() && endpointPreset === "same-origin";

  const hasApiKeyOverride = Boolean(config.apiKey.trim());
  const activeAuthMode = hasApiKeyOverride
    ? {
        label: "API 密钥覆盖",
        variant: "warning" as const,
        detail: "已启用手动 API 密钥覆盖，优先于当前浏览器会话。",
      }
    : principal?.kind === "session"
      ? {
          label: "会话认证",
          variant: "success" as const,
          detail: user
            ? `当前已登录为 ${user.email}。`
            : "当前通过登录会话访问控制台。",
        }
      : principal?.kind === "dev_fallback"
        ? {
            label: "本地开发模式",
            variant: "accent" as const,
            detail: "服务端未开启强制鉴权，自动以本地开发身份访问。",
          }
        : principal?.kind === "api_key"
          ? {
              label: "API 密钥覆盖",
              variant: "warning" as const,
              detail: "当前通过 API 密钥凭据认证。",
            }
          : {
              label: "未认证",
              variant: "secondary" as const,
              detail: "尚未建立有效认证凭据。",
            };

  const initialProbeLoading = checkingHealth && !health;

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isDirty) return;
    onSaveConfig({ apiKey: apiKey.trim(), serverUrl: resolvedServerUrl });
  };

  const overallDotClass = !health
    ? healthError
      ? "bg-err-dot ring-2 ring-err-dot/20"
      : "bg-muted-foreground/45"
    : health.status === "ok"
      ? "bg-ok-dot ring-2 ring-ok-dot/20"
      : "bg-warn-dot ring-2 ring-warn-dot/20";

  return (
    <PageShell>
      <PageHeader
        icon={<Activity size={16} />}
        title="系统与监控"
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
          <>
            <Button
              size="sm"
              disabled={checkingHealth}
              onClick={onRecheckHealth}
            >
              <RefreshCw
                size={13}
                className={checkingHealth ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新探针
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="接口文档与更多操作">
                <MoreHorizontal size={15} aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem
                  onSelect={() =>
                    window.open(docsUrl, "_blank", "noopener,noreferrer")
                  }
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  OpenAPI 文档 (/docs)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    window.open(openApiUrl, "_blank", "noopener,noreferrer")
                  }
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  OpenAPI Schema (openapi.json)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <PageSettingBody>
        {healthError && (
          <div
            role="alert"
            className="rounded-[10px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err"
          >
            服务端探针异常：{healthError}
          </div>
        )}

        <PageSettingSection
          title="服务运行状态"
          description="检测服务、数据库和文档处理依赖的可用性。"
          actions={
            lastCheckedAt ? (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                上次检测：{formatRelativeTime(lastCheckedAt)}
              </span>
            ) : undefined
          }
        >
          <div className="flex flex-col gap-3 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-border-subtle bg-surface-subtle/60 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                {initialProbeLoading ? (
                  <Skeleton className="size-2 shrink-0 rounded-full" />
                ) : (
                  <span
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      overallDotClass,
                    )}
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-foreground">
                    服务端
                  </div>
                  <div className="truncate font-mono text-[12px] tabular-nums text-muted-foreground">
                    {`${health?.runtime ?? "bun"} · role=${health?.role ?? "all"} · storage=${health?.storageMode ?? "postgres"}`}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                {initialProbeLoading ? (
                  <>
                    <Skeleton className="h-4 w-12" />
                    <Skeleton className="h-5 w-14 rounded-[6px]" />
                  </>
                ) : (
                  <>
                    <code className="font-mono text-[12px] tabular-nums text-muted-foreground">
                      v{health?.version ?? "0.1.0"}
                    </code>
                    <Badge
                      variant={
                        !health
                          ? healthError
                            ? "destructive"
                            : "secondary"
                          : health.status === "ok"
                            ? "success"
                            : "warning"
                      }
                    >
                      {!health
                        ? healthError
                          ? "异常"
                          : "检测中"
                        : health.status === "ok"
                          ? "就绪"
                          : "降级"}
                    </Badge>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <ProbeTile
                label="PostgreSQL 数据库"
                description="核心元数据、RBAC 权限、同步任务与检索索引存储。"
                probe={health?.checks?.database}
                loading={initialProbeLoading}
                fallbackText="等待探针"
              />
              <ProbeTile
                label="Redis"
                description="分布式队列、速率限制与热数据缓存（未配置时自动回退本地内存）。"
                probe={health?.checks?.redis}
                loading={initialProbeLoading}
                fallbackText={
                  health?.checks?.redis?.configured === false
                    ? "本地内存缓存"
                    : "等待探针"
                }
              />
              <ProbeTile
                label="文档解析服务"
                description="PDF / DOCX / XLSX / PPTX 多格式文档结构化解析服务。"
                probe={health?.checks?.docreader}
                loading={initialProbeLoading}
                fallbackText={
                  health?.checks?.docreader?.ok !== false &&
                  health?.checks?.docreader?.detail
                    ? health.checks.docreader.detail
                    : "内联解析回退可用"
                }
              />
              <ProbeTile
                label="对象存储"
                description={
                  health?.checks?.objectStore?.backend
                    ? `${health.checks.objectStore.backend}${health.checks.objectStore.bucket ? ` (${health.checks.objectStore.bucket})` : ""}`
                    : "local filesystem"
                }
                probe={health?.checks?.objectStore}
                loading={initialProbeLoading}
                fallbackText=""
              />
            </div>
          </div>
        </PageSettingSection>

        <form onSubmit={handleSave}>
          <PageSettingSection
            title="当前浏览器连接"
            description="连接设置仅对当前浏览器生效。默认使用登录会话，调试时可改用 API 密钥。"
            actions={
              <>
                {isDirty && <Badge variant="warning">未保存修改</Badge>}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isDefaultDraft}
                  onClick={() => {
                    setApiKey("");
                    setEndpointPreset("same-origin");
                    setCustomUrl("");
                  }}
                >
                  恢复默认
                </Button>
                <Button type="submit" size="xs" disabled={!isDirty}>
                  <Check size={12} aria-hidden="true" />
                  保存连接配置
                </Button>
              </>
            }
          >
            <PageSettingRow
              label="当前认证模式"
              description={activeAuthMode.detail}
            >
              <div className="flex flex-wrap items-center justify-end gap-2">
                {status && (
                  <span className="text-[12px] text-muted-foreground">
                    {status.authRequired ? "强制鉴权已开启" : "免登模式"}
                  </span>
                )}
                <Badge variant={activeAuthMode.variant}>
                  <ShieldCheck size={11} aria-hidden="true" />
                  {activeAuthMode.label}
                </Badge>
              </div>
            </PageSettingRow>

            <PageSettingRow
              label="服务端接入方式"
              description="默认使用同源代理；跨环境联调时可选择本地网关或自定义地址。"
              align="start"
            >
              <div className="flex flex-col gap-2.5">
                <Select
                  items={SERVER_ENDPOINT_ITEMS}
                  value={endpointPreset}
                  onValueChange={(val) => {
                    if (
                      val === "same-origin" ||
                      val === "local-gateway" ||
                      val === "custom"
                    ) {
                      setEndpointPreset(val);
                    }
                  }}
                >
                  <SelectTrigger
                    aria-label="服务端接入方式"
                    className="max-w-[260px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SERVER_ENDPOINT_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {endpointPreset === "custom" && (
                  <Input
                    aria-label="自定义服务端地址"
                    type="url"
                    value={customUrl}
                    onValueChange={setCustomUrl}
                    placeholder="https://api.example.com"
                    required
                  />
                )}
              </div>
            </PageSettingRow>

            <PageSettingRow
              label="高级开发调试"
              description="仅用于验证指定 API 密钥权限或跨环境联调；留空时自动使用当前登录会话。"
              align="start"
            >
              <Collapsible
                open={advancedAuthOpen}
                onOpenChange={setAdvancedAuthOpen}
                className="border-0 bg-transparent"
              >
                <CollapsibleTrigger className="justify-between rounded-[6px] px-0 py-1.5 text-[12.5px] font-medium text-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] hover:bg-transparent hover:text-accent-foreground">
                  <span>
                    手动 API 密钥覆盖
                    {hasApiKeyOverride ? "（已启用）" : "（未启用）"}
                  </span>
                  <ChevronDown
                    size={14}
                    className={cn(
                      "shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                      advancedAuthOpen && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel className="flex flex-col gap-2.5 border-t-0 bg-transparent px-0 pt-2 pb-0">
                  <InputGroup>
                    <Input
                      aria-label="手动 API 密钥覆盖"
                      type={apiKeyVisible ? "text" : "password"}
                      data-agent-secret
                      value={apiKey}
                      onValueChange={setApiKey}
                      placeholder="留空则使用默认登录会话认证"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="-mr-1 size-6 rounded-[6px] text-muted-foreground hover:text-foreground"
                      aria-label={apiKeyVisible ? "隐藏密钥" : "显示密钥"}
                      onClick={() => setApiKeyVisible((prev) => !prev)}
                    >
                      {apiKeyVisible ? (
                        <EyeOff size={14} aria-hidden="true" />
                      ) : (
                        <Eye size={14} aria-hidden="true" />
                      )}
                    </Button>
                  </InputGroup>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      填入后会附加 Authorization Bearer
                      请求头并覆盖当前会话，点击上方「保存连接配置」生效。
                    </span>
                    {apiKey.trim() && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-6 shrink-0 px-2 text-accent-foreground"
                        onClick={() => setApiKey("")}
                      >
                        清除输入
                      </Button>
                    )}
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </PageSettingRow>
          </PageSettingSection>
        </form>
      </PageSettingBody>
    </PageShell>
  );
}
