import {
  createToaster,
  Toast,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/react/toast";
import { AlertTriangle, CheckCircle2, Info, OctagonX, X } from "lucide-react";

export const appToaster = createToaster();

export function notifyToast(
  message: string,
  tone: "info" | "success" | "error" = "info",
) {
  if (tone === "success") appToaster.success(message, { duration: 3400 });
  else if (tone === "error") appToaster.error(message, { duration: 5000 });
  else appToaster.info(message, { duration: 3400 });
}

export function Toaster() {
  return (
    <ToastRegion
      toaster={appToaster}
      aria-label="操作提示"
      className="fixed left-1/2 bottom-5 z-60 flex w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 flex-col gap-2 outline-none"
    >
      {() => (
        <Toast className="flex items-start justify-between gap-3 rounded-[12px] border border-border bg-surface px-4 py-3 text-[13px] font-medium text-foreground shadow-[var(--shadow-popover)] transition-[transform,translate,opacity] duration-[240ms] [transition-timing-function:ease] data-[type=error]:duration-[400ms] data-[type=warning]:duration-[400ms] data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-ending-style:duration-[180ms] data-[type=error]:data-ending-style:duration-[240ms] data-[type=warning]:data-ending-style:duration-[240ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0">
          <div className="flex min-w-0 items-start gap-2.5">
            <CheckCircle2
              size={15}
              data-show="success"
              className="mt-0.5 shrink-0 text-ok"
              aria-hidden="true"
            />
            <Info
              size={15}
              data-show="info"
              className="mt-0.5 shrink-0 text-accent-foreground"
              aria-hidden="true"
            />
            <AlertTriangle
              size={15}
              data-show="warning"
              className="mt-0.5 shrink-0 text-warn"
              aria-hidden="true"
            />
            <OctagonX
              size={15}
              data-show="error"
              className="mt-0.5 shrink-0 text-err"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <ToastTitle className="block break-words leading-snug text-foreground" />
              <ToastDescription className="block text-[12px] font-normal text-muted-foreground" />
            </div>
          </div>
          <ToastClose
            aria-label="关闭提示"
            className="-my-1 -mr-1.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground outline-none transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
          >
            <X size={13} aria-hidden="true" />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
