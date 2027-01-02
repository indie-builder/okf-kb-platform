import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  createSyncConnection,
  deleteSyncConnection,
  getApiConnectionScope,
  runSyncConnection,
  testSyncConnection,
} from "@/api";
import {
  PageHeader,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Col from "@/components/ui/collapsible";
import * as D from "@/components/ui/dialog";
import * as DM from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import {
  isTerminalAccessError,
  kbSyncConnectionsQuery,
  purgeKbSyncCache,
  purgeQueryData,
  qk,
  syncPluginsQuery,
  syncRunLogsQuery,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ConnectorConfigField,
  ConnectorPluginManifest,
  ExternalSyncConnection,
  KnowledgeBase,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as H from "./sync/sync-helpers";
import { SyncLogsDrawer } from "./sync/SyncLogsDrawer";

interface ExternalSyncPanelProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  connectionId?: string;
  onShowAll: () => void;
  onOpenSources: (connectionId?: string) => void;
  onNavigateJobs?: (id: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const isAccessDeniedError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

const getPluginDisplayName = (plugin: ConnectorPluginManifest) => {
  const localized = H.getConnectorLabel(plugin.id);
  return localized === plugin.id ? plugin.name : localized;
};

const getFieldValue = (
  values: Record<string, string | boolean>,
  field: ConnectorConfigField,
) =>
  values[field.key] ??
  (field.type === "boolean"
    ? field.defaultValue === true
    : typeof field.defaultValue === "string"
      ? field.defaultValue
      : "");

function CreateSyncConnectionDialog(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  kbId: string;
  canCompile: boolean;
  onCreated: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}) {
  const [selectedPluginId, setSelectedPluginId] = useState("");
  const [name, setName] = useState("");
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [advOpen, setAdvOpen] = useState(false);
  const [autoCompile, setAutoCompile] = useState(p.canCompile);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const pluginBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const pluginsQuery = useQuery({
    ...syncPluginsQuery(p.config),
    enabled: p.open,
  });
  const plugins = pluginsQuery.data ?? [];
  const selectedPlugin =
    plugins.find((item) => item.id === selectedPluginId) ?? plugins[0] ?? null;

  const resetForm = () => {
    setSelectedPluginId("");
    setName("");
    setValues({});
    setAdvOpen(false);
    setAutoCompile(p.canCompile);
    setFormError(null);
  };

  const handleOpenChange = (open: boolean) => {
    if (submitting && !open) return;
    if (!open) resetForm();
    else setAutoCompile(p.canCompile);
    p.onOpenChange(open);
  };

  const selectPlugin = (id: string) => {
    if (id === selectedPlugin?.id) return;
    setSelectedPluginId(id);
    setValues({});
    setFormError(null);
  };

  const handlePluginKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    if (plugins.length === 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % plugins.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + plugins.length) % plugins.length;
    else if (e.key === "ArrowDown")
      nextIdx = Math.min(idx + 3, plugins.length - 1);
    else if (e.key === "ArrowUp") nextIdx = Math.max(idx - 3, 0);
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = plugins.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextPlugin = plugins[nextIdx];
    if (!nextPlugin) return;
    selectPlugin(nextPlugin.id);
    pluginBtnRefs.current[nextIdx]?.focus();
  };

  const setFieldValue = (key: string, value: string | boolean) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (formError) setFormError(null);
  };

  const primaryFields = (selectedPlugin?.configFields ?? []).filter(
    (f) => f.group !== "advanced",
  );
  const advancedFields = (selectedPlugin?.configFields ?? []).filter(
    (f) => f.group === "advanced",
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !selectedPlugin) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("请填写连接名称");
      requestAnimationFrame(() =>
        document.getElementById("sync-connection-name")?.focus(),
      );
      return;
    }

    const config: Record<string, unknown> = {};
    for (const field of selectedPlugin.configFields) {
      const raw = getFieldValue(values, field);
      if (field.type === "boolean") {
        const checked = Boolean(raw);
        if (checked || field.required || field.defaultValue !== undefined) {
          config[field.key] = checked;
        }
        continue;
      }
      if (field.type === "string-list") {
        const items = String(raw)
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        if (field.required && !items.length) {
          if (field.group === "advanced") setAdvOpen(true);
          setFormError(`请填写「${field.label}」`);
          requestAnimationFrame(() =>
            document
              .getElementById(`sync-field-${selectedPlugin.id}-${field.key}`)
              ?.focus(),
          );
          return;
        }
        if (items.length > 0) config[field.key] = items;
        continue;
      }
      const trimmed = String(raw).trim();
      if (field.required && !trimmed) {
        if (field.group === "advanced") setAdvOpen(true);
        setFormError(`请填写「${field.label}」`);
        requestAnimationFrame(() =>
          document
            .getElementById(`sync-field-${selectedPlugin.id}-${field.key}`)
            ?.focus(),
        );
        return;
      }
      if (trimmed) config[field.key] = trimmed;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      await createSyncConnection(p.config, p.kbId, {
        name: trimmedName,
        type: selectedPlugin.id,
        config,
        autoCompile: p.canCompile && autoCompile,
      });
      await p.onCreated();
      resetForm();
      p.onOpenChange(false);
      p.onNotify("已创建数据源连接", "success");
    } catch (error) {
      setFormError(H.errMessage(error, "创建数据源连接失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const renderField = (field: ConnectorConfigField) => {
    const id = `sync-field-${selectedPlugin?.id ?? "plugin"}-${field.key}`;
    const val = getFieldValue(values, field);

    if (field.type === "boolean") {
      return (
        <label
          key={field.key}
          htmlFor={id}
          className="flex cursor-pointer items-start gap-2.5 py-1"
        >
          <Checkbox
            id={id}
            checked={Boolean(val)}
            disabled={submitting}
            onCheckedChange={(checked) =>
              setFieldValue(field.key, checked === true)
            }
            className="mt-0.5"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-foreground">
              {field.label}
              {field.required && <span className="ml-0.5 text-err">*</span>}
            </span>
            {field.helpText && (
              <span className="mt-0.5 block text-[12px] leading-4 text-muted-foreground">
                {field.helpText}
              </span>
            )}
          </span>
        </label>
      );
    }

    return (
      <div key={field.key} className="space-y-1.5">
        <label
          htmlFor={id}
          className="block text-[13px] font-medium text-foreground"
        >
          {field.label}
          {field.required && <span className="ml-0.5 text-err">*</span>}
        </label>
        {field.type === "select" ? (
          <Sel.Select
            items={field.options ?? []}
            value={String(val) || null}
            disabled={submitting}
            onValueChange={(next) =>
              setFieldValue(field.key, typeof next === "string" ? next : "")
            }
          >
            <Sel.SelectTrigger id={id} aria-label={field.label} className="h-9">
              <Sel.SelectValue placeholder={field.placeholder ?? "请选择"} />
            </Sel.SelectTrigger>
            <Sel.SelectContent>
              {(field.options ?? []).map((opt) => (
                <Sel.SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </Sel.SelectItem>
              ))}
            </Sel.SelectContent>
          </Sel.Select>
        ) : field.type === "string-list" ? (
          <Textarea
            id={id}
            aria-label={field.label}
            rows={3}
            disabled={submitting}
            value={String(val)}
            placeholder={
              field.placeholder
                ? `${field.placeholder}（每行一项）`
                : "每行填写一项"
            }
            onValueChange={(next) => setFieldValue(field.key, next)}
            className="resize-none"
          />
        ) : (
          <Input
            id={id}
            aria-label={field.label}
            type={
              field.type === "secret"
                ? "password"
                : field.type === "url"
                  ? "url"
                  : "text"
            }
            data-agent-secret={field.type === "secret" ? "" : undefined}
            autoComplete={field.type === "secret" ? "new-password" : "off"}
            disabled={submitting}
            value={String(val)}
            placeholder={field.placeholder}
            onValueChange={(next) => setFieldValue(field.key, next)}
            className="h-9"
          />
        )}
        {(field.helpText || field.type === "string-list") && (
          <p className="m-0 text-[12px] leading-4 text-muted-foreground">
            {field.helpText
              ? field.type === "string-list"
                ? `${field.helpText}（每行一项）`
                : field.helpText
              : "每行填写一项"}
          </p>
        )}
      </div>
    );
  };

  return (
    <D.Dialog open={p.open} onOpenChange={handleOpenChange}>
      <D.DialogBackdrop />
      <D.DialogContent className="flex max-h-[82vh] max-w-[540px] flex-col gap-0 overflow-hidden p-0">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border-subtle px-6 py-4">
          <div className="space-y-1">
            <D.DialogTitle>新建连接</D.DialogTitle>
            <D.DialogDescription>
              选择外部数据源并填写连接参数，保存后即可手动或定时同步。
            </D.DialogDescription>
          </div>
          <D.DialogClose
            aria-label="关闭新建连接弹窗"
            disabled={submitting}
            className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
          >
            <L.X size={15} aria-hidden />
          </D.DialogClose>
        </div>

        {pluginsQuery.isPending ? (
          <div className="grid grid-cols-3 gap-2 px-6 py-5">
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
            <Skeleton className="h-[54px] w-full rounded-[10px]" />
          </div>
        ) : pluginsQuery.isError ? (
          <div className="space-y-3 px-6 py-5">
            {H.errBox(
              H.errMessage(pluginsQuery.error, "加载可用数据源类型失败"),
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleOpenChange(false)}
              >
                关闭
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void pluginsQuery.refetch()}
              >
                重试
              </Button>
            </div>
          </div>
        ) : !selectedPlugin ? (
          <div className="space-y-3 px-6 py-5">
            <p className="m-0 text-[13px] text-muted-foreground">
              当前暂无可用的数据源连接器。
            </p>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleOpenChange(false)}
              >
                关闭
              </Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
              <div className="space-y-2">
                <span
                  id="sync-plugin-type-label"
                  className="block text-[13px] font-medium text-foreground"
                >
                  数据源类型
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="sync-plugin-type-label"
                  className="grid grid-cols-3 gap-2"
                >
                  {plugins.map((plugin, idx) => {
                    const active = plugin.id === selectedPlugin.id;
                    return (
                      <button
                        key={plugin.id}
                        ref={(el) => {
                          pluginBtnRefs.current[idx] = el;
                        }}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        tabIndex={active ? 0 : -1}
                        title={plugin.description}
                        disabled={submitting}
                        onClick={() => selectPlugin(plugin.id)}
                        onKeyDown={(e) => handlePluginKeyDown(e, idx)}
                        className={cn(
                          "flex min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border px-2.5 py-2 text-left outline-none transition-[transform,scale,border-color,background-color,box-shadow,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? "border-primary/45 bg-accent/70 text-accent-foreground shadow-[0_0_0_1px_rgba(37,111,232,0.18)]"
                            : "border-border-subtle bg-surface text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/50",
                        )}
                      >
                        <H.PlatformBrandEmblem
                          pluginId={plugin.id}
                          category={plugin.category}
                        />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                          {getPluginDisplayName(plugin)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="sync-connection-name"
                  className="block text-[13px] font-medium text-foreground"
                >
                  连接名称<span className="ml-0.5 text-err">*</span>
                </label>
                <Input
                  id="sync-connection-name"
                  aria-label="连接名称"
                  required
                  disabled={submitting}
                  value={name}
                  placeholder={`例如：${getPluginDisplayName(selectedPlugin)} 文档`}
                  onValueChange={(next) => {
                    setName(next);
                    if (formError) setFormError(null);
                  }}
                  className="h-9"
                />
              </div>

              {primaryFields.length > 0 && (
                <div className="space-y-3 border-t border-border-subtle pt-4">
                  {primaryFields.map(renderField)}
                </div>
              )}

              <Col.Collapsible
                open={advOpen}
                onOpenChange={setAdvOpen}
                className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface"
              >
                <Col.CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[13px] font-medium text-foreground transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover">
                  <span className="flex items-center gap-2">
                    <L.ChevronDown
                      size={14}
                      className={cn(
                        "shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                        !advOpen && "-rotate-90",
                      )}
                      aria-hidden
                    />
                    <span>高级选项（可选）</span>
                  </span>
                  {advancedFields.length > 0 && (
                    <span className="font-mono text-[12px] font-normal tabular-nums text-muted-foreground">
                      {advancedFields.length} 项参数
                    </span>
                  )}
                </Col.CollapsibleTrigger>
                <Col.CollapsibleContent className="space-y-3 border-t border-border-subtle bg-surface-subtle/50 p-3.5">
                  {advancedFields.map(renderField)}
                  <label
                    htmlFor="sync-auto-compile"
                    className={cn(
                      "flex items-start gap-2.5 py-1",
                      advancedFields.length > 0 &&
                        "border-t border-border-subtle pt-3",
                      p.canCompile
                        ? "cursor-pointer"
                        : "cursor-not-allowed opacity-70",
                    )}
                  >
                    <Checkbox
                      id="sync-auto-compile"
                      checked={p.canCompile && autoCompile}
                      disabled={!p.canCompile || submitting}
                      onCheckedChange={(checked) =>
                        setAutoCompile(checked === true)
                      }
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-foreground">
                        同步完成后自动更新知识库
                      </span>
                      <span className="mt-0.5 block text-[12px] leading-4 text-muted-foreground">
                        {p.canCompile
                          ? "每次同步检测到内容变更后自动更新知识库索引与文档。"
                          : "当前账号没有更新权限，无法启用自动更新。"}
                      </span>
                    </span>
                  </label>
                </Col.CollapsibleContent>
              </Col.Collapsible>
            </div>

            {formError && (
              <div role="alert" className="shrink-0 px-6 pb-3">
                {H.errBox(formError)}
              </div>
            )}

            <div className="flex shrink-0 justify-end gap-2 border-t border-border-subtle bg-surface px-6 py-3.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => handleOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={submitting}>
                {submitting ? "创建中..." : "创建连接"}
              </Button>
            </div>
          </form>
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}

export function ExternalSyncPanel(p: ExternalSyncPanelProps) {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermissions(p.kb.workspaceId);
  const canReadKb = hasPermission("kb:read");
  const canManageSync = hasPermission("sync:manage");
  const canCompile = hasPermission("compile:run");
  const scope = `${p.kb.id}:${p.connectionId ?? ""}`;
  const [pageState, setPageState] = useState({ scope, page: 1 });
  const page = pageState.scope === scope ? pageState.page : 1;
  const setPage = (next: number) => setPageState({ scope, page: next });
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    connId: string;
    kind: "test" | "run" | "delete";
  } | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ExternalSyncConnection | null>(null);
  const lastDeleteTargetRef = useRef<ExternalSyncConnection | null>(null);
  useEffect(() => {
    if (deleteTarget) lastDeleteTargetRef.current = deleteTarget;
  }, [deleteTarget]);
  const displayTarget = deleteTarget ?? lastDeleteTargetRef.current;
  const [syncDenied, setSyncDenied] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const handledDeniedAtRef = useRef<Map<string, number>>(new Map());
  const [logs, setLogs] = useState<{
    kbId: string;
    open: boolean;
    conn: ExternalSyncConnection | null;
    page: number;
  }>({
    kbId: p.kb.id,
    open: false,
    conn: null,
    page: 1,
  });

  const syncScope = `${getApiConnectionScope(p.config)}:${p.kb.id}`;
  const syncDeniedActive = syncDenied?.scope === syncScope;

  const connsQuery = useQuery({
    ...kbSyncConnectionsQuery(p.config, p.kb.id, {
      page,
      pageSize: 12,
      q: p.connectionId,
    }),
    enabled: !syncDeniedActive,
  });
  const connsDenied =
    !syncDeniedActive &&
    !connsQuery.isFetching &&
    connsQuery.isError &&
    isAccessDeniedError(connsQuery.error);
  const connsNotFound =
    !syncDeniedActive &&
    connsQuery.isError &&
    isTerminalAccessError(connsQuery.error) &&
    !isAccessDeniedError(connsQuery.error);
  const connsBlocked = syncDeniedActive || connsDenied || connsNotFound;
  const connsForbidden = syncDeniedActive || connsDenied;
  const hasConnsData = !connsBlocked && connsQuery.data !== undefined;
  const conns = hasConnsData ? connsQuery.data.connections : [];
  const pg = hasConnsData ? connsQuery.data.pagination : undefined;
  const loadError =
    !connsQuery.isFetching &&
    (syncDeniedActive || (connsQuery.isError && !hasConnsData));
  const loading = !loadError && (connsQuery.isPending || connsQuery.isFetching);
  const refreshError =
    !syncDeniedActive &&
    connsQuery.isError &&
    !connsQuery.isFetching &&
    hasConnsData;

  useEffect(() => {
    if (!connsNotFound) return;
    purgeQueryData(
      queryClient,
      qk.kbSyncConnections(p.config, p.kb.id, {
        page,
        pageSize: 12,
        q: p.connectionId,
      }),
    );
  }, [
    connsNotFound,
    connsQuery.errorUpdatedAt,
    p.config,
    p.kb.id,
    page,
    p.connectionId,
    queryClient,
  ]);

  const logsOpen = logs.kbId === p.kb.id && logs.open;
  const selectedConn = logs.kbId === p.kb.id ? logs.conn : null;
  const logsPage = logs.kbId === p.kb.id ? logs.page : 1;
  const selectedConnId = selectedConn?.id ?? "";

  const logsQuery = useQuery({
    ...syncRunLogsQuery(p.config, p.kb.id, selectedConnId, {
      page: logsPage,
      pageSize: 15,
    }),
    enabled: logsOpen && Boolean(selectedConnId) && !syncDeniedActive,
  });
  const logsDenied =
    logsOpen &&
    Boolean(selectedConnId) &&
    !syncDeniedActive &&
    !logsQuery.isFetching &&
    logsQuery.isError &&
    isAccessDeniedError(logsQuery.error);
  const logsNotFound =
    Boolean(selectedConnId) &&
    !syncDeniedActive &&
    logsQuery.isError &&
    isTerminalAccessError(logsQuery.error) &&
    !isAccessDeniedError(logsQuery.error);
  const logsBlocked =
    Boolean(selectedConnId) && (syncDeniedActive || logsDenied || logsNotFound);
  const logsForbidden =
    Boolean(selectedConn) && (syncDeniedActive || logsDenied);
  const hasLogsData =
    Boolean(selectedConn) && !logsBlocked && logsQuery.data !== undefined;
  const logsFailed =
    Boolean(selectedConn) &&
    !logsQuery.isFetching &&
    (syncDeniedActive || (logsQuery.isError && !hasLogsData));
  const logsRefreshError =
    Boolean(selectedConn) &&
    !syncDeniedActive &&
    logsQuery.isError &&
    !logsQuery.isFetching &&
    hasLogsData
      ? "同步记录刷新失败，当前展示上次加载结果。"
      : null;

  useEffect(() => {
    const deniedEntries: Array<[string, number, string]> = [
      ...(connsDenied && connsQuery.errorUpdatedAt > 0
        ? ([
            [
              `${syncScope}:conns:${page}:${p.connectionId ?? ""}`,
              connsQuery.errorUpdatedAt,
              H.errMessage(
                connsQuery.error,
                "当前账号没有查看同步连接的权限。",
              ),
            ],
          ] as Array<[string, number, string]>)
        : []),
      ...(logsDenied && logsQuery.errorUpdatedAt > 0
        ? ([
            [
              `${syncScope}:logs:${selectedConnId}:${logsPage}`,
              logsQuery.errorUpdatedAt,
              H.errMessage(logsQuery.error, "当前账号没有查看同步记录的权限。"),
            ],
          ] as Array<[string, number, string]>)
        : []),
    ];
    const freshEntries = deniedEntries.filter(
      ([key, at]) => at > (handledDeniedAtRef.current.get(key) ?? 0),
    );
    if (!freshEntries.length) return;
    freshEntries.forEach(([key, at]) =>
      handledDeniedAtRef.current.set(key, at),
    );
    setSyncDenied({ scope: syncScope, message: freshEntries[0][2] });
    purgeKbSyncCache(queryClient, p.config, p.kb.id);
  }, [
    p.config,
    p.kb.id,
    syncScope,
    p.connectionId,
    page,
    selectedConnId,
    logsPage,
    connsDenied,
    connsQuery.error,
    connsQuery.errorUpdatedAt,
    logsDenied,
    logsQuery.error,
    logsQuery.errorUpdatedAt,
    queryClient,
  ]);

  useEffect(() => {
    if (!selectedConnId || !logsNotFound) return;
    purgeQueryData(
      queryClient,
      qk.syncRunLogs(p.config, p.kb.id, selectedConnId, {
        page: logsPage,
        pageSize: 15,
      }),
    );
  }, [
    logsNotFound,
    logsQuery.errorUpdatedAt,
    p.config,
    p.kb.id,
    selectedConnId,
    logsPage,
    queryClient,
  ]);

  const retryConnections = () => {
    setSyncDenied(null);
    void Promise.all([
      connsQuery.refetch(),
      ...(logsOpen && selectedConnId ? [logsQuery.refetch()] : []),
    ]);
  };

  const retryLogs = () => {
    const recoverConnections = syncDeniedActive || connsDenied;
    setSyncDenied(null);
    void Promise.all([
      logsQuery.refetch(),
      ...(recoverConnections ? [connsQuery.refetch()] : []),
    ]);
  };

  const openLogs = (conn: ExternalSyncConnection) => {
    setLogs({ kbId: p.kb.id, open: true, conn, page: 1 });
  };

  const copyTrace = (id: string) =>
    void navigator.clipboard
      .writeText(id)
      .then(() => p.onNotify(`已复制 ${id.slice(0, 12)}`, "info"))
      .catch(() => p.onNotify("复制失败", "error"));

  const handleCreated = async () => {
    setSyncDenied(null);
    if (p.connectionId) p.onShowAll();
    await queryClient.invalidateQueries({
      queryKey: qk.kbSyncConnections(p.config, p.kb.id),
    });
  };

  const handleTest = async (conn: ExternalSyncConnection) => {
    if (pendingAction) return;
    setPendingAction({ connId: conn.id, kind: "test" });
    try {
      const res = await testSyncConnection(p.config, p.kb.id, conn.id);
      if (res.ok) {
        p.onNotify(
          res.message ? `连接测试通过：${res.message}` : "连接测试通过",
          "success",
        );
      } else {
        p.onNotify(res.message || "连接测试未通过", "error");
      }
    } catch (error) {
      p.onNotify(H.errMessage(error, "连接测试失败"), "error");
    } finally {
      setPendingAction(null);
    }
  };

  const handleRun = async (conn: ExternalSyncConnection) => {
    if (pendingAction) return;
    setPendingAction({ connId: conn.id, kind: "run" });
    try {
      const res = await runSyncConnection(p.config, p.kb.id, conn.id);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbSyncConnections(p.config, p.kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.syncRunLogs(p.config, p.kb.id, conn.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbActivity(p.config, p.kb.id),
        }),
      ]);
      p.onNotify(
        res.compileJob && p.onNavigateJobs
          ? "已触发同步，并已开始更新知识库"
          : "已触发同步",
        "success",
      );
    } catch (error) {
      p.onNotify(H.errMessage(error, "触发同步失败"), "error");
    } finally {
      setPendingAction(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || pendingAction) return;
    const target = deleteTarget;
    setPendingAction({ connId: target.id, kind: "delete" });
    try {
      await deleteSyncConnection(p.config, p.kb.id, target.id);
      if (selectedConnId === target.id) {
        setLogs({ kbId: p.kb.id, open: false, conn: null, page: 1 });
      }
      setDeleteTarget(null);
      await queryClient.invalidateQueries({
        queryKey: qk.kbSyncConnections(p.config, p.kb.id),
      });
      p.onNotify("已删除数据源连接", "success");
    } catch (error) {
      p.onNotify(H.errMessage(error, "删除数据源连接失败"), "error");
    } finally {
      setPendingAction(null);
    }
  };

  const renderRow = (conn: ExternalSyncConnection) => {
    const busy = pendingAction?.connId === conn.id;
    const testing = busy && pendingAction?.kind === "test";
    const running = busy && pendingAction?.kind === "run";
    const targets = H.summarizeConnectionTarget(conn);
    const counts = H.extractLastSyncCounts(conn.lastSyncSummary);
    const st = H.getConnectionStatusMeta(conn);
    const job = H.asString(conn.lastSyncSummary?.compileJobId);
    const truncationMsg = H.formatTruncationReason(conn.lastSyncSummary);
    const scope = targets.join(" · ");
    const syncTime = conn.lastSyncAt
      ? formatRelativeTime(conn.lastSyncAt)
      : null;
    const changes =
      counts &&
      [
        counts.added && `新增 ${counts.added}`,
        counts.updated && `更新 ${counts.updated}`,
        counts.deleted && `移除 ${counts.deleted}`,
      ]
        .filter(Boolean)
        .join("，");
    const hasAutoBadges =
      conn.autoCompile ||
      conn.autoGenerateScenarios ||
      Boolean(conn.autoEvalSuiteId);

    return (
      <div
        key={conn.id}
        className="@container px-5 py-4 transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
      >
        <div className="flex flex-wrap items-start gap-x-3 gap-y-3">
          <H.PlatformBrandEmblem pluginId={conn.type} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className="truncate text-[13px] font-semibold tracking-normal text-foreground"
                title={conn.name}
              >
                {conn.name}
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 text-[12px] font-medium",
                  st.text,
                )}
              >
                <span
                  className={cn("size-1.5 shrink-0 rounded-full", st.dot)}
                  aria-hidden
                />
                {st.label}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5 text-muted-foreground">
              <span>{H.getConnectorLabel(conn.type)}</span>
              <span className="text-border-strong" aria-hidden="true">
                ·
              </span>
              <span title={conn.syncSchedule ?? undefined}>
                {H.formatScheduleLabel(conn.syncSchedule)}
              </span>
              <span className="text-border-strong" aria-hidden="true">
                ·
              </span>
              <span>
                {conn.syncMode === "incremental" ? "增量同步" : "全量同步"}
              </span>
              {conn.syncDeletions && (
                <span className="font-medium text-warn">同步删除已开启</span>
              )}
            </div>
            {hasAutoBadges && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {conn.autoCompile && <Badge variant="accent">自动更新</Badge>}
                {conn.autoGenerateScenarios && (
                  <Badge variant="secondary">自动生成场景</Badge>
                )}
                {conn.autoEvalSuiteId && (
                  <Badge variant="secondary" title={conn.autoEvalSuiteId}>
                    自动评测
                  </Badge>
                )}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 @max-[630px]:order-last @max-[630px]:w-full">
            {canManageSync && (
              <>
                {H.xbtn(
                  testing ? "测试中..." : "测试连接",
                  () => void handleTest(conn),
                  pendingAction !== null,
                )}
                {H.xbtn(
                  running ? "同步中..." : "立即同步",
                  () => void handleRun(conn),
                  pendingAction !== null,
                )}
              </>
            )}
            {H.xbtn("同步记录", () => openLogs(conn))}
            {canReadKb &&
              conn.lastSyncAt &&
              H.xbtn("查看原文", () => p.onOpenSources(conn.id))}
            {canManageSync && (
              <DM.DropdownMenu>
                <DM.DropdownMenuTrigger
                  aria-label={`更多操作：${conn.name}`}
                  disabled={pendingAction !== null}
                  className="size-8 border border-[var(--border-control)] bg-surface transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                >
                  {H.ic(L.MoreHorizontal, 14)}
                </DM.DropdownMenuTrigger>
                <DM.DropdownMenuContent align="end">
                  <DM.DropdownMenuItem
                    destructive
                    onClick={() => setDeleteTarget(conn)}
                  >
                    {H.ic(L.Trash2, 13)}
                    删除连接
                  </DM.DropdownMenuItem>
                </DM.DropdownMenuContent>
              </DM.DropdownMenu>
            )}
          </div>
          <div className="flex w-full flex-col gap-1.5 text-[13px] @min-[631px]:pl-12">
            {scope && (
              <div className="flex min-w-0 items-baseline gap-3">
                <span className="w-14 shrink-0 text-[12px] text-muted-foreground">
                  同步范围
                </span>
                <span className="min-w-0 break-words text-text-secondary [overflow-wrap:anywhere]">
                  {scope}
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="w-14 shrink-0 text-[12px] text-muted-foreground">
                上次同步
              </span>
              <span
                className="font-mono text-[12px] tabular-nums text-text-secondary"
                title={
                  conn.lastSyncAt
                    ? new Date(conn.lastSyncAt).toLocaleString()
                    : undefined
                }
              >
                {syncTime ?? "尚未同步"}
              </span>
              {syncTime &&
                (conn.lastSyncStatus === "partial" ||
                  conn.lastSyncStatus === "success") && (
                  <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                    {changes || "内容无变化"}
                  </span>
                )}
              {canReadKb && job && p.onNavigateJobs && (
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto gap-0.5 p-0"
                  onClick={() => p.onNavigateJobs?.(job)}
                >
                  查看更新记录 {H.ic(L.ArrowUpRight, 13)}
                </Button>
              )}
            </div>
            {truncationMsg && (
              <p className="m-0 text-[12px] font-medium text-warn">
                {truncationMsg}
              </p>
            )}
          </div>
        </div>
        {conn.errorMessage &&
          H.errBox(
            conn.errorMessage,
            "mt-3 py-2 text-[12px] @min-[631px]:ml-12",
          )}
      </div>
    );
  };

  const isUnfilteredEmpty =
    !loading && !loadError && conns.length === 0 && !p.connectionId;

  const body = loadError ? (
    <PageState
      icon={connsForbidden ? H.ic(L.Shield, 20) : undefined}
      title={connsForbidden ? "没有权限查看数据源连接" : "数据源连接加载失败"}
      description={
        syncDeniedActive
          ? syncDenied.message
          : connsBlocked
            ? H.errMessage(
                connsQuery.error,
                connsForbidden
                  ? "当前账号没有查看数据源连接的权限。"
                  : "无法访问该知识库的数据源连接。",
              )
            : "请检查网络连接后重试。"
      }
      retry={retryConnections}
    />
  ) : loading && !conns.length ? (
    <Skeleton className="h-36 w-full rounded-[12px]" />
  ) : !conns.length && p.connectionId ? (
    <div className="space-y-4">
      {refreshError && H.errBox("数据源连接刷新失败，当前展示上次加载结果。")}
      <p className="text-[13px] text-text-secondary">
        原数据源连接已移除，已同步的资料仍可查阅。
      </p>
    </div>
  ) : !conns.length ? (
    <div className="space-y-4">
      {refreshError && H.errBox("数据源连接刷新失败，当前展示上次加载结果。")}
      <PageState
        className="min-h-72"
        icon={H.ic(L.Cable, 21)}
        title="还没有配置外部数据源"
        description="连接 GitHub、GitLab、飞书或网页站点，自动保持知识库与业务源头同步。"
      >
        {canManageSync && (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            {H.ic(L.Plus, 14)}
            新建连接
          </Button>
        )}
      </PageState>
    </div>
  ) : (
    <section className="space-y-4">
      {refreshError && H.errBox("数据源连接刷新失败，当前展示上次加载结果。")}
      <div className={cn(H.LIST_BOX, "divide-border-subtle/80 rounded-[12px]")}>
        {conns.map(renderRow)}
      </div>
      {H.pagBar(pg, "数据源连接分页导航", setPage, "pt-1")}
    </section>
  );

  return (
    <PageShell>
      <PageHeader
        title="数据源连接"
        icon={<L.Cable size={17} aria-hidden />}
        count={pg?.total ? pg.total : conns.length || undefined}
        meta={p.kb.name}
        actions={
          <>
            {canManageSync && !isUnfilteredEmpty && (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                {H.ic(L.Plus, 14)}
                新建连接
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={loading}
              aria-label="刷新数据源连接"
              onClick={retryConnections}
            >
              {H.ic(L.RefreshCw, 14, loading ? "animate-spin" : "")}
            </Button>
          </>
        }
      />
      <ScrollArea
        className={cn(
          "min-h-0 flex-1",
          conns.length > 0 ? "bg-surface-subtle/35" : "bg-surface",
        )}
      >
        <div className="mx-auto w-full max-w-[1120px] space-y-4 px-6 py-5">
          {p.connectionId && (
            <div className="flex items-center justify-between rounded-[10px] border border-border-subtle bg-surface-subtle/80 px-4 py-2.5 text-[13px] text-text-secondary">
              原始资料所属连接
              <Button variant="outline" size="xs" onClick={p.onShowAll}>
                查看全部连接
              </Button>
            </div>
          )}
          {body}
        </div>
      </ScrollArea>
      <SyncLogsDrawer
        open={logsOpen}
        onOpenChange={(open) =>
          setLogs((s) =>
            s.kbId === p.kb.id
              ? { ...s, open }
              : { kbId: p.kb.id, open: false, conn: null, page: 1 },
          )
        }
        conn={selectedConn}
        logs={hasLogsData ? logsQuery.data.logs : []}
        pagination={hasLogsData ? logsQuery.data.pagination : undefined}
        loading={
          logsOpen &&
          Boolean(selectedConn) &&
          !logsFailed &&
          (logsQuery.isPending || logsQuery.isFetching)
        }
        failed={logsFailed}
        forbidden={logsForbidden}
        errorMessage={
          logsFailed && logsBlocked
            ? syncDeniedActive
              ? syncDenied.message
              : H.errMessage(logsQuery.error, "无法访问该连接的同步记录。")
            : null
        }
        refreshError={logsRefreshError}
        onRefresh={retryLogs}
        onPageChange={(nextPage) =>
          setLogs((s) => (s.kbId === p.kb.id ? { ...s, page: nextPage } : s))
        }
        onCopyTraceId={copyTrace}
        onNavigateJobs={canReadKb ? p.onNavigateJobs : undefined}
      />
      {canManageSync && (
        <>
          <CreateSyncConnectionDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            config={p.config}
            kbId={p.kb.id}
            canCompile={canCompile}
            onCreated={handleCreated}
            onNotify={p.onNotify}
          />
          <AD.AlertDialog
            open={deleteTarget !== null}
            onOpenChange={(open) => {
              if (!open && pendingAction?.kind !== "delete") {
                setDeleteTarget(null);
              }
            }}
          >
            <AD.AlertDialogBackdrop />
            <AD.AlertDialogContent>
              <AD.AlertDialogTitle>
                {displayTarget
                  ? `确认删除「${displayTarget.name}」？`
                  : "确认删除数据源连接？"}
              </AD.AlertDialogTitle>
              <AD.AlertDialogDescription>
                删除后将停止该数据源的自动同步，已同步的历史资料仍会保留。
              </AD.AlertDialogDescription>
              <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-3">
                <AD.AlertDialogClose
                  disabled={pendingAction?.kind === "delete"}
                >
                  取消
                </AD.AlertDialogClose>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={pendingAction?.kind === "delete"}
                  onClick={() => void handleDelete()}
                >
                  {pendingAction?.kind === "delete" ? "删除中..." : "删除连接"}
                </Button>
              </div>
            </AD.AlertDialogContent>
          </AD.AlertDialog>
        </>
      )}
    </PageShell>
  );
}
