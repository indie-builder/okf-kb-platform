import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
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
  Search,
  Settings2,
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
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import { Input, InputClear, InputGroup } from "@/components/ui/input";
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
  refreshSignal?: number;
  onSyncCompleted: (spawnedCompileJob: boolean) => void;
  onConnectionsCountChange?: (count: number) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type FieldFormValue = string | boolean;
type AuthMethod = "url" | "token" | "app";
type FileTypePreset = "docs" | "code" | "config";
type GitLabInstancePreset = "official" | "self-hosted";

const SCHEDULE_PRESETS = [
  { value: "manual", label: "仅手动" },
  { value: "every:15m", label: "每 15 分钟" },
  { value: "every:1h", label: "每小时" },
  { value: "every:6h", label: "每 6 小时" },
  { value: "every:24h", label: "每天" },
  { value: "custom", label: "自定义周期" },
];

const CRON_PRESET_PILLS = [
  { label: "每 2 小时", cron: "0 */2 * * *" },
  { label: "每天凌晨 3 点", cron: "0 3 * * *" },
  { label: "工作日早 9 点", cron: "0 9 * * 1-5" },
];

const GITLAB_INSTANCE_ITEMS: Array<{
  value: GitLabInstancePreset;
  label: string;
}> = [
  { value: "official", label: "GitLab 官方" },
  { value: "self-hosted", label: "私有部署" },
];

const FILE_TYPE_PRESETS: Array<{
  key: FileTypePreset;
  label: string;
  extensions: string[];
}> = [
  { key: "docs", label: "文档", extensions: [".md", ".mdx", ".txt", ".rst"] },
  {
    key: "code",
    label: "代码",
    extensions: [
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".py",
      ".go",
      ".rs",
      ".java",
      ".kt",
      ".sql",
    ],
  },
  {
    key: "config",
    label: "配置文件",
    extensions: [".json", ".yaml", ".yml", ".toml"],
  },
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

const RESOURCE_KIND_LABELS: Record<string, string> = {
  repo: "仓库",
  project: "项目",
  space: "知识空间",
  folder: "目录",
  file: "文件",
  doc: "文档",
  branch: "分支",
};

interface LocalizedPluginMeta {
  title: string;
  description: string;
  capabilitiesText: string;
}

const BUILTIN_PLUGIN_COPY: Record<string, LocalizedPluginMeta> = {
  github: {
    title: "GitHub 代码仓",
    description:
      "同步代码仓库中的技术文档、README 与源码注释，自动识别分支变更并增量更新。",
    capabilitiesText: "代码仓库 · 增量同步 · 目录筛选",
  },
  gitlab: {
    title: "GitLab 仓库",
    description:
      "接入 GitLab 官方或企业私有部署项目，持续同步研发规范文档与核心代码知识。",
    capabilitiesText: "支持私有部署 · 增量同步 · 目录筛选",
  },
  feishu: {
    title: "飞书知识库",
    description:
      "直连飞书云文档与 Wiki 知识空间，自动同步团队最新业务方案与知识沉淀。",
    capabilitiesText: "协同文档 · 知识空间浏览 · 定时同步",
  },
  lark: {
    title: "Lark 知识库",
    description:
      "接入国际版 Lark 知识空间与团队文档，统一归档跨区域团队知识资产。",
    capabilitiesText: "协同文档 · 知识空间浏览 · 定时同步",
  },
};

function getLocalizedPluginMeta(
  plugin: ConnectorPluginManifest,
): LocalizedPluginMeta {
  const mapped = BUILTIN_PLUGIN_COPY[plugin.id];
  if (mapped) return mapped;
  const caps: string[] = [CATEGORY_LABELS[plugin.category]];
  if (plugin.capabilities.incremental) caps.push("增量同步");
  if (plugin.capabilities.browse) caps.push("目录浏览");
  return {
    title: plugin.name,
    description: plugin.description,
    capabilitiesText: caps.join(" · "),
  };
}

function PlatformBrandEmblem({
  pluginId,
  category,
}: {
  pluginId: string;
  category: ConnectorPluginCategory;
}) {
  if (pluginId === "github") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#0F0F10] text-white">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.94.86.09-.67.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.72 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
        </svg>
      </span>
    );
  }
  if (pluginId === "gitlab") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#FFF4ED] text-[#E24329]">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M21.94 13.11 20.6 8.98l-1.9-5.85a.44.44 0 0 0-.84 0L15.96 9H8.04L6.14 3.13a.44.44 0 0 0-.84 0L3.4 8.98l-1.34 4.13a.9.9 0 0 0 .33 1.01L12 21.1l9.61-6.98a.9.9 0 0 0 .33-1.01Z" />
        </svg>
      </span>
    );
  }
  if (pluginId === "feishu" || pluginId === "lark") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path d="M5 6.5L13.5 4L19 10.5L11.5 13L5 6.5Z" fill="#3782FF" />
          <path
            d="M5 13.5L11.5 13L19 10.5L14.5 19.5L5 13.5Z"
            fill="#00C352"
            fillOpacity="0.88"
          />
        </svg>
      </span>
    );
  }
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[#EAECEF] bg-[#FAFAFB]">
      <CategoryIcon category={category} />
    </span>
  );
}

function localizeSyncRunStatus(status: string): string {
  const lower = status.toLowerCase();
  if (lower === "success") return "成功";
  if (lower === "failed") return "失败";
  if (lower === "running") return "执行中";
  return status;
}

function localizeSyncTrigger(trigger: string): string {
  const lower = trigger.toLowerCase();
  if (lower === "manual") return "手动触发";
  if (lower === "schedule" || lower === "scheduled") return "定时调度";
  if (lower === "webhook") return "事件触发";
  return trigger;
}

function asString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

function asStringList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function inferFilePresetsFromExtensions(exts: string[]): FileTypePreset[] {
  if (exts.length === 0) return ["docs", "code"];
  const set = new Set(exts.map((e) => e.toLowerCase()));
  const matched: FileTypePreset[] = [];
  for (const preset of FILE_TYPE_PRESETS) {
    if (preset.extensions.some((ext) => set.has(ext))) {
      matched.push(preset.key);
    }
  }
  return matched.length > 0 ? matched : ["docs"];
}

function buildExtensionsFromPresets(presets: FileTypePreset[]): string[] {
  const out = new Set<string>();
  for (const preset of FILE_TYPE_PRESETS) {
    if (presets.includes(preset.key)) {
      for (const ext of preset.extensions) out.add(ext);
    }
  }
  return Array.from(out);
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

function defaultAuthMethodFor(plugin: ConnectorPluginManifest): AuthMethod {
  if (plugin.id === "github" || plugin.id === "gitlab") return "url";
  if (plugin.id === "feishu" || plugin.id === "lark") return "app";
  return "token";
}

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

export function ExternalSyncPanel({
  config,
  kb,
  refreshSignal = 0,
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
  const [wizardStep, setWizardStep] = useState<1 | 2>(1);
  const [authMethod, setAuthMethod] = useState<AuthMethod>("url");
  const [showUrlToken, setShowUrlToken] = useState(false);
  const [showGheBaseUrl, setShowGheBaseUrl] = useState(false);
  const [gitlabInstance, setGitlabInstance] =
    useState<GitLabInstancePreset>("official");

  const [connName, setConnName] = useState("");
  const [fieldValues, setFieldValues] = useState<
    Record<string, FieldFormValue>
  >({});
  const [syncMode, setSyncMode] = useState<SyncMode>("incremental");
  const [schedulePreset, setSchedulePreset] = useState("every:6h");
  const [customSchedule, setCustomSchedule] = useState("");
  const [autoCompile, setAutoCompile] = useState(true);
  const [syncDeletions, setSyncDeletions] = useState(false);
  const [selectedPathPrefixes, setSelectedPathPrefixes] = useState<string[]>(
    [],
  );
  const [fileTypePresets, setFileTypePresets] = useState<FileTypePreset[]>([
    "docs",
    "code",
  ]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [savingAction, setSavingAction] = useState<"save" | "save-sync" | null>(
    null,
  );

  const [discovering, setDiscovering] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [resolvedSummary, setResolvedSummary] = useState<{
    label: string;
    detail?: string;
  } | null>(null);
  const [discoveredResources, setDiscoveredResources] = useState<
    ExternalResourceItem[]
  >([]);
  const [resourceFilter, setResourceFilter] = useState("");
  const [discoveredBranches, setDiscoveredBranches] = useState<string[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);

  const [dirPickerOpen, setDirPickerOpen] = useState(false);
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
  }, [loadData, connPage, refreshSignal]);

  const setFieldValue = (key: string, value: FieldFormValue) => {
    setFieldValues((prev) => ({ ...prev, [key]: value }));
  };

  const resetWizardState = (
    plugin: ConnectorPluginManifest,
    editing?: ExternalSyncConnection | null,
  ) => {
    const initial = buildInitialFieldValues(plugin, editing);
    setActivePlugin(plugin);
    setEditingConn(editing ?? null);
    setFieldValues(initial);
    setWizardStep(editing ? 2 : 1);
    setAuthMethod(defaultAuthMethodFor(plugin));
    setShowUrlToken(false);
    setShowGheBaseUrl(false);
    const existingBase = asString(initial.baseUrl);
    setGitlabInstance(
      existingBase && !existingBase.includes("gitlab.com")
        ? "self-hosted"
        : "official",
    );
    setConnName(editing ? editing.name : "");
    setSyncMode(
      editing
        ? editing.syncMode
        : plugin.capabilities.incremental
          ? "incremental"
          : "full",
    );
    if (editing) {
      if (!editing.syncSchedule) {
        setSchedulePreset("manual");
        setCustomSchedule("");
      } else if (KNOWN_PRESET_VALUES.has(editing.syncSchedule)) {
        setSchedulePreset(editing.syncSchedule);
        setCustomSchedule("");
      } else {
        setSchedulePreset("custom");
        setCustomSchedule(editing.syncSchedule);
      }
    } else {
      setSchedulePreset("every:6h");
      setCustomSchedule("");
    }
    setAutoCompile(editing ? editing.autoCompile : true);
    setSyncDeletions(editing ? editing.syncDeletions : false);
    setSelectedPathPrefixes(asStringList(initial.pathPrefixes));
    setFileTypePresets(
      inferFilePresetsFromExtensions(asStringList(initial.includeExtensions)),
    );
    setAdvancedOpen(false);
    setStep1Error(null);
    setResolvedSummary(
      editing
        ? {
            label:
              summarizeConnectionTarget(editing).join(" · ") || editing.name,
          }
        : null,
    );
    setDiscoveredResources([]);
    setResourceFilter("");
    setDiscoveredBranches([]);
    setDirPickerOpen(false);
    setBrowseItems([]);
    setBrowseParentTrail([]);
    setBrowseError(null);
  };

  const openCreateDialog = (plugin: ConnectorPluginManifest) => {
    resetWizardState(plugin, null);
    setDialogOpen(true);
  };

  const openEditDialog = (conn: ExternalSyncConnection) => {
    const plugin = pluginById.get(conn.type);
    if (!plugin) {
      onNotify(`未找到插件「${conn.type}」的配置定义`, "error");
      return;
    }
    resetWizardState(plugin, conn);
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

  const loadBranchesForTarget = useCallback(
    async (
      plugin: ConnectorPluginManifest,
      targetConfig: ExternalSyncConfigInput,
      fallbackBranch?: string,
    ) => {
      if (plugin.id !== "github" && plugin.id !== "gitlab") return;
      setLoadingBranches(true);
      try {
        const res = await browseSyncResources(config, kb.id, {
          type: plugin.id,
          config: targetConfig,
          parentId: "__branches__",
        });
        const names = res.items.map((item) => item.name.trim()).filter(Boolean);
        const deduped = Array.from(
          new Set([...(fallbackBranch ? [fallbackBranch] : []), ...names]),
        );
        setDiscoveredBranches(deduped);
      } catch {
        setDiscoveredBranches(fallbackBranch ? [fallbackBranch] : []);
      } finally {
        setLoadingBranches(false);
      }
    },
    [config, kb.id],
  );

  const buildCurrentStepConfig = (
    plugin: ConnectorPluginManifest,
    values: Record<string, FieldFormValue>,
  ): ExternalSyncConfigInput => {
    const serialized = serializeConfigFields(
      plugin,
      values,
      editingConn !== null,
    );
    if (plugin.id === "github" || plugin.id === "gitlab") {
      if (selectedPathPrefixes.length > 0) {
        serialized.pathPrefixes = selectedPathPrefixes;
      } else {
        delete serialized.pathPrefixes;
      }
      const exts = buildExtensionsFromPresets(fileTypePresets);
      if (exts.length > 0) {
        serialized.includeExtensions = exts;
      }
    }
    return serialized;
  };

  const handleStep1Continue = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activePlugin) return;
    setDiscovering(true);
    setStep1Error(null);

    try {
      if (activePlugin.id === "github") {
        if (authMethod === "url") {
          const repoUrl = asString(fieldValues.repoUrl);
          if (!repoUrl) {
            setStep1Error("请粘贴 GitHub 仓库链接或 owner/repo");
            return;
          }
          const token = asString(fieldValues.token);
          const stepConfig: ExternalSyncConfigInput = {
            repoUrl,
            ...(token ? { token } : {}),
          };
          const res = await testSyncConnectionDraft(config, kb.id, {
            type: "github",
            config: stepConfig,
          });
          if (!res.ok) {
            setStep1Error(res.message || "未能识别该仓库，请检查链接或 Token");
            return;
          }
          const d = res.details ?? {};
          const owner = asString(d.owner);
          const repo = asString(d.repo);
          const baseUrl = asString(d.baseUrl);
          const branch =
            asString(d.branch) || asString(d.defaultBranch) || "main";
          const prefixes = asStringList(d.pathPrefixes);
          const fullName =
            asString(d.fullName) ||
            (owner && repo ? `${owner}/${repo}` : repoUrl);

          const nextValues: Record<string, FieldFormValue> = {
            ...fieldValues,
            ...(owner ? { owner } : {}),
            ...(repo ? { repo } : {}),
            ...(baseUrl ? { baseUrl } : {}),
            branch,
            pathPrefixes: prefixes.join("\n"),
          };
          setFieldValues(nextValues);
          setSelectedPathPrefixes(prefixes);
          setConnName((prev) => prev.trim() || fullName);
          setResolvedSummary({
            label: fullName,
            detail: res.message || `默认分支 ${branch}`,
          });
          setDiscoveredResources([]);
          setWizardStep(2);
          void loadBranchesForTarget(
            activePlugin,
            {
              ...(owner ? { owner } : {}),
              ...(repo ? { repo } : {}),
              ...(baseUrl ? { baseUrl } : {}),
              ...(token ? { token } : {}),
              branch,
            },
            branch,
          );
          return;
        }

        const token = asString(fieldValues.token);
        if (!token) {
          setStep1Error("请输入 GitHub Personal Access Token");
          return;
        }
        const baseUrl = showGheBaseUrl ? asString(fieldValues.baseUrl) : "";
        const stepConfig: ExternalSyncConfigInput = {
          token,
          ...(baseUrl ? { baseUrl } : {}),
        };
        const res = await testSyncConnectionDraft(config, kb.id, {
          type: "github",
          config: stepConfig,
        });
        if (!res.ok) {
          setStep1Error(res.message || "Token 验证失败，请检查权限");
          return;
        }
        const browseRes = await browseSyncResources(config, kb.id, {
          type: "github",
          config: stepConfig,
        });
        setDiscoveredResources(browseRes.items);
        setResolvedSummary({
          label: res.message || "已连接 GitHub 账号",
          detail: `发现 ${browseRes.items.length} 个可访问仓库`,
        });
        setWizardStep(2);
        return;
      }

      if (activePlugin.id === "gitlab") {
        if (authMethod === "url") {
          const repoUrl = asString(fieldValues.repoUrl);
          if (!repoUrl) {
            setStep1Error("请粘贴 GitLab 项目链接");
            return;
          }
          const token = asString(fieldValues.token);
          const stepConfig: ExternalSyncConfigInput = {
            repoUrl,
            ...(token ? { token } : {}),
          };
          const res = await testSyncConnectionDraft(config, kb.id, {
            type: "gitlab",
            config: stepConfig,
          });
          if (!res.ok) {
            setStep1Error(res.message || "未能识别该项目，请检查链接或 Token");
            return;
          }
          const d = res.details ?? {};
          const pathWithNamespace = asString(d.pathWithNamespace);
          const projectId =
            pathWithNamespace ||
            (typeof d.id === "number" || typeof d.id === "string"
              ? String(d.id)
              : "");
          const baseUrl = asString(d.baseUrl);
          const branch =
            asString(d.branch) || asString(d.defaultBranch) || "main";
          const prefixes = asStringList(d.pathPrefixes);
          const displayLabel = pathWithNamespace || asString(d.name) || repoUrl;

          const nextValues: Record<string, FieldFormValue> = {
            ...fieldValues,
            ...(projectId ? { projectId } : {}),
            ...(baseUrl ? { baseUrl } : {}),
            branch,
            pathPrefixes: prefixes.join("\n"),
          };
          setFieldValues(nextValues);
          setSelectedPathPrefixes(prefixes);
          setConnName((prev) => prev.trim() || displayLabel);
          setResolvedSummary({
            label: displayLabel,
            detail: res.message || `默认分支 ${branch}`,
          });
          setDiscoveredResources([]);
          setWizardStep(2);
          void loadBranchesForTarget(
            activePlugin,
            {
              ...(projectId ? { projectId } : {}),
              ...(baseUrl ? { baseUrl } : {}),
              ...(token ? { token } : {}),
              branch,
            },
            branch,
          );
          return;
        }

        const token = asString(fieldValues.token);
        if (!token) {
          setStep1Error("请输入 GitLab Private Access Token");
          return;
        }
        const baseUrl =
          gitlabInstance === "self-hosted"
            ? asString(fieldValues.baseUrl)
            : "https://gitlab.com";
        if (gitlabInstance === "self-hosted" && !baseUrl) {
          setStep1Error("请输入私有部署 GitLab 实例地址");
          return;
        }
        const stepConfig: ExternalSyncConfigInput = {
          token,
          baseUrl,
        };
        setFieldValue("baseUrl", baseUrl);
        const res = await testSyncConnectionDraft(config, kb.id, {
          type: "gitlab",
          config: stepConfig,
        });
        if (!res.ok) {
          setStep1Error(res.message || "Token 验证失败，请检查权限或实例地址");
          return;
        }
        const browseRes = await browseSyncResources(config, kb.id, {
          type: "gitlab",
          config: stepConfig,
        });
        setDiscoveredResources(browseRes.items);
        setResolvedSummary({
          label: res.message || "已连接 GitLab 实例",
          detail: `发现 ${browseRes.items.length} 个可访问项目`,
        });
        setWizardStep(2);
        return;
      }

      if (activePlugin.id === "feishu" || activePlugin.id === "lark") {
        const stepConfig: ExternalSyncConfigInput =
          authMethod === "app"
            ? {
                appId: asString(fieldValues.appId),
                appSecret: asString(fieldValues.appSecret),
              }
            : {
                accessToken: asString(fieldValues.accessToken),
              };
        if (
          authMethod === "app" &&
          (!stepConfig.appId || !stepConfig.appSecret)
        ) {
          setStep1Error("请输入 App ID 与 App Secret");
          return;
        }
        if (authMethod === "token" && !stepConfig.accessToken) {
          setStep1Error("请输入 Access Token");
          return;
        }
        const res = await testSyncConnectionDraft(config, kb.id, {
          type: activePlugin.id,
          config: stepConfig,
        });
        if (!res.ok) {
          setStep1Error(res.message || "应用凭据验证失败");
          return;
        }
        let spaces: ExternalResourceItem[] = [];
        try {
          const browseRes = await browseSyncResources(config, kb.id, {
            type: activePlugin.id,
            config: stepConfig,
          });
          spaces = browseRes.items;
        } catch {
          const rawSpaces = res.details?.spaces;
          if (Array.isArray(rawSpaces)) {
            spaces = rawSpaces
              .filter(
                (item): item is { id: string; name?: string } =>
                  typeof item === "object" &&
                  item !== null &&
                  "id" in item &&
                  typeof (item as { id?: unknown }).id === "string",
              )
              .map((s) => ({
                id: s.id,
                name: s.name || s.id,
                path: s.id,
                kind: "space" as const,
              }));
          }
        }
        setDiscoveredResources(spaces);
        setResolvedSummary({
          label: res.message || `已验证 ${activePlugin.name} 凭据`,
          detail: `发现 ${spaces.length} 个知识空间`,
        });
        setWizardStep(2);
        return;
      }

      const serialized = serializeConfigFields(
        activePlugin,
        fieldValues,
        false,
      );
      const res = await testSyncConnectionDraft(config, kb.id, {
        type: activePlugin.id,
        config: serialized,
      });
      if (!res.ok) {
        setStep1Error(res.message || "连接校验失败");
        return;
      }
      setResolvedSummary({ label: res.message || "认证校验通过" });
      setWizardStep(2);
    } catch (err) {
      setStep1Error(err instanceof Error ? err.message : "连接识别请求失败");
    } finally {
      setDiscovering(false);
    }
  };

  const handleSelectDiscoveredResource = (item: ExternalResourceItem) => {
    if (!activePlugin) return;
    if (activePlugin.id === "github") {
      const parts = (item.id || item.name).split("/").filter(Boolean);
      const owner = parts[0] ?? "";
      const repo = parts[1] ?? item.name;
      const defaultBranch = item.path?.trim() || "main";
      const nextValues: Record<string, FieldFormValue> = {
        ...fieldValues,
        owner,
        repo,
        branch: defaultBranch,
      };
      setFieldValues(nextValues);
      setConnName(item.name);
      setSelectedPathPrefixes([]);
      setDirPickerOpen(false);
      setBrowseItems([]);
      void loadBranchesForTarget(
        activePlugin,
        buildCurrentStepConfig(activePlugin, nextValues),
        defaultBranch,
      );
      return;
    }

    if (activePlugin.id === "gitlab") {
      const defaultBranch = item.path?.trim() || "main";
      const nextValues: Record<string, FieldFormValue> = {
        ...fieldValues,
        projectId: item.id,
        branch: defaultBranch,
      };
      setFieldValues(nextValues);
      setConnName(item.name);
      setSelectedPathPrefixes([]);
      setDirPickerOpen(false);
      setBrowseItems([]);
      void loadBranchesForTarget(
        activePlugin,
        buildCurrentStepConfig(activePlugin, nextValues),
        defaultBranch,
      );
      return;
    }

    if (activePlugin.id === "feishu" || activePlugin.id === "lark") {
      setFieldValues((prev) => ({ ...prev, spaceId: item.id }));
      setConnName(item.name);
      setDirPickerOpen(false);
      setBrowseItems([]);
    }
  };

  const handleBrowseDirectories = async (
    parentId?: string,
    parentLabel?: string,
  ) => {
    if (!activePlugin) return;
    setDirPickerOpen(true);
    setBrowsing(true);
    setBrowseError(null);
    try {
      const serialized = buildCurrentStepConfig(activePlugin, fieldValues);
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
        err instanceof Error ? err.message : "浏览远端目录失败，请检查权限",
      );
    } finally {
      setBrowsing(false);
    }
  };

  const toggleDirectoryChip = (item: ExternalResourceItem) => {
    if (!activePlugin) return;
    if (activePlugin.id === "feishu" || activePlugin.id === "lark") {
      if (item.kind === "folder") {
        setFieldValue("folderToken", item.id);
        onNotify(`已选择目录「${item.name}」`, "info");
      } else if (item.kind === "doc") {
        const current = asStringList(fieldValues.documentIds);
        const next = current.includes(item.id)
          ? current.filter((id) => id !== item.id)
          : [...current, item.id];
        setFieldValue("documentIds", next.join("\n"));
      }
      return;
    }
    const targetPath = (item.path || item.name).replace(/^\/+|\/+$/g, "");
    if (!targetPath) return;
    setSelectedPathPrefixes((prev) =>
      prev.includes(targetPath)
        ? prev.filter((p) => p !== targetPath)
        : [...prev, targetPath],
    );
  };

  const toggleFileTypePreset = (presetKey: FileTypePreset) => {
    setFileTypePresets((prev) => {
      if (prev.includes(presetKey)) {
        return prev.length > 1 ? prev.filter((k) => k !== presetKey) : prev;
      }
      return [...prev, presetKey];
    });
  };

  const persistConnection = async (runImmediately: boolean) => {
    if (!activePlugin) return;
    const finalName =
      connName.trim() ||
      (activePlugin.id === "github" &&
      asString(fieldValues.owner) &&
      asString(fieldValues.repo)
        ? `${asString(fieldValues.owner)}/${asString(fieldValues.repo)}`
        : activePlugin.id === "gitlab" && asString(fieldValues.projectId)
          ? asString(fieldValues.projectId)
          : `${activePlugin.name} 同步`);

    setSavingAction(runImmediately ? "save-sync" : "save");
    try {
      const serialized = buildCurrentStepConfig(activePlugin, fieldValues);
      const syncSchedule = resolveEffectiveSchedule();
      if (editingConn) {
        await updateSyncConnection(config, kb.id, editingConn.id, {
          name: finalName,
          config: Object.keys(serialized).length > 0 ? serialized : undefined,
          syncMode,
          syncSchedule,
          autoCompile,
          syncDeletions,
        });
        onNotify(`已更新同步连接「${finalName}」`, "success");
        setDialogOpen(false);
        await loadData(1);
        setConnPage(1);
        return;
      }

      const created = await createSyncConnection(config, kb.id, {
        name: finalName,
        type: activePlugin.id,
        config: serialized,
        syncMode,
        syncSchedule,
        autoCompile,
        syncDeletions,
      });

      if (runImmediately) {
        try {
          const runRes = await runSyncConnection(config, kb.id, created.id);
          const spawnedCompile = Boolean(
            runRes.compileJob || runRes.syncRun.compileJobId,
          );
          const r = runRes.syncRun;
          onNotify(
            spawnedCompile
              ? `已接入「${finalName}」并完成首次同步（+${r.itemsAdded} 新增），已自动启动 OKF v0.3 编译`
              : `已接入「${finalName}」并完成首次同步（+${r.itemsAdded} 新增）`,
            "success",
          );
          onSyncCompleted(spawnedCompile);
        } catch (runErr) {
          onNotify(
            `已创建连接「${finalName}」，但首次同步失败：${runErr instanceof Error ? runErr.message : "请稍后重试"}`,
            "error",
          );
        }
      } else {
        onNotify(`已接入 ${activePlugin.name} 连接「${finalName}」`, "success");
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
      setSavingAction(null);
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
                setFieldValue(field.key, Boolean(checked))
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
              if (typeof next === "string") setFieldValue(field.key, next);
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
            onValueChange={(next) => setFieldValue(field.key, next)}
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
          onValueChange={(next) => setFieldValue(field.key, next)}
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

  const isGitPlugin =
    activePlugin?.id === "github" || activePlugin?.id === "gitlab";
  const isFeishuPlugin =
    activePlugin?.id === "feishu" || activePlugin?.id === "lark";

  const filteredDiscoveredResources = useMemo(() => {
    const q = resourceFilter.trim().toLowerCase();
    if (!q) return discoveredResources;
    return discoveredResources.filter((item) =>
      `${item.name} ${item.id} ${item.path ?? ""}`.toLowerCase().includes(q),
    );
  }, [discoveredResources, resourceFilter]);

  const branchSelectItems = useMemo(() => {
    const current = asString(fieldValues.branch);
    const list = Array.from(
      new Set([...(current ? [current] : []), ...discoveredBranches]),
    );
    return list.map((b) => ({ value: b, label: b }));
  }, [discoveredBranches, fieldValues.branch]);

  const customStep1Fields = useMemo(() => {
    if (!activePlugin) return [];
    const authFields = activePlugin.configFields.filter(
      (f) => f.group === "auth",
    );
    return authFields.length > 0
      ? authFields
      : activePlugin.configFields.filter((f) => f.required);
  }, [activePlugin]);

  const customStep2ScopeFields = useMemo(() => {
    if (!activePlugin) return [];
    return activePlugin.configFields.filter((f) => f.group === "scope");
  }, [activePlugin]);

  const pluginAdvancedFields = useMemo(() => {
    if (!activePlugin) return [];
    const handledKeys = new Set(
      isGitPlugin
        ? ["pathPrefixes", "includeExtensions"]
        : isFeishuPlugin
          ? []
          : [],
    );
    return activePlugin.configFields.filter(
      (f) => f.group === "advanced" && !handledKeys.has(f.key),
    );
  }, [activePlugin, isGitPlugin, isFeishuPlugin]);

  const strategySummary = `${syncMode === "incremental" ? "增量同步" : "全量同步"} · ${formatScheduleLabel(resolveEffectiveSchedule())}${autoCompile ? " · 自动编译为 OKF v0.3" : ""}`;

  const needsManualScopeFallback =
    activePlugin !== null &&
    discoveredResources.length === 0 &&
    !resolvedSummary &&
    (isGitPlugin || isFeishuPlugin);

  const connectedCountByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const conn of connections) {
      map.set(conn.type, (map.get(conn.type) ?? 0) + 1);
    }
    return map;
  }, [connections]);

  const pluginCatalogSection = (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            可接入平台目录
          </h2>
          <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
            2 步即可完成授权与范围配置，支持增量拉取与同步后自动整理知识文档。
          </p>
        </div>
        <span className="text-[12px] text-[#6B7280]">
          共 {plugins.length} 个官方连接器
        </span>
      </div>

      {loading && plugins.length === 0 ? (
        <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
          {["p1", "p2", "p3", "p4"].map((id) => (
            <div
              key={id}
              className="flex h-[136px] animate-pulse flex-col justify-between rounded-xl border border-[#EAECEF] bg-white p-4"
            >
              <div className="flex items-center gap-3">
                <div className="size-9 rounded-xl bg-[#F3F4F6]" />
                <div className="h-4 w-32 rounded bg-[#F3F4F6]" />
              </div>
              <div className="h-3 w-full rounded bg-[#F3F4F6]" />
              <div className="h-7 w-20 self-end rounded-lg bg-[#F3F4F6]" />
            </div>
          ))}
        </div>
      ) : plugins.length === 0 ? (
        <div className="rounded-xl border border-[#EAECEF] bg-[#FAFAFB] py-10 text-center text-[13px] text-[#6B7280]">
          当前暂无可用的外部平台连接器。
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
          {plugins.map((plugin) => {
            const meta = getLocalizedPluginMeta(plugin);
            const connectedCount = connectedCountByType.get(plugin.id) ?? 0;
            return (
              <div
                key={plugin.id}
                className="flex flex-col justify-between gap-4 rounded-xl border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#C7D2E2] hover:bg-[#FAFBFD]"
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <PlatformBrandEmblem
                        pluginId={plugin.id}
                        category={plugin.category}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-semibold text-[#0F0F10]">
                          {meta.title}
                        </div>
                        <div className="text-[11.5px] text-[#6B7280]">
                          {CATEGORY_LABELS[plugin.category]}
                        </div>
                      </div>
                    </div>

                    {connectedCount > 0 ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#E6F9EE] px-2.5 py-0.5 text-[11.5px] font-medium text-[#007A33]">
                        <span
                          className="size-1.5 rounded-full bg-[#00C352]"
                          aria-hidden="true"
                        />
                        已接入 {connectedCount} 个
                      </span>
                    ) : (
                      <span className="shrink-0 text-[11.5px] text-[#9CA3AF]">
                        未接入
                      </span>
                    )}
                  </div>

                  <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#4B5563]">
                    {meta.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[#F1F2F4] pt-3">
                  <span className="truncate text-[11.5px] text-[#6B7280]">
                    {meta.capabilitiesText}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 bg-white"
                    onClick={() => openCreateDialog(plugin)}
                  >
                    <Plug size={12} aria-hidden="true" />
                    接入配置
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white">
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-8 px-6 py-6 max-[860px]:px-4 max-[860px]:py-5">
        {connections.length === 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EAECEF] bg-[#FAFAFB] px-4 py-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#E6F0FF] text-[#256FE8]">
                  <Plug size={15} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                    尚未配置自动同步通道
                  </div>
                  <div className="text-[12px] text-[#6B7280]">
                    选择下方任意平台完成 2
                    步授权，即可按计划自动同步远端文档并编译为结构化知识库。
                  </div>
                </div>
              </div>
              <Badge variant="secondary">凭据加密托管</Badge>
            </div>
            {pluginCatalogSection}
          </>
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                    已接入的同步通道 (
                    {connPagination?.total ?? connections.length})
                  </h2>
                  <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                    按定时策略或手动触发增量拉取，同步完成后自动更新知识文档与溯源状态。
                  </p>
                </div>
              </div>

              <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                {connections.map((conn) => {
                  const plugin = pluginById.get(conn.type);
                  const localizedPlugin = plugin
                    ? getLocalizedPluginMeta(plugin)
                    : null;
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
                      className="flex flex-col gap-2.5 px-4 py-4 transition-colors duration-100 hover:bg-[#F8FAFC]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <PlatformBrandEmblem
                            pluginId={conn.type}
                            category={plugin?.category ?? "custom"}
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-semibold text-[#0F0F10]">
                                {conn.name}
                              </span>
                              <span className="text-[12px] text-[#6B7280]">
                                {localizedPlugin?.title ?? conn.type}
                              </span>
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1.5 text-[12px] font-medium",
                                  conn.status === "active"
                                    ? "text-[#007A33]"
                                    : conn.status === "error"
                                      ? "text-[#B42318]"
                                      : "text-[#6B7280]",
                                )}
                              >
                                <span
                                  className={cn(
                                    "size-1.5 rounded-full",
                                    conn.status === "active"
                                      ? "bg-[#00C352]"
                                      : conn.status === "error"
                                        ? "bg-[#D92D20]"
                                        : "bg-[#9CA3AF]",
                                  )}
                                  aria-hidden="true"
                                />
                                {conn.status === "active"
                                  ? "运行中"
                                  : conn.status === "paused"
                                    ? "已暂停"
                                    : "异常"}
                              </span>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[#6B7280]">
                              {targets.map((seg) => (
                                <span
                                  key={seg}
                                  className="rounded-md bg-[#F3F4F6] px-2 py-0.5 font-mono text-[11px] text-[#4B5563]"
                                >
                                  {seg}
                                </span>
                              ))}
                              <span className="inline-flex items-center gap-1">
                                <Clock size={11} aria-hidden="true" />
                                {formatScheduleLabel(conn.syncSchedule)}
                              </span>
                              {conn.autoCompile && (
                                <span className="text-[#007A33]">
                                  · 自动编译文档
                                </span>
                              )}
                              {hasSecret && (
                                <span className="inline-flex items-center gap-1 text-[#007A33]">
                                  · <KeyRound size={11} aria-hidden="true" />
                                  凭据已加密
                                </span>
                              )}
                            </div>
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
                            {isRunning ? "同步中..." : "立即同步"}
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

                      <div className="flex flex-wrap items-center gap-4 pl-12 text-[12px] text-[#6B7280]">
                        <span>
                          模式：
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
                            {localizeSyncRunStatus(conn.lastSyncStatus)}
                          </Badge>
                        )}
                        {counts && (
                          <span className="font-mono tabular-nums text-[#4B5563]">
                            +{counts.added} 新增 · ~{counts.updated} 更新 · -
                            {counts.deleted} 移除
                          </span>
                        )}
                      </div>

                      {conn.errorMessage && (
                        <div className="ml-12 flex items-start gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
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
              </div>

              {connPagination && connPagination.totalPages > 1 && (
                <div className="flex items-center justify-between pt-2">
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
            </section>

            {pluginCatalogSection}
          </>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogBackdrop />
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>
                {editingConn
                  ? `编辑同步连接 · ${activePlugin?.name ?? editingConn.type}`
                  : `接入 ${activePlugin?.name ?? "外部平台"}`}
              </DialogTitle>
              <DialogDescription>
                {editingConn
                  ? "调整目标范围、分支或定时同步策略；凭据留空将保持已加密保存的值不变。"
                  : "凭据通过 AES-256-GCM 加密存储，只需 2 步即可完成接入并自动整理 OKF v0.3 文档。"}
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭同步连接配置弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          {!editingConn && activePlugin && (
            <div className="flex items-center gap-2 border-y border-[#EAECEF] py-2.5 text-[12px]">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium",
                  wizardStep === 1
                    ? "bg-[#E6F0FF] text-[#1B5FD6]"
                    : "bg-[#E6F9EE] text-[#007A33]",
                )}
              >
                {wizardStep === 2 ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <span className="font-mono text-[11px]">1</span>
                )}
                认证与定位
              </span>
              <ArrowRight
                size={13}
                className="text-[#9CA3AF]"
                aria-hidden="true"
              />
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium",
                  wizardStep === 2
                    ? "bg-[#E6F0FF] text-[#1B5FD6]"
                    : "bg-[#F3F4F6] text-[#6B7280]",
                )}
              >
                <span className="font-mono text-[11px]">2</span>
                确认范围与同步
              </span>
            </div>
          )}

          {activePlugin && wizardStep === 1 && !editingConn && (
            <form
              className="flex flex-col gap-4"
              onSubmit={handleStep1Continue}
            >
              {activePlugin.id === "github" && (
                <>
                  <SegmentedControl
                    aria-label="GitHub 接入方式"
                    value={authMethod}
                    onValueChange={(val) => {
                      if (val === "url" || val === "token") {
                        setAuthMethod(val);
                        setStep1Error(null);
                      }
                    }}
                  >
                    <SegmentedControlItem value="url">
                      仓库链接
                    </SegmentedControlItem>
                    <SegmentedControlItem value="token">
                      Token 选择仓库
                    </SegmentedControlItem>
                  </SegmentedControl>

                  {authMethod === "url" ? (
                    <div className="flex flex-col gap-3">
                      <Field name="ghRepoUrl">
                        <FieldLabel>GitHub 仓库链接</FieldLabel>
                        <Input
                          value={asString(fieldValues.repoUrl)}
                          onValueChange={(v) => setFieldValue("repoUrl", v)}
                          placeholder="https://github.com/owner/repo（支持 /tree/分支/目录 或 owner/repo）"
                          required
                        />
                      </Field>

                      {showUrlToken ? (
                        <Field name="ghUrlToken">
                          <FieldLabel>私有仓库 Token（可选）</FieldLabel>
                          <Input
                            type="password"
                            data-agent-secret
                            value={asString(fieldValues.token)}
                            onValueChange={(v) => setFieldValue("token", v)}
                            placeholder="ghp_..."
                          />
                        </Field>
                      ) : (
                        <div>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-6 px-1.5 text-[12px] text-[#256FE8]"
                            onClick={() => setShowUrlToken(true)}
                          >
                            <KeyRound size={12} aria-hidden="true" />
                            私有仓库？填入 Personal Access Token
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <Field name="ghTokenOnly">
                        <FieldLabel>GitHub Personal Access Token</FieldLabel>
                        <Input
                          type="password"
                          data-agent-secret
                          value={asString(fieldValues.token)}
                          onValueChange={(v) => setFieldValue("token", v)}
                          placeholder="ghp_..."
                          required
                        />
                      </Field>

                      {showGheBaseUrl ? (
                        <Field name="ghBaseUrl">
                          <FieldLabel>GitHub Enterprise API 地址</FieldLabel>
                          <Input
                            type="url"
                            value={asString(fieldValues.baseUrl)}
                            onValueChange={(v) => setFieldValue("baseUrl", v)}
                            placeholder="https://git.company.com/api/v3"
                          />
                        </Field>
                      ) : (
                        <div>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-6 px-1.5 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                            onClick={() => setShowGheBaseUrl(true)}
                          >
                            使用 GitHub Enterprise 私有实例？
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {activePlugin.id === "gitlab" && (
                <>
                  <SegmentedControl
                    aria-label="GitLab 接入方式"
                    value={authMethod}
                    onValueChange={(val) => {
                      if (val === "url" || val === "token") {
                        setAuthMethod(val);
                        setStep1Error(null);
                      }
                    }}
                  >
                    <SegmentedControlItem value="url">
                      仓库链接
                    </SegmentedControlItem>
                    <SegmentedControlItem value="token">
                      Token 选择项目
                    </SegmentedControlItem>
                  </SegmentedControl>

                  {authMethod === "url" ? (
                    <div className="flex flex-col gap-3">
                      <Field name="glRepoUrl">
                        <FieldLabel>GitLab 项目链接</FieldLabel>
                        <Input
                          value={asString(fieldValues.repoUrl)}
                          onValueChange={(v) => setFieldValue("repoUrl", v)}
                          placeholder="https://gitlab.com/group/project 或私有部署地址"
                          required
                        />
                      </Field>

                      {showUrlToken ? (
                        <Field name="glUrlToken">
                          <FieldLabel>Private Access Token（可选）</FieldLabel>
                          <Input
                            type="password"
                            data-agent-secret
                            value={asString(fieldValues.token)}
                            onValueChange={(v) => setFieldValue("token", v)}
                            placeholder="glpat-..."
                          />
                        </Field>
                      ) : (
                        <div>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-6 px-1.5 text-[12px] text-[#256FE8]"
                            onClick={() => setShowUrlToken(true)}
                          >
                            <KeyRound size={12} aria-hidden="true" />
                            私有项目？填入 Private Access Token
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <Field name="glInstancePreset">
                        <FieldLabel>GitLab 实例</FieldLabel>
                        <Select
                          items={GITLAB_INSTANCE_ITEMS}
                          value={gitlabInstance}
                          onValueChange={(val) => {
                            if (val === "official" || val === "self-hosted") {
                              setGitlabInstance(val);
                            }
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {GITLAB_INSTANCE_ITEMS.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>

                      {gitlabInstance === "self-hosted" && (
                        <Field name="glBaseUrl">
                          <FieldLabel>私有部署地址</FieldLabel>
                          <Input
                            type="url"
                            value={asString(fieldValues.baseUrl)}
                            onValueChange={(v) => setFieldValue("baseUrl", v)}
                            placeholder="https://git.company.com"
                            required
                          />
                        </Field>
                      )}

                      <Field name="glTokenOnly">
                        <FieldLabel>Private Access Token</FieldLabel>
                        <Input
                          type="password"
                          data-agent-secret
                          value={asString(fieldValues.token)}
                          onValueChange={(v) => setFieldValue("token", v)}
                          placeholder="glpat-..."
                          required
                        />
                      </Field>
                    </div>
                  )}
                </>
              )}

              {isFeishuPlugin && (
                <>
                  <SegmentedControl
                    aria-label="飞书凭据方式"
                    value={authMethod}
                    onValueChange={(val) => {
                      if (val === "app" || val === "token") {
                        setAuthMethod(val);
                        setStep1Error(null);
                      }
                    }}
                  >
                    <SegmentedControlItem value="app">
                      应用凭据
                    </SegmentedControlItem>
                    <SegmentedControlItem value="token">
                      Access Token
                    </SegmentedControlItem>
                  </SegmentedControl>

                  {authMethod === "app" ? (
                    <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                      <Field name="feishuAppId">
                        <FieldLabel>App ID</FieldLabel>
                        <Input
                          value={asString(fieldValues.appId)}
                          onValueChange={(v) => setFieldValue("appId", v)}
                          placeholder="cli_..."
                          required
                        />
                      </Field>
                      <Field name="feishuAppSecret">
                        <FieldLabel>App Secret</FieldLabel>
                        <Input
                          type="password"
                          data-agent-secret
                          value={asString(fieldValues.appSecret)}
                          onValueChange={(v) => setFieldValue("appSecret", v)}
                          placeholder="输入应用密钥"
                          required
                        />
                      </Field>
                    </div>
                  ) : (
                    <Field name="feishuAccessToken">
                      <FieldLabel>Tenant / User Access Token</FieldLabel>
                      <Input
                        type="password"
                        data-agent-secret
                        value={asString(fieldValues.accessToken)}
                        onValueChange={(v) => setFieldValue("accessToken", v)}
                        placeholder="t-... 或 u-..."
                        required
                      />
                    </Field>
                  )}
                </>
              )}

              {!isGitPlugin && !isFeishuPlugin && (
                <div className="flex flex-col gap-3">
                  {customStep1Fields.map((field) => renderDynamicField(field))}
                </div>
              )}

              {step1Error && (
                <div className="flex items-start gap-2 rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                  <AlertTriangle
                    size={14}
                    className="mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{step1Error}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  variant="ghost"
                  size="xs"
                  className="px-1 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                  onClick={() => {
                    setStep1Error(null);
                    setWizardStep(2);
                  }}
                >
                  离线或跳过校验，直接配置
                </Button>

                <div className="flex items-center gap-2">
                  <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                    取消
                  </DialogClose>
                  <Button type="submit" size="sm" disabled={discovering}>
                    {discovering ? (
                      <Loader2
                        size={13}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    ) : null}
                    {activePlugin.id === "github"
                      ? authMethod === "url"
                        ? "识别仓库并下一步"
                        : "验证并加载仓库"
                      : activePlugin.id === "gitlab"
                        ? authMethod === "url"
                          ? "识别项目并下一步"
                          : "验证并加载项目"
                        : isFeishuPlugin
                          ? "验证并加载知识空间"
                          : "验证并下一步"}
                    {!discovering && (
                      <ArrowRight size={13} aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </div>
            </form>
          )}

          {activePlugin && (wizardStep === 2 || editingConn !== null) && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void persistConnection(!editingConn);
              }}
            >
              {resolvedSummary && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] px-3.5 py-2.5 text-[12.5px] text-[#007A33]">
                  <div className="flex min-w-0 items-center gap-2">
                    <CheckCircle2
                      size={15}
                      className="shrink-0 text-[#00C352]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="truncate font-semibold">
                        {resolvedSummary.label}
                      </div>
                      {resolvedSummary.detail && (
                        <div className="truncate text-[11.5px] opacity-85">
                          {resolvedSummary.detail}
                        </div>
                      )}
                    </div>
                  </div>
                  {!editingConn && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-6 shrink-0 px-2 text-[#007A33] hover:bg-[#d1f4df]"
                      onClick={() => setWizardStep(1)}
                    >
                      修改
                    </Button>
                  )}
                </div>
              )}

              {discoveredResources.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[#0F0F10]">
                      {activePlugin.id === "github"
                        ? "选择要同步的仓库"
                        : activePlugin.id === "gitlab"
                          ? "选择要同步的项目"
                          : "选择要同步的知识空间"}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                      {filteredDiscoveredResources.length} 项
                    </span>
                  </div>

                  {discoveredResources.length > 6 && (
                    <InputGroup className="h-8 bg-white">
                      <Search
                        size={13}
                        className="shrink-0 text-[#6B7280]"
                        aria-hidden="true"
                      />
                      <Input
                        aria-label="搜索已发现的资源"
                        value={resourceFilter}
                        onValueChange={setResourceFilter}
                        placeholder="按名称筛选..."
                      />
                      <InputClear aria-label="清空资源筛选">
                        <X size={11} aria-hidden="true" />
                      </InputClear>
                    </InputGroup>
                  )}

                  <div className="max-h-48 divide-y divide-[#ECEEF2] overflow-y-auto rounded-xl border border-[#EAECEF] bg-white">
                    {filteredDiscoveredResources.map((item) => {
                      const isSelected =
                        (activePlugin.id === "github" &&
                          `${asString(fieldValues.owner)}/${asString(fieldValues.repo)}` ===
                            item.id) ||
                        (activePlugin.id === "gitlab" &&
                          asString(fieldValues.projectId) === item.id) ||
                        (isFeishuPlugin &&
                          asString(fieldValues.spaceId) === item.id);
                      return (
                        <Button
                          key={`${item.kind}-${item.id}`}
                          variant="ghost"
                          className={cn(
                            "flex h-auto w-full items-center justify-between gap-2 rounded-none px-3 py-2 text-left hover:bg-[#F8FAFC]",
                            isSelected &&
                              "bg-[#E6F0FF]/55 hover:bg-[#E6F0FF]/70",
                          )}
                          onClick={() => handleSelectDiscoveredResource(item)}
                        >
                          <div className="min-w-0">
                            <div
                              className={cn(
                                "truncate text-[13px] font-medium",
                                isSelected
                                  ? "text-[#1B5FD6]"
                                  : "text-[#0F0F10]",
                              )}
                            >
                              {item.name}
                            </div>
                            {item.path && (
                              <div className="truncate font-mono text-[11px] font-normal text-[#6B7280]">
                                {item.kind === "repo" || item.kind === "project"
                                  ? `默认分支：${item.path}`
                                  : item.path}
                              </div>
                            )}
                          </div>
                          {isSelected ? (
                            <Check
                              size={14}
                              className="shrink-0 text-[#3782FF]"
                              aria-hidden="true"
                            />
                          ) : (
                            <Badge variant="secondary" className="shrink-0">
                              {RESOURCE_KIND_LABELS[item.kind] ?? item.kind}
                            </Badge>
                          )}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {(needsManualScopeFallback || editingConn !== null) && (
                <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                  {activePlugin.id === "github" && (
                    <>
                      <Field name="step2GhOwner">
                        <FieldLabel>仓库组织 / Owner</FieldLabel>
                        <Input
                          value={asString(fieldValues.owner)}
                          onValueChange={(v) => setFieldValue("owner", v)}
                          placeholder="owner"
                          required
                        />
                      </Field>
                      <Field name="step2GhRepo">
                        <FieldLabel>仓库名称 / Repo</FieldLabel>
                        <Input
                          value={asString(fieldValues.repo)}
                          onValueChange={(v) => setFieldValue("repo", v)}
                          placeholder="repo"
                          required
                        />
                      </Field>
                    </>
                  )}
                  {activePlugin.id === "gitlab" && (
                    <Field name="step2GlProject" className="col-span-full">
                      <FieldLabel>GitLab 项目路径或 ID</FieldLabel>
                      <Input
                        value={asString(fieldValues.projectId)}
                        onValueChange={(v) => setFieldValue("projectId", v)}
                        placeholder="group/project"
                        required
                      />
                    </Field>
                  )}
                  {isFeishuPlugin && (
                    <Field name="step2FeishuSpace" className="col-span-full">
                      <FieldLabel>知识空间 Space ID</FieldLabel>
                      <Input
                        value={asString(fieldValues.spaceId)}
                        onValueChange={(v) => setFieldValue("spaceId", v)}
                        placeholder="留空则按下方目录/文档配置同步"
                      />
                    </Field>
                  )}
                </div>
              )}

              {!isGitPlugin &&
                !isFeishuPlugin &&
                customStep2ScopeFields.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                    {customStep2ScopeFields.map((field) =>
                      renderDynamicField(field),
                    )}
                  </div>
                )}

              <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                <Field
                  name="syncConnectionName"
                  className={!isGitPlugin ? "col-span-full" : undefined}
                >
                  <FieldLabel>连接名称</FieldLabel>
                  <Input
                    value={connName}
                    onValueChange={setConnName}
                    placeholder={`例如：${activePlugin.name} 核心研发文档`}
                    required
                  />
                </Field>

                {isGitPlugin && (
                  <Field name="step2Branch">
                    <FieldLabel>目标分支</FieldLabel>
                    {branchSelectItems.length > 0 ? (
                      <Select
                        items={branchSelectItems}
                        value={
                          asString(fieldValues.branch) ||
                          branchSelectItems[0].value
                        }
                        onValueChange={(val) => {
                          if (typeof val === "string" && val) {
                            setFieldValue("branch", val);
                          }
                        }}
                      >
                        <SelectTrigger disabled={loadingBranches}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {branchSelectItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={asString(fieldValues.branch)}
                        onValueChange={(v) => setFieldValue("branch", v)}
                        placeholder="main"
                      />
                    )}
                  </Field>
                )}
              </div>

              {activePlugin.capabilities.browse && (
                <div className="flex flex-col gap-2 rounded-xl border border-[#EAECEF] bg-[#FAFAFB] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
                      <span className="font-medium text-[#0F0F10]">
                        同步目录范围：
                      </span>
                      {selectedPathPrefixes.length === 0 ? (
                        <span className="text-[#6B7280]">
                          {isFeishuPlugin
                            ? asString(fieldValues.folderToken)
                              ? `目录 ${asString(fieldValues.folderToken)}`
                              : "整个知识空间"
                            : "整个仓库"}
                        </span>
                      ) : (
                        selectedPathPrefixes.map((prefix) => (
                          <span
                            key={prefix}
                            className="inline-flex items-center gap-1 rounded-md border border-[#b8d4ff] bg-[#E6F0FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
                          >
                            {prefix}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-4 p-0 text-[#1B5FD6] hover:bg-transparent"
                              aria-label={`移除目录 ${prefix}`}
                              onClick={() =>
                                setSelectedPathPrefixes((prev) =>
                                  prev.filter((p) => p !== prefix),
                                )
                              }
                            >
                              <X size={10} aria-hidden="true" />
                            </Button>
                          </span>
                        ))
                      )}
                    </div>

                    <Button
                      variant="outline"
                      size="xs"
                      disabled={browsing}
                      onClick={() => {
                        if (dirPickerOpen) {
                          setDirPickerOpen(false);
                        } else {
                          void handleBrowseDirectories();
                        }
                      }}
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
                      {dirPickerOpen ? "收起目录" : "选择同步目录"}
                    </Button>
                  </div>

                  {browseError && (
                    <div className="rounded-lg border border-[#fecdca] bg-[#FEF3F2] px-2.5 py-1.5 text-xs text-[#B42318]">
                      {browseError}
                    </div>
                  )}

                  {dirPickerOpen && browseItems.length > 0 && (
                    <div className="flex flex-col gap-1.5 border-t border-[#EAECEF] pt-2">
                      <div className="flex items-center justify-between text-[11.5px] text-[#6B7280]">
                        <div className="flex flex-wrap items-center gap-1">
                          {browseParentTrail.map((crumb, idx) => (
                            <span
                              key={`${crumb.id ?? "root"}-${idx}`}
                              className="inline-flex items-center gap-1"
                            >
                              {idx > 0 && (
                                <ChevronRight size={11} aria-hidden="true" />
                              )}
                              {crumb.label}
                            </span>
                          ))}
                        </div>
                        {browseParentTrail.length > 1 && (
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 px-1.5 text-[11px]"
                            onClick={() => void handleBrowseDirectories()}
                          >
                            返回根目录
                          </Button>
                        )}
                      </div>

                      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                        {browseItems.map((item) => {
                          const targetPath = (item.path || item.name).replace(
                            /^\/+|\/+$/g,
                            "",
                          );
                          const isAdded =
                            selectedPathPrefixes.includes(targetPath);
                          return (
                            <div
                              key={`${item.kind}-${item.id}`}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-white px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <Badge variant="secondary">
                                  {RESOURCE_KIND_LABELS[item.kind] ?? item.kind}
                                </Badge>
                                <span className="truncate font-medium text-[#0F0F10]">
                                  {item.name}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {(item.kind === "space" ||
                                  item.kind === "folder") && (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    className="h-6 px-2"
                                    disabled={browsing}
                                    onClick={() =>
                                      void handleBrowseDirectories(
                                        item.id,
                                        item.name,
                                      )
                                    }
                                  >
                                    展开
                                  </Button>
                                )}
                                <Button
                                  variant={isAdded ? "secondary" : "outline"}
                                  size="xs"
                                  className="h-6 px-2"
                                  onClick={() => toggleDirectoryChip(item)}
                                >
                                  {isAdded ? "已选" : "加入"}
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[#0F0F10]">
                      同步策略
                    </div>
                    <div className="truncate text-[11.5px] text-[#6B7280]">
                      {strategySummary}
                    </div>
                  </div>
                  <CollapsibleTrigger className="inline-flex h-7 w-auto shrink-0 items-center gap-1 rounded-lg border border-[#EAECEF] bg-white px-2.5 text-[12px] font-medium text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]">
                    <Settings2 size={12} aria-hidden="true" />
                    高级选项
                    <ChevronRight
                      size={12}
                      className={cn(
                        "transition-transform duration-150",
                        advancedOpen && "rotate-90",
                      )}
                      aria-hidden="true"
                    />
                  </CollapsibleTrigger>
                </div>

                <CollapsiblePanel className="mt-2 flex flex-col gap-3.5 rounded-xl border border-[#EAECEF] bg-white p-3.5">
                  <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[12.5px] font-medium text-[#0F0F10]">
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
                    <div className="flex flex-col gap-2">
                      <Field name="syncScheduleCustom">
                        <FieldLabel>自定义 5 位 Cron 表达式</FieldLabel>
                        <Input
                          className="font-mono"
                          value={customSchedule}
                          onValueChange={setCustomSchedule}
                          placeholder="0 */2 * * *"
                        />
                      </Field>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {CRON_PRESET_PILLS.map((preset) => (
                          <Button
                            key={preset.cron}
                            variant="outline"
                            size="xs"
                            className="h-6 rounded-full px-2.5 text-[11.5px] font-normal"
                            onClick={() => setCustomSchedule(preset.cron)}
                          >
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}

                  {isGitPlugin && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[12.5px] font-medium text-[#0F0F10]">
                        纳入同步的文件类型
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {FILE_TYPE_PRESETS.map((preset) => {
                          const active = fileTypePresets.includes(preset.key);
                          return (
                            <Button
                              key={preset.key}
                              variant={active ? "secondary" : "outline"}
                              size="xs"
                              className={cn(
                                "h-7 rounded-full px-3 text-[12px]",
                                active &&
                                  "border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#d6e7ff]",
                              )}
                              onClick={() => toggleFileTypePreset(preset.key)}
                            >
                              {active && <Check size={11} aria-hidden="true" />}
                              {preset.label}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#0F0F10]">
                      <Checkbox
                        checked={autoCompile}
                        onCheckedChange={(checked) =>
                          setAutoCompile(Boolean(checked))
                        }
                      />
                      <span>同步后自动走 OKF v0.3 编译整理</span>
                    </label>

                    {activePlugin.capabilities.deletions && (
                      <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#0F0F10]">
                        <Checkbox
                          checked={syncDeletions}
                          onCheckedChange={(checked) =>
                            setSyncDeletions(Boolean(checked))
                          }
                        />
                        <span>同步删除远端已移除的资料</span>
                      </label>
                    )}
                  </div>

                  {editingConn !== null && (
                    <>
                      <Separator />
                      <div className="flex flex-col gap-2.5">
                        {activePlugin.configFields
                          .filter((f) => f.type === "secret")
                          .map((field) => renderDynamicField(field))}
                      </div>
                    </>
                  )}

                  {pluginAdvancedFields.length > 0 && (
                    <>
                      <Separator />
                      <div className="flex flex-col gap-2.5">
                        {pluginAdvancedFields.map((field) =>
                          renderDynamicField(field),
                        )}
                      </div>
                    </>
                  )}

                  {isFeishuPlugin && (
                    <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                      {activePlugin.configFields
                        .filter(
                          (f) =>
                            f.key === "folderToken" || f.key === "documentIds",
                        )
                        .map((field) => renderDynamicField(field))}
                    </div>
                  )}
                </CollapsiblePanel>
              </Collapsible>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {!editingConn ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setWizardStep(1)}
                  >
                    <ArrowLeft size={13} aria-hidden="true" />
                    上一步
                  </Button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  {editingConn ? (
                    <>
                      <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                        取消
                      </DialogClose>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={savingAction !== null}
                      >
                        {savingAction ? "保存中..." : "保存连接配置"}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={savingAction !== null}
                        onClick={() => void persistConnection(false)}
                      >
                        {savingAction === "save" ? "保存中..." : "仅保存"}
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={savingAction !== null}
                      >
                        {savingAction === "save-sync" ? (
                          <Loader2
                            size={13}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Play size={12} aria-hidden="true" />
                        )}
                        {savingAction === "save-sync"
                          ? "接入并同步中..."
                          : "完成接入并立即同步"}
                      </Button>
                    </>
                  )}
                </div>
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
                            {localizeSyncRunStatus(log.status)}
                          </Badge>
                          {log.errorMessage && (
                            <div className="mt-1 max-w-[200px] truncate text-[11px] text-[#B42318]">
                              {log.errorMessage}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium text-foreground">
                            {localizeSyncTrigger(log.trigger)}
                          </div>
                          <div className="text-muted-foreground">
                            {log.syncMode === "incremental"
                              ? "增量同步"
                              : "全量同步"}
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
