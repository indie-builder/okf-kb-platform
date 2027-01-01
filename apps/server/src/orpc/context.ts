import {
  chatContract,
  livexContract,
  retrievalContract,
  syncContract,
  workspacesContract,
} from "@okf-kb/shared/contract";
import { implement } from "@orpc/server";
import type {
  RequestHeadersPluginContext,
  ResponseHeadersPluginContext,
} from "@orpc/server/plugins";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore } from "../db/index.js";
import type { Logger } from "../lib/logger.js";
import {
  type PaginationDefaults,
  type PaginationMeta,
  type ParsedPaginationQuery,
  parsePaginationQuery,
} from "../lib/pagination.js";
import { type Actor, type Ctx, pag } from "../routes/helpers.js";
import type { AuthService } from "../services/auth.js";
import type { ChatService } from "../services/chat-service.js";
import type { KbService } from "../services/kb-service.js";
import type { SyncService } from "../services/sync-service.js";

export interface OrpcHttpContext
  extends RequestHeadersPluginContext, ResponseHeadersPluginContext {
  c: Ctx;
  config: ServerConfig;
  logger: Logger;
  db: DatabaseStore;
  authService: AuthService;
  kbService: KbService;
  chatService: ChatService;
  syncService: SyncService;
}

export const actorOf = (context: OrpcHttpContext): Actor =>
  context.c.get("principal") ?? context.c.get("auth");

export const workspacesOs =
  implement(workspacesContract).$context<OrpcHttpContext>();
export const livexOs = implement(livexContract).$context<OrpcHttpContext>();
export const chatOs = implement(chatContract).$context<OrpcHttpContext>();
export const syncOs = implement(syncContract).$context<OrpcHttpContext>();
export const retrievalOs =
  implement(retrievalContract).$context<OrpcHttpContext>();

export const paginationOf = (
  context: OrpcHttpContext,
  defaults?: PaginationDefaults,
): ParsedPaginationQuery => parsePaginationQuery(context.c.req.url, defaults);

type PaginationItemsKey<S extends string> = S extends `${infer K}|${string}`
  ? K
  : S;

export function paginateForContext<T, S extends string>(
  context: OrpcHttpContext,
  all: readonly T[],
  spec: S,
  defaults?: PaginationDefaults,
  extraSorters?: Record<string, (a: T, b: T) => number>,
): Record<PaginationItemsKey<S>, T[]> & { pagination: PaginationMeta } {
  return pag(context.c, all, spec, defaults, extraSorters) as Record<
    PaginationItemsKey<S>,
    T[]
  > & { pagination: PaginationMeta };
}
