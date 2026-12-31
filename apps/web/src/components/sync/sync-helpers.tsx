import * as L from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import * as F from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import * as SC from "@/components/ui/segmented-control";
import * as S from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ConnectorConfigField,
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
  PaginationMeta,
} from "@/types";

export type FieldFormValue = string | boolean;
export type AuthMethod = "url" | "token" | "app";
export type FileTypePreset = "docs" | "code" | "config";
export type GitLabInstancePreset = "official" | "self-hosted";
export interface LocalizedPluginMeta {
  title: string;
  description: string;
  capabilitiesText: string;
}

type Opt<T extends string = string> = { value: T; label: string };
const ps = (s: string) => s.split(",").map((x) => x.split("|"));
const toOpts = <T extends string>(s: string): Opt<T>[] =>
  ps(s).map(([value, label]) => ({ value: value as T, label }));
const toMap = <K extends string>(s: string) =>
  Object.fromEntries(ps(s)) as Record<K, string>;

export const SCHEDULE_PRESETS = toOpts(
  "manual|仅手动,every:15m|每 15 分钟,every:1h|每小时,every:6h|每 6 小时,every:24h|每天,custom|自定义周期",
);
export const CRON_PRESET_PILLS = ps(
  "0 */2 * * *|每 2 小时,0 3 * * *|每天凌晨 3 点,0 9 * * 1-5|工作日早 9 点",
).map(([cron, label]) => ({ label, cron }));
export const GITLAB_INSTANCE_ITEMS = toOpts<GitLabInstancePreset>(
  "official|GitLab 官方,self-hosted|私有部署",
);
export const FILE_TYPE_PRESETS = ps(
  "docs|文档|.md .mdx .txt .rst,code|代码|.ts .tsx .js .jsx .py .go .rs .java .kt .sql,config|配置文件|.json .yaml .yml .toml",
).map(([k, label, e]) => ({
  key: k as FileTypePreset,
  label,
  extensions: e.split(" "),
}));
export const KNOWN_PRESET_VALUES = new Set(
  SCHEDULE_PRESETS.map((p) => p.value).filter(
    (v) => v !== "manual" && v !== "custom",
  ),
);
export const CATEGORY_LABELS = toMap<ConnectorPluginCategory>(
  "git|代码仓库,docs|协同文档,cloud-drive|云盘知识,custom|自定义插件",
);
export const RESOURCE_KIND_LABELS = toMap<string>(
  "repo|仓库,project|项目,space|知识空间,folder|目录,file|文件,doc|文档,branch|分支",
);
export const LIST_BOX =
  "divide-y divide-[#ECEEF2] overflow-hidden rounded-[10px] border border-[#E4E6EB] bg-white";

const BUILTIN: Record<string, string> = {
  github:
    "GitHub 代码仓|同步仓库文档、README 与源码注释，自动增量更新。|代码仓库 · 增量同步 · 目录筛选",
  gitlab:
    "GitLab 仓库|接入官方或私有部署项目，同步研发规范与代码知识。|私有部署 · 增量同步 · 目录筛选",
  feishu:
    "飞书知识库|直连云文档与 Wiki 知识空间，同步团队最新文档。|协同文档 · 空间浏览 · 定时同步",
  lark: "Lark 知识库|接入国际版 Lark 知识空间与团队文档。|协同文档 · 空间浏览 · 定时同步",
};
const BRAND: Record<string, [string, string?]> = {
  github: ["bg-[#0F0F10] font-mono text-xs font-bold text-white", "GH"],
  gitlab: [
    "border border-[#FCD99B] bg-[#FFF7E6] font-mono text-xs font-bold text-[#9A4A00]",
    "GL",
  ],
  feishu: [
    "border border-[#C9DDFE] bg-[#EEF4FF] text-[13px] font-bold text-[#1D63DF]",
    "飞",
  ],
  lark: ["border border-[#C9DDFE] bg-[#EEF4FF] text-[#1D63DF]"],
};
const RUN_ST = toMap<string>(
  "success|成功,partial|部分同步,failed|失败,running|执行中,canceled|已取消",
);
const TRIG = toMap<string>(
  "manual|手动触发,schedule|定时调度,scheduled|定时调度,webhook|事件触发",
);
const ICONS = {
  git: L.GitBranch,
  docs: L.FileText,
  "cloud-drive": L.Cloud,
  custom: L.Plug,
} as const;
const CRON_RE = /^(\*|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$/;
const STATUS = ps(
  "bg-[#3782FF]|text-[#1D63DF]|同步中,bg-[#D92D20]|text-[#B42318]|同步异常,bg-[#8C93A1]|text-[#5C626E]|已暂停,bg-[#00C352]|text-[#007A33]|已启用,bg-[#F59E0B]|text-[#9A4A00]|部分同步",
).map(([dot, text, label]) => ({ dot, text, label }));
const EMB = "flex size-9 shrink-0 items-center justify-center rounded-[8px]";
const ERR =
  "flex items-start gap-2 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]";

export const ic = (C: L.LucideIcon, sz = 12, cls?: string) => (
  <C size={sz} className={cls} aria-hidden="true" />
);
export const errMessage = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
export const localizeSyncRunStatus = (s: string) =>
  RUN_ST[s.toLowerCase()] ?? s;
export const localizeSyncTrigger = (t: string) => TRIG[t.toLowerCase()] ?? t;
export const asString = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const formatScheduleLabel = (s: string | null) =>
  !s
    ? "仅手动"
    : (SCHEDULE_PRESETS.find((p) => p.value === s)?.label ?? `Cron: ${s}`);
export const defaultAuthMethodFor = (p: ConnectorPluginManifest): AuthMethod =>
  p.id === "github" || p.id === "gitlab"
    ? "url"
    : p.id === "feishu" || p.id === "lark"
      ? "app"
      : "token";
export const getConnectionStatusMeta = (
  c: ExternalSyncConnection,
  run: boolean,
) =>
  STATUS[
    run
      ? 0
      : c.status === "error" || c.lastSyncStatus === "failed"
        ? 1
        : c.status === "paused"
          ? 2
          : c.lastSyncStatus === "partial"
            ? 4
            : 3
  ];

export function getLocalizedPluginMeta(
  p: ConnectorPluginManifest,
): LocalizedPluginMeta {
  const [title, description, capabilitiesText] = BUILTIN[p.id]
    ? BUILTIN[p.id].split("|")
    : [
        p.name,
        p.description,
        [
          CATEGORY_LABELS[p.category],
          p.capabilities.incremental && "增量同步",
          p.capabilities.browse && "目录浏览",
        ]
          .filter(Boolean)
          .join(" · "),
      ];
  return { title, description, capabilitiesText };
}

export function PlatformBrandEmblem(p: {
  pluginId: string;
  category: ConnectorPluginCategory;
}) {
  const b = BRAND[p.pluginId];
  return (
    <span className={cn(EMB, b?.[0] ?? "border border-[#E4E6EB] bg-[#F7F8FA]")}>
      {b
        ? (b[1] ?? ic(L.BookOpen, 16))
        : ic(ICONS[p.category], 16, "text-[#1D63DF]")}
    </span>
  );
}

export const asStringList = (v: unknown): string[] =>
  (Array.isArray(v)
    ? v.filter((i): i is string => typeof i === "string")
    : typeof v === "string"
      ? v.split(/[\n,]+/)
      : []
  )
    .map((s) => s.trim())
    .filter(Boolean);

export function inferFilePresetsFromExtensions(
  exts: string[],
): FileTypePreset[] {
  if (!exts.length) return ["docs", "code"];
  const set = new Set(exts.map((e) => e.toLowerCase()));
  const m = FILE_TYPE_PRESETS.filter((p) =>
    p.extensions.some((e) => set.has(e)),
  ).map((p) => p.key);
  return m.length ? m : ["docs"];
}

export const buildExtensionsFromPresets = (presets: FileTypePreset[]) => [
  ...new Set(
    FILE_TYPE_PRESETS.filter((p) => presets.includes(p.key)).flatMap(
      (p) => p.extensions,
    ),
  ),
];

export function buildInitialFieldValues(
  plugin: ConnectorPluginManifest,
  editing?: ExternalSyncConnection | null,
) {
  const sum: Record<string, unknown> = editing?.configSummary ?? {};
  return Object.fromEntries(
    plugin.configFields.map((f): [string, FieldFormValue] => {
      const v = f.type === "secret" ? undefined : sum[f.key];
      const val: FieldFormValue =
        f.type === "boolean"
          ? v == null
            ? f.defaultValue === true
            : Boolean(v)
          : f.type === "secret"
            ? ""
            : f.type === "string-list" && Array.isArray(v)
              ? v.map(String).join("\n")
              : v != null && typeof v !== "object"
                ? String(v)
                : String(f.defaultValue ?? f.options?.[0]?.value ?? "");
      return [f.key, val];
    }),
  ) as Record<string, FieldFormValue>;
}

export function serializeConfigFields(
  plugin: ConnectorPluginManifest,
  values: Record<string, FieldFormValue>,
  isEdit: boolean,
) {
  const out: ExternalSyncConfigInput = {};
  for (const f of plugin.configFields) {
    const raw = values[f.key];
    if (f.type === "boolean") out[f.key] = Boolean(raw);
    else if (f.type === "string-list") {
      const l = asStringList(raw);
      if (l.length || isEdit) out[f.key] = l;
    } else if (typeof raw === "string" && raw.trim()) out[f.key] = raw.trim();
  }
  return out;
}

export function summarizeConnectionTarget(conn: ExternalSyncConnection) {
  const s = conn.configSummary;
  const [o, r, p] = [asString(s.owner), asString(s.repo), s.projectId];
  const out = [
    o && r ? `${o}/${r}` : r,
    typeof p === "string" || typeof p === "number" ? `项目 ${p}` : "",
    asString(s.branch) && `@${asString(s.branch)}`,
    asString(s.spaceId) && `知识空间 ${asString(s.spaceId)}`,
    asStringList(s.wikiNodeTokens).length > 0 &&
      `限定 ${asStringList(s.wikiNodeTokens).length} 个节点`,
    asString(s.folderToken) && `文件夹 ${asString(s.folderToken)}`,
    asStringList(s.documentIds).length > 0 &&
      `另选 ${asStringList(s.documentIds).length} 篇文档`,
    ...asStringList(s.pathPrefixes),
    asString(s.baseUrl),
  ].filter((value): value is string => Boolean(value));
  return out.length
    ? out
    : Object.entries(s)
        .filter(([k]) => k !== "hasToken" && k !== "hasAppSecret")
        .flatMap(([k, v]) =>
          typeof v === "string" && v.trim()
            ? [`${k}: ${v}`]
            : Array.isArray(v) && v.length
              ? [`${k}: ${v.length} 项`]
              : [],
        )
        .slice(0, 3);
}

export function extractLastSyncCounts(s: Record<string, unknown> | null) {
  if (!s) return null;
  const n = (a: string, b: string) =>
    typeof s[a] === "number" ? s[a] : typeof s[b] === "number" ? s[b] : null;
  const [a, u, d] = [
    n("itemsAdded", "added"),
    n("itemsUpdated", "updated"),
    n("itemsDeleted", "deleted"),
  ];
  return a === null && u === null && d === null
    ? null
    : { added: a ?? 0, updated: u ?? 0, deleted: d ?? 0 };
}

export function describeCronExpression(raw: string) {
  const f = raw.trim().split(/\s+/).filter(Boolean);
  const [min, hr, dom, mon, dow] = f;
  if (!f.length)
    return { valid: false, hint: "请输入 5 位 Cron，如 0 */2 * * *" };
  if (f.length !== 5)
    return { valid: false, hint: `需 5 位（当前 ${f.length} 位）` };
  if (!f.every((x) => CRON_RE.test(x)))
    return { valid: false, hint: "无效 Cron 语法" };
  const star = dom === "*" && mon === "*";
  const day = dow === "*" ? "每天" : dow === "1-5" ? "工作日" : `周 ${dow} `;
  const hint =
    min === "0" && hr.startsWith("*/") && star && dow === "*"
      ? `每 ${hr.slice(2)} 小时执行`
      : min.startsWith("*/") && hr === "*" && star && dow === "*"
        ? `每 ${min.slice(2)} 分钟执行`
        : /^\d+$/.test(min) && /^\d+$/.test(hr) && star
          ? `${day}${hr.padStart(2, "0")}:${min.padStart(2, "0")} 执行`
          : "5 位 Cron 有效";
  return { valid: true, hint };
}

export const errBox = (msg: string, cls?: string) => (
  <div className={cn(ERR, cls)}>
    {ic(L.AlertTriangle, 13, "mt-0.5 shrink-0")}
    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{msg}</span>
  </div>
);
export const xbtn = (c: ReactNode, fn: () => void, dis?: boolean) => (
  <Button
    variant="outline"
    size="xs"
    className="h-8 shrink-0 bg-white"
    disabled={dis}
    onClick={fn}
  >
    {c}
  </Button>
);

export const pluginList = (
  plugins: ConnectorPluginManifest[],
  btn: string,
  onPick: (pl: ConnectorPluginManifest) => void,
  counts?: Map<string, number>,
  canAct = true,
) => (
  <div className={LIST_BOX}>
    {plugins.map((pl) => {
      const m = getLocalizedPluginMeta(pl);
      const cnt = counts?.get(pl.id) ?? 0;
      return (
        <div
          key={pl.id}
          className="flex items-center gap-3 px-4 py-3.5 transition-colors duration-150 hover:bg-[#FAFBFD] max-[520px]:gap-2 max-[520px]:px-3"
        >
          <PlatformBrandEmblem pluginId={pl.id} category={pl.category} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-[#0F0F10]">
              {m.title}{" "}
              <span className="text-xs font-normal tabular-nums text-[#5C626E]">
                {CATEGORY_LABELS[pl.category]}
                {cnt ? ` · 已接入 ${cnt}` : ""}
              </span>
            </div>
            <div className="mt-0.5 line-clamp-2 text-xs leading-5 text-[#474B54]">
              {m.description}
            </div>
          </div>
          {canAct && xbtn(btn, () => onPick(pl))}
        </div>
      );
    })}
  </div>
);

export const pagBar = (
  pg: PaginationMeta | undefined,
  aria: string,
  fn: (p: number) => void,
  cls?: string,
) =>
  !pg || pg.totalPages <= 1 ? null : (
    <nav
      aria-label={aria}
      className={cn(
        "flex items-center justify-between gap-2 text-xs text-[#5C626E]",
        cls,
      )}
    >
      <span className="font-mono tabular-nums">
        第 {pg.page} / {pg.totalPages} 页 · 共 {pg.total} 条
      </span>
      <span className="flex gap-1.5">
        {xbtn("上一页", () => fn(pg.page - 1), pg.page <= 1)}
        {xbtn("下一页", () => fn(pg.page + 1), pg.page >= pg.totalPages)}
      </span>
    </nav>
  );

export const sel = <T extends string>(
  items: Opt<T>[],
  val: T,
  set: (v: T) => void,
) => (
  <S.Select
    items={items}
    value={val}
    onValueChange={(n) => typeof n === "string" && n && set(n as T)}
  >
    <S.SelectTrigger>
      <S.SelectValue />
    </S.SelectTrigger>
    <S.SelectContent>
      {items.map((i) => (
        <S.SelectItem key={i.value} value={i.value}>
          {i.label}
        </S.SelectItem>
      ))}
    </S.SelectContent>
  </S.Select>
);

export const seg = <T extends string>(
  aria: string,
  val: string,
  opts: ReadonlyArray<readonly [T, string]>,
  set: (v: T) => void,
) => (
  <SC.SegmentedControl
    aria-label={aria}
    value={val}
    onValueChange={(v) => v && set(v as T)}
  >
    {opts.map(([k, t]) => (
      <SC.SegmentedControlItem key={k} value={k}>
        {t}
      </SC.SegmentedControlItem>
    ))}
  </SC.SegmentedControl>
);

export const sw = (
  label: string,
  on: boolean,
  set: (c: boolean) => void,
  help?: string,
) => (
  <div className="space-y-1 text-xs">
    <div className="flex items-center justify-between gap-3 font-medium text-[#0F0F10]">
      <span>{label}</span>
      <Switch size="sm" aria-label={label} checked={on} onCheckedChange={set} />
    </div>
    {help && <div className="text-[#5C626E]">{help}</div>}
  </div>
);

export const fld = (
  name: string,
  label: ReactNode,
  ctrl: ReactNode,
  help?: ReactNode,
  cls?: string,
) => (
  <F.Field key={name} name={name} className={cls}>
    <F.FieldLabel>{label}</F.FieldLabel>
    {ctrl}
    {help && <F.FieldDescription>{help}</F.FieldDescription>}
  </F.Field>
);

const fieldText: Record<string, [string, string?]> = {
  owner: ["仓库所有者或组织"],
  repo: ["仓库名称"],
  projectId: ["GitLab 项目 ID 或路径"],
  token: ["个人访问令牌", "私有仓库需提供有读取权限的令牌。"],
  webhookSecret: ["Webhook 密钥", "用于校验代码仓库发送的推送事件。"],
  branch: ["分支"],
  baseUrl: ["服务地址"],
  appId: ["应用 ID（App ID）"],
  appSecret: ["应用密钥（App Secret）"],
  accessToken: ["访问令牌"],
  spaceId: ["知识空间 ID"],
  wikiNodeTokens: [
    "知识空间节点",
    "每行一个节点标识，包含子页面。留空时同步整个已选空间。",
  ],
  folderToken: ["云盘文件夹标识", "单独追加同步的云盘目录。"],
  documentIds: ["云文档 ID", "单独追加同步的云文档，每行一个 ID。"],
  pathPrefixes: [
    "目录或文件路径",
    "每行一个仓库相对路径，留空时同步整个仓库。",
  ],
  includeExtensions: ["文件扩展名", "用逗号或换行分隔。"],
};

export function cfgField(
  f: ConnectorConfigField,
  val: FieldFormValue | undefined,
  set: (v: FieldFormValue) => void,
  isEdit: boolean,
  skip: boolean,
  reqOver?: boolean,
) {
  if (f.type === "boolean")
    return <div key={f.key}>{sw(f.label, Boolean(val), set, f.helpText)}</div>;
  const str = typeof val === "string" ? val : "";
  const sec = f.type === "secret";
  const req = reqOver ?? f.required;
  const ph = sec && isEdit ? "留空保持不变" : f.placeholder;
  const ctrl =
    f.type === "select" && f.options?.length ? (
      sel(f.options, str || f.options[0].value, set)
    ) : f.type === "string-list" ? (
      <Textarea
        rows={2}
        className="font-mono text-xs"
        value={str}
        onValueChange={set}
        placeholder={ph ?? "逗号或换行分隔"}
        required={req}
      />
    ) : (
      <Input
        type={sec ? "password" : f.type === "url" ? "url" : "text"}
        data-agent-secret={sec ? "" : undefined}
        autoComplete={sec ? "new-password" : "off"}
        spellCheck={false}
        value={str}
        onValueChange={set}
        placeholder={ph}
        required={req && !(sec && (isEdit || skip))}
      />
    );
  const [label, help] = fieldText[f.key] ?? [f.label, f.helpText];
  const lbl = req && !(sec && isEdit) ? `${label} *` : label;
  return fld(`sync-${f.key}`, lbl, ctrl, help);
}
