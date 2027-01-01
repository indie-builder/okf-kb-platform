import { actorOf, retrievalOs } from "./context.js";

export const retrievalRouter = retrievalOs.router({
  getCompileJob: retrievalOs.getCompileJob.handler(
    async ({ context, input }) => ({
      job: await context.kbService.getCompileJob(
        actorOf(context),
        input.params.jobId,
      ),
    }),
  ),

  search: retrievalOs.search.handler(({ context, input }) => {
    const { mode, ...rest } = input.body;
    return context.kbService.search(actorOf(context), {
      ...rest,
      ...(mode !== undefined
        ? { mode: mode === "hybrid" ? "graph" : mode }
        : {}),
    });
  }),

  read: retrievalOs.read.handler(({ context, input }) =>
    context.kbService.readSections(actorOf(context), input.body),
  ),

  readBatch: retrievalOs.readBatch.handler(({ context, input }) =>
    context.kbService.readBatch(actorOf(context), input.body),
  ),

  packContext: retrievalOs.packContext.handler(({ context, input }) =>
    context.kbService.packContext(actorOf(context), input.body),
  ),
});
