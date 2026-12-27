import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  KeyRound,
  Loader2,
  Play,
  Plug,
  Search,
  Settings2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  browseSyncResources,
  createSyncConnection,
  testSyncConnectionDraft,
  updateSyncConnection,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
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
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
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
import {
  asString,
  asStringList,
  type AuthMethod,
  buildExtensionsFromPresets,
  buildInitialFieldValues,
  CATEGORY_LABELS,
  CRON_PRESET_PILLS,
  defaultAuthMethodFor,
  describeCronExpression,
  FILE_TYPE_PRESETS,
  type FieldFormValue,
  type FileTypePreset,
  formatScheduleLabel,
  getLocalizedPluginMeta,
  GITLAB_INSTANCE_ITEMS,
  type GitLabInstancePreset,
  inferFilePresetsFromExtensions,
  KNOWN_PRESET_VALUES,
  PlatformBrandEmblem,
  RESOURCE_KIND_LABELS,
  SCHEDULE_PRESETS,
  serializeConfigFields,
  summarizeConnectionTarget,
} from "./sync-helpers";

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

export function SyncWizardSheet({
  open,
  onOpenChange,
  config,
  kb,
  plugins,
  initialPlugin,
  editingConn,
  connectedCountByType,
  onSaved,
  onNotify,
}: SyncWizardSheetProps) {
  const [activePlugin, setActivePlugin] =
    useState<ConnectorPluginManifest | null>(initialPlugin);
  const [wizardStep, setWizardStep] = useState<0 | 1 | 2>(
    editingConn ? 2 : initialPlugin ? 1 : 0,
  );
  const [skippedStep1, setSkippedStep1] = useState(false);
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
  const [fileTypePresetsDirty, setFileTypePresetsDirty] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [savingAction, setSavingAction] = useState<"save" | "save-sync" | null>(
    null,
  );

  const [discovering, setDiscovering] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [step2Error, setStep2Error] = useState<string | null>(null);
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

  const initializeForPlugin = useCallback(
    (
      plugin: ConnectorPluginManifest | null,
      editing?: ExternalSyncConnection | null,
    ) => {
      setActivePlugin(plugin);
      setSkippedStep1(false);
      setStep1Error(null);
      setStep2Error(null);
      setDiscoveredResources([]);
      setResourceFilter("");
      setDiscoveredBranches([]);
      setDirPickerOpen(false);
      setBrowseItems([]);
      setBrowseParentTrail([]);
      setBrowseError(null);
      setAdvancedOpen(false);
      setFileTypePresetsDirty(false);

      if (!plugin) {
        setWizardStep(0);
        setFieldValues({});
        setConnName("");
        setResolvedSummary(null);
        return;
      }

      const initial = buildInitialFieldValues(plugin, editing);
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
      setResolvedSummary(
        editing
          ? {
              label:
                summarizeConnectionTarget(editing).join(" · ") || editing.name,
            }
          : null,
      );

      if (editing && (plugin.id === "github" || plugin.id === "gitlab")) {
        const serialized = serializeConfigFields(plugin, initial, true);
        const currentBranch = asString(initial.branch) || undefined;
        void loadBranchesForTarget(plugin, serialized, currentBranch);
      }
    },
    [loadBranchesForTarget],
  );

  useEffect(() => {
    if (!open) return;
    initializeForPlugin(initialPlugin, editingConn);
  }, [open, initialPlugin, editingConn, initializeForPlugin]);

  const setFieldValue = (key: string, value: FieldFormValue) => {
    setFieldValues((prev) => ({ ...prev, [key]: value }));
  };

  const resolveEffectiveSchedule = (): string | null => {
    if (schedulePreset === "manual") return null;
    if (schedulePreset === "custom") {
      const trimmed = customSchedule.trim();
      return trimmed || null;
    }
    return schedulePreset;
  };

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
      if (!editingConn || fileTypePresetsDirty) {
        const exts = buildExtensionsFromPresets(fileTypePresets);
        if (exts.length > 0) {
          serialized.includeExtensions = exts;
        }
      } else {
        const preservedExts = asStringList(
          editingConn.configSummary.includeExtensions,
        );
        if (preservedExts.length > 0) {
          serialized.includeExtensions = preservedExts;
        }
      }
    }
    return serialized;
  };

  const handleStep1Continue = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activePlugin) return;
    setDiscovering(true);
    setStep1Error(null);
    setSkippedStep1(false);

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
    setStep2Error(null);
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
    trailSliceIndex?: number,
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
      if (trailSliceIndex !== undefined) {
        setBrowseParentTrail((prev) => prev.slice(0, trailSliceIndex + 1));
      } else if (!parentId) {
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
        const curr = asString(fieldValues.folderToken);
        setFieldValue("folderToken", curr === item.id ? "" : item.id);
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
    setFileTypePresetsDirty(true);
    setFileTypePresets((prev) => {
      if (prev.includes(presetKey)) {
        return prev.length > 1 ? prev.filter((k) => k !== presetKey) : prev;
      }
      return [...prev, presetKey];
    });
  };

  const cronValidation = useMemo(
    () =>
      schedulePreset === "custom"
        ? describeCronExpression(customSchedule)
        : { valid: true, hint: "" },
    [schedulePreset, customSchedule],
  );

  const persistConnection = async (runImmediately: boolean) => {
    if (!activePlugin) return;
    setStep2Error(null);

    if (activePlugin.id === "github") {
      const hasTarget =
        (asString(fieldValues.owner) && asString(fieldValues.repo)) ||
        asString(fieldValues.repoUrl);
      if (!hasTarget) {
        setStep2Error("请先选择或填写目标 GitHub 仓库（Owner 与 Repo）");
        return;
      }
    }
    if (activePlugin.id === "gitlab") {
      const hasTarget =
        asString(fieldValues.projectId) || asString(fieldValues.repoUrl);
      if (!hasTarget) {
        setStep2Error("请先选择或填写目标 GitLab 项目路径或 ID");
        return;
      }
    }
    if (activePlugin.id === "feishu" || activePlugin.id === "lark") {
      const hasTarget =
        asString(fieldValues.spaceId) ||
        asString(fieldValues.folderToken) ||
        asStringList(fieldValues.documentIds).length > 0;
      if (!hasTarget) {
        setStep2Error("请先选择知识空间，或填写目录 Token / 文档 ID");
        return;
      }
    }
    if (schedulePreset === "custom" && !cronValidation.valid) {
      setStep2Error(cronValidation.hint);
      setAdvancedOpen(true);
      return;
    }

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
        onOpenChange(false);
        onSaved(null, false);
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

      onOpenChange(false);
      if (runImmediately) {
        onNotify(`已接入「${finalName}」，正在后台执行首次同步...`, "info");
      } else {
        onNotify(`已接入 ${activePlugin.name} 连接「${finalName}」`, "success");
      }
      onSaved(created, runImmediately);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "保存同步连接失败",
        "error",
      );
    } finally {
      setSavingAction(null);
    }
  };

  const renderDynamicField = (field: ConnectorConfigField) => {
    const val = fieldValues[field.key];
    const isEdit = editingConn !== null;

    if (field.type === "boolean") {
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] font-medium text-[#0F0F10]">
              {field.label}
            </span>
            <Switch
              size="sm"
              aria-label={field.label}
              checked={Boolean(val)}
              onCheckedChange={(checked) => setFieldValue(field.key, checked)}
            />
          </div>
          {field.helpText && (
            <p className="m-0 text-xs text-[#6B7280]">{field.helpText}</p>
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
          required={
            field.required &&
            !(field.type === "secret" && (isEdit || skippedStep1))
          }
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
      isGitPlugin ? ["pathPrefixes", "includeExtensions"] : [],
    );
    return activePlugin.configFields.filter(
      (f) => f.group === "advanced" && !handledKeys.has(f.key),
    );
  }, [activePlugin, isGitPlugin]);

  const authOrSecretFields = useMemo(() => {
    if (!activePlugin) return [];
    return activePlugin.configFields.filter(
      (f) => f.type === "secret" || (skippedStep1 && f.group === "auth"),
    );
  }, [activePlugin, skippedStep1]);

  const feishuFolderToken = asString(fieldValues.folderToken);
  const feishuDocIds = asStringList(fieldValues.documentIds);
  const preservedCustomExts =
    editingConn && !fileTypePresetsDirty
      ? asStringList(editingConn.configSummary.includeExtensions)
      : [];

  const strategySummary = `${syncMode === "incremental" ? "增量同步" : "全量同步"} · ${formatScheduleLabel(resolveEffectiveSchedule())}${autoCompile ? " · 自动编译" : ""}`;

  const needsManualScopeFallback =
    activePlugin !== null &&
    discoveredResources.length === 0 &&
    !resolvedSummary &&
    (isGitPlugin || isFeishuPlugin);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(640px,96vw)] gap-0 border-l border-[#EAECEF] bg-white p-0 sm:max-w-[640px]"
      >
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] px-6 py-3">
          <div className="min-w-0">
            <SheetTitle className="truncate text-[15px] font-semibold text-[#0F0F10]">
              {editingConn
                ? `编辑同步连接 · ${activePlugin?.name ?? editingConn.type}`
                : activePlugin
                  ? `接入 ${activePlugin.name}`
                  : "选择要接入的同步平台"}
            </SheetTitle>
            <SheetDescription className="mt-0.5 truncate text-[12px] text-[#6B7280]">
              {editingConn
                ? "调整目标范围、分支或定时同步策略；凭据留空则保持已加密值不变。"
                : activePlugin
                  ? "凭据通过 AES-256-GCM 加密托管，2 步完成授权与增量同步。"
                  : "选择一个外部平台开始配置自动同步通道。"}
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭同步配置面板"
              className="text-[#6B7280] hover:text-[#0F0F10]"
            >
              <X size={15} aria-hidden="true" />
            </Button>
          </SheetClose>
        </div>

        {!editingConn && activePlugin && (
          <div className="flex shrink-0 items-center gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[12px]">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-medium",
                wizardStep === 1 ? "text-[#1B5FD6]" : "text-[#007A33]",
              )}
            >
              {wizardStep === 2 ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <span className="font-mono text-[11px]">1.</span>
              )}
              认证与定位
            </span>
            <ArrowRight
              size={12}
              className="text-[#9CA3AF]"
              aria-hidden="true"
            />
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-medium",
                wizardStep === 2 ? "text-[#1B5FD6]" : "text-[#6B7280]",
              )}
            >
              <span className="font-mono text-[11px]">2.</span>
              确认范围与同步
            </span>
          </div>
        )}

        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="px-6 py-5">
            {wizardStep === 0 && !editingConn && (
              <div className="divide-y divide-[#ECEEF2] rounded-xl border border-[#EAECEF]">
                {plugins.map((plugin) => {
                  const meta = getLocalizedPluginMeta(plugin);
                  const count = connectedCountByType.get(plugin.id) ?? 0;
                  return (
                    <div
                      key={plugin.id}
                      className="flex items-center justify-between gap-4 px-4 py-3.5 transition-colors duration-100 hover:bg-[#FAFBFD]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PlatformBrandEmblem
                          pluginId={plugin.id}
                          category={plugin.category}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-semibold text-[#0F0F10]">
                              {meta.title}
                            </span>
                            <span className="text-[11.5px] text-[#6B7280]">
                              {CATEGORY_LABELS[plugin.category]}
                            </span>
                            {count > 0 && (
                              <span className="font-mono text-[11px] text-[#6B7280]">
                                · 已接入 {count}
                              </span>
                            )}
                          </div>
                          <p className="m-0 mt-0.5 truncate text-[12px] text-[#6B7280]">
                            {meta.description}
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="xs"
                        className="shrink-0"
                        onClick={() => initializeForPlugin(plugin, null)}
                      >
                        <Plug size={12} aria-hidden="true" />
                        配置
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            {activePlugin && wizardStep === 1 && !editingConn && (
              <form
                id="sync-wizard-step1-form"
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
                            <FieldLabel>
                              Private Access Token（可选）
                            </FieldLabel>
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
                    {customStep1Fields.map((field) =>
                      renderDynamicField(field),
                    )}
                  </div>
                )}

                {step1Error && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                    <AlertTriangle
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{step1Error}</span>
                  </div>
                )}
              </form>
            )}

            {activePlugin && (wizardStep === 2 || editingConn !== null) && (
              <form
                id="sync-wizard-step2-form"
                className="flex flex-col gap-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void persistConnection(!editingConn);
                }}
              >
                {resolvedSummary && (
                  <div className="flex items-center justify-between gap-3 border-b border-[#EAECEF] pb-3.5 text-[12.5px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <CheckCircle2
                        size={15}
                        className="shrink-0 text-[#00C352]"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#0F0F10]">
                          {resolvedSummary.label}
                        </div>
                        {resolvedSummary.detail && (
                          <div className="truncate text-[11.5px] text-[#6B7280]">
                            {resolvedSummary.detail}
                          </div>
                        )}
                      </div>
                    </div>
                    {!editingConn && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-6 shrink-0 px-2 text-[#1B5FD6]"
                        onClick={() => setWizardStep(1)}
                      >
                        重新识别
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

                    <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                      {filteredDiscoveredResources.slice(0, 30).map((item) => {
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
                                  {item.kind === "repo" ||
                                  item.kind === "project"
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
                              <span className="shrink-0 text-[11px] text-[#6B7280]">
                                {RESOURCE_KIND_LABELS[item.kind] ?? item.kind}
                              </span>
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

                {skippedStep1 && authOrSecretFields.length > 0 && (
                  <div className="flex flex-col gap-3 border-t border-[#ECEEF2] pt-4">
                    <div className="text-[12.5px] font-semibold text-[#0F0F10]">
                      访问凭据（离线直配）
                    </div>
                    <div className="grid grid-cols-1 gap-3">
                      {authOrSecretFields.map((field) =>
                        renderDynamicField(field),
                      )}
                    </div>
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
                  <div className="flex flex-col gap-2.5 border-t border-[#ECEEF2] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
                        <span className="font-medium text-[#0F0F10]">
                          同步目录范围：
                        </span>
                        {isFeishuPlugin ? (
                          !feishuFolderToken && feishuDocIds.length === 0 ? (
                            <span className="text-[#6B7280]">整个知识空间</span>
                          ) : (
                            <>
                              {feishuFolderToken && (
                                <span className="inline-flex items-center gap-1 rounded-md border border-[#B8D4FF] bg-[#E6F0FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6]">
                                  目录:{feishuFolderToken}
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="size-4 p-0 text-[#1B5FD6] hover:bg-transparent"
                                    aria-label="移除所选目录"
                                    onClick={() =>
                                      setFieldValue("folderToken", "")
                                    }
                                  >
                                    <X size={10} aria-hidden="true" />
                                  </Button>
                                </span>
                              )}
                              {feishuDocIds.map((docId) => (
                                <span
                                  key={docId}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#B8D4FF] bg-[#E6F0FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
                                >
                                  文档:{docId}
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="size-4 p-0 text-[#1B5FD6] hover:bg-transparent"
                                    aria-label={`移除文档 ${docId}`}
                                    onClick={() =>
                                      setFieldValue(
                                        "documentIds",
                                        feishuDocIds
                                          .filter((id) => id !== docId)
                                          .join("\n"),
                                      )
                                    }
                                  >
                                    <X size={10} aria-hidden="true" />
                                  </Button>
                                </span>
                              ))}
                            </>
                          )
                        ) : selectedPathPrefixes.length === 0 ? (
                          <span className="text-[#6B7280]">整个仓库</span>
                        ) : (
                          selectedPathPrefixes.map((prefix) => (
                            <span
                              key={prefix}
                              className="inline-flex items-center gap-1 rounded-md border border-[#B8D4FF] bg-[#E6F0FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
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
                        {dirPickerOpen ? "收起目录" : "浏览远端目录"}
                      </Button>
                    </div>

                    {browseError && (
                      <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                        {browseError}
                      </div>
                    )}

                    {dirPickerOpen && browseItems.length > 0 && (
                      <div className="flex flex-col gap-2 rounded-xl border border-[#EAECEF] bg-white p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#6B7280]">
                          <div className="flex flex-wrap items-center gap-0.5">
                            {browseParentTrail.map((crumb, idx) => {
                              const isLast =
                                idx === browseParentTrail.length - 1;
                              return (
                                <span
                                  key={`${crumb.id ?? "root"}-${idx}`}
                                  className="inline-flex items-center gap-0.5"
                                >
                                  {idx > 0 && (
                                    <ChevronRight
                                      size={11}
                                      aria-hidden="true"
                                    />
                                  )}
                                  {isLast ? (
                                    <span className="px-1 font-medium text-[#0F0F10]">
                                      {crumb.label}
                                    </span>
                                  ) : (
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      className="h-5 px-1.5 text-[11.5px] text-[#1B5FD6]"
                                      disabled={browsing}
                                      onClick={() =>
                                        void handleBrowseDirectories(
                                          crumb.id,
                                          undefined,
                                          idx,
                                        )
                                      }
                                    >
                                      {crumb.label}
                                    </Button>
                                  )}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <div className="divide-y divide-[#ECEEF2] border-t border-[#EAECEF]">
                          {browseItems.map((item) => {
                            const targetPath = (item.path || item.name).replace(
                              /^\/+|\/+$/g,
                              "",
                            );
                            const isAdded = isFeishuPlugin
                              ? (item.kind === "folder" &&
                                  feishuFolderToken === item.id) ||
                                (item.kind === "doc" &&
                                  feishuDocIds.includes(item.id))
                              : selectedPathPrefixes.includes(targetPath);
                            return (
                              <div
                                key={`${item.kind}-${item.id}`}
                                className="flex items-center justify-between gap-2 py-2 text-xs"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <Badge variant="secondary">
                                    {RESOURCE_KIND_LABELS[item.kind] ??
                                      item.kind}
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

                <div className="border-t border-[#ECEEF2] pt-4">
                  <Collapsible
                    open={advancedOpen}
                    onOpenChange={setAdvancedOpen}
                    className="rounded-xl border-[#EAECEF] bg-white"
                  >
                    <CollapsibleTrigger className="justify-between bg-[#FAFAFB] px-3.5 py-2.5 hover:bg-[#F3F4F6]">
                      <div className="min-w-0 text-left">
                        <div className="text-[12.5px] font-medium text-[#0F0F10]">
                          同步策略与高级选项
                        </div>
                        <div className="truncate text-[11.5px] font-normal text-[#6B7280]">
                          {strategySummary}
                        </div>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[#4B5563]">
                        <Settings2 size={12} aria-hidden="true" />
                        <ChevronRight
                          size={12}
                          className={cn(
                            "transition-transform duration-150",
                            advancedOpen && "rotate-90",
                          )}
                          aria-hidden="true"
                        />
                      </span>
                    </CollapsibleTrigger>

                    <CollapsiblePanel className="flex flex-col gap-4 px-3.5 py-3.5">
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
                            <FieldDescription
                              className={
                                cronValidation.valid
                                  ? "text-[#4B5563]"
                                  : "text-[#B42318]"
                              }
                            >
                              {cronValidation.hint}
                            </FieldDescription>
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
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-medium text-[#0F0F10]">
                              纳入同步的文件类型
                            </span>
                            {preservedCustomExts.length > 0 && (
                              <span className="font-mono text-[11px] text-[#6B7280]">
                                已保留 {preservedCustomExts.length}{" "}
                                项现有后缀配置
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {FILE_TYPE_PRESETS.map((preset) => {
                              const active = fileTypePresets.includes(
                                preset.key,
                              );
                              return (
                                <Button
                                  key={preset.key}
                                  variant={active ? "secondary" : "outline"}
                                  size="xs"
                                  className={cn(
                                    "h-7 rounded-full px-3 text-[12px]",
                                    active &&
                                      "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#D6E7FF]",
                                  )}
                                  onClick={() =>
                                    toggleFileTypePreset(preset.key)
                                  }
                                >
                                  {active && (
                                    <Check size={11} aria-hidden="true" />
                                  )}
                                  {preset.label}
                                </Button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-[12.5px] font-medium text-[#0F0F10]">
                            同步后自动触发 OKF 编译整理
                          </span>
                          <Switch
                            size="sm"
                            aria-label="同步后自动触发 OKF 编译整理"
                            checked={autoCompile}
                            onCheckedChange={setAutoCompile}
                          />
                        </div>

                        {activePlugin.capabilities.deletions && (
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[12.5px] font-medium text-[#0F0F10]">
                              同步删除远端已移除的资料
                            </span>
                            <Switch
                              size="sm"
                              aria-label="同步删除远端已移除的资料"
                              checked={syncDeletions}
                              onCheckedChange={setSyncDeletions}
                            />
                          </div>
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
                                f.key === "folderToken" ||
                                f.key === "documentIds",
                            )
                            .map((field) => renderDynamicField(field))}
                        </div>
                      )}
                    </CollapsiblePanel>
                  </Collapsible>
                </div>

                {step2Error && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                    <AlertTriangle
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{step2Error}</span>
                  </div>
                )}
              </form>
            )}
          </div>
        </ScrollArea>

        {wizardStep === 1 && activePlugin && !editingConn && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#EAECEF] bg-[#FAFAFB] px-6 py-3">
            <div className="flex items-center gap-2">
              {!initialPlugin && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => initializeForPlugin(null, null)}
                >
                  <ArrowLeft size={12} aria-hidden="true" />
                  换平台
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                className="px-1 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                onClick={() => {
                  setStep1Error(null);
                  setSkippedStep1(true);
                  setWizardStep(2);
                }}
              >
                跳过校验，直接配置
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <SheetClose asChild>
                <Button variant="ghost" size="sm">
                  取消
                </Button>
              </SheetClose>
              <Button
                type="submit"
                form="sync-wizard-step1-form"
                size="sm"
                disabled={discovering}
              >
                {discovering && (
                  <Loader2
                    size={13}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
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
                {!discovering && <ArrowRight size={13} aria-hidden="true" />}
              </Button>
            </div>
          </div>
        )}

        {(wizardStep === 2 || editingConn !== null) && activePlugin && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#EAECEF] bg-[#FAFAFB] px-6 py-3">
            {!editingConn ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStep2Error(null);
                  setWizardStep(1);
                }}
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
                  <SheetClose asChild>
                    <Button variant="ghost" size="sm">
                      取消
                    </Button>
                  </SheetClose>
                  <Button
                    type="submit"
                    form="sync-wizard-step2-form"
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
                    form="sync-wizard-step2-form"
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
                      ? "保存中..."
                      : "完成接入并立即同步"}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
