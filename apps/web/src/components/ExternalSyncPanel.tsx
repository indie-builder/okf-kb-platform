import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cloud,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plug,
  RefreshCw,
  ScrollText,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  browseSyncResources,
  createSyncConnection,
  deleteSyncConnection,
  listConnectorPlugins,
  listSyncConnections,
  listSyncLogs,
  runSyncConnection,
  testSyncConnection,
  testSyncConnectionDraft,
  updateSyncConnection,
} from "@/api";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Pagination,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ConnectorConfigField,
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  ExternalResourceItem,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
  KnowledgeBase,
  PaginationMeta,
  SyncConnectionListResponse,
  SyncMode,
  SyncRunLog,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface ExternalSyncPanelProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onSyncCompleted: (spawnedCompileJob: boolean) => void;
  onConnectionsCountChange?: (count: number) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type FieldFormValue = string | boolean;

const SCHEDULE_PRESETS = [
  { value: "manual", label: "仅手动" },
  { value: "every:15m", label: "每 15 分钟" },
  { value: "every:1h", label: "每小时" },
  { value: "every:6h", label: "每 6 小时" },
  { value: "every:24h", label: "每天" },
  { value: "custom", label: "自定义周期" },
];

const KNOWN_PRESET_VALUES = new Set(
  SCHEDULE_PRESETS.map((p) => p.value).filter(
    (v) => v !== "manual" && v !== "custom",
  ),
);

const CATEGORY_LABELS: Record<ConnectorPluginCategory, string> = {
  git: "代码仓库",
  docs: "协同文档",
  "cloud-drive": "云盘知识",
  custom: "自定义插件",
};

function CategoryIcon({ category }: { category: ConnectorPluginCategory }) {
  if (category === "git") {
    return (
      <GitBranch size={16} className="text-[#3782FF]" aria-hidden="true" />
    );
  }
  if (category === "docs") {
    return <FileText size={16} className="text-[#00C352]" aria-hidden="true" />;
  }
  if (category === "cloud-drive") {
    return <Cloud size={16} className="text-[#3782FF]" aria-hidden="true" />;
  }
  return <Plug size={16} className="text-[#3782FF]" aria-hidden="true" />;
}

function buildInitialFieldValues(
  plugin: ConnectorPluginManifest,
  editing?: ExternalSyncConnection | null,
): Record<string, FieldFormValue> {
  const out: Record<string, FieldFormValue> = {};
  const summary: Record<string, unknown> = editing?.configSummary ?? {};
  for (const field of plugin.configFields) {
    if (field.type === "secret") {
      out[field.key] = "";
      continue;
    }
    const existing = summary[field.key];
    if (existing !== undefined && existing !== null) {
      if (field.type === "boolean") {
        out[field.key] = Boolean(existing);
      } else if (field.type === "string-list" && Array.isArray(existing)) {
        out[field.key] = existing
          .filter(
            (item): item is string | number =>
              typeof item === "string" || typeof item === "number",
          )
          .map((item) => String(item))
          .join("\n");
      } else if (
        typeof existing === "string" ||
        typeof existing === "number" ||
        typeof existing === "boolean"
      ) {
        out[field.key] = String(existing);
      } else {
        out[field.key] = "";
      }
      continue;
    }
    if (field.type === "boolean") {
      out[field.key] =
        typeof field.defaultValue === "boolean" ? field.defaultValue : false;
    } else if (field.defaultValue !== undefined) {
      out[field.key] = String(field.defaultValue);
    } else if (field.type === "select" && field.options?.[0]) {
      out[field.key] = field.options[0].value;
    } else {
      out[field.key] = "";
    }
  }
  return out;
}

function serializeConfigFields(
  plugin: ConnectorPluginManifest,
  values: Record<string, FieldFormValue>,
  isEdit: boolean,
): ExternalSyncConfigInput {
  const out: ExternalSyncConfigInput = {};
  for (const field of plugin.configFields) {
    const raw = values[field.key];
    if (field.type === "boolean") {
      out[field.key] = Boolean(raw);
      continue;
    }
    const str = typeof raw === "string" ? raw.trim() : "";
    if (field.type === "string-list") {
      const list = str
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) {
        out[field.key] = list;
      }
      continue;
    }
    if (field.type === "secret" && isEdit && !str) {
      continue;
    }
    if (str) {
      out[field.key] = str;
    }
  }
  return out;
}

function summarizeConnectionTarget(conn: ExternalSyncConnection): string[] {
  const summary = conn.configSummary;
  const parts: string[] = [];
  const owner = typeof summary.owner === "string" ? summary.owner : "";
  const repo = typeof summary.repo === "string" ? summary.repo : "";
  if (owner && repo) {
    parts.push(`${owner}/${repo}`);
  } else if (repo) {
    parts.push(repo);
  }
  if (
    typeof summary.projectId === "string" ||
    typeof summary.projectId === "number"
  ) {
    parts.push(`project:${String(summary.projectId)}`);
  }
  if (typeof summary.branch === "string" && summary.branch) {
    parts.push(`@${summary.branch}`);
  }
  if (typeof summary.spaceId === "string" && summary.spaceId) {
    parts.push(`space:${summary.spaceId}`);
  }
  if (typeof summary.folderToken === "string" && summary.folderToken) {
    parts.push(`folder:${summary.folderToken}`);
  }
  if (typeof summary.baseUrl === "string" && summary.baseUrl) {
    parts.push(summary.baseUrl);
  }
  if (parts.length === 0) {
    for (const [key, val] of Object.entries(summary)) {
      if (key === "hasToken" || key === "hasAppSecret") continue;
      if (typeof val === "string" && val.trim()) {
        parts.push(`${key}: ${val}`);
      } else if (Array.isArray(val) && val.length > 0) {
        parts.push(`${key}: ${val.length} 项`);
      }
      if (parts.length >= 3) break;
    }
  }
  return parts;
}

function extractLastSyncCounts(
  summary: Record<string, unknown> | null,
): { added: number; updated: number; deleted: number } | null {
  if (!summary) return null;
  const added =
    typeof summary.itemsAdded === "number"
      ? summary.itemsAdded
      : typeof summary.added === "number"
        ? summary.added
        : null;
  const updated =
    typeof summary.itemsUpdated === "number"
      ? summary.itemsUpdated
      : typeof summary.updated === "number"
        ? summary.updated
        : null;
  const deleted =
    typeof summary.itemsDeleted === "number"
      ? summary.itemsDeleted
      : typeof summary.deleted === "number"
        ? summary.deleted
        : null;
  if (added === null && updated === null && deleted === null) return null;
  return {
    added: added ?? 0,
    updated: updated ?? 0,
    deleted: deleted ?? 0,
  };
}

function formatScheduleLabel(schedule: string | null): string {
  if (!schedule) return "仅手动";
  const preset = SCHEDULE_PRESETS.find((p) => p.value === schedule);
  return preset ? preset.label : `Cron: ${schedule}`;
}

export function ExternalSyncPanel({
  config,
  kb,
  onSyncCompleted,
  onConnectionsCountChange,
  onNotify,
}: ExternalSyncPanelProps) {
  const [plugins, setPlugins] = useState<ConnectorPluginManifest[]>([]);
  const [connections, setConnections] = useState<ExternalSyncConnection[]>([]);
  const [connPagination, setConnPagination] = useState<
    PaginationMeta | undefined
  >(undefined);
  const [connPage, setConnPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [activePlugin, setActivePlugin] =
    useState<ConnectorPluginManifest | null>(null);
  const [editingConn, setEditingConn] = useState<ExternalSyncConnection | null>(
    null,
  );
  const [connName, setConnName] = useState("");
  const [fieldValues, setFieldValues] = useState<
    Record<string, FieldFormValue>
  >({});
  const [syncMode, setSyncMode] = useState<SyncMode>("incremental");
  const [schedulePreset, setSchedulePreset] = useState("manual");
  const [customSchedule, setCustomSchedule] = useState("");
  const [autoCompile, setAutoCompile] = useState(true);
  const [syncDeletions, setSyncDeletions] = useState(false);
  const [saving, setSaving] = useState(false);

  const [testingDraft, setTestingDraft] = useState(false);
  const [draftTestResult, setDraftTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const [browsing, setBrowsing] = useState(false);
  const [browseItems, setBrowseItems] = useState<ExternalResourceItem[]>([]);
  const [browseParentTrail, setBrowseParentTrail] = useState<
    Array<{ id?: string; label: string }>
  >([]);
  const [browseError, setBrowseError] = useState<string | null>(null);

  const [runningConnId, setRunningConnId] = useState<string | null>(null);
  const [testingConnId, setTestingConnId] = useState<string | null>(null);
  const [togglingConnId, setTogglingConnId] = useState<string | null>(null);
  const [pendingDeleteConn, setPendingDeleteConn] =
    useState<ExternalSyncConnection | null>(null);

  const [logsDrawerOpen, setLogsDrawerOpen] = useState(false);
  const [logsConn, setLogsConn] = useState<ExternalSyncConnection | null>(null);
  const [logs, setLogs] = useState<SyncRunLog[]>([]);
  const [logsPagination, setLogsPagination] = useState<
    PaginationMeta | undefined
  >(undefined);
  const [logsPage, setLogsPage] = useState(1);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const onConnectionsCountChangeRef = useRef(onConnectionsCountChange);
  onConnectionsCountChangeRef.current = onConnectionsCountChange;

  const pluginById = useMemo(
    () => new Map(plugins.map((p) => [p.id, p])),
    [plugins],
  );

  const loadData = useCallback(
    async (targetPage = connPage) => {
      setLoading(true);
      try {
        const [pluginList, connRes] = await Promise.all([
          listConnectorPlugins(config).catch(
            (): ConnectorPluginManifest[] => [],
          ),
          listSyncConnections(config, kb.id, {
            page: targetPage,
            pageSize: 12,
          }).catch((): SyncConnectionListResponse => ({ connections: [] })),
        ]);
        setPlugins(pluginList);
        setConnections(connRes.connections);
        setConnPagination(connRes.pagination);
        onConnectionsCountChangeRef.current?.(
          connRes.pagination?.total ?? connRes.connections.length,
        );
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "加载外部同步平台失败",
          "error",
        );
      } finally {
        setLoading(false);
      }
    },
    [config, kb.id, connPage, onNotify],
  );

  useEffect(() => {
    void loadData(connPage);
  }, [loadData, connPage]);

  const openCreateDialog = (plugin: ConnectorPluginManifest) => {
    setActivePlugin(plugin);
    setEditingConn(null);
    setConnName(`${plugin.name} 同步`);
    setFieldValues(buildInitialFieldValues(plugin));
    setSyncMode(plugin.capabilities.incremental ? "incremental" : "full");
    setSchedulePreset("manual");
    setCustomSchedule("");
    setAutoCompile(true);
    setSyncDeletions(false);
    setDraftTestResult(null);
    setBrowseItems([]);
    setBrowseParentTrail([]);
    setBrowseError(null);
    setDialogOpen(true);
  };

  const openEditDialog = (conn: ExternalSyncConnection) => {
    const plugin = pluginById.get(conn.type);
    if (!plugin) {
      onNotify(`未找到插件「${conn.type}」的配置定义`, "error");
      return;
    }
    setActivePlugin(plugin);
    setEditingConn(conn);
    setConnName(conn.name);
    setFieldValues(buildInitialFieldValues(plugin, conn));
    setSyncMode(conn.syncMode);
    if (!conn.syncSchedule) {
      setSchedulePreset("manual");
      setCustomSchedule("");
    } else if (KNOWN_PRESET_VALUES.has(conn.syncSchedule)) {
      setSchedulePreset(conn.syncSchedule);
      setCustomSchedule("");
    } else {
      setSchedulePreset("custom");
      setCustomSchedule(conn.syncSchedule);
    }
    setAutoCompile(conn.autoCompile);
    setSyncDeletions(conn.syncDeletions);
    setDraftTestResult(null);
    setBrowseItems([]);
    setBrowseParentTrail([]);
    setBrowseError(null);
    setDialogOpen(true);
  };

  const resolveEffectiveSchedule = (): string | null => {
    if (schedulePreset === "manual") return null;
    if (schedulePreset === "custom") {
      const trimmed = customSchedule.trim();
      return trimmed || null;
    }
    return schedulePreset;
  };

  const handleTestDraft = async () => {
    if (!activePlugin) return;
    setTestingDraft(true);
    setDraftTestResult(null);
    try {
      const serialized = serializeConfigFields(
        activePlugin,
        fieldValues,
        editingConn !== null,
      );
      const res = await testSyncConnectionDraft(config, kb.id, {
        type: activePlugin.id,
        config: serialized,
      });
      setDraftTestResult({
        ok: res.ok,
        message:
          res.message || (res.ok ? "连接测试通过，认证有效" : "连接测试失败"),
      });
    } catch (err) {
      setDraftTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "连接测试请求失败",
      });
    } finally {
      setTestingDraft(false);
    }
  };

  const handleBrowse = async (parentId?: string, parentLabel?: string) => {
    if (!activePlugin) return;
    setBrowsing(true);
    setBrowseError(null);
    try {
      const serialized = serializeConfigFields(
        activePlugin,
        fieldValues,
        editingConn !== null,
      );
      const res = await browseSyncResources(config, kb.id, {
        type: activePlugin.id,
        config: serialized,
        ...(parentId ? { parentId } : {}),
      });
      setBrowseItems(res.items);
      if (!parentId) {
        setBrowseParentTrail([{ label: "根目录" }]);
      } else if (parentLabel) {
        setBrowseParentTrail((prev) => [
          ...prev,
          { id: parentId, label: parentLabel },
        ]);
      }
    } catch (err) {
      setBrowseError(
        err instanceof Error
          ? err.message
          : "浏览远端资源失败，请先填好认证凭据",
      );
    } finally {
      setBrowsing(false);
    }
  };

  const applyBrowsedResource = (item: ExternalResourceItem) => {
    if (!activePlugin) return;
    const keys = new Set(activePlugin.configFields.map((f) => f.key));
    setFieldValues((prev) => {
      const next = { ...prev };
      if (item.kind === "repo") {
        const pair = (item.path || item.name).split("/").filter(Boolean);
        if (keys.has("owner") && keys.has("repo") && pair.length >= 2) {
          next.owner = pair[0];
          next.repo = pair[1];
        } else if (keys.has("repo")) {
          next.repo = item.name;
        } else if (keys.has("projectId")) {
          next.projectId = item.id;
        }
      } else if (item.kind === "project") {
        if (keys.has("projectId")) next.projectId = item.id;
      } else if (item.kind === "space") {
        if (keys.has("spaceId")) next.spaceId = item.id;
      } else if (item.kind === "folder") {
        if (keys.has("folderToken")) next.folderToken = item.id;
        else if (keys.has("pathPrefixes")) {
          const existing =
            typeof prev.pathPrefixes === "string"
              ? prev.pathPrefixes.trim()
              : "";
          next.pathPrefixes = existing
            ? `${existing}\n${item.path || item.id}`
            : item.path || item.id;
        }
      } else if (item.kind === "doc") {
        if (keys.has("documentIds")) {
          const existing =
            typeof prev.documentIds === "string" ? prev.documentIds.trim() : "";
          const list = existing
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (!list.includes(item.id)) list.push(item.id);
          next.documentIds = list.join("\n");
        }
      } else if (item.kind === "file" && keys.has("pathPrefixes")) {
        const existing =
          typeof prev.pathPrefixes === "string" ? prev.pathPrefixes.trim() : "";
        const list = existing
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const val = item.path || item.name;
        if (!list.includes(val)) list.push(val);
        next.pathPrefixes = list.join("\n");
      }
      return next;
    });
    onNotify(`已自动填入「${item.name}」`, "info");
  };

  const handleSaveConnection = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activePlugin || !connName.trim()) return;
    setSaving(true);
    try {
      const serialized = serializeConfigFields(
        activePlugin,
        fieldValues,
        editingConn !== null,
      );
      const syncSchedule = resolveEffectiveSchedule();
      if (editingConn) {
        await updateSyncConnection(config, kb.id, editingConn.id, {
          name: connName.trim(),
          config: Object.keys(serialized).length > 0 ? serialized : undefined,
          syncMode,
          syncSchedule,
          autoCompile,
          syncDeletions,
        });
        onNotify(`已更新同步连接「${connName.trim()}」`, "success");
      } else {
        await createSyncConnection(config, kb.id, {
          name: connName.trim(),
          type: activePlugin.id,
          config: serialized,
          syncMode,
          syncSchedule,
          autoCompile,
          syncDeletions,
        });
        onNotify(
          `已接入 ${activePlugin.name} 连接「${connName.trim()}」`,
          "success",
        );
      }
      setDialogOpen(false);
      await loadData(1);
      setConnPage(1);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "保存同步连接失败",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRunSync = async (conn: ExternalSyncConnection) => {
    setRunningConnId(conn.id);
    try {
      const res = await runSyncConnection(config, kb.id, conn.id);
      const run = res.syncRun;
      const spawnedCompile = Boolean(res.compileJob || run.compileJobId);
      const summaryMsg = `+${run.itemsAdded} 新增 · ~${run.itemsUpdated} 更新 · -${run.itemsDeleted} 删除`;
      onNotify(
        spawnedCompile
          ? `「${conn.name}」同步完成（${summaryMsg}），已自动触发 OKF v0.3 编译`
          : `「${conn.name}」同步完成（${summaryMsg}）`,
        "success",
      );
      await loadData(connPage);
      onSyncCompleted(spawnedCompile);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "执行外部同步失败",
        "error",
      );
    } finally {
      setRunningConnId(null);
    }
  };

  const handleTestExisting = async (conn: ExternalSyncConnection) => {
    setTestingConnId(conn.id);
    try {
      const res = await testSyncConnection(config, kb.id, conn.id);
      onNotify(
        res.ok
          ? `「${conn.name}」连接正常：${res.message ?? "认证有效"}`
          : `「${conn.name}」连接异常：${res.message ?? "请检查凭据"}`,
        res.ok ? "success" : "error",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "测试连接失败", "error");
    } finally {
      setTestingConnId(null);
    }
  };

  const handleToggleStatus = async (conn: ExternalSyncConnection) => {
    setTogglingConnId(conn.id);
    const nextStatus = conn.status === "paused" ? "active" : "paused";
    try {
      await updateSyncConnection(config, kb.id, conn.id, {
        status: nextStatus,
      });
      onNotify(
        nextStatus === "paused"
          ? `已暂停「${conn.name}」定时同步`
          : `已恢复「${conn.name}」同步状态`,
        "info",
      );
      await loadData(connPage);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "更新状态失败", "error");
    } finally {
      setTogglingConnId(null);
    }
  };

  const handleDeleteConn = async (conn: ExternalSyncConnection) => {
    try {
      await deleteSyncConnection(config, kb.id, conn.id);
      onNotify(`已删除同步连接「${conn.name}」`, "info");
      await loadData(connPage);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除连接失败", "error");
    }
  };

  const loadSyncLogs = useCallback(
    async (conn: ExternalSyncConnection, page: number) => {
      setLoadingLogs(true);
      try {
        const res = await listSyncLogs(config, kb.id, conn.id, {
          page,
          pageSize: 15,
        });
        setLogs(res.logs);
        setLogsPagination(res.pagination);
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "加载同步日志失败",
          "error",
        );
      } finally {
        setLoadingLogs(false);
      }
    },
    [config, kb.id, onNotify],
  );

  const openLogsDrawer = (conn: ExternalSyncConnection) => {
    setLogsConn(conn);
    setLogsPage(1);
    setLogsDrawerOpen(true);
    void loadSyncLogs(conn, 1);
  };

  const handleCopyTraceId = async (traceId: string) => {
    try {
      await navigator.clipboard.writeText(traceId);
      onNotify(`已复制 traceId ${traceId.slice(0, 12)}`, "info");
    } catch {
      onNotify("复制失败，请手动复制", "error");
    }
  };

  const renderDynamicField = (field: ConnectorConfigField) => {
    const val = fieldValues[field.key];
    const isEdit = editingConn !== null;

    if (field.type === "boolean") {
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-foreground">
            <Checkbox
              checked={Boolean(val)}
              onCheckedChange={(checked) =>
                setFieldValues((prev) => ({
                  ...prev,
                  [field.key]: Boolean(checked),
                }))
              }
            />
            <span>{field.label}</span>
          </label>
          {field.helpText && (
            <p className="m-0 pl-6 text-xs text-muted-foreground">
              {field.helpText}
            </p>
          )}
        </div>
      );
    }

    if (field.type === "select" && field.options && field.options.length > 0) {
      const strVal = typeof val === "string" ? val : field.options[0].value;
      return (
        <Field key={field.key} name={`sync-${field.key}`}>
          <FieldLabel>
            {field.label}
            {field.required && <span className="ml-0.5 text-[#D92D20]">*</span>}
          </FieldLabel>
          <Select
            items={field.options}
            value={strVal}
            onValueChange={(next) => {
              if (typeof next === "string") {
                setFieldValues((prev) => ({ ...prev, [field.key]: next }));
              }
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {field.helpText && (
            <FieldDescription>{field.helpText}</FieldDescription>
          )}
        </Field>
      );
    }

    if (field.type === "string-list") {
      return (
        <Field key={field.key} name={`sync-${field.key}`}>
          <FieldLabel>
            {field.label}
            {field.required && <span className="ml-0.5 text-[#D92D20]">*</span>}
          </FieldLabel>
          <Textarea
            rows={2}
            className="font-mono text-xs"
            value={typeof val === "string" ? val : ""}
            onValueChange={(next) =>
              setFieldValues((prev) => ({ ...prev, [field.key]: next }))
            }
            placeholder={field.placeholder ?? "多个条目用逗号或换行分隔"}
            required={field.required}
          />
          {field.helpText && (
            <FieldDescription>{field.helpText}</FieldDescription>
          )}
        </Field>
      );
    }

    return (
      <Field key={field.key} name={`sync-${field.key}`}>
        <FieldLabel>
          {field.label}
          {field.required && !(field.type === "secret" && isEdit) && (
            <span className="ml-0.5 text-[#D92D20]">*</span>
          )}
        </FieldLabel>
        <Input
          type={
            field.type === "secret"
              ? "password"
              : field.type === "url"
                ? "url"
                : "text"
          }
          data-agent-secret={field.type === "secret" ? "" : undefined}
          value={typeof val === "string" ? val : ""}
          onValueChange={(next) =>
            setFieldValues((prev) => ({ ...prev, [field.key]: next }))
          }
          placeholder={
            field.type === "secret" && isEdit
              ? "留空则保持服务端已加密凭据不变"
              : field.placeholder
          }
          required={field.required && !(field.type === "secret" && isEdit)}
        />
        {field.helpText && (
          <FieldDescription>{field.helpText}</FieldDescription>
        )}
      </Field>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white">
      <div className="mx-auto flex w-full max-w-[920px] flex-col gap-9 px-8 py-7 max-[860px]:px-4 max-[860px]:py-5">
        <section className="flex flex-col">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#EAECEF] pb-3">
            <div className="min-w-0">
              <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                外部平台连接器插件 ({plugins.length})
              </h2>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                由服务端{" "}
                <code className="font-mono text-[11.5px]">
                  /api/v1/connectors/plugins
                </code>{" "}
                动态发现，支持增量拉取、凭据 AES-256-GCM 加密与同步后自动编译
                OKF v0.3。
              </p>
            </div>
            <Button
              variant="outline"
              size="xs"
              onClick={() => void loadData(connPage)}
              disabled={loading}
            >
              <RefreshCw
                size={12}
                className={loading ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新插件与连接
            </Button>
          </div>

          {loading && plugins.length === 0 ? (
            <div className="divide-y divide-[#ECEEF2]">
              {["p1", "p2", "p3", "p4"].map((id) => (
                <div
                  key={id}
                  className="flex h-[64px] animate-pulse items-center gap-4 py-3"
                >
                  <div className="size-8 rounded-lg bg-[#F3F4F6]" />
                  <div className="h-4 w-48 rounded bg-[#F3F4F6]" />
                  <div className="ml-auto h-7 w-20 rounded-lg bg-[#F3F4F6]" />
                </div>
              ))}
            </div>
          ) : plugins.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-[#6B7280]">
              当前服务端尚未注册外部平台连接器插件。
            </div>
          ) : (
            <div className="divide-y divide-[#ECEEF2]">
              {plugins.map((plugin) => (
                <div
                  key={plugin.id}
                  className="flex flex-wrap items-center justify-between gap-4 py-3.5 transition-colors duration-100 hover:bg-[#F8FAFC]"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-[#EAECEF] bg-[#FAFAFB]">
                      <CategoryIcon category={plugin.category} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                          {plugin.name}
                        </span>
                        <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]">
                          {plugin.uriScheme}://
                        </code>
                        <Badge variant="secondary">
                          {CATEGORY_LABELS[plugin.category]}
                        </Badge>
                        {plugin.capabilities.incremental && (
                          <Badge variant="accent">增量同步</Badge>
                        )}
                        {plugin.capabilities.browse && (
                          <Badge variant="secondary">浏览资源</Badge>
                        )}
                        {plugin.capabilities.deletions && (
                          <Badge variant="secondary">删除同步</Badge>
                        )}
                      </div>
                      <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#6B7280]">
                        {plugin.description}
                      </p>
                    </div>
                  </div>

                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0"
                    onClick={() => openCreateDialog(plugin)}
                  >
                    <Plug size={12} aria-hidden="true" />
                    接入
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col">
          <div className="flex items-end justify-between gap-3 border-b border-[#EAECEF] pb-3">
            <div>
              <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                已配置的同步连接 ({connPagination?.total ?? connections.length})
              </h2>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                按定时策略或手动触发增量拉取，同步完成后自动触发 OKF v0.3
                知识编译与证据校验。
              </p>
            </div>
          </div>

          {connections.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center text-[#6B7280]">
              <Plug size={20} aria-hidden="true" />
              <p className="m-0 text-[13px] font-medium text-[#0F0F10]">
                当前知识库尚未配置外部平台同步连接
              </p>
              <p className="m-0 max-w-md text-[12px]">
                点击上方任意连接器右侧的「接入」，即可定时增量同步代码仓或飞书/Lark
                知识空间，并自动编译为可验证的 OKF v0.3 文档。
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#ECEEF2]">
              {connections.map((conn) => {
                const plugin = pluginById.get(conn.type);
                const targets = summarizeConnectionTarget(conn);
                const counts = extractLastSyncCounts(conn.lastSyncSummary);
                const hasSecret =
                  conn.configSummary.hasToken ||
                  conn.configSummary.hasAppSecret;
                const isRunning = runningConnId === conn.id;
                const isTesting = testingConnId === conn.id;
                const isToggling = togglingConnId === conn.id;

                return (
                  <div
                    key={conn.id}
                    className="flex flex-col gap-2.5 py-4 transition-colors duration-100 hover:bg-[#F8FAFC]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                            {conn.name}
                          </span>
                          <Badge variant="accent">
                            {plugin?.name ?? conn.type}
                          </Badge>
                          <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]">
                            {plugin?.uriScheme ?? conn.type}://
                          </code>
                          <Badge
                            variant={
                              conn.status === "active"
                                ? "success"
                                : conn.status === "error"
                                  ? "destructive"
                                  : "secondary"
                            }
                          >
                            {conn.status === "active"
                              ? "运行中"
                              : conn.status === "paused"
                                ? "已暂停"
                                : "异常"}
                          </Badge>
                          <Badge variant="secondary">
                            <Clock size={11} aria-hidden="true" />
                            {formatScheduleLabel(conn.syncSchedule)}
                          </Badge>
                          {conn.autoCompile && (
                            <Badge variant="success">自动整理 OKF</Badge>
                          )}
                          {conn.syncDeletions && (
                            <Badge variant="secondary">同步删除</Badge>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#6B7280]">
                          {targets.map((seg) => (
                            <code
                              key={seg}
                              className="rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#0F0F10]"
                            >
                              {seg}
                            </code>
                          ))}
                          {hasSecret && (
                            <span className="inline-flex items-center gap-1 font-medium text-[#007A33]">
                              <KeyRound size={11} aria-hidden="true" />
                              已加密凭据
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={isRunning}
                          onClick={() => void handleRunSync(conn)}
                        >
                          {isRunning ? (
                            <Loader2
                              size={12}
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Play size={12} aria-hidden="true" />
                          )}
                          {isRunning ? "同步中..." : "立即同步并整理 OKF"}
                        </Button>

                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多同步操作 ${conn.name}`}
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              disabled={isTesting}
                              onSelect={() => void handleTestExisting(conn)}
                            >
                              <Wrench size={13} aria-hidden="true" />
                              {isTesting ? "测试中..." : "测试连接"}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => openLogsDrawer(conn)}
                            >
                              <ScrollText size={13} aria-hidden="true" />
                              同步日志
                            </DropdownMenuItem>
                            {plugin && (
                              <DropdownMenuItem
                                onSelect={() => openEditDialog(conn)}
                              >
                                <Pencil size={13} aria-hidden="true" />
                                编辑配置
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              disabled={isToggling}
                              onSelect={() => void handleToggleStatus(conn)}
                            >
                              {conn.status === "paused" ? (
                                <>
                                  <Play size={13} aria-hidden="true" />
                                  启用同步
                                </>
                              ) : (
                                <>
                                  <Pause size={13} aria-hidden="true" />
                                  暂停同步
                                </>
                              )}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setPendingDeleteConn(conn)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              删除连接
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#6B7280]">
                      <div className="flex flex-wrap items-center gap-3">
                        <span>
                          同步模式：
                          <span className="font-medium text-[#0F0F10]">
                            {conn.syncMode === "incremental"
                              ? "增量同步"
                              : "全量同步"}
                          </span>
                        </span>
                        <span>
                          最近同步：
                          <span className="font-mono tabular-nums text-[#0F0F10]">
                            {formatRelativeTime(conn.lastSyncAt ?? undefined)}
                          </span>
                        </span>
                        {conn.lastSyncStatus && (
                          <Badge
                            variant={
                              conn.lastSyncStatus === "success"
                                ? "success"
                                : conn.lastSyncStatus === "failed"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {conn.lastSyncStatus}
                          </Badge>
                        )}
                        {counts && (
                          <span className="font-mono tabular-nums text-[#0F0F10]">
                            +{counts.added} 新增 · ~{counts.updated} 更新 · -
                            {counts.deleted} 删除
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-[#9CA3AF]">
                        {conn.id}
                      </span>
                    </div>

                    {conn.errorMessage && (
                      <div className="flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                        <AlertTriangle
                          size={13}
                          className="mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{conn.errorMessage}</span>
                      </div>
                    )}
                  </div>
                );
              })}

              {connPagination && connPagination.totalPages > 1 && (
                <div className="flex items-center justify-between pt-4">
                  <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                    第 {connPagination.page} / {connPagination.totalPages} 页 ·
                    共 {connPagination.total} 条
                  </span>
                  <Pagination
                    aria-label="外部同步连接分页导航"
                    page={connPagination.page}
                    pageCount={connPagination.totalPages}
                    onPageChange={(next) => setConnPage(next)}
                  >
                    <PaginationList>
                      <PaginationItem>
                        <PaginationPrevious>上一页</PaginationPrevious>
                      </PaginationItem>
                      <PaginationItem>
                        <PaginationLink page={connPagination.page}>
                          {connPagination.page}
                        </PaginationLink>
                      </PaginationItem>
                      <PaginationItem>
                        <PaginationNext>下一页</PaginationNext>
                      </PaginationItem>
                    </PaginationList>
                  </Pagination>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogBackdrop />
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>
                {editingConn
                  ? `编辑同步连接 · ${activePlugin?.name ?? editingConn.type}`
                  : `接入 ${activePlugin?.name ?? "外部平台"}`}
              </DialogTitle>
              <DialogDescription>
                {activePlugin?.description ||
                  "配置外部平台认证与资源范围，凭据将通过 AES-256-GCM 加密存储。"}
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭同步连接配置弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          {activePlugin && (
            <form
              className="flex flex-col gap-3.5"
              onSubmit={handleSaveConnection}
            >
              <Field name="syncConnectionName">
                <FieldLabel>
                  连接名称<span className="ml-0.5 text-[#D92D20]">*</span>
                </FieldLabel>
                <Input
                  value={connName}
                  onValueChange={setConnName}
                  placeholder={`例如：${activePlugin.name} 核心研发文档`}
                  required
                />
              </Field>

              <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                {activePlugin.configFields.map((field) => (
                  <div
                    key={field.key}
                    className={cn(
                      (field.type === "string-list" ||
                        field.type === "boolean") &&
                        "col-span-full",
                    )}
                  >
                    {renderDynamicField(field)}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-background p-3">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={testingDraft}
                  onClick={() => void handleTestDraft()}
                >
                  {testingDraft ? (
                    <Loader2
                      size={12}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Wrench size={12} aria-hidden="true" />
                  )}
                  测试连接
                </Button>

                {activePlugin.capabilities.browse && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={browsing}
                    onClick={() => void handleBrowse()}
                  >
                    {browsing ? (
                      <Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <FolderOpen size={12} aria-hidden="true" />
                    )}
                    浏览资源树
                  </Button>
                )}

                <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                  URI 规范：{activePlugin.uriScheme}://
                </span>
              </div>

              {draftTestResult && (
                <div
                  className={cn(
                    "flex items-start gap-2 rounded-xl border px-3 py-2 text-xs",
                    draftTestResult.ok
                      ? "border-[#9be8ba] bg-[#E6F9EE] text-[#007A33]"
                      : "border-[#fecdca] bg-[#FEF3F2] text-[#B42318]",
                  )}
                >
                  {draftTestResult.ok ? (
                    <CheckCircle2
                      size={14}
                      className="mt-0.5 shrink-0 text-[#00C352]"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span>{draftTestResult.message}</span>
                </div>
              )}

              {browseError && (
                <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                  {browseError}
                </div>
              )}

              {browseItems.length > 0 && (
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 text-xs font-semibold text-foreground">
                      <FolderOpen
                        size={13}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span>远端资源列表 ({browseItems.length})</span>
                      {browseParentTrail.map((crumb, idx) => (
                        <span
                          key={`${crumb.id ?? "root"}-${idx}`}
                          className="inline-flex items-center gap-1 font-normal text-muted-foreground"
                        >
                          <ChevronRight size={11} aria-hidden="true" />
                          {crumb.label}
                        </span>
                      ))}
                    </div>
                    {browseParentTrail.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleBrowse()}
                      >
                        返回根目录
                      </Button>
                    )}
                  </div>
                  <div className="flex max-h-44 flex-col gap-1 overflow-y-auto">
                    {browseItems.map((item) => (
                      <div
                        key={`${item.kind}-${item.id}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="secondary">{item.kind}</Badge>
                            <span className="truncate font-medium text-foreground">
                              {item.name}
                            </span>
                          </div>
                          {item.path && (
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              {item.path}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {(item.kind === "space" ||
                            item.kind === "folder") && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={browsing}
                              onClick={() =>
                                void handleBrowse(item.id, item.name)
                              }
                            >
                              展开
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => applyBrowsedResource(item)}
                          >
                            选用
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <Separator />

              <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium text-foreground">
                    同步模式
                  </span>
                  <SegmentedControl
                    aria-label="外部平台同步模式"
                    value={syncMode}
                    onValueChange={(val) => {
                      if (val === "incremental" || val === "full") {
                        setSyncMode(val);
                      }
                    }}
                  >
                    <SegmentedControlItem value="incremental">
                      增量同步
                    </SegmentedControlItem>
                    <SegmentedControlItem value="full">
                      全量同步
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <Field name="syncSchedulePreset">
                  <FieldLabel>定时同步计划</FieldLabel>
                  <Select
                    items={SCHEDULE_PRESETS}
                    value={schedulePreset}
                    onValueChange={(val) => {
                      if (typeof val === "string" && val) {
                        setSchedulePreset(val);
                      }
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SCHEDULE_PRESETS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              {schedulePreset === "custom" && (
                <Field name="syncScheduleCustom">
                  <FieldLabel>自定义 5 位 Cron 表达式</FieldLabel>
                  <Input
                    className="font-mono"
                    value={customSchedule}
                    onValueChange={setCustomSchedule}
                    placeholder="0 */2 * * *"
                  />
                </Field>
              )}

              <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-background p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
                  <Checkbox
                    checked={autoCompile}
                    onCheckedChange={(checked) =>
                      setAutoCompile(Boolean(checked))
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-medium text-foreground">
                      同步后自动走 OKF v0.3 编译整理
                    </div>
                    <p className="m-0 text-xs text-muted-foreground">
                      检测到新增、变更或 Claims 漂移时，自动触发增量编译并更新
                      OKF 概念页、知识图谱与混合检索索引。
                    </p>
                  </div>
                </label>

                {activePlugin.capabilities.deletions && (
                  <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
                    <Checkbox
                      checked={syncDeletions}
                      onCheckedChange={(checked) =>
                        setSyncDeletions(Boolean(checked))
                      }
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-medium text-foreground">
                        同步删除远端已移除的资料
                      </div>
                      <p className="m-0 text-xs text-muted-foreground">
                        远端仓库或文档空间中移除的条目将在下次同步时从数据源中清理。
                      </p>
                    </div>
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                  取消
                </DialogClose>
                <Button type="submit" size="sm" disabled={saving}>
                  {saving
                    ? "保存中..."
                    : editingConn
                      ? "保存连接配置"
                      : "创建同步连接"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Drawer
        side="right"
        open={logsDrawerOpen}
        onOpenChange={setLogsDrawerOpen}
      >
        <DrawerBackdrop />
        <DrawerContent initialFocus="content">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="flex items-center gap-2">
                <History
                  size={15}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
                <span className="truncate">
                  同步执行日志 · {logsConn?.name ?? ""}
                </span>
              </DrawerTitle>
              <DrawerDescription className="truncate">
                展示增量/全量同步变更统计、Claims 漂移计数、自动关联的 OKF
                编译任务与 W3C traceId。
              </DrawerDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {logsConn && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={loadingLogs}
                  onClick={() => void loadSyncLogs(logsConn, logsPage)}
                >
                  <RefreshCw
                    size={12}
                    className={loadingLogs ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  刷新
                </Button>
              )}
              <DrawerClose
                aria-label="关闭同步日志抽屉"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X size={16} aria-hidden="true" />
              </DrawerClose>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5">
            {loadingLogs && logs.length === 0 ? (
              <div className="py-12 text-center text-[13px] text-muted-foreground">
                正在加载同步日志...
              </div>
            ) : logs.length === 0 ? (
              <div className="py-12 text-center text-[13px] text-muted-foreground">
                该连接尚无同步执行记录。
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>状态</TableHead>
                      <TableHead>触发 / 模式</TableHead>
                      <TableHead>变更统计</TableHead>
                      <TableHead>漂移 / 编译任务</TableHead>
                      <TableHead>Trace ID</TableHead>
                      <TableHead className="text-right">开始时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.map((log) => (
                      <TableRow key={log.id}>
                        <TableCell>
                          <Badge
                            variant={
                              log.status === "success"
                                ? "success"
                                : log.status === "failed"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {log.status}
                          </Badge>
                          {log.errorMessage && (
                            <div className="mt-1 max-w-[200px] truncate text-[11px] text-[#B42318]">
                              {log.errorMessage}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">
                            {log.trigger}
                          </div>
                          <div className="text-muted-foreground">
                            {log.syncMode}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">
                          <span className="text-[#007A33]">
                            +{log.itemsAdded}
                          </span>{" "}
                          /{" "}
                          <span className="text-[#1B5FD6]">
                            ~{log.itemsUpdated}
                          </span>{" "}
                          /{" "}
                          <span className="text-[#B42318]">
                            -{log.itemsDeleted}
                          </span>
                          <div className="text-[11px] text-muted-foreground">
                            跳过 {log.itemsSkipped}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="flex flex-col gap-1">
                            {log.driftIssueCount > 0 ? (
                              <Badge variant="warning">
                                {log.driftIssueCount} 项漂移
                              </Badge>
                            ) : (
                              <span className="text-[#007A33]">无漂移</span>
                            )}
                            {log.compileJobId && (
                              <code className="w-fit rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                                job:{log.compileJobId.slice(0, 10)}
                              </code>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {log.traceId ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 px-1.5 font-mono text-[11px]"
                              onClick={() =>
                                void handleCopyTraceId(log.traceId!)
                              }
                            >
                              <Copy size={11} aria-hidden="true" />
                              {log.traceId.slice(0, 10)}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              —
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                          {formatRelativeTime(log.startedAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {logsPagination &&
                  logsPagination.totalPages > 1 &&
                  logsConn && (
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                        第 {logsPagination.page} / {logsPagination.totalPages}{" "}
                        页 · 共 {logsPagination.total} 条
                      </span>
                      <Pagination
                        aria-label="同步日志分页导航"
                        page={logsPagination.page}
                        pageCount={logsPagination.totalPages}
                        onPageChange={(next) => {
                          setLogsPage(next);
                          void loadSyncLogs(logsConn, next);
                        }}
                      >
                        <PaginationList>
                          <PaginationItem>
                            <PaginationPrevious>上一页</PaginationPrevious>
                          </PaginationItem>
                          <PaginationItem>
                            <PaginationLink page={logsPagination.page}>
                              {logsPagination.page}
                            </PaginationLink>
                          </PaginationItem>
                          <PaginationItem>
                            <PaginationNext>下一页</PaginationNext>
                          </PaginationItem>
                        </PaginationList>
                      </Pagination>
                    </div>
                  )}
              </div>
            )}
          </div>
        </DrawerContent>
      </Drawer>

      <AlertDialog
        open={pendingDeleteConn !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteConn(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认删除同步连接「{pendingDeleteConn?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将停止「{pendingDeleteConn?.name ?? ""}
            」的后续自动同步并删除已保存的加密连接凭据。已生成的 OKF
            文档不会被删除。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`删除知识库 ${kb.name} 的外部同步连接 ${pendingDeleteConn?.name ?? ""}`}
              onClick={() => {
                const target = pendingDeleteConn;
                setPendingDeleteConn(null);
                if (target) void handleDeleteConn(target);
              }}
            >
              确认删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
