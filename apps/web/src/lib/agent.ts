import { createAgent, registerTools } from "@ui-sdk/react/agent";

export const uiAgent = createAgent({
  allow: (step) => (step.confirm ? window.confirm(step.confirm) : true),
});

export function connectWebMcp(): () => void {
  return registerTools(uiAgent, { allow: () => true });
}
