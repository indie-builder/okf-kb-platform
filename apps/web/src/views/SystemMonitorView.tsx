import {
  Activity,
  Check,
  ChevronDown,
  ExternalLink,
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/lib/auth-context";
import type {
  ApiConfig,
  HealthCheckStatus,
  HealthReadyResponse,
} from "@/types";

interface SystemMonitorViewProps {
  config: ApiConfig;
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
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

function ProbeStatusPill({ probe }: { probe?: HealthCheckStatus }) {
  if (!probe) return <Badge variant="secondary">未知</Badge>;
  if (probe.configured === false) {
    return <Badge variant="secondary">未配置</Badge>;
  }
  return probe.ok ? (
    <Badge variant="success">正常 Ready</Badge>
  ) : (
    <Badge variant="destructive">异常 Down</Badge>
  );
}

export function SystemMonitorView({
  config,
  health,
  healthError,
  checkingHealth,
  onSaveConfig,
  onRecheckHealth,
}: SystemMonitorViewProps) {
  const { status, principal, user } = useAuth();
  const [apiKey, setApiKey] = useState(config.apiKey);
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

  const hasApiKeyOverride = Boolean(config.apiKey.trim());
  const activeAuthMode = hasApiKeyOverride
    ? {
        label: "API Key Override",
        variant: "warning" as const,
        detail: "已启用手动 API Key 覆盖，优先于浏览器 Cookie 会话。",
      }
    : principal?.kind === "session"
      ? {
          label: "Session Cookie",
          variant: "success" as const,
          detail: user
            ? `当前通过 HttpOnly 会话 Cookie 认证（${user.email}）。`
            : "当前通过 HttpOnly 会话 Cookie 认证。",
        }
      : principal?.kind === "dev_fallback"
        ? {
            label: "Dev Fallback",
            variant: "accent" as const,
            detail:
              "服务端未开启强制鉴权（AUTH_REQUIRED=false），自动以本地开发身份访问。",
          }
        : principal?.kind === "api_key"
          ? {
              label: "API Key Override",
              variant: "warning" as const,
              detail: "当前通过 API Key 凭据认证。",
            }
          : {
              label: "未认证",
              variant: "secondary" as const,
              detail: "尚未建立有效认证凭据。",
            };

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    onSaveConfig({ apiKey: apiKey.trim(), serverUrl: resolvedServerUrl });
  };

  return (
    <PageShell>
      <PageHeader
        icon={<Activity size={16} />}
        title="系统与监控"
        meta={
          health ? (
            <Badge variant={health.status === "ok" ? "success" : "warning"}>
              {health.status === "ok" ? "运行正常" : "部分降级"}
            </Badge>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              render={
                <a href={docsUrl} target="_blank" rel="noopener noreferrer" />
              }
            >
              <ExternalLink size={13} aria-hidden="true" />
              OpenAPI (/docs)
            </Button>
            <Button
              variant="outline"
              size="sm"
              render={
                <a
                  href={openApiUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              openapi.json
            </Button>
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
          </>
        }
      />

      <PageSettingBody>
        {healthError && (
          <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
            服务端探针异常：{healthError}
          </div>
        )}

        <PageSettingSection
          title="子系统就绪探针 (/health/ready)"
          description="实时检测核心运行时、关系数据库、缓存、文档解析服务及对象存储的就绪状态与响应延迟。"
        >
          <PageSettingRow
            label="Server Runtime"
            description={`${health?.runtime ?? "bun"} · role=${health?.role ?? "all"} · storage=${health?.storageMode ?? "sqlite"}`}
          >
            <div className="flex items-center justify-end gap-3">
              <code className="font-mono text-[12px] text-[#6B7280]">
                v{health?.version ?? "0.1.0"}
              </code>
              <Badge
                variant={
                  !health
                    ? "secondary"
                    : health.status === "ok"
                      ? "success"
                      : "warning"
                }
              >
                {!health
                  ? "检测中"
                  : health.status === "ok"
                    ? "正常 Ready"
                    : "部分降级"}
              </Badge>
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="Database"
            description="核心元数据、RBAC 权限、同步任务与检索索引存储。"
          >
            <div className="flex items-center justify-end gap-3">
              <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                {health?.checks?.database?.latencyMs !== undefined
                  ? `${Math.round(health.checks.database.latencyMs)} ms`
                  : "等待探针"}
              </span>
              <ProbeStatusPill probe={health?.checks?.database} />
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="Redis"
            description="分布式队列、速率限制与热数据缓存（未配置时自动回退本地内存）。"
          >
            <div className="flex items-center justify-end gap-3">
              <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                {health?.checks?.redis?.latencyMs !== undefined
                  ? `${Math.round(health.checks.redis.latencyMs)} ms`
                  : health?.checks?.redis?.configured === false
                    ? "本地内存缓存"
                    : "等待探针"}
              </span>
              <ProbeStatusPill probe={health?.checks?.redis} />
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="Python Docreader"
            description="PDF / DOCX / XLSX / PPTX 多格式文档结构化解析服务。"
          >
            <div className="flex items-center justify-end gap-3">
              <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                {health?.checks?.docreader?.latencyMs !== undefined
                  ? `${Math.round(health.checks.docreader.latencyMs)} ms`
                  : health?.checks?.docreader?.detail || "内联解析回退可用"}
              </span>
              <ProbeStatusPill probe={health?.checks?.docreader} />
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="ObjectStore"
            description={
              health?.checks?.objectStore?.backend
                ? `${health.checks.objectStore.backend}${health.checks.objectStore.bucket ? ` (${health.checks.objectStore.bucket})` : ""}`
                : "local filesystem"
            }
          >
            <div className="flex items-center justify-end gap-3">
              <ProbeStatusPill probe={health?.checks?.objectStore} />
            </div>
          </PageSettingRow>
        </PageSettingSection>

        <form onSubmit={handleSave}>
          <PageSettingSection
            title="认证状态与控制台连接"
            description="控制台默认使用安全会话 Cookie 通信；仅在本地联调或排查特定密钥权限时需手动覆盖 API Key。"
            actions={
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setApiKey("");
                    setEndpointPreset("same-origin");
                    setCustomUrl("");
                  }}
                >
                  恢复默认
                </Button>
                <Button type="submit" size="xs">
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
                  <span className="font-mono text-[11.5px] text-[#6B7280]">
                    {status.authRequired
                      ? "AUTH_REQUIRED=true"
                      : "AUTH_REQUIRED=false"}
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
              description="仅用于验证指定 API Key 权限或跨环境联调；留空时自动使用 Cookie 会话。"
              align="start"
            >
              <Collapsible
                open={advancedAuthOpen}
                onOpenChange={setAdvancedAuthOpen}
              >
                <CollapsibleTrigger className="justify-between py-2 text-[12.5px] font-medium text-[#0F0F10]">
                  <span>
                    手动 API Key 覆盖
                    {hasApiKeyOverride ? "（已启用）" : "（未启用）"}
                  </span>
                  <ChevronDown
                    size={14}
                    className={
                      advancedAuthOpen
                        ? "rotate-180 transition-transform"
                        : "transition-transform"
                    }
                    aria-hidden="true"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel className="flex flex-col gap-2.5 py-3">
                  <Input
                    aria-label="手动 API Key 覆盖"
                    type="password"
                    data-agent-secret
                    value={apiKey}
                    onValueChange={setApiKey}
                    placeholder="留空则使用默认 Cookie 会话认证"
                  />
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#6B7280]">
                    <span>
                      填入后会附加 Authorization Bearer 请求头并覆盖当前会话。
                    </span>
                    {apiKey.trim() && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-6 shrink-0 px-2 text-[#1B5FD6]"
                        onClick={() => {
                          setApiKey("");
                          onSaveConfig({
                            apiKey: "",
                            serverUrl: resolvedServerUrl,
                          });
                        }}
                      >
                        清除覆盖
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
