import {
  chatContract,
  livexContract,
  retrievalContract,
  syncContract,
  workspacesContract,
} from "@okf-kb/shared/contract";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import { chatRouter } from "./chat.js";
import type { OrpcHttpContext } from "./context.js";
import { livexRouter } from "./livex.js";
import { retrievalRouter } from "./retrieval.js";
import { syncRouter } from "./sync.js";
import { workspacesRouter } from "./workspaces.js";

export const protectedOrpcContract = oc.router({
  workspaces: workspacesContract,
  livex: livexContract,
  chat: chatContract,
  sync: syncContract,
  retrieval: retrievalContract,
});

export const protectedOrpcRouter = implement(protectedOrpcContract)
  .$context<OrpcHttpContext>()
  .router({
    workspaces: workspacesRouter,
    livex: livexRouter,
    chat: chatRouter,
    sync: syncRouter,
    retrieval: retrievalRouter,
  });
