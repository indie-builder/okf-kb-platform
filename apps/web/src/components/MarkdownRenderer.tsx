import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import type { DiagramPlugin } from "@streamdown/mermaid";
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
const plugins = { cjk, code, math, mermaid };

export default function MarkdownRenderer(props: StreamdownProps) {
  return <Streamdown plugins={plugins} {...props} />;
}
