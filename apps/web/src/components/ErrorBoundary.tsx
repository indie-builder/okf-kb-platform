import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string; label?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError = (error: Error) => ({ error });
  componentDidCatch(e: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", this.props.label ?? "view", e, info);
  }
  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    const { label } = this.props;
    return (
      <div className="flex h-full min-h-[240px] w-full flex-col items-center justify-center gap-4 bg-surface p-8 text-center">
        <div className="flex size-11 items-center justify-center rounded-[10px] border border-err-border bg-err-bg text-err">
          <AlertTriangle size={20} aria-hidden />
        </div>
        <div className="flex max-w-md flex-col gap-1.5">
          <h2 className="m-0 text-[15px] font-semibold tracking-[-0.015em] text-foreground">
            {label ? `${label}渲染异常` : "页面渲染异常"}
          </h2>
          <p className="m-0 break-words font-mono text-[12px] text-muted-foreground">
            {this.state.error.message || "发生未知渲染错误"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => this.setState({ error: null })}
          >
            <RotateCcw size={13} aria-hidden />
            重试渲染
          </Button>
          <Button size="sm" onClick={() => window.location.reload()}>
            刷新页面
          </Button>
        </div>
      </div>
    );
  }
}
