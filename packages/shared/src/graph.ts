import { z } from "zod";
import { E, arr as a, ew, n, nni, o, s } from "./_z.js";
import type { I } from "./_z.js";

export const [BUSINESS_NODE_KINDS, BusinessNodeKindSchema] = E(
  "domain scenario shared_capability page symbol event config_flag repo",
);
export type BusinessNodeKind = I<typeof BusinessNodeKindSchema>;

export const [BUSINESS_EDGE_TYPES, BusinessEdgeTypeSchema] = E(
  "owns_scenario calls publishes consumes depends_on_scenario uses_shared_capability gated_by",
);
export type BusinessEdgeType = I<typeof BusinessEdgeTypeSchema>;

export const [GRAPH_DIRECTIONS, GraphDirectionSchema] = E(
  "forward reverse both",
);
export type GraphDirection = I<typeof GraphDirectionSchema>;

export const [IMPACT_TARGET_KINDS, ImpactTargetKindSchema] = E(
  "auto file symbol event config_flag scenario shared_capability",
);
export type ImpactTargetKind = I<typeof ImpactTargetKindSchema>;

export const BusinessGraphNodeSchema = o(
  "id:s1 label:s1 kbId:s1? kbName:s1? path:s1? repository:s1? owner:s1? state:s1? environments:s1A? chainIds:s1A? metadata:rec?",
  { kind: BusinessNodeKindSchema },
);
export type BusinessGraphNode = I<typeof BusinessGraphNodeSchema>;

export const BusinessGraphEdgeSchema = o(
  "id:s1 from:s1 to:s1 label:s1? kbId:s1? chainId:s1? resource:s1? line:pi? controlIds:s1A? metadata:rec?",
  { type: BusinessEdgeTypeSchema },
);
export type BusinessGraphEdge = I<typeof BusinessGraphEdgeSchema>;

export const BusinessGraphQuerySchema = o(
  "includeWorkspace:b? kbIds:s1A? rootId:s1?",
  {
    depth: n.int().min(1).max(3).optional(),
    direction: GraphDirectionSchema.optional(),
    edgeTypes: a(BusinessEdgeTypeSchema).optional(),
    nodeKinds: a(BusinessNodeKindSchema).optional(),
  },
);
export type BusinessGraphQuery = I<typeof BusinessGraphQuerySchema>;

export const BusinessGraphScopeSchema = o("kbIds:s1A rootId:s1? depth:nni?", {
  mode: ew("kb workspace"),
  direction: GraphDirectionSchema.optional(),
});
export type BusinessGraphScope = I<typeof BusinessGraphScopeSchema>;

export const BusinessGraphResponseSchema = z.object({
  scope: BusinessGraphScopeSchema,
  nodes: a(BusinessGraphNodeSchema),
  edges: a(BusinessGraphEdgeSchema),
  layers: z.record(s, nni),
  countsByKind: z.record(s, nni),
  countsByEdgeType: z.record(s, nni),
});
export type BusinessGraphResponse = I<typeof BusinessGraphResponseSchema>;

export const ImpactAnalysisQuerySchema = o(
  "target:t1000 includeWorkspace:b? kbIds:s1A?",
  {
    targetKind: ImpactTargetKindSchema.optional(),
    direction: GraphDirectionSchema.optional(),
    maxDepth: n.int().min(1).max(4).optional(),
  },
);
export type ImpactAnalysisQuery = I<typeof ImpactAnalysisQuerySchema>;

export const ImpactedDomainSchema = o(
  "nodeId:s1 kbId:s1 kbName:s1? path:s1 title:s1 owner:s? hops:nni",
);
export type ImpactedDomain = I<typeof ImpactedDomainSchema>;

export const ImpactedScenarioSchema = o(
  "nodeId:s1 kbId:s1 kbName:s1? path:s1 title:s1 domain:s1? domainPath:s1? owner:s? state:s1? hops:nni affectedChains:s1A",
  { viaEdges: a(BusinessEdgeTypeSchema) },
);
export type ImpactedScenario = I<typeof ImpactedScenarioSchema>;

export const ImpactedRepoSchema = o(
  "nodeId:s1 repository:s1 kbIds:s1A hops:nni",
);
export type ImpactedRepo = I<typeof ImpactedRepoSchema>;

export const ImpactedConsumerSchema = o(
  "nodeId:s1 kbId:s1? label:s1 path:s1? repository:s1? topic:s1? hops:nni",
  {
    kind: BusinessNodeKindSchema,
    viaEdge: BusinessEdgeTypeSchema,
  },
);
export type ImpactedConsumer = I<typeof ImpactedConsumerSchema>;

export const ImpactedSharedCapabilitySchema = o(
  "nodeId:s1 kbId:s1 kbName:s1? path:s1 title:s1 hops:nni",
);
export type ImpactedSharedCapability = I<typeof ImpactedSharedCapabilitySchema>;

export const ImpactTraversalStepSchema = o(
  "from:s1 to:s1 chainId:s1? label:s1?",
  { edgeType: BusinessEdgeTypeSchema },
);
export type ImpactTraversalStep = I<typeof ImpactTraversalStepSchema>;

export const ImpactTraversalPathSchema = o(
  "targetNodeId:s1 impactedNodeId:s1 hops:nni",
  { steps: a(ImpactTraversalStepSchema) },
);
export type ImpactTraversalPath = I<typeof ImpactTraversalPathSchema>;

export const ImpactAnalysisResponseSchema = o("target:s1 resolvedNodeIds:s1A", {
  direction: GraphDirectionSchema,
  impactedDomains: a(ImpactedDomainSchema),
  impactedScenarios: a(ImpactedScenarioSchema),
  impactedRepos: a(ImpactedRepoSchema),
  impactedConsumers: a(ImpactedConsumerSchema),
  impactedSharedCapabilities: a(ImpactedSharedCapabilitySchema),
  traversalPaths: a(ImpactTraversalPathSchema),
});
export type ImpactAnalysisResponse = I<typeof ImpactAnalysisResponseSchema>;
