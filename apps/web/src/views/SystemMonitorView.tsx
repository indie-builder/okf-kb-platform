import { Activity, Check, ExternalLink, Plus, RefreshCw } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  ApiConfig,
  HealthCheckStatus,
  HealthReadyResponse,
  Workspace,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface SystemMonitorViewProps {
  config: ApiConfig;
  health: HealthReadyResponse | null;
  healthError: string | null;
  checkingHealth: boolean;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  onSaveConfig: (next: ApiConfig) => void;
  onRecheckHealth: () => void;
  onSelectWorkspace: (wsId: string) => void;
  onOpenCreateWorkspace: () => void;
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
  workspaces,
  activeWorkspaceId,
  onSaveConfig,
  onRecheckHealth,
  onSelectWorkspace,
  onOpenCreateWorkspace,
}: SystemMonitorViewProps) {
  const [apiKey, setApiKey] = useState(config.apiKey);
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
          <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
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
            title="API 端点与认证配置"
            description="配置当前浏览器控制台连接 OKF-KB 服务端时使用的 API Key 与接入方式。"
            actions={
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setApiKey("okf_dev_local_key");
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
              label="当前控制台 API Key"
              description="通过 Authorization Bearer 传递，可在「项目治理 → API 密钥」中签发。"
            >
              <Input
                aria-label="当前控制台 API Key"
                type="password"
                data-agent-secret
                value={apiKey}
                onValueChange={setApiKey}
                placeholder="okf_dev_local_key"
              />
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
          </PageSettingSection>
        </form>

        <PageSettingSection
          title={`项目空间 (${workspaces.length})`}
          description="所有多租户项目空间列表，可快速创建新项目或切换当前工作台上下文。"
          actions={
            <Button size="xs" onClick={onOpenCreateWorkspace}>
              <Plus size={13} aria-hidden="true" />
              新建项目
            </Button>
          }
        >
          <div className="divide-y divide-[#ECEEF2]">
            {workspaces.map((ws) => {
              const isCurrent = ws.id === activeWorkspaceId;
              return (
                <div
                  key={ws.id}
                  className="flex min-h-[52px] flex-wrap items-center justify-between gap-3 py-3 transition-colors duration-100 hover:bg-[#F8FAFC]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-[#0F0F10]">
                        {ws.name}
                      </span>
                      <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]">
                        {ws.id}
                      </code>
                    </div>
                    {ws.description && (
                      <div className="mt-0.5 truncate text-[12px] text-[#6B7280]">
                        {ws.description}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                      {formatRelativeTime(ws.updatedAt)}
                    </span>
                    {isCurrent ? (
                      <Badge variant="success">当前项目</Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => onSelectWorkspace(ws.id)}
                      >
                        切换进入
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </PageSettingSection>
      </PageSettingBody>
    </PageShell>
  );
}
