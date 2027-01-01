import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { createAppQueryClient } from "@/lib/queries";
import "@/styles.css";

const queryClient = createAppQueryClient();
const rootElement = document.getElementById("root");
const renderApp = () => {
  if (!rootElement) return;
  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary label="OKF-KB 控制台">
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
};

if (
  typeof document !== "undefined" &&
  typeof (document as Document & { modelContext?: { registerTool?: unknown } })
    .modelContext?.registerTool === "function"
) {
  const bootstrap = async () => {
    await import("@/lib/agent")
      .then(({ connectWebMcp }) => connectWebMcp())
      .catch(() => {});
    renderApp();
  };
  void bootstrap();
} else {
  renderApp();
}
