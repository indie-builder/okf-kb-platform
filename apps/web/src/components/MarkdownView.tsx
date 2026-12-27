import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { useEffect, useMemo, useRef } from "react";
import {
  defaultComponents,
  defaultRehypePlugins,
  Streamdown,
  type StreamdownProps,
  type StreamdownTranslations,
} from "streamdown";
import {
  isSafeUrl,
  prepareMarkdownBody,
  resolveRelativeWikiPath,
  resolveSourceReference,
  type SourceDisplayInfo,
  slugifyHeading,
} from "../utils/markdown";

interface MarkdownViewProps {
  markdown: string;
  currentPath?: string;
  activeSection?: string;
  compact?: boolean;
  omitLeadingTitle?: string;
  omitLeadingDescription?: string;
  sourceMap?: Map<string, SourceDisplayInfo>;
  onOpenSource?: (resource: string) => void;
  onNavigateWiki?: (path: string, section?: string) => void;
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function extractHastText(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  if (!node.children) return "";
  return node.children.map(extractHastText).join("");
}

function rehypeHeadingSlugs() {
  return (tree: HastNode) => {
    const slugs = new Map<string, number>();
    const walk = (node: HastNode) => {
      if (
        node.type === "element" &&
        node.tagName &&
        /^h[1-6]$/.test(node.tagName)
      ) {
        const depth = Number(node.tagName[1]);
        const plain = extractHastText(node);
        const base = slugifyHeading(plain) || `section-${depth}`;
        const count = slugs.get(base) ?? 0;
        slugs.set(base, count + 1);
        const id = count === 0 ? base : `${base}-${count}`;
        node.properties = { ...node.properties, id };
      }
      if (node.children) {
        for (const child of node.children) walk(child);
      }
    };
    walk(tree);
  };
}

const DOC_URI_EXACT_RE = /^doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^\s]+)?$/i;
const DOC_URI_INLINE_RE = /doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^\s`|)>,;]+)?/gi;
const EMPTY_SOURCE_MAP = new Map<string, SourceDisplayInfo>();

function formatDocUriLabel(
  resource: string,
  sourceMap?: Map<string, SourceDisplayInfo>,
): string {
  const resolved = resolveSourceReference(
    resource,
    sourceMap ?? EMPTY_SOURCE_MAP,
  );
  return resolved.detail
    ? `${resolved.name} · ${resolved.detail}`
    : resolved.name;
}

function createSourceLinkNode(
  resource: string,
  sourceMap?: Map<string, SourceDisplayInfo>,
): HastNode {
  return {
    type: "element",
    tagName: "a",
    properties: { href: resource },
    children: [{ type: "text", value: formatDocUriLabel(resource, sourceMap) }],
  };
}

function createRehypeSourceRefs(sourceMap?: Map<string, SourceDisplayInfo>) {
  return () => (tree: HastNode) => {
    const transformChildren = (node: HastNode, insidePre: boolean) => {
      if (!node.children || node.children.length === 0) return;
      const nextInsidePre =
        insidePre || (node.type === "element" && node.tagName === "pre");
      const nextInsideLink = node.type === "element" && node.tagName === "a";
      const updated: HastNode[] = [];

      for (const child of node.children) {
        if (
          !nextInsidePre &&
          !nextInsideLink &&
          child.type === "element" &&
          child.tagName === "code"
        ) {
          const text = extractHastText(child).trim();
          if (DOC_URI_EXACT_RE.test(text)) {
            updated.push(createSourceLinkNode(text, sourceMap));
            continue;
          }
        }

        if (
          !nextInsidePre &&
          !nextInsideLink &&
          child.type === "text" &&
          child.value &&
          child.value.includes("doc://src_")
        ) {
          DOC_URI_INLINE_RE.lastIndex = 0;
          let lastIdx = 0;
          let matched = false;
          for (const match of child.value.matchAll(DOC_URI_INLINE_RE)) {
            const idx = match.index ?? 0;
            if (idx > lastIdx) {
              updated.push({
                type: "text",
                value: child.value.slice(lastIdx, idx),
              });
            }
            updated.push(createSourceLinkNode(match[0], sourceMap));
            lastIdx = idx + match[0].length;
            matched = true;
          }
          if (matched) {
            if (lastIdx < child.value.length) {
              updated.push({
                type: "text",
                value: child.value.slice(lastIdx),
              });
            }
            continue;
          }
        }

        transformChildren(child, nextInsidePre);
        updated.push(child);
      }

      node.children = updated;
    };

    transformChildren(tree, false);
  };
}

function rewriteDocLinksInMarkdown(markdown: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  return lines
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(
        /\[([^\]]+)\]\((doc:\/\/src_[a-zA-Z0-9_-]+(?:#[^)\s]+)?)\)/gi,
        (_full, _label, uri: string) => uri,
      );
    })
    .join("\n");
}

const streamdownPlugins = { cjk, code, math, mermaid };

const baseRehypePlugins: NonNullable<StreamdownProps["rehypePlugins"]> = [
  defaultRehypePlugins.sanitize,
  defaultRehypePlugins.undoubleClobberPrefix,
  defaultRehypePlugins.harden,
  rehypeHeadingSlugs,
];

const streamdownTranslations: Partial<StreamdownTranslations> = {
  close: "关闭",
  copied: "已复制",
  copyCode: "复制代码",
  copyLink: "复制链接",
  copyTable: "复制表格",
  copyTableAsCsv: "复制为 CSV",
  copyTableAsMarkdown: "复制为 Markdown",
  copyTableAsTsv: "复制为 TSV",
  downloadDiagram: "下载图表",
  downloadFile: "下载文件",
  downloadImage: "下载图片",
  downloadTable: "下载表格",
  errorMermaid: "Mermaid 图表渲染失败",
  exitFullscreen: "退出全屏",
  imageNotAvailable: "图片加载失败",
  resetView: "重置视图",
  viewFullscreen: "全屏查看",
  zoomIn: "放大",
  zoomOut: "缩小",
};

function decodeHashSection(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function MarkdownView({
  markdown,
  currentPath = "",
  activeSection,
  compact = false,
  omitLeadingTitle,
  omitLeadingDescription,
  sourceMap,
  onOpenSource,
  onNavigateWiki,
}: MarkdownViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const preparedMarkdown = useMemo(
    () =>
      rewriteDocLinksInMarkdown(
        prepareMarkdownBody(markdown, {
          omitLeadingTitle,
          omitLeadingDescription,
        }),
      ),
    [markdown, omitLeadingTitle, omitLeadingDescription],
  );

  const rehypePlugins = useMemo<NonNullable<StreamdownProps["rehypePlugins"]>>(
    () => [...baseRehypePlugins, createRehypeSourceRefs(sourceMap)],
    [sourceMap],
  );

  useEffect(() => {
    if (!activeSection || !containerRef.current) return;
    const targetId = slugifyHeading(activeSection);
    const root = containerRef.current;
    const el =
      root.querySelector<HTMLElement>(`[id="${CSS.escape(activeSection)}"]`) ??
      root.querySelector<HTMLElement>(`[id="${CSS.escape(targetId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.classList.add("md-anchor-highlight");
      const timer = window.setTimeout(() => {
        el.classList.remove("md-anchor-highlight");
      }, 2200);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [activeSection, preparedMarkdown]);

  const components = useMemo<StreamdownProps["components"]>(
    () => ({
      a: ({
        href,
        title,
        children,
        node: _node,
        target: _target,
        rel: _rel,
        className: _className,
        ...rest
      }) => {
        const safeHref = href ?? "";
        if (!isSafeUrl(safeHref)) {
          return <span>{children}</span>;
        }
        if (/^doc:\/\/src_/i.test(safeHref)) {
          const label = formatDocUriLabel(safeHref, sourceMap);
          if (onOpenSource) {
            return (
              <button
                type="button"
                onClick={() => onOpenSource(safeHref)}
                className="inline-flex cursor-pointer items-center rounded bg-[#F3F4F6] px-1.5 py-0.5 align-baseline text-[12px] font-medium text-[#1B5FD6] transition-colors hover:bg-[#E6F0FF]"
              >
                {label}
              </button>
            );
          }
          return (
            <span className="inline-flex items-center rounded bg-[#F3F4F6] px-1.5 py-0.5 align-baseline text-[12px] font-medium text-[#4B5563]">
              {label}
            </span>
          );
        }
        if (/^https?:\/\//i.test(safeHref)) {
          return (
            <a
              href={safeHref}
              title={title}
              target="_blank"
              rel="noopener noreferrer"
              {...rest}
            >
              {children}
            </a>
          );
        }
        if (safeHref.startsWith("#")) {
          const sectionId = decodeHashSection(safeHref.slice(1));
          return (
            <a
              href={safeHref}
              title={title}
              onClick={(event) => {
                event.preventDefault();
                const root = containerRef.current;
                if (!root) return;
                const target =
                  root.querySelector<HTMLElement>(
                    `[id="${CSS.escape(sectionId)}"]`,
                  ) ??
                  root.querySelector<HTMLElement>(
                    `[id="${CSS.escape(slugifyHeading(sectionId))}"]`,
                  );
                target?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              {...rest}
            >
              {children}
            </a>
          );
        }
        return (
          <a
            href={safeHref}
            title={title}
            className="wiki-link"
            onClick={(event) => {
              if (!onNavigateWiki) return;
              event.preventDefault();
              const resolved = resolveRelativeWikiPath(currentPath, safeHref);
              onNavigateWiki(resolved.path, resolved.section);
            }}
            {...rest}
          >
            {children}
          </a>
        );
      },
      img: ({ src, alt, title, node, ...rest }) => {
        const safeSrc = src ?? "";
        if (!isSafeUrl(safeSrc)) {
          return <>{alt ?? ""}</>;
        }
        return (
          <defaultComponents.img
            src={safeSrc}
            alt={alt}
            title={title}
            node={node}
            loading="lazy"
            {...rest}
          />
        );
      },
    }),
    [currentPath, onNavigateWiki, onOpenSource, sourceMap],
  );

  return (
    <div
      ref={containerRef}
      className={compact ? "md-prose md-prose-compact" : "md-prose"}
    >
      <Streamdown
        mode="static"
        plugins={streamdownPlugins}
        rehypePlugins={rehypePlugins}
        linkSafety={{ enabled: false }}
        tableMaxHeight={0}
        translations={streamdownTranslations}
        components={components}
      >
        {preparedMarkdown}
      </Streamdown>
    </div>
  );
}
