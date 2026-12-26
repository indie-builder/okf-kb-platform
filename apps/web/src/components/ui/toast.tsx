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
  if (tone === "success") {
    appToaster.success(message, { duration: 3400 });
  } else if (tone === "error") {
    appToaster.error(message, { duration: 5000 });
  } else {
    appToaster.info(message, { duration: 3400 });
  }
}

export function Toaster() {
  return (
    <ToastRegion
      toaster={appToaster}
      aria-label="Notifications"
      className="fixed right-5 bottom-5 z-60 flex w-full max-w-sm flex-col gap-2 outline-none"
    >
      {() => (
        <Toast className="flex items-start justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium shadow-[0_14px_34px_-6px_rgba(15,15,16,0.28)] transition-[opacity,transform] duration-150 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:opacity-0 data-[type=error]:border-[#fecdca] data-[type=error]:bg-[#b42318] data-[type=error]:text-white data-[type=info]:border-[#303032] data-[type=info]:bg-[#0F0F10] data-[type=info]:text-white data-[type=success]:border-[#9be8ba] data-[type=success]:bg-[#007A33] data-[type=success]:text-white data-[type=warning]:border-[#fcd99b] data-[type=warning]:bg-[#9A4A00] data-[type=warning]:text-white">
          <div className="flex min-w-0 items-start gap-2">
            <CheckCircle2
              size={15}
              data-show="success"
              className="mt-0.5 shrink-0 text-[#00C352]"
              aria-hidden="true"
            />
            <Info
              size={15}
              data-show="info"
              className="mt-0.5 shrink-0 text-[#3782FF]"
              aria-hidden="true"
            />
            <AlertTriangle
              size={15}
              data-show="warning"
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <OctagonX
              size={15}
              data-show="error"
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <ToastTitle className="block break-words leading-snug" />
              <ToastDescription className="block text-xs opacity-90" />
            </div>
          </div>
          <ToastClose
            aria-label="Dismiss notification"
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded opacity-80 hover:opacity-100"
          >
            <X size={13} aria-hidden="true" />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
