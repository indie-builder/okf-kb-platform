import { isDynamicToolUIPart, isTextUIPart, type UIMessage } from "ai";
import type {
  ChatMessage,
  ChatMetaDataPart,
  ChatProfileDataPart,
  ChatSessionDataPart,
  ChatToolHitSummary,
  ChatToolOutput,
  CitationTrustStatus,
  ImportChatSessionEntry,
  ImportChatSessionsInput,
  KbCitation,
} from "@/types";

export type OkfChatUIMessage = UIMessage<
  never,
  {
    session: ChatSessionDataPart;
    profile: ChatProfileDataPart;
    citations: { citations: KbCitation[] };
    meta: ChatMetaDataPart;
  }
>;

export interface BranchNode {
  message: ChatMessage;
  uiMessage: OkfChatUIMessage;
  branchKey: string;
  siblings: ChatMessage[];
  currentIndex: number;
}

export interface LegacyLocalSession {
  id?: string;
  title?: string;
  updatedAt?: string;
  messages?: Array<{
    id?: string;
    role?: string;
    parts?: Array<Record<string, unknown>>;
    content?: string;
  }>;
}

export function legacyStorageKey(wsId: string): string {
  return `okf_kb_chat_sessions_v2_${wsId}`;
}

export function detectLegacyLocalSessions(wsId: string): LegacyLocalSession[] {
  try {
    const raw = window.localStorage.getItem(legacyStorageKey(wsId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LegacyLocalSession =>
        typeof item === "object" &&
        item !== null &&
        Array.isArray((item as LegacyLocalSession).messages) &&
        ((item as LegacyLocalSession).messages?.length ?? 0) > 0,
    );
  } catch {
    return [];
  }
}

export function clearLegacyLocalSessions(wsId: string): void {
  try {
    window.localStorage.removeItem(legacyStorageKey(wsId));
  } catch {
    return;
  }
}

export function buildLegacyImportPayload(
  sessions: LegacyLocalSession[],
): ImportChatSessionsInput {
  const entries: ImportChatSessionEntry[] = sessions
    .map((session) => {
      const messages = (session.messages ?? [])
        .filter(
          (m) =>
            m.role === "user" || m.role === "assistant" || m.role === "system",
        )
        .map((m) => ({
          ...(m.id ? { id: m.id } : {}),
          role: m.role as "user" | "assistant" | "system",
          ...(Array.isArray(m.parts) && m.parts.length > 0
            ? { parts: m.parts }
            : {}),
          ...(typeof m.content === "string" ? { content: m.content } : {}),
        }));
      return {
        ...(session.id ? { id: session.id } : {}),
        ...(session.title ? { title: session.title } : {}),
        ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
        messages,
      };
    })
    .filter((entry) => entry.messages.length > 0);
  return { sessions: entries };
}

export function extractMessageText(message: OkfChatUIMessage): string {
  return message.parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("");
}

export function extractCitations(message: OkfChatUIMessage): KbCitation[] {
  const seen = new Set<string>();
  const out: KbCitation[] = [];
  for (const part of message.parts) {
    if (part.type === "data-citations" && Array.isArray(part.data?.citations)) {
      for (const cit of part.data.citations) {
        const key = `${cit.kbId ?? ""}:${cit.ref}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(cit);
      }
    }
  }
  return out.map((cit, idx) => ({
    ...cit,
    index: cit.index ?? idx + 1,
  }));
}

export function extractMeta(
  message: OkfChatUIMessage,
): ChatMetaDataPart | null {
  for (let i = message.parts.length - 1; i >= 0; i -= 1) {
    const part = message.parts[i];
    if (part?.type === "data-meta" && part.data) {
      return part.data;
    }
  }
  return null;
}

export function extractProfileData(
  message: OkfChatUIMessage,
): ChatProfileDataPart | null {
  for (let i = message.parts.length - 1; i >= 0; i -= 1) {
    const part = message.parts[i];
    if (part?.type === "data-profile" && part.data) {
      return part.data;
    }
  }
  return null;
}

export function extractSessionData(
  message: OkfChatUIMessage,
): ChatSessionDataPart | null {
  for (let i = message.parts.length - 1; i >= 0; i -= 1) {
    const part = message.parts[i];
    if (part?.type === "data-session" && part.data) {
      return part.data;
    }
  }
  return null;
}

export function parseToolOutput(output: unknown): ChatToolOutput | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return null;
  }
  const rec = output as Record<string, unknown>;
  if (typeof rec.summary !== "string") return null;
  const topHits = Array.isArray(rec.topHits)
    ? rec.topHits.filter(
        (h): h is ChatToolHitSummary =>
          typeof h === "object" &&
          h !== null &&
          typeof (h as ChatToolHitSummary).kbId === "string" &&
          typeof (h as ChatToolHitSummary).page === "string",
      )
    : undefined;
  return {
    summary: rec.summary,
    count: typeof rec.count === "number" ? rec.count : undefined,
    durationMs: typeof rec.durationMs === "number" ? rec.durationMs : undefined,
    topHits,
  };
}

export function extractAllToolHits(
  message: OkfChatUIMessage,
): ChatToolHitSummary[] {
  const out: ChatToolHitSummary[] = [];
  const seen = new Set<string>();
  for (const part of message.parts.filter(isDynamicToolUIPart)) {
    if (part.state !== "output-available") continue;
    const parsed = parseToolOutput(part.output);
    for (const hit of parsed?.topHits ?? []) {
      const key = `${hit.kbId}:${hit.page}:${hit.section ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(hit);
    }
  }
  return out;
}

export function chatMessageToUiMessage(msg: ChatMessage): OkfChatUIMessage {
  const parts = Array.isArray(msg.parts)
    ? ([...msg.parts] as OkfChatUIMessage["parts"])
    : [];
  const hasText = parts.some((p) => p.type === "text");
  if (!hasText && msg.plainText) {
    parts.push({ type: "text", text: msg.plainText });
  }
  const hasCitations = parts.some((p) => p.type === "data-citations");
  if (!hasCitations && msg.citations.length > 0) {
    parts.push({
      type: "data-citations",
      data: { citations: msg.citations },
    });
  }
  const hasMeta = parts.some((p) => p.type === "data-meta");
  if (!hasMeta && msg.mode) {
    parts.push({
      type: "data-meta",
      data: {
        mode: msg.mode,
        ...(msg.latencyMs != null ? { latencyMs: msg.latencyMs } : {}),
        ...(msg.ttftMs != null ? { ttftMs: msg.ttftMs } : {}),
        ...(msg.inputTokens != null ? { inputTokens: msg.inputTokens } : {}),
        ...(msg.outputTokens != null ? { outputTokens: msg.outputTokens } : {}),
        ...(msg.traceId ? { traceId: msg.traceId } : {}),
        aborted: msg.aborted,
      },
    });
  }
  return {
    id: msg.id,
    role: msg.role,
    parts,
  };
}

export function buildBranchPath(
  allMessages: ChatMessage[],
  selection: Record<string, number>,
): BranchNode[] {
  if (allMessages.length === 0) return [];
  const byId = new Map(allMessages.map((m) => [m.id, m]));
  const childrenMap = new Map<string, ChatMessage[]>();
  const rootKey = "__root__";

  for (const msg of allMessages) {
    const key =
      msg.parentMessageId && byId.has(msg.parentMessageId)
        ? msg.parentMessageId
        : rootKey;
    const list = childrenMap.get(key) ?? [];
    list.push(msg);
    childrenMap.set(key, list);
  }

  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  const path: BranchNode[] = [];
  const visited = new Set<string>();
  let parentKey = rootKey;

  while (true) {
    const siblings = childrenMap.get(parentKey);
    if (!siblings || siblings.length === 0) break;
    const savedIndex = selection[parentKey];
    const currentIndex =
      savedIndex !== undefined &&
      savedIndex >= 0 &&
      savedIndex < siblings.length
        ? savedIndex
        : siblings.length - 1;
    const chosen = siblings[currentIndex];
    if (!chosen || visited.has(chosen.id)) break;
    visited.add(chosen.id);
    path.push({
      message: chosen,
      uiMessage: chatMessageToUiMessage(chosen),
      branchKey: parentKey,
      siblings,
      currentIndex,
    });
    parentKey = chosen.id;
  }

  return path;
}

export function injectInlineCitationLinks(
  markdown: string,
  citations: KbCitation[],
): string {
  if (citations.length === 0 || !markdown.includes("[")) return markdown;
  const validIndices = new Set(citations.map((c, i) => c.index ?? i + 1));
  const lines = markdown.split("\n");
  let inFence = false;
  const out = lines.map((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    const segments = line.split(/(`[^`]*`)/g);
    return segments
      .map((seg, idx) => {
        if (idx % 2 === 1) return seg;
        return seg.replace(
          /(?<!\[)\[(\d{1,2})\](?!\(|\[)/g,
          (match, numStr: string) => {
            const num = Number(numStr);
            if (!validIndices.has(num)) return match;
            return `[${num}](#okf-cite-${num})`;
          },
        );
      })
      .join("");
  });
  return out.join("\n");
}

export function trustStatusMeta(status?: CitationTrustStatus): {
  label: string;
  variant: "success" | "secondary" | "warning" | "destructive";
  dotClass: string;
} {
  switch (status) {
    case "verified":
      return {
        label: "人工已校验",
        variant: "success",
        dotClass: "bg-[#00C352]",
      };
    case "stale":
      return {
        label: "声明已漂移",
        variant: "warning",
        dotClass: "bg-[#F59E0B]",
      };
    case "unresolved":
      return {
        label: "来源未解析",
        variant: "destructive",
        dotClass: "bg-[#D92D20]",
      };
    default:
      return {
        label: "AI 编译",
        variant: "secondary",
        dotClass: "bg-[#9CA3AF]",
      };
  }
}

export function formatMessageMarkdown(
  message: OkfChatUIMessage,
  includeFootnotes: boolean,
): string {
  const text = extractMessageText(message);
  if (!includeFootnotes) return text;
  const citations = extractCitations(message);
  if (citations.length === 0) return text;
  const footnotes = citations
    .map((c, idx) => {
      const n = c.index ?? idx + 1;
      const kbPrefix = c.kbName ? `[${c.kbName}] ` : "";
      const sec = c.section ? `#${c.section}` : "";
      return `[${n}]: ${kbPrefix}${c.title ?? c.page} (${c.page}${sec})`;
    })
    .join("\n");
  return `${text}\n\n---\n\n${footnotes}`;
}

export function formatConversationMarkdown(
  title: string,
  messages: OkfChatUIMessage[],
): string {
  const header = `# ${title || "OKF-KB 智能问答对话"}\n\n导出时间：${new Date().toLocaleString("zh-CN")}\n`;
  const body = messages
    .map((msg) => {
      const roleLabel = msg.role === "user" ? "用户" : "OKF Agent";
      return `## ${roleLabel}\n\n${formatMessageMarkdown(msg, msg.role === "assistant")}`;
    })
    .join("\n\n");
  return `${header}\n${body}\n`;
}

export function formatDurationMs(ms?: number | null): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 7) return `${days} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
}

export function extractDocSourceId(resource: string): string | null {
  const base = resource.split("#")[0] ?? "";
  const match = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(base);
  return match ? match[1] : null;
}
