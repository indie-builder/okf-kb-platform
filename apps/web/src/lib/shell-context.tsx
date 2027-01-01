import { createContext, useContext } from "react";
import type { KbSubView } from "@/lib/router";

export type AskPageContext = {
  kbId?: string;
  path: string;
  title: string;
};

export type ShellContextValue = {
  askDrawerOpen: boolean;
  setAskDrawerOpen: (open: boolean) => void;
  askSeedPrompt: string | null;
  clearAskSeedPrompt: () => void;
  askPageContext: AskPageContext | null;
  setAskPageContext: (ctx: AskPageContext | null) => void;
  openAskDrawer: (opts?: {
    prompt?: string;
    pageContext?: AskPageContext | null;
  }) => void;
  kbTreeCollapsed: boolean;
  setKbTreeCollapsed: (collapsed: boolean) => void;
  toggleKbTree: () => void;
  navigateKbView: (view: KbSubView, targetId?: string) => void;
};

const noop = () => {};

export const ShellContext = createContext<ShellContextValue>({
  askDrawerOpen: false,
  setAskDrawerOpen: noop,
  askSeedPrompt: null,
  clearAskSeedPrompt: noop,
  askPageContext: null,
  setAskPageContext: noop,
  openAskDrawer: noop,
  kbTreeCollapsed: false,
  setKbTreeCollapsed: noop,
  toggleKbTree: noop,
  navigateKbView: noop,
});

export const useShell = () => useContext(ShellContext);
