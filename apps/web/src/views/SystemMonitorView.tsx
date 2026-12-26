import {
  Activity,
  Check,
  Database,
  ExternalLink,
  FolderKanban,
  HardDrive,
  Plus,
  RefreshCw,
  Server,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createWorkspace } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  sidebarToggle?: React.ReactNode;
  onSaveConfig: (next: ApiConfig) => void;
  onRecheckHealth: () => void;
  onSelectWorkspace: (wsId: string) => void;
  onReloadWorkspaces: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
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
  sidebarToggle,
  onSaveConfig,
  onRecheckHealth,
  onSelectWorkspace,
  onReloadWorkspaces,
  onNotify,
}: SystemMonitorViewProps) {
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [serverUrl, setServerUrl] = useState(config.serverUrl);
  const [wsName, setWsName] = useState("");
  const [wsDesc, setWsDesc] = useState("");
  const [creatingWs, setCreatingWs] = useState(false);

  useEffect(() => {
    setApiKey(config.apiKey);
    setServerUrl(config.serverUrl);
  }, [config]);

  const baseOrigin = config.serverUrl.trim().replace(/\/+$/, "");
  const docsUrl = `${baseOrigin}/docs`;
  const openApiUrl = `${baseOrigin}/openapi.json`;

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    onSaveConfig({ apiKey: apiKey.trim(), serverUrl: serverUrl.trim() });
  };

  const handleCreateWs = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!wsName.trim()) return;
    setCreatingWs(true);
    try {
      const ws = await createWorkspace(config, {
        name: wsName.trim(),
        description: wsDesc.trim() || undefined,
      });
      setWsName("");
      setWsDesc("");
      await onReloadWorkspaces();
      onSelectWorkspace(ws.id);
      onNotify(`已新建项目「${ws.name}」`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "新建项目失败", "error");
    } finally {
      setCreatingWs(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border bg-card px-6 py-4 max-[860px]:px-4">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 shrink-0 max-[860px]:hidden">
              {sidebarToggle}
            </div>
            <div className="min-w-0">
              <h1 className="m-0 text-xl font-bold tracking-tight text-foreground">
                系统与监控
              </h1>
              <p className="m-0 mt-1 text-[13px] text-muted-foreground">
                实时观测 `/health/ready` 各子系统就绪探针、配置 API
                连接参数、查看 OpenAPI 3.1 接口文档及管理全部项目空间。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              render={
                <a href={docsUrl} target="_blank" rel="noopener noreferrer" />
              }
            >
              <ExternalLink size={13} aria-hidden="true" />
              OpenAPI Explorer (/docs)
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
                size={14}
                className={checkingHealth ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新健康探针
            </Button>
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 px-7 py-6 max-[860px]:px-4">
          {healthError && (
            <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
              服务端探针异常：{healthError}
            </div>
          )}

          <div className="grid grid-cols-5 gap-3.5 max-[1180px]:grid-cols-2 max-[640px]:grid-cols-1">
            <Card className="gap-2 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Server Role</span>
                <Server
                  size={14}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
              </div>
              <div className="font-mono text-sm font-semibold text-foreground">
                {health?.runtime ?? "bun"} · {health?.role ?? "all"}
              </div>
              <div className="font-mono text-xs text-muted-foreground">
                {health?.storageMode ?? "sqlite"} · v
                {health?.version ?? "0.1.0"}
              </div>
            </Card>

            <Card className="gap-2 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Database</span>
                <Database
                  size={14}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
              </div>
              <div>
                <ProbeStatusPill probe={health?.checks?.database} />
              </div>
              <div className="font-mono text-xs tabular-nums text-muted-foreground">
                {health?.checks?.database?.latencyMs !== undefined
                  ? `延迟 ${Math.round(health.checks.database.latencyMs)} ms`
                  : "等待探针"}
              </div>
            </Card>

            <Card className="gap-2 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Redis</span>
                <Activity
                  size={14}
                  className="text-[#00C352]"
                  aria-hidden="true"
                />
              </div>
              <div>
                <ProbeStatusPill probe={health?.checks?.redis} />
              </div>
              <div className="font-mono text-xs tabular-nums text-muted-foreground">
                {health?.checks?.redis?.latencyMs !== undefined
                  ? `延迟 ${Math.round(health.checks.redis.latencyMs)} ms`
                  : health?.checks?.redis?.configured === false
                    ? "本地内存缓存"
                    : "等待探针"}
              </div>
            </Card>

            <Card className="gap-2 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Python Docreader</span>
                <Server
                  size={14}
                  className="text-[#00C352]"
                  aria-hidden="true"
                />
              </div>
              <div>
                <ProbeStatusPill probe={health?.checks?.docreader} />
              </div>
              <div className="truncate font-mono text-xs tabular-nums text-muted-foreground">
                {health?.checks?.docreader?.latencyMs !== undefined
                  ? `延迟 ${Math.round(health.checks.docreader.latencyMs)} ms`
                  : health?.checks?.docreader?.detail || "内联解析回退可用"}
              </div>
            </Card>

            <Card className="gap-2 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>ObjectStore</span>
                <HardDrive
                  size={14}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
              </div>
              <div>
                <ProbeStatusPill probe={health?.checks?.objectStore} />
              </div>
              <div className="truncate font-mono text-xs text-muted-foreground">
                {health?.checks?.objectStore?.backend
                  ? `${health.checks.objectStore.backend}${health.checks.objectStore.bucket ? ` (${health.checks.objectStore.bucket})` : ""}`
                  : "local filesystem"}
              </div>
            </Card>
          </div>

          <div className="grid grid-cols-2 items-start gap-5 max-[1120px]:grid-cols-1">
            <Card>
              <CardHeader>
                <CardTitle>API 端点与认证配置</CardTitle>
              </CardHeader>
              <CardContent>
                <form className="flex flex-col gap-3.5" onSubmit={handleSave}>
                  <Field name="sysApiKey">
                    <FieldLabel>当前控制台 API Key</FieldLabel>
                    <Input
                      type="password"
                      data-agent-secret
                      value={apiKey}
                      onValueChange={setApiKey}
                      placeholder="okf_dev_local_key"
                    />
                  </Field>
                  <Field name="sysServerUrl">
                    <FieldLabel>
                      服务端地址覆盖（留空默认同源 / Vite 代理）
                    </FieldLabel>
                    <Input
                      value={serverUrl}
                      onValueChange={setServerUrl}
                      placeholder="http://localhost:3100"
                    />
                  </Field>
                  <div className="flex justify-end gap-2">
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
                      保存连接配置
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="inline-flex items-center gap-2">
                  <FolderKanban size={15} aria-hidden="true" />
                  <CardTitle>全部项目空间 ({workspaces.length})</CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={handleCreateWs}
                >
                  <Input
                    aria-label="新项目名称"
                    className="min-w-[160px] flex-1"
                    value={wsName}
                    onValueChange={setWsName}
                    placeholder="新项目名称（如 支付网关研发部）"
                    required
                  />
                  <Input
                    aria-label="新项目描述"
                    className="min-w-[160px] flex-1"
                    value={wsDesc}
                    onValueChange={setWsDesc}
                    placeholder="项目描述（可选）"
                  />
                  <Button type="submit" size="sm" disabled={creatingWs}>
                    <Plus size={14} aria-hidden="true" />
                    新建项目
                  </Button>
                </form>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>项目名称</TableHead>
                      <TableHead>ID</TableHead>
                      <TableHead>更新时间</TableHead>
                      <TableHead className="text-right">切换</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {workspaces.map((ws) => {
                      const isCurrent = ws.id === activeWorkspaceId;
                      return (
                        <TableRow key={ws.id}>
                          <TableCell>
                            <div className="font-semibold text-foreground">
                              {ws.name}
                            </div>
                            {ws.description && (
                              <div className="text-xs text-muted-foreground">
                                {ws.description}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {ws.id}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                            {formatRelativeTime(ws.updatedAt)}
                          </TableCell>
                          <TableCell className="text-right">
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
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
