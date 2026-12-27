import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  label?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", this.props.label ?? "view", error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="flex h-full min-h-[240px] w-full flex-col items-center justify-center gap-4 bg-white p-8 text-center">
        <div className="flex size-11 items-center justify-center rounded-xl border border-[#FECDCA] bg-[#FEF3F2] text-[#D92D20]">
          <AlertTriangle size={20} aria-hidden="true" />
        </div>
        <div className="flex max-w-md flex-col gap-1.5">
          <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
            {this.props.label ? `${this.props.label}渲染异常` : "页面渲染异常"}
          </h2>
          <p className="m-0 break-words font-mono text-[12px] text-[#6B7280]">
            {this.state.error.message || "发生未知渲染错误"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => this.setState({ error: null })}
          >
            <RotateCcw size={13} aria-hidden="true" />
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
