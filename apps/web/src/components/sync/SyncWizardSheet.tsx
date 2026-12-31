import * as L from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import * as api from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import * as Sh from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ConnectorConfigField,
  ConnectorPluginManifest,
  ExternalResourceItem,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
  KnowledgeBase,
  SyncMode,
} from "@/types";
import * as H from "./sync-helpers";
import type { AuthMethod, FieldFormValue } from "./sync-helpers";

interface SyncWizardSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  kb: KnowledgeBase;
  plugins: ConnectorPluginManifest[];
  initialPlugin: ConnectorPluginManifest | null;
  editingConn: ExternalSyncConnection | null;
  connectedCountByType: Map<string, number>;
  onSaved: (
    savedConn: ExternalSyncConnection | null,
    runImmediately: boolean,
  ) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type Busy = "" | "s1" | "dir" | "save" | "sync";
const MODE_OPTS = [
  ["incremental", "增量同步"],
  ["full", "全量同步"],
] as const;
const GIT_AUTH = [
  ["url", "仓库链接"],
  ["token", "Token"],
] as const;
const FS_AUTH = [
  ["app", "应用凭据"],
  ["token", "Token"],
] as const;
const G2 = "grid grid-cols-2 gap-3 max-[640px]:grid-cols-1";
const MINI =
  "cursor-pointer rounded-[6px] border border-[#D3D7DF] bg-white px-2 py-0.5 text-xs text-[#474B54] transition-colors duration-150 hover:bg-[#F7F8FA] hover:text-[#0F0F10] data-[on]:border-[#C9DDFE] data-[on]:bg-[#EEF4FF] data-[on]:font-medium data-[on]:text-[#1D63DF]";
const fbtn = (
  c: ReactNode,
  fn?: () => void,
  v: "ghost" | "outline" | "default" = "default",
  form?: string,
  dis?: boolean,
) => (
  <Button
    type={form ? "submit" : "button"}
    form={form}
    variant={v}
    size="sm"
    disabled={dis}
    onClick={fn}
  >
    {c}
  </Button>
);

function makeState(
  plugin: ConnectorPluginManifest | null,
  editing?: ExternalSyncConnection | null,
) {
  const vals = plugin ? H.buildInitialFieldValues(plugin, editing) : {};
  if (
    !editing &&
    (plugin?.id === "github" || plugin?.id === "gitlab") &&
    !H.asString(vals.includeExtensions)
  )
    vals.includeExtensions = H.buildExtensionsFromPresets([
      "docs",
      "code",
    ]).join("\n");
  const sc = editing?.syncSchedule;
  const known = Boolean(sc && H.KNOWN_PRESET_VALUES.has(sc));
  return {
    plugin,
    step: (!plugin ? 0 : editing ? 2 : 1) as 0 | 1 | 2,
    skip: false,
    auth: (plugin ? H.defaultAuthMethodFor(plugin) : "url") as AuthMethod,
    name: editing?.name ?? "",
    vals,
    mode: (editing?.syncMode ??
      (plugin?.capabilities.incremental ? "incremental" : "full")) as SyncMode,
    sched: !editing ? "every:6h" : !sc ? "manual" : known ? sc : "custom",
    cron: editing && sc && !known ? sc : "",
    auto: editing?.autoCompile ?? true,
    del: editing?.syncDeletions ?? false,
    adv: false,
    busy: "" as Busy,
    err: null as string | null,
    summary: (editing
      ? [H.summarizeConnectionTarget(editing).join(" · ") || editing.name]
      : null) as [string, string?] | null,
    items: [] as ExternalResourceItem[],
    trail: [] as Array<{ id?: string; label: string }>,
    q: "",
    bOpen: false,
  };
}

export function SyncWizardSheet(p: SyncWizardSheetProps) {
  const [s, setS] = useState(() => makeState(p.initialPlugin, p.editingConn));
  const patch = (u: Partial<typeof s>) => setS((prev) => ({ ...prev, ...u }));
  const setVal = (k: string, val: FieldFormValue) =>
    setS((prev) => ({ ...prev, vals: { ...prev.vals, [k]: val } }));
  const v = (k: string) => H.asString(s.vals[k]);
  const vl = (k: string) => H.asStringList(s.vals[k]);
  const toggleListVal = (k: string, item: string) => {
    const cur = vl(k);
    setVal(
      k,
      (cur.includes(item)
        ? cur.filter((x) => x !== item)
        : [...cur, item]
      ).join("\n"),
    );
  };

  useEffect(() => {
    if (p.open) setS(makeState(p.initialPlugin, p.editingConn));
  }, [p.open, p.initialPlugin, p.editingConn]);

  const plugin = s.plugin;
  const isGh = plugin?.id === "github";
  const isGl = plugin?.id === "gitlab";
  const isGit = isGh || isGl;
  const isFeishu = plugin?.id === "feishu" || plugin?.id === "lark";
  const fields = plugin?.configFields ?? [];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const pick = (keys: string[]) =>
    keys
      .map((k) => byKey.get(k))
      .filter((f): f is ConnectorConfigField => Boolean(f));
  const s1Keys = isGit
    ? s.auth === "url"
      ? ["repoUrl", "token"]
      : isGl
        ? ["baseUrl", "token"]
        : ["token", "baseUrl"]
    : isFeishu
      ? s.auth === "app"
        ? ["appId", "appSecret"]
        : ["accessToken"]
      : [];
  const authF = fields.filter((f) => f.group === "auth");
  const step1F = s1Keys.length
    ? pick(s1Keys)
    : authF.length
      ? authF
      : fields.filter((f) => f.required);
  const reqSet = new Set(
    isGit ? [s.auth === "url" ? "repoUrl" : "token"] : isFeishu ? s1Keys : [],
  );
  const effSched =
    s.sched === "manual"
      ? null
      : s.sched === "custom"
        ? s.cron.trim() || null
        : s.sched;
  const cron =
    s.sched === "custom"
      ? H.describeCronExpression(s.cron)
      : { valid: true, hint: "" };

  const handleStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plugin || s.busy) return;
    const miss = step1F.find((f) => reqSet.has(f.key) && !v(f.key));
    if (miss) return patch({ err: `请填写 ${miss.label}` });
    const cfg: ExternalSyncConfigInput =
      isGit || isFeishu
        ? Object.fromEntries(
            (isFeishu ? [...step1F, ...pick(["baseUrl"])] : step1F)
              .map((f) => [f.key, v(f.key)])
              .filter(([, val]) => Boolean(val)),
          )
        : H.serializeConfigFields(plugin, s.vals, false);
    patch({ busy: "s1", err: null, skip: false });
    try {
      const res = await api.testSyncConnectionDraft(p.config, p.kb.id, {
        type: plugin.id,
        config: cfg,
      });
      if (!res.ok) return patch({ err: res.message || "连接校验失败" });
      const d = res.details ?? {};
      const g = (k: string) => H.asString(d[k]);
      if (isGit && s.auth === "url") {
        const [br, o, r, pwn, dBu] = [
          g("branch") || g("defaultBranch") || "main",
          g("owner"),
          g("repo"),
          g("pathWithNamespace"),
          g("baseUrl"),
        ];
        const proj = pwn || (d.id != null ? String(d.id) : "");
        const tgt = isGh
          ? { ...(o && { owner: o }), ...(r && { repo: r }) }
          : { ...(proj && { projectId: proj }) };
        const label = isGh
          ? g("fullName") || (o && r ? `${o}/${r}` : v("repoUrl"))
          : pwn || g("name") || v("repoUrl");
        return patch({
          vals: {
            ...s.vals,
            ...tgt,
            ...(dBu && { baseUrl: dBu }),
            branch: br,
            pathPrefixes: H.asStringList(d.pathPrefixes).join("\n"),
          },
          name: s.name.trim() || label,
          summary: [label, `分支 ${br}`],
          items: [],
          bOpen: false,
          step: 2,
        });
      }
      if (isGit || isFeishu) {
        const items = await api
          .browseSyncResources(p.config, p.kb.id, {
            type: plugin.id,
            config: cfg,
          })
          .then((r) => r.items)
          .catch(() => {
            if (!isFeishu) throw new Error("浏览远端仓库失败");
            const list = Array.isArray(d.spaces) ? d.spaces : [];
            return list.flatMap((x): ExternalResourceItem[] => {
              const id = H.asString((x as { id?: unknown })?.id);
              return id
                ? [
                    {
                      id,
                      name: H.asString((x as { name?: unknown })?.name) || id,
                      path: id,
                      kind: "space",
                    },
                  ]
                : [];
            });
          });
        return patch({
          items,
          trail: [],
          q: "",
          bOpen: items.length > 0,
          summary: [
            `${H.getLocalizedPluginMeta(plugin).title}已连接`,
            `可选 ${items.length} 个${isFeishu ? "知识空间" : "仓库"}`,
          ],
          step: 2,
        });
      }
      patch({ summary: [res.message || "认证通过"], step: 2 });
    } catch (er) {
      patch({ err: H.errMessage(er, "连接识别失败") });
    } finally {
      patch({ busy: "" });
    }
  };

  const browseDirs = (parentId?: string, label?: string, idx?: number) => {
    if (!plugin) return;
    patch({ busy: "dir", err: null, bOpen: true });
    void api
      .browseSyncResources(
        p.config,
        p.kb.id,
        {
          type: plugin.id,
          config: H.serializeConfigFields(
            plugin,
            s.vals,
            p.editingConn !== null,
          ),
          ...(parentId && { parentId }),
        },
        p.editingConn?.id,
      )
      .then(({ items }) =>
        setS((prev) => ({
          ...prev,
          busy: "",
          items,
          q: "",
          bOpen: true,
          trail:
            idx !== undefined
              ? prev.trail.slice(0, idx + 1)
              : !parentId
                ? [{ label: "根目录" }]
                : label
                  ? [...prev.trail, { id: parentId, label }]
                  : prev.trail,
        })),
      )
      .catch((e) =>
        patch({ busy: "", err: H.errMessage(e, "浏览远端目录失败") }),
      );
  };

  const pickItem = (item: ExternalResourceItem) => {
    if (item.kind === "repo" || item.kind === "project") {
      const [owner = "", repo = item.name] = (item.id || item.name)
        .split("/")
        .filter(Boolean);
      const branch = item.path?.trim() || "main";
      return patch({
        err: null,
        name: item.name,
        vals: {
          ...s.vals,
          pathPrefixes: "",
          ...(isGh ? { owner, repo, branch } : { projectId: item.id, branch }),
        },
      });
    }
    if (item.kind === "space")
      return patch({
        err: null,
        name: item.name,
        vals: { ...s.vals, spaceId: item.id, wikiNodeTokens: "" },
        bOpen: false,
        q: "",
      });
    if (isFeishu && v("spaceId")) toggleListVal("wikiNodeTokens", item.id);
    else if (isFeishu)
      item.kind === "folder"
        ? setVal("folderToken", v("folderToken") === item.id ? "" : item.id)
        : item.kind === "doc" && toggleListVal("documentIds", item.id);
    else {
      const tp = (item.path || item.name).replace(/^\/+|\/+$/g, "");
      if (tp) toggleListVal("pathPrefixes", tp);
    }
  };

  const persist = async (runNow: boolean) => {
    if (!plugin || s.busy) return;
    patch({ err: null });
    const [owner, repo, proj] = [v("owner"), v("repo"), v("projectId")];
    const bad = [
      [isGh && !(owner && repo) && !v("repoUrl"), "请填写目标 GitHub 仓库"],
      [isGl && !proj && !v("repoUrl"), "请填写目标 GitLab 项目"],
      [
        isFeishu &&
          !v("spaceId") &&
          !v("folderToken") &&
          !vl("documentIds").length,
        "请选择知识空间或填写目录/文档 ID",
      ],
      [s.sched === "custom" && !cron.valid, cron.hint],
    ].find(([c]) => c);
    if (bad)
      return patch({
        err: String(bad[1]),
        ...(s.sched === "custom" && !cron.valid && { adv: true }),
      });

    const name =
      s.name.trim() ||
      (isGh && owner && repo
        ? `${owner}/${repo}`
        : isGl && proj
          ? proj
          : `${plugin.name} 同步`);
    const cfg = H.serializeConfigFields(plugin, s.vals, p.editingConn !== null);
    const base = {
      name,
      syncMode: s.mode,
      syncSchedule: effSched,
      autoCompile: s.auto,
      syncDeletions: s.del,
    };
    patch({ busy: runNow ? "sync" : "save" });
    try {
      const created = p.editingConn
        ? (await api.updateSyncConnection(p.config, p.kb.id, p.editingConn.id, {
            ...base,
            config: Object.keys(cfg).length ? cfg : undefined,
          }),
          null)
        : await api.createSyncConnection(p.config, p.kb.id, {
            ...base,
            type: plugin.id,
            config: cfg,
          });
      p.onOpenChange(false);
      p.onNotify(
        p.editingConn
          ? `已更新「${name}」`
          : runNow
            ? `已接入「${name}」，正在同步...`
            : `已接入「${name}」`,
        !p.editingConn && runNow ? "info" : "success",
      );
      p.onSaved(created, !p.editingConn && runNow);
    } catch (e) {
      patch({ err: H.errMessage(e, "保存失败，请检查凭据和同步范围。") });
    } finally {
      patch({ busy: "" });
    }
  };

  const rf = (f: ConnectorConfigField, req?: boolean) =>
    H.cfgField(
      f,
      s.vals[f.key],
      (val) => setVal(f.key, val),
      p.editingConn !== null,
      s.skip,
      req,
    );
  const close = () => p.onOpenChange(false);
  const isStep1 = s.step === 1 && !p.editingConn;
  const saving = s.busy === "save" || s.busy === "sync";

  let body: ReactNode = null;
  if (s.step === 0 && !p.editingConn) {
    body = H.pluginList(
      p.plugins,
      "配置",
      (pl) => setS(makeState(pl)),
      p.connectedCountByType,
    );
  } else if (plugin && isStep1) {
    body = (
      <form
        id="sync-wizard-step1-form"
        className="space-y-4"
        onSubmit={handleStep1}
      >
        {(isGit || isFeishu) &&
          H.seg("认证方式", s.auth, isFeishu ? FS_AUTH : GIT_AUTH, (auth) =>
            patch({
              auth,
              err: null,
              vals: {
                ...s.vals,
                ...(isFeishu
                  ? auth === "app"
                    ? { accessToken: "" }
                    : { appId: "", appSecret: "" }
                  : auth === "token"
                    ? { repoUrl: "" }
                    : {}),
              },
            }),
          )}
        <div className={isFeishu && s.auth === "app" ? G2 : "space-y-3"}>
          {step1F.map((f) =>
            rf(f, isGit || isFeishu ? reqSet.has(f.key) : undefined),
          )}
        </div>
        {isFeishu && (
          <details className="text-xs">
            <summary className="cursor-pointer font-medium text-[#474B54] hover:text-[#0F0F10]">
              自定义服务地址
            </summary>
            <div className="mt-3">{pick(["baseUrl"]).map((f) => rf(f))}</div>
          </details>
        )}
      </form>
    );
  } else if (plugin) {
    const [fFolder, fDocs, prefixes] = [
      v("folderToken"),
      vl("documentIds"),
      vl("pathPrefixes"),
    ];
    const scopeF = isGit
      ? pick(isGh ? ["owner", "repo"] : ["projectId"])
      : isFeishu
        ? pick(["spaceId"])
        : fields.filter((f) => f.group === "scope");
    const showScope =
      (!isGit && !isFeishu) ||
      p.editingConn !== null ||
      (!s.items.length && (isFeishu || !s.summary));
    const inlineF = [
      ...(showScope ? scopeF : []),
      ...(s.skip ? step1F.filter((f) => f.group === "auth") : []),
    ];
    const extraAdv = [
      ...(p.editingConn
        ? fields.filter((f) => f.type === "secret" && f.group !== "advanced")
        : []),
      ...fields.filter((f) => f.group === "advanced"),
      ...(isFeishu
        ? pick(["wikiNodeTokens", "folderToken", "documentIds"])
        : []),
    ];
    const wikiNodes = vl("wikiNodeTokens");
    const selList = isFeishu
      ? [...wikiNodes, ...(fFolder ? [fFolder] : []), ...fDocs]
      : prefixes;
    const rmSel = (x: string) => {
      if (!isFeishu) toggleListVal("pathPrefixes", x);
      else if (wikiNodes.includes(x)) toggleListVal("wikiNodeTokens", x);
      else if (x === fFolder) setVal("folderToken", "");
      else toggleListVal("documentIds", x);
    };
    const q = s.q.trim().toLowerCase();
    const visible = (
      q
        ? s.items.filter((i) =>
            `${i.name} ${i.id} ${i.path ?? ""}`.toLowerCase().includes(q),
          )
        : s.items
    ).slice(0, 30);
    const picked = (i: ExternalResourceItem) =>
      i.kind === "repo"
        ? `${v("owner")}/${v("repo")}` === i.id
        : i.kind === "project"
          ? v("projectId") === i.id
          : i.kind === "space"
            ? v("spaceId") === i.id
            : isFeishu
              ? wikiNodes.includes(i.id) ||
                (i.kind === "folder" && fFolder === i.id) ||
                (i.kind === "doc" && fDocs.includes(i.id))
              : prefixes.includes((i.path || i.name).replace(/^\/+|\/+$/g, ""));

    body = (
      <form
        id="sync-wizard-step2-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void persist(!p.editingConn);
        }}
      >
        {s.summary && (
          <div className="flex items-center justify-between gap-2 border-b border-[#ECEEF2] pb-3 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              {H.ic(L.CheckCircle2, 15, "shrink-0 text-[#00C352]")}
              <span className="truncate font-semibold text-[#0F0F10]">
                {s.summary[0]}
              </span>
              {s.summary[1] && (
                <span className="truncate text-[#5C626E]">{s.summary[1]}</span>
              )}
            </div>
            {!p.editingConn && (
              <button
                type="button"
                className="shrink-0 cursor-pointer font-medium text-[#1D63DF] hover:underline"
                onClick={() => patch({ step: 1, err: null })}
              >
                重新识别
              </button>
            )}
          </div>
        )}
        {inlineF.length > 0 && (
          <div className={inlineF.length === 2 && !s.skip ? G2 : "space-y-3"}>
            {inlineF.map((f) => rf(f))}
          </div>
        )}
        <div className={G2}>
          {H.fld(
            "syncConnectionName",
            "连接名称",
            <Input
              value={s.name}
              onValueChange={(name) => patch({ name, err: null })}
              placeholder={`例如：${plugin.name} 核心文档`}
              required
            />,
            undefined,
            !isGit ? "col-span-full" : undefined,
          )}
          {isGit &&
            H.fld(
              "step2Branch",
              "目标分支",
              <Input
                value={v("branch")}
                onValueChange={(val) => setVal("branch", val)}
                placeholder="main"
              />,
            )}
        </div>
        {(plugin.capabilities.browse || s.items.length > 0) && (
          <div className="space-y-2 border-t border-[#ECEEF2] pt-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-medium text-[#0F0F10]">同步范围</span>
                {isFeishu && v("spaceId") && (
                  <span className="text-[#474B54]">
                    {v("spaceId")} ·{" "}
                    {wikiNodes.length ? "选中节点及子页面" : "整个知识空间"}
                  </span>
                )}
                {selList.length ? (
                  selList.map((x) => (
                    <span
                      key={x}
                      className="inline-flex items-center gap-1 rounded-[5px] border border-[#C9DDFE] bg-[#EEF4FF] px-2 py-0.5 font-mono text-xs text-[#1D63DF]"
                    >
                      {s.items.find((item) => item.id === x)?.name ?? x}
                      <button
                        type="button"
                        className="cursor-pointer p-0.5"
                        aria-label={`移除 ${x}`}
                        onClick={() => rmSel(x)}
                      >
                        {H.ic(L.X, 10)}
                      </button>
                    </span>
                  ))
                ) : (
                  <span className="text-[#5C626E]">
                    {isFeishu
                      ? !v("spaceId") && "请选择知识空间或指定文档"
                      : "整个仓库"}
                  </span>
                )}
              </div>
              {plugin.capabilities.browse &&
                H.xbtn(
                  <>
                    {H.ic(
                      s.busy === "dir" ? L.Loader2 : L.FolderOpen,
                      12,
                      s.busy === "dir" ? "animate-spin" : "",
                    )}
                    {s.bOpen ? "收起" : "浏览目录"}
                  </>,
                  () => (s.bOpen ? patch({ bOpen: false }) : browseDirs()),
                  s.busy === "dir",
                )}
            </div>
            {s.bOpen && !s.items.length && s.busy !== "dir" && (
              <p className="text-[#5C626E]">
                没有可浏览的内容，请核对连接权限和同步范围。
              </p>
            )}
            {s.bOpen && s.items.length > 0 && (
              <div className="space-y-2 rounded-[8px] border border-[#E4E6EB] bg-white p-3">
                {s.trail.length > 0 && (
                  <div className="flex flex-wrap gap-1 text-[#5C626E]">
                    {s.trail.map((c, i) => (
                      <button
                        key={`${c.id ?? "r"}-${i}`}
                        type="button"
                        className={
                          i === s.trail.length - 1
                            ? "font-medium text-[#0F0F10]"
                            : "cursor-pointer text-[#1D63DF] hover:underline"
                        }
                        disabled={s.busy === "dir" || i === s.trail.length - 1}
                        onClick={() => browseDirs(c.id, undefined, i)}
                      >
                        {i > 0 ? `/ ${c.label}` : c.label}
                      </button>
                    ))}
                  </div>
                )}
                {s.items.length > 6 && (
                  <Input
                    className="h-8 bg-white"
                    value={s.q}
                    onValueChange={(qv) => patch({ q: qv })}
                    placeholder="按名称筛选..."
                  />
                )}
                <div className="divide-y divide-[#ECEEF2] border-t border-[#ECEEF2]">
                  {visible.map((item) => {
                    const [on, canOpen] = [
                      picked(item),
                      item.kind === "folder" && plugin.capabilities.browse,
                    ];
                    return (
                      <div
                        key={`${item.kind}-${item.id}`}
                        className="flex items-center justify-between gap-2 py-2"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F7F8FA] px-1.5 py-0.5 text-xs text-[#5C626E]">
                            {H.RESOURCE_KIND_LABELS[item.kind] ?? item.kind}
                          </span>
                          <span
                            className={cn(
                              "truncate font-medium",
                              on ? "text-[#1D63DF]" : "text-[#0F0F10]",
                            )}
                          >
                            {item.name}
                          </span>
                        </span>
                        <span className="flex shrink-0 gap-1">
                          {canOpen && (
                            <button
                              type="button"
                              className="cursor-pointer rounded-[6px] px-2 py-0.5 text-[#474B54] transition-colors duration-150 hover:bg-[#F2F4F7] hover:text-[#0F0F10]"
                              disabled={s.busy === "dir"}
                              onClick={() => browseDirs(item.id, item.name)}
                            >
                              展开
                            </button>
                          )}
                          <button
                            type="button"
                            data-on={on || undefined}
                            className={MINI}
                            onClick={() => pickItem(item)}
                          >
                            {on ? "已选" : "选择"}
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
        <details
          open={s.adv || undefined}
          className="overflow-hidden rounded-[8px] border border-[#E4E6EB] bg-white text-xs"
        >
          <summary className="cursor-pointer bg-[#FAFBFD] px-3.5 py-2.5 font-medium text-[#0F0F10] transition-colors duration-150 hover:bg-[#F7F8FA]">
            高级选项{" "}
            <span className="ml-1 font-normal text-[#5C626E]">
              {s.mode === "incremental" ? "增量" : "全量"} ·{" "}
              {H.formatScheduleLabel(effSched)}
              {s.auto ? " · 自动编译" : ""}
            </span>
          </summary>
          <div className="space-y-3.5 border-t border-[#ECEEF2] p-3.5">
            <div className={G2}>
              <div className="space-y-1.5">
                <span className="font-medium text-[#0F0F10]">同步模式</span>
                {H.seg("同步模式", s.mode, MODE_OPTS, (mode) =>
                  patch({ mode }),
                )}
              </div>
              {H.fld(
                "syncSchedulePreset",
                "定时同步计划",
                H.sel(H.SCHEDULE_PRESETS, s.sched, (sched) => patch({ sched })),
              )}
            </div>
            {s.sched === "custom" && (
              <div className="space-y-1">
                <Input
                  className="font-mono"
                  value={s.cron}
                  onValueChange={(c) => patch({ cron: c })}
                  placeholder="5 位 Cron，如 0 */2 * * *"
                />
                <div
                  className={cron.valid ? "text-[#5C626E]" : "text-[#B42318]"}
                >
                  {cron.hint}
                </div>
              </div>
            )}
            {H.sw("同步后自动触发 OKF 编译整理", s.auto, (auto) =>
              patch({ auto }),
            )}
            {plugin.capabilities.deletions && (
              <div className="space-y-1.5">
                {H.sw("同步删除远端已移除的资料", s.del, (del) =>
                  patch({ del }),
                )}
                <p className="text-xs leading-relaxed text-[#5C626E]">
                  {s.del
                    ? "远端确认删除后，会移除本连接的对应原文。清单不完整时保留原文，已编译文档需复核。"
                    : "远端删除资料后，平台保留已同步的原文。"}
                </p>
              </div>
            )}
            {extraAdv.length > 0 && (
              <>
                <Separator />
                <div className="space-y-2.5">{extraAdv.map((f) => rf(f))}</div>
              </>
            )}
          </div>
        </details>
      </form>
    );
  }

  const pri = isStep1
    ? s.busy === "s1"
      ? "验证中..."
      : isGit && s.auth === "url"
        ? "识别并下一步"
        : "验证并下一步"
    : p.editingConn
      ? saving
        ? "保存中..."
        : "保存配置"
      : s.busy === "sync"
        ? "保存中..."
        : "接入并同步";
  const title = p.editingConn
    ? `编辑 · ${plugin?.name ?? p.editingConn.type}`
    : plugin
      ? `接入${H.getLocalizedPluginMeta(plugin).title}（${s.step}/2）`
      : "选择同步平台";
  const desc = p.editingConn
    ? "凭据留空时会继续使用已保存的凭据。"
    : plugin
      ? isStep1
        ? `为「${p.kb.name}」验证访问权限。凭据加密保存。`
        : `选择同步到「${p.kb.name}」的内容和更新方式。`
      : "选择外部平台配置自动同步。";

  return (
    <Sh.Sheet
      open={p.open}
      onOpenChange={(open) => {
        if (!saving) p.onOpenChange(open);
      }}
    >
      <Sh.SheetContent
        side="right"
        className="w-[min(640px,100vw)] gap-0 border-l border-[#E4E6EB] bg-white p-0 sm:max-w-[640px]"
      >
        <div className="min-h-[52px] shrink-0 border-b border-[#E4E6EB] bg-[#FAFBFD] px-6 py-3 pr-12">
          <Sh.SheetTitle className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[#0F0F10]">
            {title}
          </Sh.SheetTitle>
          <Sh.SheetDescription className="mt-0.5 truncate text-xs text-[#5C626E]">
            {desc}
          </Sh.SheetDescription>
        </div>
        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="px-6 py-5 max-[520px]:px-4">{body}</div>
        </ScrollArea>
        {s.err && (
          <div
            className="max-h-[25dvh] overflow-auto border-t border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] leading-relaxed text-[#B42318] [overflow-wrap:anywhere]"
            role="alert"
          >
            {s.err}
          </div>
        )}
        {plugin && (s.step > 0 || p.editingConn !== null) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#E4E6EB] bg-[#FAFBFD] px-6 py-3 max-[520px]:px-4">
            {isStep1 ? (
              <div className="flex items-center gap-2">
                {!p.initialPlugin &&
                  fbtn("换平台", () => setS(makeState(null)), "ghost")}
                <button
                  type="button"
                  className="cursor-pointer text-xs text-[#5C626E] transition-colors duration-150 hover:text-[#0F0F10]"
                  disabled={!!s.busy}
                  onClick={() => patch({ err: null, skip: true, step: 2 })}
                >
                  跳过校验，直接配置
                </button>
              </div>
            ) : !p.editingConn ? (
              fbtn(
                "上一步",
                () => patch({ err: null, step: 1 }),
                "ghost",
                undefined,
                Boolean(s.busy),
              )
            ) : (
              <span />
            )}
            <div className="ml-auto flex items-center gap-2">
              {isStep1 || p.editingConn
                ? fbtn("取消", close, "ghost", undefined, saving)
                : fbtn(
                    s.busy === "save" ? "保存中..." : "仅保存",
                    () => void persist(false),
                    "outline",
                    undefined,
                    Boolean(s.busy),
                  )}
              {fbtn(
                pri,
                undefined,
                "default",
                isStep1 ? "sync-wizard-step1-form" : "sync-wizard-step2-form",
                Boolean(s.busy),
              )}
            </div>
          </div>
        )}
      </Sh.SheetContent>
    </Sh.Sheet>
  );
}
