import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { AppError, badRequest, conflict, notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import * as u from "./text-utils.js";
import { type AuthActor, requesterId } from "./types.js";

export interface AttestationRuntimeAdapter {
  readonly runtime: string;
  fetchReceipt(ctx: {
    kbId: string;
    workspaceId: string;
    runtime: string;
    jobId: string;
    contract: okf.ParsedAttestedComputation;
  }): Promise<S.ComputationReceiptRecord | null>;
  verifyExecution(ctx: {
    contract: okf.ParsedAttestedComputation;
    boundParameters: Record<string, unknown>;
    receipt: S.ComputationReceiptRecord;
  }): { ok: boolean; reasons: string[] };
}

const SUPPORTED_RUNTIMES: ReadonlySet<string> = new Set([
  "bigquery",
  "postgres",
  "sql",
  "dbt",
  "python",
  "duckdb",
  "snowflake",
]);

const customAdapters = new Map<string, AttestationRuntimeAdapter>();

const normRuntime = (runtime: string) => runtime.trim().toLowerCase();

export function registerAttestationRuntimeAdapter(
  runtime: string,
  adapter: AttestationRuntimeAdapter,
): void {
  const key = normRuntime(runtime);
  if (!key) {
    throw badRequest("Attestation runtime name must be non-empty.");
  }
  customAdapters.set(key, adapter);
}

export function unregisterAttestationRuntimeAdapter(runtime: string): boolean {
  const key = normRuntime(runtime);
  if (!key) return false;
  return customAdapters.delete(key);
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((el) => (el === undefined ? "null" : canonicalJson(el))).join(",")}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
}

function normalizeComputationPagePath(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+/u, "");
  if (!trimmed) throw badRequest("Computation pagePath is required.");
  try {
    const validated = okf.validateRawBundlePath(trimmed);
    if (!validated.toLowerCase().endsWith(".md")) {
      throw badRequest(`OKF page path must be a .md file path: ${raw}`);
    }
    return validated;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw badRequest(`Invalid OKF page path: "${raw}".`);
  }
}

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

function tryNormalizePagePath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\/+/u, "");
  if (!trimmed) return null;
  try {
    return okf.validateRawBundlePath(trimmed);
  } catch {
    return null;
  }
}

function validateLocalResourceRef(
  fieldName: "executor.resource" | "attester.resource",
  rawResource: string | undefined,
  pagePath: string,
  hasBundleFile: (relPath: string) => boolean,
): string | null {
  if (!rawResource) return null;
  const trimmed = rawResource.trim();
  if (!trimmed || URI_SCHEME_RE.test(trimmed) || trimmed.startsWith("//")) {
    return null;
  }
  const resolved = okf.resolveOkfPath(trimmed, pagePath, true);
  if (resolved === null) {
    return `Declared ${fieldName} path "${trimmed}" is invalid or escapes the bundle root.`;
  }
  let validated: string;
  try {
    validated = okf.validateRawBundlePath(resolved);
  } catch {
    return `Declared ${fieldName} path "${trimmed}" is not a valid bundle path.`;
  }
  if (!hasBundleFile(validated)) {
    return `Declared ${fieldName} file "${validated}" was not found in the committed bundle.`;
  }
  return null;
}

function isPresentFieldValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return false;
}

function hasRequiredReceiptField(
  receipt: S.ComputationReceiptRecord,
  fieldName: string,
): boolean {
  const key = fieldName.trim().toLowerCase();
  if (key === "result") {
    return (
      receipt.resultValue !== undefined ||
      (Object.hasOwn(receipt.receiptFields, fieldName) &&
        isPresentFieldValue(receipt.receiptFields[fieldName]))
    );
  }
  if (Object.hasOwn(receipt.receiptFields, fieldName)) {
    return isPresentFieldValue(receipt.receiptFields[fieldName]);
  }
  if (key === "job_id") return isPresentFieldValue(receipt.jobId);
  if (
    key === "executed_sql" ||
    key === "compiled_sql" ||
    key === "executed_artifact"
  ) {
    return isPresentFieldValue(receipt.executedArtifact);
  }
  if (key === "job_log_url") return isPresentFieldValue(receipt.jobLogUrl);
  return false;
}

function verifyBuiltInExecution(ctx: {
  contract: okf.ParsedAttestedComputation;
  boundParameters: Record<string, unknown>;
  receipt: S.ComputationReceiptRecord;
}): { ok: boolean; reasons: string[] } {
  const { contract, boundParameters, receipt } = ctx;
  const reasons: string[] = [];

  if (contract.issues.length > 0) {
    reasons.push(...contract.issues);
  }
  if (!contract.attesterResource) {
    reasons.push("Computation contract is missing required attester.resource.");
  }
  if (contract.computationSource === "missing" || !contract.computationDigest) {
    reasons.push(
      "Computation artifact is missing from the committed knowledge base.",
    );
  } else if (contract.computationContent === undefined) {
    reasons.push(
      "Computation artifact is not valid UTF-8 text and cannot be verified by the built-in adapter.",
    );
  }

  if (receipt.status !== "succeeded") {
    reasons.push(
      `Execution receipt status is "${receipt.status}", expected "succeeded".`,
    );
  }

  for (const field of contract.executorReceiptFields) {
    if (!hasRequiredReceiptField(receipt, field)) {
      reasons.push(
        `Execution receipt is missing required executor receipt field "${field}".`,
      );
    }
  }

  if (normRuntime(receipt.runtime) !== normRuntime(contract.runtime)) {
    reasons.push(
      `Execution receipt runtime "${receipt.runtime}" does not match contract runtime "${contract.runtime}".`,
    );
  }
  const rawReceiptPagePath = receipt.pagePath?.trim() ?? "";
  if (!rawReceiptPagePath) {
    reasons.push(
      "Execution receipt is missing required pagePath contract binding.",
    );
  } else {
    const normalizedReceiptPath = tryNormalizePagePath(rawReceiptPagePath);
    if (!normalizedReceiptPath || normalizedReceiptPath !== contract.pagePath) {
      reasons.push(
        `Execution receipt pagePath "${receipt.pagePath}" does not match contract page "${contract.pagePath}".`,
      );
    }
  }
  if (!receipt.contractDigest?.trim()) {
    reasons.push(
      "Execution receipt is missing required contractDigest binding.",
    );
  } else if (receipt.contractDigest !== contract.contractDigest) {
    reasons.push(
      "Execution receipt contractDigest does not match the committed computation contract.",
    );
  }
  if (!receipt.computationDigest?.trim()) {
    reasons.push(
      "Execution receipt is missing required computationDigest binding.",
    );
  } else if (
    !contract.computationDigest ||
    receipt.computationDigest !== contract.computationDigest
  ) {
    reasons.push(
      "Execution receipt computationDigest does not match the committed computation artifact.",
    );
  }

  if (contract.computationContent !== undefined) {
    const expectedArtifact = okf.canonicalizeArtifact(
      contract.runtime,
      contract.computationContent,
    );
    const actualArtifact = okf.canonicalizeArtifact(
      contract.runtime,
      receipt.executedArtifact,
    );
    if (
      !expectedArtifact.trim() ||
      !actualArtifact.trim() ||
      actualArtifact !== expectedArtifact
    ) {
      reasons.push(
        "Executed artifact in receipt does not match the committed computation definition.",
      );
    }
  }

  if (
    canonicalJson(receipt.boundParameters) !== canonicalJson(boundParameters)
  ) {
    reasons.push(
      "Execution receipt boundParameters do not match validated computation parameters.",
    );
  }

  return { ok: reasons.length === 0, reasons };
}

function createStoredReceiptAdapter(
  s: KbService,
  runtimeKey: string,
): AttestationRuntimeAdapter {
  return {
    runtime: runtimeKey,
    fetchReceipt: ({ kbId, runtime, jobId }) =>
      s.db.getComputationReceipt(kbId, normRuntime(runtime), jobId),
    verifyExecution: verifyBuiltInExecution,
  };
}

function resolveRuntimeAdapter(
  s: KbService,
  runtime: string,
): AttestationRuntimeAdapter | null {
  const key = normRuntime(runtime);
  if (!key) return null;
  const custom = customAdapters.get(key);
  if (custom) return custom;
  if (SUPPORTED_RUNTIMES.has(key)) return createStoredReceiptAdapter(s, key);
  return null;
}

async function loadCleanCommittedSnapshot(
  st: okf.GitOkfStorage,
): Promise<okf.CommittedTreeSnapshot> {
  const headSha = await st.getHeadSha();
  if (!headSha) {
    throw conflict("Knowledge base has no committed revision yet.");
  }
  if (!(await st.isWorkingTreeClean())) {
    throw conflict(
      "Knowledge base working tree has uncommitted changes; commit or clean before attestation.",
    );
  }
  const snapshot = await st.listCommittedTreeFiles();
  if (snapshot.headSha !== headSha || !(await st.isWorkingTreeClean())) {
    throw conflict(
      "Knowledge base revision changed while reading snapshot; please retry.",
    );
  }
  return snapshot;
}

function buildSnapshotContext(
  files: readonly okf.CommittedTreeFile[],
  now = new Date(),
) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const opts: okf.ParseAttestedComputationOptions = {
    hasBundleFile: (relPath) => byPath.has(relPath),
    readBundleFile: (relPath) => byPath.get(relPath)?.bytes,
    now,
  };
  return { byPath, opts };
}

const approvalKey = (
  pagePath: string,
  contractDigest: string,
  computationDigest: string,
) => `${pagePath}\0${contractDigest}\0${computationDigest}`;

export async function listAttestedComputationsImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
): Promise<S.AttestedComputationListResponse> {
  const { kb } = await s.requireKbPermission(auth, kbId, "kb:read");
  const st = s.storageManager.getKbStorage(kb.id);
  const snapshot = await loadCleanCommittedSnapshot(st);
  const approvals = await s.db.listComputationApprovals(kb.id);
  const approvalMap = new Map(
    approvals.map((a) => [
      approvalKey(a.pagePath, a.contractDigest, a.computationDigest),
      a,
    ]),
  );
  const { opts } = buildSnapshotContext(snapshot.files);
  const items: S.AttestedComputationContract[] = [];
  for (const file of snapshot.files) {
    if (file.encoding !== "utf8" || file.text === undefined) continue;
    if (!okf.isWikiConceptPath(file.path)) continue;
    const contract = okf.parseAttestedComputation(file.path, file.text, opts);
    if (!contract) continue;
    const approval = contract.computationDigest
      ? approvalMap.get(
          approvalKey(
            contract.pagePath,
            contract.contractDigest,
            contract.computationDigest,
          ),
        )
      : undefined;
    items.push(
      u.clean({
        pagePath: contract.pagePath,
        title: contract.title,
        description: contract.description,
        runtime: contract.runtime,
        parameters: contract.parameters,
        computationSource: contract.computationSource,
        computationPath: contract.computationPath,
        computationDigest: contract.computationDigest,
        contractDigest: contract.contractDigest,
        executorResource: contract.executorResource,
        executorReceiptFields: contract.executorReceiptFields,
        attesterResource: contract.attesterResource,
        status: contract.status,
        staleAfter: contract.staleAfter,
        trustTier: contract.trustTier,
        freshness: contract.freshness,
        definitionApproved: Boolean(approval),
        approvalRevisionSha: approval?.revisionSha ?? null,
        approvedBy: approval?.approvedBy ?? null,
        approvedAt: approval?.approvedAt ?? null,
        issues: contract.issues,
      }),
    );
  }
  return {
    kbId: kb.id,
    revisionSha: snapshot.headSha,
    items,
  };
}

export async function approveComputationDefinitionImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.ApproveComputationDefinitionInput,
): Promise<S.ComputationApprovalRecord> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const resolved = await s.requireKbPermission(
    auth,
    kbId,
    "attestation:approve",
  );
  const { kb } = resolved;
  const pagePath = normalizeComputationPagePath(input.pagePath);
  if (!okf.isWikiConceptPath(pagePath)) {
    throw badRequest(
      `Path "${pagePath}" cannot be approved as an Attested Computation.`,
    );
  }
  const st = s.storageManager.getKbStorage(kb.id);
  const snapshot = await loadCleanCommittedSnapshot(st);
  if (input.expectedHeadSha && snapshot.headSha !== input.expectedHeadSha) {
    throw conflict(
      `Knowledge base HEAD revision "${snapshot.headSha}" does not match expectedHeadSha "${input.expectedHeadSha}".`,
      {
        expectedHeadSha: input.expectedHeadSha,
        currentHeadSha: snapshot.headSha,
      },
    );
  }
  const { byPath, opts } = buildSnapshotContext(snapshot.files);
  const pageFile = byPath.get(pagePath);
  if (!pageFile) {
    throw notFound(
      `Computation page "${pagePath}" not found in committed revision "${snapshot.headSha}".`,
    );
  }
  if (pageFile.encoding !== "utf8" || pageFile.text === undefined) {
    throw badRequest(
      `Computation page "${pagePath}" is not valid UTF-8 Markdown.`,
    );
  }
  const contract = okf.parseAttestedComputation(pagePath, pageFile.text, opts);
  if (!contract) {
    throw badRequest(
      `Page "${pagePath}" is not an OKF Attested Computation document.`,
    );
  }
  const errors = [...contract.issues];
  if (contract.computationSource === "missing" || !contract.computationDigest) {
    errors.push("Computation artifact is missing.");
  }
  if (!contract.attesterResource) {
    errors.push(
      "Computation contract must declare attester.resource before approval.",
    );
  }
  const executorRefError = validateLocalResourceRef(
    "executor.resource",
    contract.executorResource,
    contract.pagePath,
    opts.hasBundleFile,
  );
  if (executorRefError) errors.push(executorRefError);
  const attesterRefError = validateLocalResourceRef(
    "attester.resource",
    contract.attesterResource,
    contract.pagePath,
    opts.hasBundleFile,
  );
  if (attesterRefError) errors.push(attesterRefError);
  const uniqueErrors = [...new Set(errors)];
  if (uniqueErrors.length > 0) {
    throw badRequest(
      `Cannot approve invalid Attested Computation "${pagePath}": ${uniqueErrors.join(" ")}`,
      { issues: uniqueErrors },
    );
  }
  const now = new Date().toISOString();
  const approval = await s.db.upsertComputationApproval({
    id: u.makeId("cap", 16),
    workspaceId: kb.workspaceId,
    kbId: kb.id,
    pagePath: contract.pagePath,
    revisionSha: snapshot.headSha,
    contractDigest: contract.contractDigest,
    computationDigest: contract.computationDigest!,
    approvedBy: requesterId(auth),
    approvedAt: now,
    note: input.note?.trim() || null,
  });
  await s._audit(
    auth,
    kb.workspaceId,
    "computation.approve",
    "attested_computation",
    approval.id,
    {
      kbId: kb.id,
      pagePath: contract.pagePath,
      revisionSha: snapshot.headSha,
      contractDigest: contract.contractDigest,
      computationDigest: contract.computationDigest,
      note: approval.note,
    },
    resolved,
  );
  return approval;
}

export async function recordComputationReceiptImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.RecordComputationReceiptInput,
): Promise<S.RecordComputationReceiptResponse> {
  const resolved = await s.requireKbPermission(
    auth,
    kbId,
    "attestation:record",
  );
  const { kb } = resolved;
  const runtime = normRuntime(input.runtime);
  if (!runtime) {
    throw badRequest("Computation runtime is required.");
  }
  const jobId = input.jobId.trim();
  if (!jobId) {
    throw badRequest("Computation jobId is required.");
  }
  const rawPagePath = input.pagePath?.trim() ?? "";
  const contractDigest = input.contractDigest?.trim() ?? "";
  const computationDigest = input.computationDigest?.trim() ?? "";
  if (!rawPagePath || !contractDigest || !computationDigest) {
    throw badRequest(
      "Authoritative receipts must specify pagePath, contractDigest, and computationDigest to bind execution to a computation definition.",
    );
  }
  const pagePath = normalizeComputationPagePath(rawPagePath);
  const executedArtifact = input.executedArtifact;
  const boundParameters = input.boundParameters ?? {};
  const status = input.status ?? "succeeded";
  const receiptFields = input.receiptFields ?? {};
  const hasResultValue = input.resultValue !== undefined;
  const resultValue = input.resultValue;
  const resultHash = input.resultHash?.trim() || null;
  const inputExecutedAt = input.executedAt?.trim() || null;
  const jobLogUrl = input.jobLogUrl?.trim() || null;
  const payloadSha256 = u.sha256Hex(
    canonicalJson({
      runtime,
      jobId,
      pagePath,
      computationDigest,
      contractDigest,
      executedArtifact,
      boundParameters,
      status,
      receiptFields,
      hasResultValue,
      resultValue: hasResultValue ? resultValue : null,
      resultHash,
      executedAt: inputExecutedAt,
      jobLogUrl,
    }),
  );
  const now = new Date().toISOString();
  const record: S.ComputationReceiptRecord = {
    id: u.makeId("rcp", 16),
    workspaceId: kb.workspaceId,
    kbId: kb.id,
    runtime,
    jobId,
    pagePath,
    computationDigest,
    contractDigest,
    executedArtifact,
    boundParameters,
    status,
    receiptFields,
    ...(hasResultValue ? { resultValue } : {}),
    resultHash,
    executedAt: inputExecutedAt ?? now,
    executorActor: requesterId(auth),
    jobLogUrl,
    payloadSha256,
    createdAt: now,
  };
  const res = await s.db.recordComputationReceiptImmutable(record);
  if (res.status === "conflict") {
    throw conflict(
      "Computation receipt already exists with different payload for this runtime and jobId.",
    );
  }
  if (res.status === "inserted") {
    await s._audit(
      auth,
      kb.workspaceId,
      "computation.record_receipt",
      "computation_receipt",
      res.receipt.id,
      {
        kbId: kb.id,
        runtime,
        jobId,
        pagePath,
        contractDigest,
        computationDigest,
        status,
        payloadSha256,
      },
      resolved,
    );
  }
  return {
    receipt: res.receipt,
    deduplicated: res.status === "deduplicated",
  };
}

export async function attestComputationImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.AttestComputationInput,
): Promise<S.AttestComputationVerdict> {
  const { kb } = await s.requireKbPermission(auth, kbId, "kb:read");
  const pagePath = normalizeComputationPagePath(input.pagePath);
  if (!okf.isWikiConceptPath(pagePath)) {
    throw badRequest(
      `Path "${pagePath}" is not a valid OKF concept page path.`,
    );
  }
  const jobId = input.jobId.trim();
  if (!jobId) {
    throw badRequest("Computation jobId is required.");
  }
  const st = s.storageManager.getKbStorage(kb.id);
  const snapshot = await loadCleanCommittedSnapshot(st);
  if (input.expectedHeadSha && snapshot.headSha !== input.expectedHeadSha) {
    throw conflict(
      `Knowledge base HEAD revision "${snapshot.headSha}" does not match expectedHeadSha "${input.expectedHeadSha}".`,
      {
        expectedHeadSha: input.expectedHeadSha,
        currentHeadSha: snapshot.headSha,
      },
    );
  }
  const { byPath, opts } = buildSnapshotContext(snapshot.files);
  const pageFile = byPath.get(pagePath);
  if (!pageFile) {
    throw notFound(
      `Computation page "${pagePath}" not found in committed revision "${snapshot.headSha}".`,
    );
  }
  if (pageFile.encoding !== "utf8" || pageFile.text === undefined) {
    throw badRequest(
      `Computation page "${pagePath}" is not valid UTF-8 Markdown.`,
    );
  }
  const contract = okf.parseAttestedComputation(pagePath, pageFile.text, opts);
  if (!contract) {
    throw badRequest(
      `Page "${pagePath}" is not an OKF Attested Computation document.`,
    );
  }

  const reasons: string[] = [...contract.issues];
  if (!contract.attesterResource) {
    reasons.push("Computation contract is missing required attester.resource.");
  }
  if (contract.computationSource === "missing" || !contract.computationDigest) {
    reasons.push(
      "Computation artifact is missing from the committed knowledge base.",
    );
  }
  const executorRefError = validateLocalResourceRef(
    "executor.resource",
    contract.executorResource,
    contract.pagePath,
    opts.hasBundleFile,
  );
  if (executorRefError) reasons.push(executorRefError);
  const attesterRefError = validateLocalResourceRef(
    "attester.resource",
    contract.attesterResource,
    contract.pagePath,
    opts.hasBundleFile,
  );
  if (attesterRefError) reasons.push(attesterRefError);

  const paramCheck = okf.validateComputationParameters(
    contract.parameters,
    input.parameters ?? {},
  );
  if (!paramCheck.ok) {
    reasons.push(...paramCheck.errors);
  }

  const adapter = resolveRuntimeAdapter(s, contract.runtime);
  if (!adapter) {
    reasons.push(
      contract.runtime
        ? `Unsupported attestation runtime "${contract.runtime}".`
        : "Missing attestation runtime.",
    );
  }

  let receipt: S.ComputationReceiptRecord | null = null;
  if (adapter && paramCheck.ok) {
    receipt = await adapter.fetchReceipt({
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      runtime: contract.runtime,
      jobId,
      contract,
    });
    const [postHeadSha, postClean] = await Promise.all([
      st.getHeadSha(),
      st.isWorkingTreeClean(),
    ]);
    if (postHeadSha !== snapshot.headSha || !postClean) {
      throw conflict("知识库版本在鉴证期间发生变更，请重试", {
        snapshotHeadSha: snapshot.headSha,
        currentHeadSha: postHeadSha,
        workingTreeClean: postClean,
      });
    }
    if (!receipt) {
      reasons.push(
        `No execution receipt found for runtime "${contract.runtime}" and jobId "${jobId}".`,
      );
    } else {
      const verified = adapter.verifyExecution({
        contract,
        boundParameters: paramCheck.bound,
        receipt,
      });
      if (!verified.ok) {
        if (verified.reasons.length > 0) {
          reasons.push(...verified.reasons);
        } else {
          reasons.push("Execution receipt failed verification.");
        }
      }
      if (input.claimedResult !== undefined) {
        if (receipt.resultValue !== undefined) {
          if (
            canonicalJson(input.claimedResult) !==
            canonicalJson(receipt.resultValue)
          ) {
            reasons.push(
              "Claimed result does not match authoritative receipt resultValue.",
            );
          }
        } else if (receipt.resultHash) {
          const expectedHash = receipt.resultHash
            .trim()
            .toLowerCase()
            .replace(/^sha256:/u, "");
          const claimedHash = u.sha256Hex(canonicalJson(input.claimedResult));
          if (claimedHash !== expectedHash) {
            reasons.push(
              "Claimed result hash does not match authoritative receipt resultHash.",
            );
          }
        } else {
          reasons.push(
            "Cannot verify claimedResult because receipt does not record resultValue or resultHash.",
          );
        }
      }
    }
  }

  const approval = contract.computationDigest
    ? await s.db.getComputationApproval(
        kb.id,
        contract.pagePath,
        contract.contractDigest,
        contract.computationDigest,
      )
    : null;
  const definitionApproved = Boolean(approval);

  const uniqueReasons = [...new Set(reasons)];
  const attestation: S.AttestationVerdict =
    uniqueReasons.length === 0 ? "attested" : "failed";

  let gateDecision: S.AttestationGateDecision;
  if (attestation === "failed") {
    gateDecision = "deny";
  } else if (!definitionApproved) {
    gateDecision = "deny";
    uniqueReasons.push(
      "Computation definition is not approved for this committed revision and digest.",
    );
  } else if (contract.freshness === "stale") {
    gateDecision = "warn_stale";
  } else {
    gateDecision = "allow";
  }

  const resultPart =
    (gateDecision === "allow" || gateDecision === "warn_stale") &&
    receipt !== null &&
    receipt.resultValue !== undefined
      ? { resultValue: receipt.resultValue }
      : {};

  return {
    kbId: kb.id,
    pagePath: contract.pagePath,
    runtime: contract.runtime,
    jobId,
    revisionSha: snapshot.headSha,
    contractDigest: contract.contractDigest,
    computationDigest: contract.computationDigest ?? null,
    attestation,
    definitionApproved,
    trustTier: contract.trustTier,
    freshness: contract.freshness,
    gateDecision,
    reasons: uniqueReasons,
    receiptHash: receipt?.payloadSha256 ?? null,
    jobLogUrl: receipt?.jobLogUrl ?? null,
    ...resultPart,
  };
}
