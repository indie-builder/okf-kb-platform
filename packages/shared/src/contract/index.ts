import { oc } from "@orpc/contract";
import { authContract } from "./auth.js";
import { chatContract } from "./chat.js";
import { kbsContract } from "./kbs.js";
import { livexContract } from "./livex.js";
import { cachedKbReadContract } from "./native.js";
import { retrievalContract } from "./retrieval.js";
import { syncContract } from "./sync.js";
import { workspacesContract } from "./workspaces.js";

export const orpcContract = oc.router({
  auth: authContract,
  workspaces: workspacesContract,
  kbs: kbsContract,
  livex: livexContract,
  chat: chatContract,
  retrieval: retrievalContract,
  sync: syncContract,
});

export type OrpcContract = typeof orpcContract;

export const clientContract = oc.router({
  auth: authContract,
  workspaces: workspacesContract,
  kbs: kbsContract,
  livex: livexContract,
  chat: chatContract,
  retrieval: retrievalContract,
  sync: syncContract,
  cachedKbRead: cachedKbReadContract,
});

export type ClientContract = typeof clientContract;

export * from "./auth.js";
export * from "./chat.js";
export * from "./common.js";
export * from "./kbs.js";
export * from "./livex.js";
export * from "./native.js";
export * from "./retrieval.js";
export * from "./sync.js";
export * from "./workspaces.js";
