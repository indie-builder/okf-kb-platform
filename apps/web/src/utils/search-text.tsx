import type { ReactNode } from "react";
import { resolveSourceReference, type SourceDisplayInfo } from "./markdown";

export function sanitizePlain(
  raw: string,
  map = new Map<string, SourceDisplayInfo>(),
) {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/<\/?untrusted-snippet[^>]*>/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/^---[\s\S]*?\n---\n*/m, "")
    .replace(/```[\s\S]*?```/g, (b) =>
      b.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""),
    )
    .replace(/^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/gm, " ")
    .replace(/-{3,}/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(
      /doc:\/\/src[_ ]([a-zA-Z0-9_-]+)(?:[#\s]+(L?\d+(?:[-–]L?\d+)?))?/gi,
      (_m, id: string, r?: string) => {
        const res = resolveSourceReference(
          `doc://src_${id}${r ? `#${r}` : ""}`,
          map,
        );
        return res.detail ? `${res.name} · ${res.detail}` : res.name;
      },
    )
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function highlight(text: string, query: string): ReactNode {
  const terms = new Set<string>();
  for (const tok of query.trim().split(/\s+/).filter(Boolean)) {
    terms.add(tok);
    for (const run of tok.match(/[\u4e00-\u9fff]+/g) ?? []) {
      if (run.length >= 2) terms.add(run);
      for (let i = 0; i <= run.length - 2 && run.length >= 3; i += 1)
        terms.add(run.slice(i, i + 2));
    }
  }
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  if (!sorted.length) return text;
  const rx = new RegExp(
    `(${sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  const parts = text.split(rx);
  return parts.length === 1
    ? text
    : parts.map((p, i) =>
        i % 2 ? (
          <mark
            key={`${i}-${p}`}
            className="rounded bg-accent px-0.5 font-medium text-accent-foreground"
          >
            {p}
          </mark>
        ) : (
          p
        ),
      );
}
