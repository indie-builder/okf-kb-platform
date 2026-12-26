import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { connectWebMcp } from "@/lib/agent";
import "@/styles.css";

connectWebMcp();

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
