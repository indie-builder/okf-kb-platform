import { useEffect, useMemo, useRef } from "react";
import {
  renderMarkdownHtml,
  resolveRelativeWikiPath,
  slugifyHeading,
} from "../utils/markdown";

interface MarkdownViewProps {
  markdown: string;
  currentPath?: string;
  activeSection?: string;
  compact?: boolean;
  omitLeadingTitle?: string;
  omitLeadingDescription?: string;
  onNavigateWiki?: (path: string, section?: string) => void;
}

export function MarkdownView({
  markdown,
  currentPath = "",
  activeSection,
  compact = false,
  omitLeadingTitle,
  omitLeadingDescription,
  onNavigateWiki,
}: MarkdownViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const html = useMemo(
    () =>
      renderMarkdownHtml(markdown, {
        omitLeadingTitle,
        omitLeadingDescription,
      }),
    [markdown, omitLeadingTitle, omitLeadingDescription],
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
  }, [activeSection, html]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement | null)?.closest("a");
    if (!anchor) return;

    const sectionHref = anchor.getAttribute("data-section-href");
    if (sectionHref && containerRef.current) {
      event.preventDefault();
      const target =
        containerRef.current.querySelector<HTMLElement>(
          `[id="${CSS.escape(sectionHref)}"]`,
        ) ??
        containerRef.current.querySelector<HTMLElement>(
          `[id="${CSS.escape(slugifyHeading(sectionHref))}"]`,
        );
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    const wikiHref = anchor.getAttribute("data-wiki-href");
    if (wikiHref && onNavigateWiki) {
      event.preventDefault();
      const resolved = resolveRelativeWikiPath(currentPath, wikiHref);
      onNavigateWiki(resolved.path, resolved.section);
    }
  };

  return (
    <div
      ref={containerRef}
      onClick={handleClick}
      className={compact ? "md-prose md-prose-compact" : "md-prose"}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
