import { BookOpen, Cloud, FileText, GitBranch, Plug } from "lucide-react";
import type {
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
} from "@/types";

export type FieldFormValue = string | boolean;
export type AuthMethod = "url" | "token" | "app";
export type FileTypePreset = "docs" | "code" | "config";
export type GitLabInstancePreset = "official" | "self-hosted";

export const SCHEDULE_PRESETS = [
  { value: "manual", label: "仅手动" },
  { value: "every:15m", label: "每 15 分钟" },
  { value: "every:1h", label: "每小时" },
  { value: "every:6h", label: "每 6 小时" },
  { value: "every:24h", label: "每天" },
  { value: "custom", label: "自定义周期" },
];

export const CRON_PRESET_PILLS = [
  { label: "每 2 小时", cron: "0 */2 * * *" },
  { label: "每天凌晨 3 点", cron: "0 3 * * *" },
  { label: "工作日早 9 点", cron: "0 9 * * 1-5" },
];

export const GITLAB_INSTANCE_ITEMS: Array<{
  value: GitLabInstancePreset;
  label: string;
}> = [
  { value: "official", label: "GitLab 官方" },
  { value: "self-hosted", label: "私有部署" },
];

export const FILE_TYPE_PRESETS: Array<{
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

export const KNOWN_PRESET_VALUES = new Set(
  SCHEDULE_PRESETS.map((p) => p.value).filter(
    (v) => v !== "manual" && v !== "custom",
  ),
);

export const CATEGORY_LABELS: Record<ConnectorPluginCategory, string> = {
  git: "代码仓库",
  docs: "协同文档",
  "cloud-drive": "云盘知识",
  custom: "自定义插件",
};

export const RESOURCE_KIND_LABELS: Record<string, string> = {
  repo: "仓库",
  project: "项目",
  space: "知识空间",
  folder: "目录",
  file: "文件",
  doc: "文档",
  branch: "分支",
};

export interface LocalizedPluginMeta {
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

export function getLocalizedPluginMeta(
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

export function PlatformBrandEmblem({
  pluginId,
  category,
}: {
  pluginId: string;
  category: ConnectorPluginCategory;
}) {
  if (pluginId === "github") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#0F0F10] font-mono text-[12px] font-bold tracking-tight text-white">
        GH
      </span>
    );
  }
  if (pluginId === "gitlab") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#FFF4ED] font-mono text-[12px] font-bold tracking-tight text-[#C4320A]">
        GL
      </span>
    );
  }
  if (pluginId === "feishu") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[13px] font-bold text-[#1B5FD6]">
        飞
      </span>
    );
  }
  if (pluginId === "lark") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#1B5FD6]">
        <BookOpen size={16} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[#EAECEF] bg-[#FAFAFB]">
      <CategoryIcon category={category} />
    </span>
  );
}

function CategoryIcon({ category }: { category: ConnectorPluginCategory }) {
  if (category === "git") {
    return (
      <GitBranch size={16} className="text-[#3782FF]" aria-hidden="true" />
    );
  }
  if (category === "docs") {
    return <FileText size={16} className="text-[#1B5FD6]" aria-hidden="true" />;
  }
  if (category === "cloud-drive") {
    return <Cloud size={16} className="text-[#3782FF]" aria-hidden="true" />;
  }
  return <Plug size={16} className="text-[#3782FF]" aria-hidden="true" />;
}

export function localizeSyncRunStatus(status: string): string {
  const lower = status.toLowerCase();
  if (lower === "success") return "成功";
  if (lower === "failed") return "失败";
  if (lower === "running") return "执行中";
  return status;
}

export function localizeSyncTrigger(trigger: string): string {
  const lower = trigger.toLowerCase();
  if (lower === "manual") return "手动触发";
  if (lower === "schedule" || lower === "scheduled") return "定时调度";
  if (lower === "webhook") return "事件触发";
  return trigger;
}

export function asString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

export function asStringList(val: unknown): string[] {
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

export function inferFilePresetsFromExtensions(
  exts: string[],
): FileTypePreset[] {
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

export function buildExtensionsFromPresets(
  presets: FileTypePreset[],
): string[] {
  const out = new Set<string>();
  for (const preset of FILE_TYPE_PRESETS) {
    if (presets.includes(preset.key)) {
      for (const ext of preset.extensions) out.add(ext);
    }
  }
  return Array.from(out);
}

export function buildInitialFieldValues(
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

export function serializeConfigFields(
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

export function summarizeConnectionTarget(
  conn: ExternalSyncConnection,
): string[] {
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

export function extractLastSyncCounts(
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

export function formatScheduleLabel(schedule: string | null): string {
  if (!schedule) return "仅手动";
  const preset = SCHEDULE_PRESETS.find((p) => p.value === schedule);
  return preset ? preset.label : `Cron: ${schedule}`;
}

export function defaultAuthMethodFor(
  plugin: ConnectorPluginManifest,
): AuthMethod {
  if (plugin.id === "github" || plugin.id === "gitlab") return "url";
  if (plugin.id === "feishu" || plugin.id === "lark") return "app";
  return "token";
}

const CRON_FIELD_REGEX = /^(\*|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$/;

export function describeCronExpression(raw: string): {
  valid: boolean;
  hint: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      hint: "请输入 5 位 Cron（分 时 日 月 周），例如 0 */2 * * *",
    };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      valid: false,
      hint: `当前为 ${fields.length} 位，需要标准 5 位（分 时 日 月 周）`,
    };
  }
  const [min, hour, dom, mon, dow] = fields;
  if (!fields.every((f) => CRON_FIELD_REGEX.test(f))) {
    return {
      valid: false,
      hint: "包含无效 Cron 语法，支持数字、*、/、- 与逗号",
    };
  }
  if (
    min === "0" &&
    hour.startsWith("*/") &&
    dom === "*" &&
    mon === "*" &&
    dow === "*"
  ) {
    return { valid: true, hint: `每 ${hour.slice(2)} 小时整点执行` };
  }
  if (
    min.startsWith("*/") &&
    hour === "*" &&
    dom === "*" &&
    mon === "*" &&
    dow === "*"
  ) {
    return { valid: true, hint: `每 ${min.slice(2)} 分钟执行一次` };
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
    const hh = hour.padStart(2, "0");
    const mm = min.padStart(2, "0");
    if (dow === "*") return { valid: true, hint: `每天 ${hh}:${mm} 执行` };
    if (dow === "1-5") return { valid: true, hint: `工作日 ${hh}:${mm} 执行` };
    return { valid: true, hint: `周 ${dow} 的 ${hh}:${mm} 执行` };
  }
  return { valid: true, hint: "5 位 Cron 格式有效（分 时 日 月 周）" };
}
