import {
  actorOf,
  paginateForContext,
  paginationOf,
  syncOs,
} from "./context.js";

export const syncRouter = syncOs.router({
  listPlugins: syncOs.listPlugins.handler(({ context }) => ({
    plugins: context.syncService.listPlugins(),
  })),

  listConnections: syncOs.listConnections.handler(
    async ({ context, input }) => {
      const all = await context.syncService.listConnections(
        actorOf(context),
        input.params.kbId,
      );
      return paginateForContext(
        context,
        all,
        "connections|id name type status|createdAt updatedAt name type",
      );
    },
  ),

  createConnection: syncOs.createConnection.handler(
    async ({ context, input }) => ({
      connection: await context.syncService.createConnection(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
    }),
  ),

  testConnectionAdHoc: syncOs.testConnectionAdHoc.handler(
    ({ context, input }) =>
      context.syncService.testConnectionAdHoc(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
  ),

  browseResourcesAdHoc: syncOs.browseResourcesAdHoc.handler(
    async ({ context, input }) => ({
      items: await context.syncService.browseResourcesAdHoc(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
    }),
  ),

  updateConnection: syncOs.updateConnection.handler(
    async ({ context, input }) => ({
      connection: await context.syncService.updateConnection(
        actorOf(context),
        input.params.kbId,
        input.params.connId,
        input.body,
      ),
    }),
  ),

  deleteConnection: syncOs.deleteConnection.handler(
    async ({ context, input }) => {
      await context.syncService.deleteConnection(
        actorOf(context),
        input.params.kbId,
        input.params.connId,
      );
      return { deleted: true };
    },
  ),

  testConnection: syncOs.testConnection.handler(({ context, input }) =>
    context.syncService.testConnectionById(
      actorOf(context),
      input.params.kbId,
      input.params.connId,
    ),
  ),

  browseResources: syncOs.browseResources.handler(
    async ({ context, input }) => ({
      items: await context.syncService.browseResourcesById(
        actorOf(context),
        input.params.kbId,
        input.params.connId,
        (input.body ?? {}).parentId,
      ),
    }),
  ),

  runSync: syncOs.runSync.handler(async ({ context, input }) => {
    const result = await context.syncService.runSync(
      actorOf(context),
      input.params.kbId,
      input.params.connId,
      {
        syncMode: input.body?.syncMode,
        trigger: "manual",
      },
    );
    if (!result.syncRun || result.syncRun.trigger !== "manual") {
      throw new Error(
        "Manual sync run did not return a manual syncRun record.",
      );
    }
    return {
      syncRun: { ...result.syncRun, trigger: result.syncRun.trigger },
      compileJob: result.compileJob,
    };
  }),

  listRunLogs: syncOs.listRunLogs.handler(({ context, input }) =>
    context.syncService.listRunLogsPaginated(
      actorOf(context),
      input.params.kbId,
      input.params.connId,
      paginationOf(context, { sortBy: "startedAt" }),
    ),
  ),

  provisionExternalKb: syncOs.provisionExternalKb.handler(
    async ({ context, input }) => {
      const res = await context.syncService.provisionFromExternal(
        actorOf(context),
        input.params.wsId,
        input.body,
      );
      return res.deduplicated
        ? { status: 200, body: res }
        : { status: 202, body: res };
    },
  ),

  listProvisioningOperations: syncOs.listProvisioningOperations.handler(
    ({ context, input }) => {
      const kbId = input.query?.kbId?.trim() || undefined;
      const connectionId = input.query?.connectionId?.trim() || undefined;
      const q = paginationOf(context, {
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      return context.syncService.listProvisioningOperations(
        actorOf(context),
        input.params.wsId,
        {
          ...q,
          ...(kbId ? { kbId } : {}),
          ...(connectionId ? { connectionId } : {}),
        },
      );
    },
  ),

  getProvisioningOperation: syncOs.getProvisioningOperation.handler(
    async ({ context, input }) => ({
      operation: await context.syncService.getProvisioningOperation(
        actorOf(context),
        input.params.wsId,
        input.params.opId,
      ),
    }),
  ),
});
