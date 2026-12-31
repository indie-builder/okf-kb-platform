import { readFile } from "node:fs/promises";
import path from "node:path";
import { errMsg, isRecord } from "@okf-kb/okf-core";
import * as A from "../args.js";
import { createKbClient } from "../client.js";

const USAGE = `Usage: okfkb attest <subcommand> [options]
Subcommands:
  list [--kb <kbId>] [--json]
  check <pagePath> --job-id <id> [--param key=value ...] [--params-json <json>] [--claimed-result <json>] [--expected-head <sha>] [--kb <kbId>] [--json]
  approve <pagePath> [--expected-head <sha>] [--note <text>] [--kb <kbId>] [--json]
  record-receipt --runtime <rt> --job-id <id> --page <path> --contract-digest <sha> --computation-digest <sha> --artifact <strOr@file> [--params-json <json>] [--result-json <json>] [--receipt-json <json>] [--status succeeded|failed] [--job-log-url <url>] [--kb <kbId>] [--json]`;

const RECEIPT_STATUSES = ["succeeded", "failed"] as const;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseJsonObjectFlag(
  raw: string | undefined,
  flag: string,
): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  const parsed = A.parseJson(raw, `Invalid JSON for --${flag}.`);
  if (!isRecord(parsed) || Array.isArray(parsed))
    throw new A.CliError(`Option --${flag} must be a JSON object.`);
  return parsed;
}

function parseParamScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const parsed = A.tryJson(trimmed);
  return parsed.ok ? parsed.val : raw;
}

function parseCheckParameters(
  paramsJson: string | undefined,
  paramFlags: readonly string[] | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    ...(parseJsonObjectFlag(paramsJson, "params-json") ?? {}),
  };
  for (const raw of paramFlags ?? []) {
    const eq = raw.indexOf("=");
    if (eq <= 0)
      throw new A.CliError(`Invalid --param "${raw}". Expected key=value.`);
    const key = raw.slice(0, eq).trim();
    if (!key || FORBIDDEN_KEYS.has(key))
      throw new A.CliError(`Invalid parameter name "${key}" in --param.`);
    result[key] = parseParamScalar(raw.slice(eq + 1));
  }
  return result;
}

async function resolveArtifactInput(raw: string | undefined): Promise<string> {
  if (raw === undefined || !raw.length)
    throw new A.CliError(
      `Option --artifact <strOr@file> is required.\n\n${USAGE}`,
    );
  if (!raw.startsWith("@")) return raw;
  const fileArg = raw.slice(1).trim();
  if (!fileArg)
    throw new A.CliError(
      "Option --artifact @<file> requires a file path after '@'.",
    );
  const resolved = path.resolve(fileArg);
  return readFile(resolved, "utf8").catch((e: unknown) => {
    throw new A.CliError(
      `Failed to read artifact file "${resolved}": ${errMsg(e)}`,
    );
  });
}

export async function attestCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "attest", {
    list: A.KB_OPT_SPEC,
    check: `job-id:s param:m:p params-json:s claimed-result:s expected-head:s ${A.KB_OPT_SPEC}`,
    approve: `expected-head:s note:s:n ${A.KB_OPT_SPEC}`,
    "record-receipt": `runtime:s job-id:s artifact:s params-json:s result-json:s receipt-json:s page:s contract-digest:s computation-digest:s status:s job-log-url:s ${A.KB_OPT_SPEC}`,
  });
  if (!m) return;
  const { sub, s, b, pos, ms } = m;

  if (sub === "record-receipt") {
    const runtime = s.runtime?.trim();
    if (!runtime)
      throw new A.CliError(`Option --runtime <rt> is required.\n\n${USAGE}`);
    const jobId = s["job-id"]?.trim();
    if (!jobId)
      throw new A.CliError(`Option --job-id <id> is required.\n\n${USAGE}`);
    const pagePath = s.page?.trim();
    if (!pagePath)
      throw new A.CliError(`Option --page <path> is required.\n\n${USAGE}`);
    const contractDigest = s["contract-digest"]?.trim();
    if (!contractDigest)
      throw new A.CliError(
        `Option --contract-digest <sha> is required.\n\n${USAGE}`,
      );
    const computationDigest = s["computation-digest"]?.trim();
    if (!computationDigest)
      throw new A.CliError(
        `Option --computation-digest <sha> is required.\n\n${USAGE}`,
      );
    const executedArtifact = await resolveArtifactInput(s.artifact);
    const boundParameters = parseJsonObjectFlag(
      s["params-json"],
      "params-json",
    );
    const receiptFields = parseJsonObjectFlag(
      s["receipt-json"],
      "receipt-json",
    );
    const resultValue =
      s["result-json"] !== undefined
        ? A.parseJson(s["result-json"], "Invalid JSON for --result-json.")
        : undefined;
    const status = A.parseOptEnum(s.status, RECEIPT_STATUSES, "--status");
    const { client, kbId } = await createKbClient(s.kb);
    const res = await client.recordComputationReceipt(kbId, {
      runtime,
      jobId,
      pagePath,
      contractDigest,
      computationDigest,
      executedArtifact,
      ...(boundParameters ? { boundParameters } : {}),
      ...(receiptFields ? { receiptFields } : {}),
      ...(resultValue !== undefined ? { resultValue } : {}),
      ...(status ? { status } : {}),
      ...(s["job-log-url"]?.trim()
        ? { jobLogUrl: s["job-log-url"].trim() }
        : {}),
    });
    if (b.json) return A.printJson(res);
    const r = res.receipt;
    return A.outLines(
      `${res.deduplicated ? "Deduplicated existing" : "Recorded"} computation receipt ${r.id} in KB ${r.kbId}`,
      `  Runtime:            ${r.runtime}`,
      `  Job ID:             ${r.jobId}`,
      `  Status:             ${r.status}`,
      `  Page path:          ${r.pagePath ?? "-"}`,
      r.contractDigest ? `  Contract digest:    ${r.contractDigest}` : false,
      r.computationDigest
        ? `  Computation digest: ${r.computationDigest}`
        : false,
      `  Payload SHA-256:    ${r.payloadSha256}`,
      `  Executed at:        ${r.executedAt}`,
      `  Executor actor:     ${r.executorActor}`,
      r.jobLogUrl ? `  Job log URL:        ${r.jobLogUrl}` : false,
    );
  }

  const { client, kbId } = await createKbClient(s.kb);

  if (sub === "list") {
    const res = await client.listComputations(kbId);
    if (b.json) return A.printJson(res);
    A.out(
      `Attested computations in KB ${res.kbId} (revision ${res.revisionSha.slice(0, 12)}): ${res.items.length} item(s)`,
    );
    return A.printTable(
      "PAGE|RUNTIME|SOURCE|APPROVED|TRUST|FRESHNESS|ISSUES",
      res.items.map((item) => [
        item.pagePath,
        item.runtime || "-",
        item.computationSource,
        item.definitionApproved ? "yes" : "no",
        item.trustTier,
        item.freshness,
        String(item.issues.length),
      ]),
      `No attested computations found in KB ${res.kbId}.`,
    );
  }

  if (sub === "approve") {
    const pagePath = A.reqPos(pos, `Missing <pagePath> argument.\n\n${USAGE}`);
    const rec = await client.approveComputation(kbId, {
      pagePath,
      ...(s["expected-head"]?.trim()
        ? { expectedHeadSha: s["expected-head"].trim() }
        : {}),
      ...(s.note?.trim() ? { note: s.note.trim() } : {}),
    });
    if (b.json) return A.printJson(rec);
    return A.outLines(
      `Approved computation definition ${rec.pagePath} in KB ${rec.kbId}`,
      `  Approval ID:        ${rec.id}`,
      `  Revision SHA:       ${rec.revisionSha}`,
      `  Contract digest:    ${rec.contractDigest}`,
      `  Computation digest: ${rec.computationDigest}`,
      `  Approved by:        ${rec.approvedBy} at ${rec.approvedAt}`,
      rec.note ? `  Note:               ${rec.note}` : false,
    );
  }

  const pagePath = A.reqPos(pos, `Missing <pagePath> argument.\n\n${USAGE}`);
  const jobId = s["job-id"]?.trim();
  if (!jobId)
    throw new A.CliError(`Option --job-id <id> is required.\n\n${USAGE}`);
  const parameters = parseCheckParameters(s["params-json"], ms.param);
  const claimedResult =
    s["claimed-result"] !== undefined
      ? A.parseJson(s["claimed-result"], "Invalid JSON for --claimed-result.")
      : undefined;
  const verdict = await client.attestComputation(kbId, {
    pagePath,
    jobId,
    parameters,
    ...(claimedResult !== undefined ? { claimedResult } : {}),
    ...(s["expected-head"]?.trim()
      ? { expectedHeadSha: s["expected-head"].trim() }
      : {}),
  });
  if (b.json) {
    A.printJson(verdict);
  } else {
    A.outLines(
      `Attestation Verdict [${verdict.gateDecision.toUpperCase()}] — ${verdict.pagePath} (job: ${verdict.jobId})`,
      `  Attestation:         ${verdict.attestation}`,
      `  Gate decision:       ${verdict.gateDecision}`,
      `  Runtime:             ${verdict.runtime || "-"}`,
      `  Revision SHA:        ${verdict.revisionSha}`,
      `  Definition approved: ${verdict.definitionApproved ? "yes" : "no"}`,
      `  Trust tier:          ${verdict.trustTier}`,
      `  Freshness:           ${verdict.freshness}`,
      `  Contract digest:     ${verdict.contractDigest}`,
      `  Computation digest:  ${verdict.computationDigest ?? "-"}`,
      `  Receipt hash:        ${verdict.receiptHash ?? "-"}`,
      verdict.jobLogUrl ? `  Job log URL:         ${verdict.jobLogUrl}` : false,
      verdict.resultValue !== undefined
        ? `  Result value:        ${JSON.stringify(verdict.resultValue)}`
        : false,
      verdict.reasons.length
        ? `\nReasons:\n${verdict.reasons.map((reason) => `  - ${reason}`).join("\n")}`
        : false,
    );
  }
  if (verdict.gateDecision === "deny")
    throw new A.CliError(
      `Attestation gate denied for ${verdict.pagePath} (job ${verdict.jobId})${verdict.reasons.length ? `: ${verdict.reasons.join("; ")}` : ""}`,
      1,
    );
}
