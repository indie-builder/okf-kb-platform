import type { Logger } from "../lib/logger.js";
import type { KbService } from "../services/kb-service.js";
import type { SyncService } from "../services/sync-service.js";
import type { JobQueue } from "./queue.js";

const SCHEDULE_CHECK_INTERVAL_MS = 30_000;
const STALE_RECOVERY_INTERVAL_MS = 60_000;
const DEFAULT_COMPILE_JOB_STALE_SEC = 900;

export class CompileWorker {
  private readonly kbService: KbService;
  private readonly syncService?: SyncService;
  private readonly jobQueue: JobQueue;
  private readonly logger: Logger;
  private readonly pollMs: number;
  private readonly compileJobStaleSec: number;
  private readonly onRecoverStaleJobs?: (
    staleBeforeIso: string,
  ) => Promise<number>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scheduleTimer: ReturnType<typeof setInterval> | null = null;
  private staleRecoveryTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private polling = false;

  constructor(deps: {
    kbService: KbService;
    syncService?: SyncService;
    jobQueue: JobQueue;
    logger: Logger;
    pollMs: number;
    compileJobStaleSec?: number;
    onRecoverStaleJobs?: (staleBeforeIso: string) => Promise<number>;
    recoverStaleRunningJobs?: (staleBeforeIso: string) => Promise<number>;
  }) {
    this.kbService = deps.kbService;
    this.syncService = deps.syncService;
    this.jobQueue = deps.jobQueue;
    this.logger = deps.logger;
    this.pollMs = deps.pollMs;
    this.compileJobStaleSec =
      deps.compileJobStaleSec ?? DEFAULT_COMPILE_JOB_STALE_SEC;
    this.onRecoverStaleJobs =
      deps.onRecoverStaleJobs ?? deps.recoverStaleRunningJobs;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    if (this.onRecoverStaleJobs) {
      await this.recoverStaleJobsOnce();
      this.staleRecoveryTimer = setInterval(() => {
        void this.recoverStaleJobsOnce();
      }, STALE_RECOVERY_INTERVAL_MS);
    }

    await this.jobQueue.subscribeWorkerWakeup(() => {
      void this.pollOnce();
    });

    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollMs);

    if (this.syncService) {
      this.scheduleTimer = setInterval(() => {
        void this.tickSchedules();
      }, SCHEDULE_CHECK_INTERVAL_MS);
    }

    void this.pollOnce();
    this.logger.info("compile_worker_started", { pollMs: this.pollMs });
  }

  async stop(timeoutMs = 10_000): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    if (this.staleRecoveryTimer) {
      clearInterval(this.staleRecoveryTimer);
      this.staleRecoveryTimer = null;
    }
    await this.jobQueue.drain(timeoutMs);
    this.logger.info("compile_worker_stopped");
  }

  async recoverStaleJobsOnce(): Promise<number> {
    if (!this.running || !this.onRecoverStaleJobs) return 0;
    try {
      const staleBeforeIso = new Date(
        Date.now() - this.compileJobStaleSec * 1_000,
      ).toISOString();
      const count = await this.onRecoverStaleJobs(staleBeforeIso);
      if (count > 0) {
        this.logger.warn("compile_jobs_recovered", {
          count,
          staleSec: this.compileJobStaleSec,
          staleBeforeIso,
        });
      }
      return count;
    } catch (error) {
      this.logger.error("compile_jobs_recovery_error", {
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  private async tickSchedules(): Promise<void> {
    if (!this.running || !this.syncService) return;
    try {
      await this.syncService.tickScheduledSyncs();
    } catch (error) {
      this.logger.error("sync_scheduler_tick_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async pollOnce(): Promise<void> {
    if (!this.running || this.polling) return;
    this.polling = true;
    try {
      while (this.running) {
        const claimed = await this.kbService.claimNextPendingJob();
        if (!claimed) break;
        this.logger.info("compile_job_claimed", {
          jobId: claimed.job.id,
          kbId: claimed.job.kbId,
        });
        this.jobQueue.enqueue(claimed.job.kbId, claimed.job.id, async () => {
          await this.kbService.runClaimedCompileJob(
            claimed.job,
            claimed.options,
          );
        });
      }
    } catch (error) {
      this.logger.error("compile_worker_poll_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.polling = false;
    }
  }
}
