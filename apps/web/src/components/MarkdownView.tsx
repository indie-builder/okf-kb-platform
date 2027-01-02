import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  defaultComponents,
  defaultRehypePlugins,
  type StreamdownProps,
  type StreamdownTranslations,
} from "streamdown";
import type { OkfSource } from "@/types";
import MarkdownRenderer from "./MarkdownRenderer";
import * as md from "../utils/markdown";

interface MarkdownViewProps {
  markdown: string;
  currentPath?: string;
  activeSection?: string;
  compact?: boolean;
  omitLeadingTitle?: string;
  omitLeadingDescription?: string;
  sourceMap?: Map<string, md.SourceDisplayInfo>;
  sources?: OkfSource[];
  onOpenSource?: (resource: string) => void;
  onNavigateWiki?: (path: string, section?: string) => void;
  onHeadingsChange?: (items: md.MarkdownTocItem[]) => void;
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const DOC_EXACT = /^doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^\s]+)?$/i;
const DOC_INLINE =
  /doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^\s`|)>,;]+)?|\[\^([a-z0-9_-]+)\]/gi;
const EMPTY_MAP = new Map<string, md.SourceDisplayInfo>();
const TRANSLATIONS: Partial<StreamdownTranslations> = Object.fromEntries(
  "close:关闭|copied:已复制|copyCode:复制代码|copyLink:复制链接|copyTable:复制表格|copyTableAsCsv:复制为 CSV|copyTableAsMarkdown:复制为 Markdown|copyTableAsTsv:复制为 TSV|downloadDiagram:下载图表|downloadFile:下载文件|downloadImage:下载图片|downloadTable:下载表格|errorMermaid:Mermaid 图表渲染失败|exitFullscreen:退出全屏|imageNotAvailable:图片加载失败|resetView:重置视图|viewFullscreen:全屏查看|zoomIn:放大|zoomOut:缩小"
    .split("|")
    .map((e) => e.split(":")),
);
const BASE_REHYPE: NonNullable<StreamdownProps["rehypePlugins"]> = [
  defaultRehypePlugins.sanitize,
  defaultRehypePlugins.undoubleClobberPrefix,
  defaultRehypePlugins.harden,
  () => (tree: HastNode) => {
    const usedIds = new Set<string>();
    const collectIds = (n: HastNode) => {
      const id = n.type === "element" ? n.properties?.id : undefined;
      if (typeof id === "string" || typeof id === "number") {
        const normalized = String(id);
        if (normalized) usedIds.add(normalized);
      }
      n.children?.forEach(collectIds);
    };
    collectIds(tree);
    const walk = (n: HastNode) => {
      if (
        n.type === "element" &&
        (n.properties?.dataFootnotes !== undefined ||
          n.properties?.["data-footnotes"] !== undefined)
      )
        return;
      if (n.type === "element" && n.tagName && /^h[1-6]$/.test(n.tagName)) {
        const base =
          md.slugifyHeading(hastText(n)) || `section-${n.tagName[1]}`;
        let candidate = base;
        let suffix = 1;
        while (usedIds.has(candidate)) {
          candidate = `${base}-${suffix}`;
          suffix += 1;
        }
        usedIds.add(candidate);
        n.properties = { ...n.properties, id: candidate };
      }
      n.children?.forEach(walk);
    };
    walk(tree);
  },
];

const hastText = (n: HastNode): string =>
  n.type === "text"
    ? (n.value ?? "")
    : (n.children?.map(hastText).join("") ?? "");

const docLabel = (uri: string, map?: Map<string, md.SourceDisplayInfo>) => {
  const r = md.resolveSourceReference(uri, map ?? EMPTY_MAP);
  return r.detail ? `${r.name} · ${r.detail}` : r.name;
};

const docNode = (
  uri: string,
  map?: Map<string, md.SourceDisplayInfo>,
): HastNode => ({
  type: "element",
  tagName: "a",
  properties: { href: uri },
  children: [{ type: "text", value: docLabel(uri, map) }],
});

const rehypeSourceRefs =
  (map?: Map<string, md.SourceDisplayInfo>, sources?: OkfSource[]) =>
  () =>
  (tree: HastNode) => {
    const walk = (n: HastNode, inPre: boolean) => {
      if (!n.children?.length) return;
      const pre = inPre || (n.type === "element" && n.tagName === "pre");
      const link =
        n.type === "element" && (n.tagName === "a" || n.tagName === "code");
      const out: HastNode[] = [];
      for (const c of n.children) {
        if (!pre && !link && c.type === "element" && c.tagName === "code") {
          const t = hastText(c).trim();
          if (DOC_EXACT.test(t)) {
            out.push(docNode(t, map));
            continue;
          }
        }
        if (
          !pre &&
          !link &&
          c.type === "text" &&
          c.value &&
          (c.value.includes("doc://src_") ||
            (sources?.length && c.value.includes("[^")))
        ) {
          DOC_INLINE.lastIndex = 0;
          let last = 0;
          for (const m of c.value.matchAll(DOC_INLINE)) {
            const ref = m[1]
              ? (sources?.findIndex((s) => s.id === m[1]) ?? -1)
              : -1;
            if (m[1] && ref < 0) continue;
            const idx = m.index ?? 0;
            if (idx > last)
              out.push({ type: "text", value: c.value.slice(last, idx) });
            out.push(
              ref < 0
                ? docNode(m[0], map)
                : {
                    type: "element",
                    tagName: "a",
                    properties: { href: `#okf-source-${ref}` },
                    children: [{ type: "text", value: `[${ref + 1}]` }],
                  },
            );
            last = idx + m[0].length;
          }
          if (last > 0) {
            if (last < c.value.length)
              out.push({ type: "text", value: c.value.slice(last) });
            continue;
          }
        }
        walk(c, pre || link);
        out.push(c);
      }
      n.children = out;
    };
    walk(tree, false);
  };

const rewriteDocLinks = (markdown: string) => {
  let fence = false;
  return markdown
    .split("\n")
    .map((line) =>
      /^\s*(```|~~~)/.test(line)
        ? ((fence = !fence), line)
        : fence
          ? line
          : line.replace(
              /\[([^\]]+)\]\((doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^)\s]+)?)\)/gi,
              "$2",
            ),
    )
    .join("\n");
};

const findHeading = (root: HTMLElement | null, id: string) =>
  root?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) ??
  root?.querySelector<HTMLElement>(
    `[id="${CSS.escape(md.slugifyHeading(id))}"]`,
  ) ??
  null;

const decodeHash = (raw: string) => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const DOC_CLS =
  "inline-flex items-center rounded-[6px] border border-border bg-surface-subtle px-1.5 py-0.5 align-baseline text-[12px] font-medium tabular-nums";

export function MarkdownView({
  markdown,
  currentPath = "",
  activeSection,
  compact = false,
  omitLeadingTitle,
  omitLeadingDescription,
  sourceMap,
  sources,
  onOpenSource,
  onNavigateWiki,
  onHeadingsChange,
}: MarkdownViewProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onHeadingsRef = useRef(onHeadingsChange);
  onHeadingsRef.current = onHeadingsChange;
  const lastHeadingsRef = useRef<md.MarkdownTocItem[] | null>(null);
  const prevPathRef = useRef(currentPath);
  const hasHeadingsHandler = Boolean(onHeadingsChange);
  const prepared = useMemo(
    () =>
      rewriteDocLinks(
        md.prepareMarkdownBody(markdown, {
          omitLeadingTitle,
          omitLeadingDescription,
        }),
      ),
    [markdown, omitLeadingTitle, omitLeadingDescription],
  );
  const rehypePlugins = useMemo<NonNullable<StreamdownProps["rehypePlugins"]>>(
    () => [...BASE_REHYPE, rehypeSourceRefs(sourceMap, sources)],
    [sourceMap, sources],
  );

  useLayoutEffect(() => {
    if (!hasHeadingsHandler) {
      lastHeadingsRef.current = null;
      return;
    }
    if (prevPathRef.current !== currentPath) {
      prevPathRef.current = currentPath;
      lastHeadingsRef.current = null;
    }
    const root = ref.current;
    if (!root) return;
    const emit = () => {
      const next: md.MarkdownTocItem[] = [
        ...root.querySelectorAll<HTMLHeadingElement>("h2[id], h3[id]"),
      ]
        .filter((el) => !el.closest("[data-footnotes]"))
        .map((el) => ({
          depth: el.tagName === "H2" ? 2 : 3,
          text: (el.textContent ?? "").trim(),
          slug: el.id,
        }));
      const prev = lastHeadingsRef.current;
      if (
        prev &&
        prev.length === next.length &&
        prev.every(
          (item, i) =>
            item.depth === next[i].depth &&
            item.text === next[i].text &&
            item.slug === next[i].slug,
        )
      )
        return;
      lastHeadingsRef.current = next;
      onHeadingsRef.current?.(next);
    };
    emit();
    const observer = new MutationObserver(emit);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["id"],
    });
    return () => observer.disconnect();
  }, [hasHeadingsHandler, prepared, currentPath]);

  useEffect(
    () => () => {
      if (lastHeadingsRef.current?.length) {
        lastHeadingsRef.current = null;
        onHeadingsRef.current?.([]);
      }
    },
    [],
  );

  useEffect(() => {
    const el = activeSection ? findHeading(ref.current, activeSection) : null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("md-anchor-highlight");
    const t = window.setTimeout(
      () => el.classList.remove("md-anchor-highlight"),
      2200,
    );
    return () => window.clearTimeout(t);
  }, [activeSection, prepared]);

  const components = useMemo<StreamdownProps["components"]>(
    () => ({
      a: ({
        href,
        title,
        children,
        node: _n,
        target: _t,
        rel: _r,
        className: _c,
        ...rest
      }) => {
        const safe = href ?? "";
        if (!md.isSafeUrl(safe)) return <span>{children}</span>;
        const citation = /^#okf-source-(\d+)$/u.exec(safe);
        const source = citation && sources?.[Number(citation[1])];
        if (source) {
          const info = md.resolveSourceReference(
            source.resource,
            sourceMap ?? EMPTY_MAP,
            source.label,
          );
          const label = info.detail
            ? `${info.name} · ${info.detail}`
            : info.name;
          const style =
            "mx-0.5 inline-flex items-center rounded-[4px] bg-accent px-1 py-px align-super text-[11px] font-semibold leading-none tabular-nums text-accent-foreground ring-1 ring-inset ring-accent-border transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] hover:bg-accent-border/45";
          if (info.sourceId && onOpenSource)
            return (
              <button
                type="button"
                className={`${style} cursor-pointer`}
                title={label}
                aria-label={`查看原文 ${label}`}
                onClick={() => onOpenSource(source.resource)}
              >
                {children}
              </button>
            );
          if (/^https?:\/\//i.test(source.resource))
            return (
              <a
                href={source.resource}
                className={style}
                title={label}
                target="_blank"
                rel="noopener noreferrer"
              >
                {children}
              </a>
            );
          return <sup title={label}>{children}</sup>;
        }
        if (/^doc:\/\/src_/i.test(safe)) {
          const label = docLabel(safe, sourceMap);
          return onOpenSource ? (
            <button
              type="button"
              onClick={() => onOpenSource(safe)}
              className={`${DOC_CLS} cursor-pointer border-accent-border bg-accent text-accent-foreground transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)] hover:border-[var(--brand-blue)]/50 hover:bg-accent-border/45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring`}
            >
              {label}
            </button>
          ) : (
            <span className={`${DOC_CLS} text-text-secondary`}>{label}</span>
          );
        }
        if (/^https?:\/\//i.test(safe)) {
          return (
            <a
              href={safe}
              title={title}
              target="_blank"
              rel="noopener noreferrer"
              {...rest}
            >
              {children}
            </a>
          );
        }
        if (safe.startsWith("#")) {
          const id = decodeHash(safe.slice(1));
          return (
            <a
              href={safe}
              title={title}
              onClick={(e) => {
                e.preventDefault();
                findHeading(ref.current, id)?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                });
              }}
              {...rest}
            >
              {children}
            </a>
          );
        }
        return (
          <a
            href={safe}
            title={title}
            className="wiki-link"
            onClick={(e) => {
              if (!onNavigateWiki) return;
              e.preventDefault();
              const r = md.resolveRelativeWikiPath(currentPath, safe);
              onNavigateWiki(r.path, r.section);
            }}
            {...rest}
          >
            {children}
          </a>
        );
      },
      img: ({ src, alt, title, node, ...rest }) =>
        md.isSafeUrl(src ?? "") ? (
          <defaultComponents.img
            src={src ?? ""}
            alt={alt}
            title={title}
            node={node}
            loading="lazy"
            {...rest}
          />
        ) : (
          <>{alt ?? ""}</>
        ),
    }),
    [currentPath, onNavigateWiki, onOpenSource, sourceMap, sources],
  );

  return (
    <div
      ref={ref}
      className={compact ? "md-prose md-prose-compact" : "md-prose"}
    >
      <MarkdownRenderer
        mode="static"
        rehypePlugins={rehypePlugins}
        linkSafety={{ enabled: false }}
        tableMaxHeight={0}
        translations={TRANSLATIONS}
        components={components}
      >
        {prepared}
      </MarkdownRenderer>
    </div>
  );
}
