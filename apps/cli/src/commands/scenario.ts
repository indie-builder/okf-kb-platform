import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient } from "../client.js";
import { listLocalScenarios } from "../local-okf.js";

const usage = `Usage: okfkb scenario <command> [--kb <id>] [--json]
  domains | list [--domain <path>] [--review] | show <path>    Optional --local <dir>
  domain --file <domain.json> | save --file <scenario.json>    Or --stdin
  compile [query] [--domain <path>] [--title <name>] [--owner <owner>] [--environment <env>]
          [--source <id>] [--page <path>] [--symbol <name>] [--alias <word>]
          [--scenario <existing-path>] [--mode auto|llm|fallback] [--escalate-gaps]
          [--cross-kb <kbId>] [--auto-update] [--save]
  evidence <scenario> --resource <URI> [--start-line N] [--end-line N]
  impact <target> [--direction reverse|forward|both] [--kind <kind>] [--workspace] [--depth N]
  audit [--full] [--auto-propose] [--escalate-gaps] [--scenario <path>]
  audit list [--page N] [--page-size N] | audit show <auditId>
  ledger open <taskKey> [--scenario <path>] [--environment <env>]
  ledger record <ledgerId> --op <op> [options] | ledger show <ledgerId> | ledger list
For domain JSON set title, owner and body. For a scenario add domain and steps [{action,page}].
compile only previews by default. --save creates a draft or an edit proposal.
Publish after review with okfkb kb verify <kbId> <path> --publish --expected-version <hash>.`;

const LEDGER_USAGE = `Usage: okfkb scenario ledger <subcommand> [--kb <id>] [--json]
  open <taskKey> [--scenario <path>] [--environment <env>]
  record <ledgerId> --op <confirm_fact|add_lead|exclude_path|mark_visited|record_contradiction|add_uncovered|report_gap|finalize>
         [--id <id>] [--statement <text>] [--chain <id>] [--resource <uri>] [--revision <rev>]
         [--line-range <range>] [--environment <env>] [--path <path>] [--reason <text>]
         [--evidence-ref <uri>] [--target-kind scenario|resource] [--target <value>]
         [--claim-a <text>] [--claim-b <text>] [--resource-a <uri>] [--resource-b <uri>]
         [--resolution-status open|escalated] [--scope <text>] [--question <text>]
         [--status verified|blocked] [--note <text>]
  show <ledgerId>
  list [--task-key <key>] [--status open|verified|blocked|gap_reported] [--scenario <path>] [--page N] [--page-size N]`;

const LEDGER_OPS = [
  "confirm_fact",
  "add_lead",
  "exclude_path",
  "mark_visited",
  "record_contradiction",
  "add_uncovered",
  "report_gap",
  "finalize",
] as const;

function printAuditRun(run: S.ScenarioAuditRun) {
  A.out(
    `Audit ${run.id} [${run.status}] · mode=${run.mode} · trigger=${run.trigger} · ${run.createdAt}`,
  );
  A.out(
    `Scanned ${run.summary.scannedScenarios} scenario(s), ${run.summary.scannedFiles} file(s), ${run.summary.totalFindings} finding(s)` +
      (run.summary.createdProposalIds.length
        ? ` · proposals: ${run.summary.createdProposalIds.join(", ")}`
        : "") +
      (run.summary.createdRequestIds.length
        ? ` · requests: ${run.summary.createdRequestIds.join(", ")}`
        : ""),
  );
  A.printTable(
    "SEVERITY|KIND|SCENARIO|RESOURCE|MESSAGE",
    run.findings.map((f) => [
      f.severity,
      f.kind,
      f.scenarioPath,
      f.resource ?? f.controlKey ?? f.symbol ?? "-",
      A.trunc(f.message, 72),
    ]),
    "No audit findings",
  );
}

function printLedger(ledger: S.VerificationLedger) {
  A.outLines(
    `Ledger ${ledger.id} [${ledger.status}] · task=${ledger.taskKey} · actor=${ledger.actor}`,
    ledger.scenarioPath && `  Scenario:     ${ledger.scenarioPath}`,
    ledger.environment && `  Environment:  ${ledger.environment}`,
    `  Visited:      ${ledger.visitedScenarios.length} scenario(s), ${ledger.visitedResources.length} resource(s)`,
    `  Stop advise:  ${ledger.stopRecommended ? `YES${ledger.stopReason ? ` (${ledger.stopReason})` : ""}` : "no"}`,
    ledger.gapRequestIds.length > 0 &&
      `  Gap requests: ${ledger.gapRequestIds.join(", ")}`,
  );
  if (ledger.confirmedFacts.length)
    A.printTable(
      "CONFIRMED ID|CHAIN|RESOURCE|STATEMENT",
      ledger.confirmedFacts.map((f) => [
        f.id,
        f.chainId ?? "-",
        f.resource ?? "-",
        A.trunc(f.statement, 64),
      ]),
    );
  if (ledger.unconfirmedLeads.length)
    A.printTable(
      "LEAD ID|CHAIN|RESOURCE|STATEMENT",
      ledger.unconfirmedLeads.map((f) => [
        f.id,
        f.chainId ?? "-",
        f.resource ?? "-",
        A.trunc(f.statement, 64),
      ]),
    );
  if (ledger.excludedPaths.length)
    A.printTable(
      "EXCLUDED CHAIN|PATH|REASON",
      ledger.excludedPaths.map((e) => [
        e.chainId ?? "-",
        e.path ?? "-",
        A.trunc(e.reason, 64),
      ]),
    );
  if (ledger.contradictions.length)
    A.printTable(
      "CONTRADICTION|STATUS|CLAIM A|CLAIM B",
      ledger.contradictions.map((c) => [
        c.id,
        c.resolutionStatus,
        A.trunc(c.claimA, 40),
        A.trunc(c.claimB, 40),
      ]),
    );
  if (ledger.uncoveredScope.length)
    A.out("Uncovered scope: " + ledger.uncoveredScope.join(" | "));
}

function buildLedgerEventInput(
  s: Record<string, string>,
): S.RecordLedgerEventInput {
  if (!s.op)
    throw new A.CliError("Option --op is required.\n\n" + LEDGER_USAGE);
  const op = A.parseEnum(s.op, LEDGER_OPS, "--op");
  const raw =
    op === "confirm_fact" || op === "add_lead"
      ? {
          op,
          id: s.id,
          statement: s.statement,
          chainId: s.chain,
          resource: s.resource,
          revision: s.revision,
          lineRange: s["line-range"],
          environment: s.environment,
        }
      : op === "exclude_path"
        ? {
            op,
            chainId: s.chain,
            path: s.path,
            reason: s.reason,
            evidenceRef: s["evidence-ref"],
          }
        : op === "mark_visited"
          ? {
              op,
              targetKind: A.parseOptEnum(
                s["target-kind"],
                ["scenario", "resource"] as const,
                "--target-kind",
              ),
              target: s.target,
            }
          : op === "record_contradiction"
            ? {
                op,
                id: s.id,
                claimA: s["claim-a"],
                claimB: s["claim-b"],
                resourceA: s["resource-a"],
                resourceB: s["resource-b"],
                resolutionStatus: A.parseOptEnum(
                  s["resolution-status"],
                  S.LEDGER_CONTRADICTION_STATUSES,
                  "--resolution-status",
                ),
              }
            : op === "add_uncovered"
              ? { op, scope: s.scope }
              : op === "report_gap"
                ? { op, question: s.question, scope: s.scope }
                : {
                    op,
                    status: A.parseOptEnum(
                      s.status,
                      ["verified", "blocked"] as const,
                      "--status",
                    ),
                    note: s.note,
                  };
  const parsed = S.RecordLedgerEventInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new A.CliError(
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("\n"),
    );
  return parsed.data;
}

async function handleAudit(rest: readonly string[]) {
  const first = rest[0];
  if (first === "help") {
    A.out(usage);
    return;
  }
  if (first === "list") {
    const p = A.parseOrHelp(rest.slice(1), A.KB_PAGE_OPT_SPEC, usage);
    if (!p) return;
    const { client, kbId } = await createKbClient(p.strings.kb);
    const res = await client.listScenarioAudits(
      kbId,
      A.parsePagination(p.strings, 20),
    );
    if (p.booleans.json) return A.printJson(res);
    return A.printTable(
      "ID|MODE|TRIGGER|STATUS|SCENARIOS|FINDINGS|AT",
      res.items.map((r) => [
        r.id,
        r.mode,
        r.trigger,
        r.status,
        String(r.summary.scannedScenarios),
        String(r.summary.totalFindings),
        r.createdAt,
      ]),
      "No scenario audits",
      res.pagination,
    );
  }
  if (first === "show") {
    const p = A.parseOrHelp(rest.slice(1), A.KB_OPT_SPEC, usage);
    if (!p) return;
    const auditId = A.reqPos(p.positionals, usage);
    const { client, kbId } = await createKbClient(p.strings.kb);
    const run = await client.getScenarioAudit(kbId, auditId);
    if (p.booleans.json) return A.printJson(run);
    return printAuditRun(run);
  }
  const p = A.parseOrHelp(
    rest,
    `full:b auto-propose:b escalate-gaps:b scenario:m ${A.KB_OPT_SPEC}`,
    usage,
  );
  if (!p) return;
  if (p.positionals.length)
    throw new A.CliError(
      `Unknown scenario audit subcommand: ${p.positionals[0]}\n\n${usage}`,
    );
  const { client, kbId } = await createKbClient(p.strings.kb);
  const scenarioPaths = p.multiStrings.scenario?.length
    ? p.multiStrings.scenario
    : undefined;
  const run = await client.runScenarioAudit(kbId, {
    mode: p.booleans.full ? "full_self_audit" : "incremental",
    autoPropose: p.booleans["auto-propose"] || undefined,
    escalateGaps: p.booleans["escalate-gaps"] || undefined,
    scenarioPaths,
  });
  if (p.booleans.json) return A.printJson(run);
  printAuditRun(run);
}

async function handleLedger(rest: readonly string[]) {
  const m = A.matchSub(rest, LEDGER_USAGE, "scenario ledger", {
    open: `scenario:s environment:s ${A.KB_OPT_SPEC}`,
    record: `op:s id:s statement:s chain:s resource:s revision:s line-range:s environment:s path:s reason:s evidence-ref:s target-kind:s target:s claim-a:s claim-b:s resource-a:s resource-b:s resolution-status:s scope:s question:s status:s note:s ${A.KB_OPT_SPEC}`,
    show: A.KB_OPT_SPEC,
    list: `task-key:s status:s scenario:s ${A.KB_PAGE_OPT_SPEC}`,
  });
  if (!m) return;
  const { sub, s, b, pos } = m;
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "open") {
    const taskKey = A.reqPos(pos, LEDGER_USAGE);
    const ledger = await client.openLedger(kbId, {
      taskKey,
      scenarioPath: s.scenario,
      environment: s.environment,
    });
    if (b.json) return A.printJson(ledger);
    return printLedger(ledger);
  }
  if (sub === "show") {
    const ledgerId = A.reqPos(pos, LEDGER_USAGE);
    const ledger = await client.getLedger(kbId, ledgerId);
    if (b.json) return A.printJson(ledger);
    return printLedger(ledger);
  }
  if (sub === "list") {
    const status = A.parseOptEnum(
      s.status,
      S.VERIFICATION_LEDGER_STATUSES,
      "--status",
    );
    const res = await client.listLedgers(kbId, {
      ...A.parsePagination(s, 20),
      taskKey: s["task-key"],
      status,
      scenarioPath: s.scenario,
    });
    if (b.json) return A.printJson(res);
    return A.printTable(
      "ID|TASK|STATUS|SCENARIO|FACTS|CONTRADICTIONS|UPDATED",
      res.items.map((l) => [
        l.id,
        l.taskKey,
        l.status,
        l.scenarioPath ?? "-",
        String(l.confirmedFacts.length),
        String(l.contradictions.length),
        l.updatedAt,
      ]),
      "No verification ledgers",
      res.pagination,
    );
  }
  const ledgerId = A.reqPos(pos, LEDGER_USAGE);
  const res = await client.recordLedgerEvent(
    kbId,
    ledgerId,
    buildLedgerEventInput(s),
  );
  if (b.json) return A.printJson(res);
  A.out(
    `Event recorded on ${res.ledger.id} [${res.ledger.status}]` +
      (res.deduplicated ? " (deduplicated)" : "") +
      (res.stopRecommended ? " [STOP RECOMMENDED]" : "") +
      (res.createdRequestId ? ` · request=${res.createdRequestId}` : ""),
  );
  printLedger(res.ledger);
}

export async function scenarioCommand(argv: readonly string[]) {
  if (argv[0] === "audit") return handleAudit(argv.slice(1));
  if (argv[0] === "ledger") return handleLedger(argv.slice(1));
  const read = "local:s " + A.KB_OPT_SPEC;
  const write = "file:s:f stdin:b " + A.KB_OPT_SPEC;
  const opts = A.matchSub(argv, usage, "scenario", {
    domains: read,
    list: "domain:s review:b " + read,
    show: read,
    domain: write,
    save: write,
    compile:
      "domain:s title:s owner:s environment:s source:m page:m symbol:m alias:m scenario:s mode:s escalate-gaps:b cross-kb:m auto-update:b save:b " +
      A.KB_OPT_SPEC,
    evidence: "resource:s start-line:s end-line:s " + A.KB_OPT_SPEC,
    impact: "direction:s kind:s workspace:b depth:s " + A.KB_OPT_SPEC,
  });
  if (!opts) return;
  const { sub, b, s, p, ms, pos } = opts;
  if (sub === "list" || sub === "show" || sub === "domains") {
    const { items, domains, invalid } = s.local
      ? await listLocalScenarios(s.local)
      : await createKbClient(s.kb).then(({ client, kbId }) =>
          client.rpc.kbs.listScenarios({ params: { kbId } }),
        );
    if (sub === "domains")
      return b.json
        ? A.printJson({ domains })
        : A.printTable(
            "DOMAIN|OWNER|STATE|PATH",
            domains.map((d) => [d.title, d.owner ?? "-", d.state, d.path]),
            "No business domains",
          );
    if (sub === "show") {
      const path = A.reqPos(pos, usage);
      const r = items.find((x) => x.path === path);
      if (!r) throw new A.CliError("Scenario not found: " + path);
      if (b.json) return A.printJson(r);
      A.out(
        `${r.domain} / ${r.title} [${r.state}] · ${r.owner}\n${r.path}\n${r.versionHash}`,
      );
      A.printTable(
        "STEP|ACTION|STATE|DOCUMENT",
        r.steps.map((step, i) => [
          String(i + 1),
          step.action,
          step.state,
          step.page,
        ]),
      );
      if (r.chains?.length)
        A.printTable(
          "CHAIN|KIND|ENTRY|STEPS|CONDITION",
          r.chains.map((c) => [
            `${c.id} (${c.name})`,
            c.kind,
            c.entry,
            String(c.steps.length),
            c.condition ?? "-",
          ]),
        );
      if (r.controls?.length)
        A.printTable(
          "CONTROL|KIND|ENVS|CONDITION",
          r.controls.map((c) => [
            c.key,
            c.kind,
            c.environments.join(", ") || "all",
            c.condition,
          ]),
        );
      if (r.sharedDependencies?.length)
        A.printTable(
          "SHARED|KIND|STATE|ROLE|TARGET",
          r.sharedDependencies.map((d) => [
            d.id,
            d.kind,
            d.state,
            d.role,
            d.kbId ? `${d.kbId}:${d.page}` : d.page,
          ]),
        );
      if (r.evidence.length)
        A.printTable(
          "EVIDENCE|STATE|REVIEWED|CURRENT",
          r.evidence.map((e) => [
            e.resource,
            e.state,
            e.revision ?? e.version ?? "-",
            e.currentRevision ?? e.currentVersion ?? "-",
          ]),
        );
      for (const text of [...r.reasons, ...r.questions]) A.err(text);
      return;
    }
    const filtered = items.filter(
      (r) =>
        (!s.domain || [r.domainPath, r.domain].includes(s.domain)) &&
        (!b.review || r.state === "review"),
    );
    if (b.json) return A.printJson({ items: filtered, invalid });
    A.printTable(
      "DOMAIN|SCENARIO|OWNER|STATE|PATH",
      filtered.map((r) => [r.domain, r.title, r.owner, r.state, r.path]),
      "No matching scenarios",
    );
    for (const path of invalid) A.err("Invalid scenario metadata: " + path);
    return;
  }
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "impact") {
    const target = A.reqPos(pos, usage);
    const direction = A.parseOptEnum(
      s.direction,
      S.GRAPH_DIRECTIONS,
      "--direction",
    );
    const targetKind = A.parseOptEnum(s.kind, S.IMPACT_TARGET_KINDS, "--kind");
    const maxDepth = A.parseOptInt(s.depth, "depth");
    if (maxDepth !== undefined && (maxDepth < 1 || maxDepth > 4))
      throw new A.CliError("Option --depth must be between 1 and 4.");
    const result = await client.analyzeImpact(kbId, {
      target,
      targetKind,
      direction,
      maxDepth,
      includeWorkspace: b.workspace || undefined,
    });
    if (b.json) return A.printJson(result);
    A.out(
      `Impact for ${result.target} (${result.direction}) · resolved=${result.resolvedNodeIds.length} · paths=${result.traversalPaths.length}`,
    );
    const hasAny =
      result.impactedDomains.length ||
      result.impactedScenarios.length ||
      result.impactedConsumers.length ||
      result.impactedSharedCapabilities.length ||
      result.impactedRepos.length;
    if (!hasAny) return A.out("No impacted nodes found.");
    if (result.impactedDomains.length)
      A.printTable(
        "DOMAIN|OWNER|HOPS|KB|PATH",
        result.impactedDomains.map((d) => [
          d.title,
          d.owner ?? "-",
          String(d.hops),
          d.kbName ?? d.kbId,
          d.path,
        ]),
      );
    if (result.impactedScenarios.length)
      A.printTable(
        "SCENARIO|DOMAIN|STATE|HOPS|CHAINS|EDGES|PATH",
        result.impactedScenarios.map((sc) => [
          sc.title,
          sc.domain ?? "-",
          sc.state ?? "-",
          String(sc.hops),
          sc.affectedChains.join(", ") || "-",
          sc.viaEdges.join(", ") || "-",
          sc.path,
        ]),
      );
    if (result.impactedConsumers.length)
      A.printTable(
        "CONSUMER|KIND|EDGE|HOPS|REPO|PATH",
        result.impactedConsumers.map((c) => [
          c.label,
          c.kind,
          c.viaEdge,
          String(c.hops),
          c.repository ?? "-",
          c.path ?? c.topic ?? "-",
        ]),
      );
    if (result.impactedSharedCapabilities.length)
      A.printTable(
        "SHARED CAPABILITY|HOPS|KB|PATH",
        result.impactedSharedCapabilities.map((c) => [
          c.title,
          String(c.hops),
          c.kbName ?? c.kbId,
          c.path,
        ]),
      );
    if (result.impactedRepos.length)
      A.printTable(
        "REPOSITORY|HOPS|KBS",
        result.impactedRepos.map((r) => [
          r.repository,
          String(r.hops),
          r.kbIds.join(", "),
        ]),
      );
    return;
  }
  if (sub === "evidence") {
    if (!s.resource) throw new A.CliError(usage);
    const result = await client.rpc.kbs.readScenarioEvidence({
      params: { kbId },
      body: {
        scenario: A.reqPos(pos, usage),
        resource: s.resource,
        startLine: A.parseOptInt(s["start-line"], "start-line"),
        endLine: A.parseOptInt(s["end-line"], "end-line"),
      },
    });
    if (b.json) return A.printJson(result);
    A.out(
      `${result.evidence.resource}  L${result.startLine}-L${result.endLine} [${result.evidence.state}]\n${result.text}`,
    );
    return;
  }
  let result:
    | Awaited<ReturnType<typeof client.rpc.kbs.saveDomain>>
    | Awaited<ReturnType<typeof client.rpc.kbs.saveScenario>>;
  if (sub === "domain") {
    const data = A.parseJson(
      await A.readMarkdownInput(p, usage),
      "Invalid JSON",
    );
    const parsed = S.SaveDomainSchema.safeParse(data);
    if (!parsed.success)
      throw new A.CliError(
        parsed.error.issues
          .map((i) => i.path.join(".") + " " + i.message)
          .join("\n"),
      );
    result = await client.rpc.kbs.saveDomain({
      params: { kbId },
      body: parsed.data,
    });
  } else {
    let payload: S.SaveScenario;
    if (sub === "compile") {
      const includeCrossKbIds = [
        ...new Set((ms["cross-kb"] ?? []).flatMap(A.splitCsv)),
      ];
      const plan = await client.compileScenario(kbId, {
        query: pos.join(" ").trim() || undefined,
        title: s.title,
        domain: s.domain,
        owner: s.owner,
        environment: s.environment,
        scenario: s.scenario,
        pages: ms.page,
        sourceIds: ms.source,
        symbols: ms.symbol,
        aliases: ms.alias,
        autoUpdate: b["auto-update"],
        mode: A.parseOptEnum(s.mode, S.SCENARIO_COMPILE_MODES, "--mode"),
        escalateGaps: b["escalate-gaps"] || undefined,
        includeCrossKbIds: includeCrossKbIds.length
          ? includeCrossKbIds
          : undefined,
      });
      if (!b.save) {
        if (b.json) return A.printJson(plan);
        if (plan.synthesisMode)
          A.out(
            `Synthesis: ${plan.synthesisMode} · calls=${plan.callChains?.length ?? 0} · callers=${plan.reverseCallers?.length ?? 0} · mq=${plan.mqConsumers?.length ?? 0} · regs=${plan.registrations?.length ?? 0} · comp=${plan.compensations?.length ?? 0} · controls=${plan.detectedControls?.length ?? 0}`,
          );
        if (plan.escalatedRequestIds?.length)
          A.out("Escalated requests: " + plan.escalatedRequestIds.join(", "));
        A.printTable(
          "MATCH|DOCUMENT|TYPE|SYMBOLS|SOURCE",
          plan.candidates.map((c) => [
            c.match,
            c.page,
            c.kind,
            c.symbols.join(", "),
            c.resource ?? "-",
          ]),
          "No linked documents",
        );
        for (const w of [...plan.warnings, ...plan.unresolved]) A.err(w);
        if (plan.draft) A.printJson(plan.draft);
        return;
      }
      if (!plan.draft)
        throw new A.CliError(
          [...plan.warnings, ...plan.unresolved].join("\n") || usage,
        );
      payload = plan.draft;
    } else {
      const data = A.parseJson(
        await A.readMarkdownInput(p, usage),
        "Invalid JSON",
      );
      const parsed = S.SaveScenarioSchema.safeParse(data);
      if (!parsed.success)
        throw new A.CliError(
          parsed.error.issues
            .map((i) => i.path.join(".") + " " + i.message)
            .join("\n"),
        );
      payload = parsed.data;
    }
    result = await client.rpc.kbs.saveScenario({
      params: { kbId },
      body: payload,
    });
  }
  if (b.json)
    return A.printJson(
      "proposal" in result
        ? { kbId, proposal: result.proposal }
        : { kbId, page: result.page },
    );
  return A.out(
    "proposal" in result
      ? `Proposal ${result.proposal.id} · ${result.proposal.path}`
      : `Draft ${result.page.path} · ${result.page.versionHash}`,
  );
}
