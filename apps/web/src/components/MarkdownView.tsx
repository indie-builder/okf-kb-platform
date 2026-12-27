import { useEffect, useMemo, useRef } from "react";
import {
  renderMarkdownHtml,
  resolveRelativeWikiPath,
  slugifyHeading,
} from "../utils/markdown";
import { renderMermaidSvg } from "../utils/mermaid";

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

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const blocks = root.querySelectorAll<HTMLElement>("[data-mermaid-block]");
    for (const block of blocks) {
      const code = block.querySelector("pre code")?.textContent ?? "";
      const diagram = block.querySelector<HTMLElement>(".md-mermaid-diagram");
      const toggleBtn = block.querySelector<HTMLButtonElement>(
        "[data-toggle-mermaid]",
      );
      if (!diagram) continue;
      const svg = renderMermaidSvg(code);
      if (svg) {
        diagram.innerHTML = svg;
        block.setAttribute("data-mermaid-rendered", "true");
        block.setAttribute("data-show-source", "false");
        if (toggleBtn) {
          toggleBtn.style.display = "";
          toggleBtn.textContent = "查看源码";
        }
      } else {
        diagram.innerHTML = "";
        block.removeAttribute("data-mermaid-rendered");
        block.setAttribute("data-show-source", "true");
        if (toggleBtn) toggleBtn.style.display = "none";
      }
    }
  }, [html]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const targetEl = event.target as HTMLElement | null;

    const copyBtn = targetEl?.closest<HTMLButtonElement>("[data-copy-code]");
    if (copyBtn) {
      event.preventDefault();
      const wrapper = copyBtn.closest(".md-code-block, .md-mermaid-block");
      const codeText = wrapper?.querySelector("pre code")?.textContent ?? "";
      if (codeText) {
        void navigator.clipboard.writeText(codeText).then(
          () => {
            const original = copyBtn.textContent ?? "复制";
            copyBtn.textContent = "已复制";
            window.setTimeout(() => {
              copyBtn.textContent = original;
            }, 1600);
          },
          () => undefined,
        );
      }
      return;
    }

    const toggleMermaidBtn = targetEl?.closest<HTMLButtonElement>(
      "[data-toggle-mermaid]",
    );
    if (toggleMermaidBtn) {
      event.preventDefault();
      const block = toggleMermaidBtn.closest<HTMLElement>(
        "[data-mermaid-block]",
      );
      if (block) {
        const nextShowSource =
          block.getAttribute("data-show-source") !== "true";
        block.setAttribute(
          "data-show-source",
          nextShowSource ? "true" : "false",
        );
        toggleMermaidBtn.textContent = nextShowSource ? "查看图表" : "查看源码";
      }
      return;
    }

    const anchor = targetEl?.closest("a");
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
