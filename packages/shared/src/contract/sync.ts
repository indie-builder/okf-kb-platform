import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { CompileJobSchema } from "../okf.js";
import {
  BrowseSyncResourcesResponseSchema,
  ConnectorPluginListResponseSchema,
  CreateSyncConnectionInputSchema,
  ExternalConnectorTypeSchema,
  ExternalSyncConfigInputSchema,
  ExternalSyncConnectionSchema,
  ProvisionExternalKbInputSchema,
  ProvisionExternalKbResponseSchema,
  ProvisioningOperationListResponseSchema,
  ProvisioningOperationResponseSchema,
  SyncConnectionListResponseSchema,
  SyncModeSchema,
  SyncRunLogListResponseSchema,
  SyncRunLogSchema,
  SyncTriggerSchema,
  TestSyncConnectionInputSchema,
  TestSyncConnectionResponseSchema,
  UpdateSyncConnectionInputSchema,
} from "../sync.js";
import {
  DeletedResponseSchema,
  IdempotencyHeadersSchema,
  namedSchema,
  optionalJsonBody,
  PaginationQuerySchema,
  v1Contract,
  v1MutationContract,
  withErrors,
  withIdempotencyResponseHeader,
} from "./common.js";

const idParam = z.string().min(1);
const syncUpstreamMutation = v1MutationContract.errors(withErrors("HTTP_502"));
const ExternalSyncConnectionModelSchema = namedSchema(
  "ExternalSyncConnection",
  ExternalSyncConnectionSchema,
);
const ManualSyncRunLogSchema = namedSchema(
  "ManualSyncRunLog",
  SyncRunLogSchema.extend({
    trigger: z.literal("manual"),
  }),
);
const CompileJobModelSchema = namedSchema("CompileJob", CompileJobSchema);
const ProvisionExternalKbResponseModelSchema = namedSchema(
  "ProvisionExternalKbResponse",
  ProvisionExternalKbResponseSchema,
);

export const SyncConnectionResponseSchema = namedSchema(
  "SyncConnectionResponse",
  z.object({
    connection: ExternalSyncConnectionModelSchema,
  }),
);

export const ManualSyncRunResponseSchema = namedSchema(
  "ManualSyncRunResponse",
  z.strictObject({
    syncRun: ManualSyncRunLogSchema,
    compileJob: CompileJobModelSchema.nullable(),
  }),
);

const TestSyncConnectionResponseModelSchema = namedSchema(
  "TestSyncConnectionResponse",
  TestSyncConnectionResponseSchema,
);
const BrowseSyncResourcesResponseModelSchema = namedSchema(
  "BrowseSyncResourcesResponse",
  BrowseSyncResourcesResponseSchema,
);

export const BrowseDraftSyncResourcesInputSchema = namedSchema(
  "BrowseDraftSyncResourcesInput",
  TestSyncConnectionInputSchema.extend({
    parentId: idParam.optional(),
  }),
);

export const BrowseSavedSyncResourcesInputSchema = namedSchema(
  "BrowseSavedSyncResourcesInput",
  z.object({
    parentId: idParam.optional(),
    type: ExternalConnectorTypeSchema.meta({
      deprecated: true,
      description:
        "Deprecated compatibility field; ignored for saved connections.",
    }).optional(),
    config: ExternalSyncConfigInputSchema.meta({
      deprecated: true,
      description:
        "Deprecated compatibility field; ignored for saved connections.",
    }).optional(),
  }),
);

export const TriggerManualSyncRunInputSchema = namedSchema(
  "TriggerManualSyncRunInput",
  z.object({
    syncMode: SyncModeSchema.optional(),
    trigger: SyncTriggerSchema.meta({
      deprecated: true,
      description:
        "Deprecated compatibility field; validated for enum compatibility and ignored by the server (manual trigger is always enforced).",
    }).optional(),
  }),
);

const TAGS = ["External Sync"];

export const syncContract = oc.router({
  listPlugins: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/connectors/plugins",
        operationId: "sync.listPlugins",
        tags: TAGS,
        summary:
          "List registered external connector plugins and their schema-driven configFields",
      }),
    )
    .output(
      namedSchema(
        "ConnectorPluginListResponse",
        ConnectorPluginListResponseSchema,
      ),
    ),

  listConnections: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/sync-connections",
        operationId: "sync.listConnections",
        tags: TAGS,
        summary: "List external sync connections for a KB (paginated)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam }),
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(
      namedSchema(
        "SyncConnectionListResponse",
        SyncConnectionListResponseSchema,
      ),
    ),

  createConnection: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections",
        operationId: "sync.createConnection",
        tags: TAGS,
        summary:
          "Create an external sync connection (editor+, credentials AES-256-GCM encrypted, Idempotency-Key supported)",
        successStatus: 201,
        spec: withIdempotencyResponseHeader,
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam }),
        headers: IdempotencyHeadersSchema.optional(),
        body: CreateSyncConnectionInputSchema,
      }),
    )
    .output(SyncConnectionResponseSchema),

  testConnectionAdHoc: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections/test",
        operationId: "sync.testConnectionAdHoc",
        tags: TAGS,
        summary: "Test draft connector credentials before saving (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam }),
        body: TestSyncConnectionInputSchema,
      }),
    )
    .output(TestSyncConnectionResponseModelSchema),

  browseResourcesAdHoc: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections/browse",
        operationId: "sync.browseResourcesAdHoc",
        tags: TAGS,
        summary:
          "Browse remote resources using draft connector credentials (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam }),
        body: BrowseDraftSyncResourcesInputSchema,
      }),
    )
    .output(BrowseSyncResourcesResponseModelSchema),

  updateConnection: v1MutationContract
    .meta(
      openapi({
        method: "PATCH",
        path: "/kbs/{kbId}/sync-connections/{connId}",
        operationId: "sync.updateConnection",
        tags: TAGS,
        summary: "Update sync connection config, status, or schedule (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
        body: UpdateSyncConnectionInputSchema,
      }),
    )
    .output(SyncConnectionResponseSchema),

  deleteConnection: v1MutationContract
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}/sync-connections/{connId}",
        operationId: "sync.deleteConnection",
        tags: TAGS,
        summary: "Delete an external sync connection (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
      }),
    )
    .output(DeletedResponseSchema),

  testConnection: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections/{connId}/test",
        operationId: "sync.testConnection",
        tags: TAGS,
        summary: "Test a saved external sync connection (editor+)",
        requestBodyHint: "none",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
      }),
    )
    .output(TestSyncConnectionResponseModelSchema),

  browseResources: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections/{connId}/browse",
        operationId: "sync.browseResources",
        tags: TAGS,
        summary: "Browse remote resources for a saved connection (editor+)",
        requestBodyHint: "json",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
        body: optionalJsonBody(BrowseSavedSyncResourcesInputSchema),
      }),
    )
    .output(BrowseSyncResourcesResponseModelSchema),

  runSync: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sync-connections/{connId}/run",
        operationId: "sync.runSync",
        tags: TAGS,
        summary:
          "Trigger an external sync run with automatic claims drift check and OKF v0.3 compile (editor+)",
        requestBodyHint: "json",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
        body: optionalJsonBody(TriggerManualSyncRunInputSchema),
      }),
    )
    .output(ManualSyncRunResponseSchema),

  listRunLogs: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/sync-connections/{connId}/logs",
        operationId: "sync.listRunLogs",
        tags: TAGS,
        summary: "List paginated run logs for an external sync connection",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, connId: idParam }),
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(
      namedSchema("SyncRunLogListResponse", SyncRunLogListResponseSchema),
    ),

  provisionExternalKb: syncUpstreamMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/sync/provision",
        operationId: "sync.provisionExternalKb",
        tags: TAGS,
        summary:
          "Auto-provision or incrementally re-sync an OKF knowledge base from an external source",
        outputStructure: "detailed",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam }),
        body: ProvisionExternalKbInputSchema,
      }),
    )
    .output(
      z.union([
        z.object({
          status: z.literal(200).meta({
            description:
              "Provisioning deduplicated against an existing operation",
          }),
          body: ProvisionExternalKbResponseModelSchema,
        }),
        z.object({
          status: z.literal(202).meta({
            description: "External KB provisioning accepted and queued",
          }),
          body: ProvisionExternalKbResponseModelSchema,
        }),
      ]),
    ),

  listProvisioningOperations: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/sync/operations",
        operationId: "sync.listProvisioningOperations",
        tags: TAGS,
        summary: "List external auto-provisioning operations in a workspace",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam }),
        query: PaginationQuerySchema.extend({
          kbId: z.string().optional(),
          connectionId: z.string().optional(),
        }).optional(),
      }),
    )
    .output(
      namedSchema(
        "ProvisioningOperationListResponse",
        ProvisioningOperationListResponseSchema,
      ),
    ),

  getProvisioningOperation: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/sync/operations/{opId}",
        operationId: "sync.getProvisioningOperation",
        tags: TAGS,
        summary: "Get an external auto-provisioning operation by ID",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam, opId: idParam }),
      }),
    )
    .output(
      namedSchema(
        "ProvisioningOperationResponse",
        ProvisioningOperationResponseSchema,
      ),
    ),
});
