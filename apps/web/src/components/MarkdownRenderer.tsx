import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import type { MathPlugin } from "@streamdown/math";
import type { DiagramPlugin } from "@streamdown/mermaid";
import { useEffect, useMemo, useState } from "react";
import { Streamdown, type StreamdownProps } from "streamdown";

const mermaid: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid(config) {
    return {
      initialize(next) {
        config = next;
      },
      async render(id, source) {
        const plugin = await import("@streamdown/mermaid");
        return plugin.mermaid.getMermaid(config).render(id, source);
      },
    };
  },
};
const basePlugins = { cjk, code, mermaid };
const MATH_FENCE_RE = /(?:`{3,}|~{3,})\s*math(?:\s|$)/m;
const hasMathSyntax = (children: StreamdownProps["children"]) =>
  typeof children === "string" &&
  (children.includes("$$") || MATH_FENCE_RE.test(children));

let loadedMathPlugin: MathPlugin | null = null;
let mathPluginPromise: Promise<MathPlugin> | null = null;

const loadMathPlugin = () => {
  if (!mathPluginPromise) {
    mathPluginPromise = Promise.all([
      import("@streamdown/math"),
      import("katex/dist/katex.min.css"),
    ])
      .then(([mod]) => {
        loadedMathPlugin = mod.math;
        return mod.math;
      })
      .catch((err: unknown) => {
        mathPluginPromise = null;
        throw err;
      });
  }
  return mathPluginPromise;
};

export default function MarkdownRenderer(props: StreamdownProps) {
  const needsMath = hasMathSyntax(props.children);
  const [mathPlugin, setMathPlugin] = useState<MathPlugin | null>(
    () => loadedMathPlugin,
  );
  const [mathError, setMathError] = useState(false);
  const [mathAttempt, setMathAttempt] = useState(0);

  useEffect(() => {
    if (!needsMath) return;
    if (loadedMathPlugin) {
      setMathPlugin(loadedMathPlugin);
      setMathError(false);
      return;
    }
    let active = true;
    setMathError(false);
    void loadMathPlugin().then(
      (plugin) => {
        if (active) setMathPlugin(plugin);
      },
      () => {
        if (active) setMathError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [needsMath, mathAttempt]);

  const activeMath = needsMath ? (loadedMathPlugin ?? mathPlugin) : null;
  const plugins = useMemo(
    () => (activeMath ? { ...basePlugins, math: activeMath } : basePlugins),
    [activeMath],
  );

  return (
    <>
      {needsMath && mathError && !activeMath && (
        <div
          role="status"
          className="mb-2 flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
        >
          <span>数学公式加载失败</span>
          <button
            type="button"
            className="cursor-pointer font-medium underline underline-offset-2 transition-opacity duration-[140ms] ease-[var(--ease-out)] hover:opacity-80"
            onClick={() => {
              setMathError(false);
              setMathAttempt((n) => n + 1);
            }}
          >
            重试
          </button>
        </div>
      )}
      <Streamdown plugins={plugins} {...props} />
    </>
  );
}
