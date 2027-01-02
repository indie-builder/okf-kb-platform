import { MessageCirclePlus } from "lucide-react";
import { Component, lazy, type ReactNode, Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import type { ApiConfig, KnowledgeBase } from "@/types";

const loadKnowledgeRequestModal = () =>
  lazy(() =>
    import("./KnowledgeRequestModal")
      .then((m) => ({
        default: m.KnowledgeRequestModal,
      }))
      .catch((err: unknown) => {
        KnowledgeRequestModal = loadKnowledgeRequestModal();
        throw err;
      }),
  );
let KnowledgeRequestModal = loadKnowledgeRequestModal();

class RequestModalErrorBoundary extends Component<
  { children: ReactNode; onClose: () => void; onRetry: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidCatch(error: Error) {
    console.error("[KnowledgeRequestModal]", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <D.Dialog open onOpenChange={(o) => !o && this.props.onClose()}>
        <D.DialogBackdrop instant />
        <D.DialogContent instant className="max-w-sm">
          <D.DialogTitle>知识需求表单加载失败</D.DialogTitle>
          <D.DialogDescription>
            无法加载提交表单，请检查网络或刷新页面后重试。
          </D.DialogDescription>
          <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
            <Button variant="outline" size="sm" onClick={this.props.onClose}>
              关闭
            </Button>
            <Button size="sm" onClick={this.props.onRetry}>
              重试
            </Button>
          </div>
        </D.DialogContent>
      </D.Dialog>
    );
  }
}

export function KnowledgeRequestButton(p: {
  config: ApiConfig;
  kbs: readonly KnowledgeBase[];
  initial?: string;
  onNotify: (m: string, t?: "info" | "success" | "error") => void;
  onCreated: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={!p.kbs.length}>
        <MessageCirclePlus size={15} aria-hidden />
        提交知识需求
      </Button>
      {open && (
        <RequestModalErrorBoundary
          key={attempt}
          onClose={() => setOpen(false)}
          onRetry={() => setAttempt((n) => n + 1)}
        >
          <Suspense fallback={null}>
            <KnowledgeRequestModal
              config={p.config}
              kbs={p.kbs}
              initial={p.initial}
              onNotify={p.onNotify}
              onClose={() => setOpen(false)}
              onCreated={p.onCreated}
            />
          </Suspense>
        </RequestModalErrorBoundary>
      )}
    </>
  );
}
