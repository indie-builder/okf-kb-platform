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
      className="fixed right-[max(1.25rem,env(safe-area-inset-right))] bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-60 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 outline-none max-[520px]:right-[max(1rem,env(safe-area-inset-right))]"
    >
      {() => (
        <Toast className="flex items-start justify-between gap-3 rounded-xl bg-[#181D26] px-4 py-3 text-[13px] font-medium text-white shadow-[0_8px_30px_-6px_rgba(15,23,42,0.25)] transition-[transform,translate,opacity] duration-[220ms] ease-[var(--ease-out)] data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-ending-style:duration-[180ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0">
          <div className="flex min-w-0 items-start gap-2">
            <CheckCircle2
              size={15}
              data-show="success"
              className="mt-0.5 shrink-0 text-[#70E5A4]"
              aria-hidden="true"
            />
            <Info
              size={15}
              data-show="info"
              className="mt-0.5 shrink-0 text-[#94BDFF]"
              aria-hidden="true"
            />
            <AlertTriangle
              size={15}
              data-show="warning"
              className="mt-0.5 shrink-0 text-[#FFCB68]"
              aria-hidden="true"
            />
            <OctagonX
              size={15}
              data-show="error"
              className="mt-0.5 shrink-0 text-[#FFA8A2]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <ToastTitle className="block break-words leading-snug" />
              <ToastDescription className="block text-xs opacity-90" />
            </div>
          </div>
          <ToastClose
            aria-label="关闭提示"
            className="-my-1 -mr-1.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white"
          >
            <X size={13} aria-hidden="true" />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
