import { isDynamicToolUIPart, isTextUIPart, type UIMessage } from "ai";
import type * as T from "@/types";

export type OkfChatUIMessage = UIMessage<
  never,
  {
    session: T.ChatSessionDataPart;
    profile: T.ChatProfileDataPart;
    citations: { citations: T.KbCitation[] };
    meta: T.ChatMetaDataPart;
  }
>;
export type NotifyFn = (
  msg: string,
  tone?: "info" | "success" | "error",
) => void;
export type WikiJumpFn = (kbId: string, page: string, section?: string) => void;
export function hitAction(
  hit: T.ChatToolHitSummary,
  citations: T.KbCitation[],
  openWiki: WikiJumpFn,
  inspect: (index: number) => void,
) {
  if (hit.page.toLowerCase().endsWith(".md"))
    return () => openWiki(hit.kbId, hit.page, hit.section);
  const index = citations.findIndex(
    (c) =>
      c.kbId === hit.kbId &&
      c.page === hit.page &&
      (!hit.section || hit.section === c.section),
  );
  return index < 0 ? undefined : () => inspect(index);
}
export interface BranchNode {
  message: T.ChatMessage;
  uiMessage: OkfChatUIMessage;
  branchKey: string;
  siblings: T.ChatMessage[];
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

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);
const uniq = <V>(xs: V[], key: (v: V) => string) => {
  const s = new Set<string>();
  return xs.filter((x) => {
    const k = key(x);
    return !s.has(k) && Boolean(s.add(k));
  });
};
const ROLES = new Set(["user", "assistant", "system"]);

export const legacyStorageKey = (id: string) => `okf_kb_chat_sessions_v2_${id}`;
export function detectLegacyLocalSessions(wsId: string): LegacyLocalSession[] {
  try {
    const a: unknown = JSON.parse(
      localStorage.getItem(legacyStorageKey(wsId)) ?? "null",
    );
    return Array.isArray(a)
      ? a.filter(
          (i): i is LegacyLocalSession =>
            isObj(i) && Array.isArray(i.messages) && i.messages.length > 0,
        )
      : [];
  } catch {
    return [];
  }
}
export function clearLegacyLocalSessions(wsId: string): void {
  try {
    localStorage.removeItem(legacyStorageKey(wsId));
  } catch {
    return;
  }
}

export const buildLegacyImportPayload = (
  sessions: LegacyLocalSession[],
): T.ImportChatSessionsInput => ({
  sessions: sessions
    .map((s): T.ImportChatSessionEntry => ({
      ...(s.id ? { id: s.id } : {}),
      ...(s.title ? { title: s.title } : {}),
      ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
      messages: (s.messages ?? [])
        .filter((m) => Boolean(m.role && ROLES.has(m.role)))
        .map((m) => ({
          ...(m.id ? { id: m.id } : {}),
          role: m.role as "user" | "assistant" | "system",
          ...(Array.isArray(m.parts) && m.parts.length
            ? { parts: m.parts }
            : {}),
          ...(typeof m.content === "string" ? { content: m.content } : {}),
        })),
    }))
    .filter((e) => e.messages.length > 0),
});

export const extractMessageText = (m: OkfChatUIMessage) =>
  m.parts
    .filter(isTextUIPart)
    .map((p) => p.text)
    .join("");
export const extractCitations = (m: OkfChatUIMessage): T.KbCitation[] =>
  uniq(
    m.parts.flatMap((p) =>
      p.type === "data-citations" && Array.isArray(p.data?.citations)
        ? p.data.citations
        : [],
    ),
    (c) => `${c.kbId ?? ""}:${c.ref}`,
  ).map((c, i) => ({ ...c, index: c.index ?? i + 1 }));

type DMap = {
  "data-meta": T.ChatMetaDataPart;
  "data-profile": T.ChatProfileDataPart;
  "data-session": T.ChatSessionDataPart;
};
const lastData = <K extends keyof DMap>(
  m: OkfChatUIMessage,
  t: K,
): DMap[K] | null => {
  for (let i = m.parts.length - 1; i >= 0; i -= 1) {
    const p = m.parts[i];
    if (p?.type === t && "data" in p && p.data) return p.data as DMap[K];
  }
  return null;
};
export const extractMeta = (m: OkfChatUIMessage) => lastData(m, "data-meta");
export const extractProfileData = (m: OkfChatUIMessage) =>
  lastData(m, "data-profile");
export const extractSessionData = (m: OkfChatUIMessage) =>
  lastData(m, "data-session");

export function parseToolOutput(o: unknown): T.ChatToolOutput | null {
  if (!isObj(o) || typeof o.summary !== "string") return null;
  return {
    summary: o.summary,
    count: typeof o.count === "number" ? o.count : undefined,
    durationMs: typeof o.durationMs === "number" ? o.durationMs : undefined,
    topHits: Array.isArray(o.topHits)
      ? o.topHits.filter(
          (h): h is T.ChatToolHitSummary =>
            isObj(h) &&
            typeof h.kbId === "string" &&
            typeof h.page === "string",
        )
      : undefined,
  };
}
export const extractAllToolHits = (
  m: OkfChatUIMessage,
): T.ChatToolHitSummary[] =>
  uniq(
    m.parts
      .filter(isDynamicToolUIPart)
      .flatMap((p) =>
        p.state === "output-available"
          ? (parseToolOutput(p.output)?.topHits ?? [])
          : [],
      ),
    (h) => `${h.kbId}:${h.page}:${h.section ?? ""}`,
  );

export function chatMessageToUiMessage(m: T.ChatMessage): OkfChatUIMessage {
  const parts = Array.isArray(m.parts)
    ? ([...m.parts] as OkfChatUIMessage["parts"])
    : [];
  const has = (t: string) => parts.some((p) => p.type === t);
  if (!has("text") && m.plainText)
    parts.push({ type: "text", text: m.plainText });
  if (!has("data-citations") && m.citations.length)
    parts.push({ type: "data-citations", data: { citations: m.citations } });
  if (!has("data-meta") && m.mode)
    parts.push({
      type: "data-meta",
      data: {
        mode: m.mode,
        aborted: m.aborted,
        ...(m.latencyMs != null && { latencyMs: m.latencyMs }),
        ...(m.ttftMs != null && { ttftMs: m.ttftMs }),
        ...(m.inputTokens != null && { inputTokens: m.inputTokens }),
        ...(m.outputTokens != null && { outputTokens: m.outputTokens }),
        ...(m.traceId && { traceId: m.traceId }),
      },
    });
  return { id: m.id, role: m.role, parts };
}

export function buildBranchPath(
  all: T.ChatMessage[],
  sel: Record<string, number>,
): BranchNode[] {
  if (!all.length) return [];
  const ids = new Set(all.map((m) => m.id));
  const kids = new Map<string, T.ChatMessage[]>();
  for (const m of all) {
    const k =
      m.parentMessageId && ids.has(m.parentMessageId)
        ? m.parentMessageId
        : "__root__";
    (kids.get(k) ?? kids.set(k, []).get(k)!).push(m);
  }
  for (const l of kids.values())
    l.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const path: BranchNode[] = [];
  const seen = new Set<string>();
  for (
    let k = "__root__", sibs = kids.get(k);
    sibs?.length;
    sibs = kids.get(k)
  ) {
    const s = sel[k];
    const i =
      s !== undefined && s >= 0 && s < sibs.length ? s : sibs.length - 1;
    const msg = sibs[i];
    if (!msg || seen.has(msg.id)) break;
    seen.add(msg.id);
    path.push({
      message: msg,
      uiMessage: chatMessageToUiMessage(msg),
      branchKey: k,
      siblings: sibs,
      currentIndex: i,
    });
    k = msg.id;
  }
  return path;
}

export function injectInlineCitationLinks(
  md: string,
  cits: T.KbCitation[],
): string {
  if (!cits.length || !md.includes("[")) return md;
  const ok = new Set(cits.map((c, i) => c.index ?? i + 1));
  let f = false;
  return md
    .split("\n")
    .map((l) => {
      const t = l.trimStart();
      if (t.startsWith("```") || t.startsWith("~~~")) return ((f = !f), l);
      return f
        ? l
        : l
            .split(/(`[^`]*`)/g)
            .map((s, i) =>
              i % 2
                ? s
                : s.replace(/(?<!\[)\[(\d{1,2})\](?!\(|\[)/g, (m, n: string) =>
                    ok.has(Number(n)) ? `[${n}](#okf-cite-${n})` : m,
                  ),
            )
            .join("");
    })
    .join("\n");
}

type TrustT = [
  string,
  "success" | "secondary" | "warning" | "destructive",
  string,
];
const TRUST: Partial<Record<T.CitationTrustStatus, TrustT>> = {
  verified: ["已核验", "success", "bg-ok-dot"],
  stale: ["待复核", "warning", "bg-warn-dot"],
  unresolved: ["来源未解析", "destructive", "bg-err-dot"],
};
export const trustStatusMeta = (s?: T.CitationTrustStatus) => {
  const [label, variant, dotClass] =
    (s && TRUST[s]) ||
    (["未核验", "secondary", "bg-muted-foreground"] as TrustT);
  return { label, variant, dotClass };
};

export function formatMessageMarkdown(
  msg: OkfChatUIMessage,
  footnotes: boolean,
): string {
  const text = extractMessageText(msg);
  const cits = footnotes ? extractCitations(msg) : [];
  if (!cits.length) return text;
  const notes = cits
    .map(
      (c, i) =>
        `[${c.index ?? i + 1}]: ${c.kbName ? `[${c.kbName}] ` : ""}${c.title ?? c.page} (${c.page}${c.section ? `#${c.section}` : ""})`,
    )
    .join("\n");
  return `${text}\n\n---\n\n${notes}`;
}
export const formatConversationMarkdown = (
  title: string,
  msgs: OkfChatUIMessage[],
) =>
  `# ${title || "OKF-KB 智能问答对话"}\n\n导出时间：${new Date().toLocaleString("zh-CN")}\n\n${msgs.map((m) => `## ${m.role === "user" ? "用户" : "OKF Agent"}\n\n${formatMessageMarkdown(m, m.role === "assistant")}`).join("\n\n")}\n`;
export const formatDurationMs = (ms?: number | null) =>
  ms == null || Number.isNaN(ms)
    ? ""
    : ms < 1000
      ? `${Math.round(ms)}ms`
      : `${(ms / 1000).toFixed(1)}s`;
export function formatRelativeTime(iso?: string | null): string {
  const ts = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(ts)) return "";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  const d = Math.floor(s / 86400);
  return d < 7
    ? `${d} 天前`
    : new Date(ts).toLocaleDateString("zh-CN", {
        month: "numeric",
        day: "numeric",
      });
}
export const extractDocSourceId = (res: string) =>
  /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(res.split("#")[0] ?? "")?.[1] ?? null;
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
