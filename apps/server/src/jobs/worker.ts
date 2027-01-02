import { redactUrlSecrets } from "../connectors/external/index.js";
import type { Logger } from "../lib/logger.js";
import { tickScheduledScenarioAudits } from "../services/kb/audit-ops.js";
import type { KbService } from "../services/kb-service.js";
import type { SyncService } from "../services/sync-service.js";
import type { JobQueue } from "./queue.js";

const errMsg = (e: unknown) =>
  redactUrlSecrets(e instanceof Error ? e.message : String(e));

export class CompileWorker {
  private readonly staleSec: number;
  private readonly recover?: (staleBeforeIso: string) => Promise<number>;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private running = false;
  private polling = false;

  constructor(
    private readonly deps: {
      kbService: KbService;
      syncService?: SyncService;
      jobQueue: JobQueue;
      logger: Logger;
      pollMs: number;
      compileJobStaleSec?: number;
      onRecoverStaleJobs?: (staleBeforeIso: string) => Promise<number>;
      recoverStaleRunningJobs?: (staleBeforeIso: string) => Promise<number>;
    },
  ) {
    this.staleSec = deps.compileJobStaleSec ?? 900;
    this.recover = deps.onRecoverStaleJobs ?? deps.recoverStaleRunningJobs;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    const every = (fn: () => Promise<unknown>, ms: number) =>
      this.timers.push(setInterval(() => void fn(), ms));
    if (this.recover) {
      await this.recoverStaleJobsOnce();
      every(() => this.recoverStaleJobsOnce(), 60_000);
    }
    await this.deps.jobQueue.subscribeWorkerWakeup(() => void this.pollOnce());
    every(() => this.pollOnce(), this.deps.pollMs);
    every(() => this.tickSchedules(), 30_000);
    void this.pollOnce();
    this.deps.logger.info("compile_worker_started", {
      pollMs: this.deps.pollMs,
    });
  }

  async stop(timeoutMs = 10_000) {
    this.running = false;
    this.timers.forEach(clearInterval);
    this.timers = [];
    const deadline = Date.now() + timeoutMs;
    if (this.deps.syncService) {
      await this.deps.syncService.stop(Math.max(0, deadline - Date.now()));
    }
    await this.deps.jobQueue.drain(Math.max(0, deadline - Date.now()));
    this.deps.logger.info("compile_worker_stopped");
  }

  async recoverStaleJobsOnce(): Promise<number> {
    if (!this.running || !this.recover) return 0;
    try {
      const staleBeforeIso = new Date(
        Date.now() - this.staleSec * 1e3,
      ).toISOString();
      const count = await this.recover(staleBeforeIso);
      if (count > 0) {
        this.deps.logger.warn("compile_jobs_recovered", {
          count,
          staleSec: this.staleSec,
          staleBeforeIso,
        });
      }
      return count;
    } catch (e) {
      this.deps.logger.error("compile_jobs_recovery_error", {
        error: errMsg(e),
      });
      return 0;
    }
  }

  private async tickSchedules() {
    if (!this.running) return;
    if (this.deps.syncService) {
      try {
        await this.deps.syncService.tickScheduledSyncs();
      } catch (e) {
        this.deps.logger.error("sync_scheduler_tick_error", {
          error: errMsg(e),
        });
      }
    }
    try {
      await tickScheduledScenarioAudits(this.deps.kbService);
    } catch (e) {
      this.deps.logger.error("scenario_audit_scheduler_tick_error", {
        error: errMsg(e),
      });
    }
  }

  async pollOnce() {
    if (!this.running || this.polling) return;
    this.polling = true;
    try {
      while (this.running) {
        const claimed = await this.deps.kbService.claimNextPendingJob();
        if (!claimed) break;
        const { job, options, claimToken } = claimed;
        this.deps.logger.info("compile_job_claimed", {
          jobId: job.id,
          kbId: job.kbId,
        });
        this.deps.jobQueue.enqueue(job.kbId, job.id, () =>
          this.deps.kbService.runClaimedCompileJob(job, options, claimToken),
        );
      }
    } catch (e) {
      this.deps.logger.error("compile_worker_poll_error", { error: errMsg(e) });
    } finally {
      this.polling = false;
    }
  }
}
