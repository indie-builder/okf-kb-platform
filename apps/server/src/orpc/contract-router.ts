import {
  chatContract,
  kbsContract,
  livexContract,
  retrievalContract,
  syncContract,
  workspacesContract,
} from "@okf-kb/shared/contract";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import {
  protectedAuthContract,
  protectedAuthRouter,
  publicAuthContract,
  publicAuthRouter,
} from "./auth.js";
import { chatRouter } from "./chat.js";
import type { OrpcHttpContext } from "./context.js";
import { kbsRouter } from "./kbs.js";
import { livexRouter } from "./livex.js";
import { retrievalRouter } from "./retrieval.js";
import { syncRouter } from "./sync.js";
import { workspacesRouter } from "./workspaces.js";

export const publicOrpcContract = publicAuthContract;
export const publicOrpcRouter = publicAuthRouter;

export const protectedOrpcContract = oc.router({
  auth: protectedAuthContract,
  workspaces: workspacesContract,
  kbs: kbsContract,
  livex: livexContract,
  chat: chatContract,
  sync: syncContract,
  retrieval: retrievalContract,
});

export const protectedOrpcRouter = implement(protectedOrpcContract)
  .$context<OrpcHttpContext>()
  .router({
    auth: protectedAuthRouter,
    workspaces: workspacesRouter,
    kbs: kbsRouter,
    livex: livexRouter,
    chat: chatRouter,
    sync: syncRouter,
    retrieval: retrievalRouter,
  });
