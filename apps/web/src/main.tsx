import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { connectWebMcp } from "@/lib/agent";
import "@/styles.css";

connectWebMcp();

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary label="OKF-KB 控制台">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
