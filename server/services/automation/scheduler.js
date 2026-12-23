import cron from 'node-cron';
import { runArticleAutomation } from './article-automation.service.js';
import {
  runJobDiscovery,
  expireStaleJobs,
} from './job-discovery.service.js';

const inFlight = {
  article: false,
  jobDiscovery: false,
  jobExpiration: false,
};

const JOB_DISCOVERY_LOCK_NAME = 'techblogai.job_discovery';
const STALE_RUN_MINUTES = 30;

async function acquireJobDiscoveryLock(
  pool,
  triggeredBy = 'scheduler'
) {
  const connection = await pool.getConnection();
  let lockAcquired = false;

  try {
    const [lockRows] = await connection.execute(
      'SELECT GET_LOCK(?, 0) AS acquired',
      [JOB_DISCOVERY_LOCK_NAME]
    );

    lockAcquired = Number(lockRows[0]?.acquired) === 1;

    if (!lockAcquired) {
      connection.release();
      return null;
    }

    // Only recover stale records after obtaining the global lock.
    // This prevents one instance from marking another active run failed.
    const [staleResult] = await connection.execute(
      `UPDATE automation_runs
       SET status = 'failed',
           completed_at = NOW(),
           error_count = GREATEST(COALESCE(error_count, 0), 1),
           error_message = 'Recovered stale job discovery run after advisory lock acquisition.'
       WHERE type = 'job_discovery'
         AND status = 'running'
         AND started_at < (NOW() - INTERVAL ${STALE_RUN_MINUTES} MINUTE)`
    );

    if (staleResult.affectedRows > 0) {
      console.warn(
        `[Scheduler] Recovered ${staleResult.affectedRows} stale job discovery run(s).`
      );
    }

    const [result] = await connection.execute(
      `INSERT INTO automation_runs
         (type, status, triggered_by)
       VALUES ('job_discovery', 'running', ?)`,
      [triggeredBy]
    );

    return {
      connection,
      runId: result.insertId,
    };
  } catch (error) {
    if (lockAcquired) {
      try {
        await connection.execute(
          'SELECT RELEASE_LOCK(?)',
          [JOB_DISCOVERY_LOCK_NAME]
        );
      } catch (releaseError) {
        console.error(
          '[Scheduler] Failed to release job discovery lock after acquisition error:',
          releaseError.message
        );
      }
    }

    connection.release();
    throw error;
  }
}

async function releaseJobDiscoveryLock(lock) {
  if (!lock?.connection) return;

  try {
    const [rows] = await lock.connection.execute(
      'SELECT RELEASE_LOCK(?) AS released',
      [JOB_DISCOVERY_LOCK_NAME]
    );

    if (Number(rows[0]?.released) !== 1) {
      console.warn(
        '[Scheduler] Job discovery lock was not confirmed as released.'
      );
    }
  } catch (error) {
    console.error(
      '[Scheduler] Failed to release job discovery lock:',
      error.message
    );
  } finally {
    lock.connection.release();
  }
}

async function completeJobDiscoveryRun(
  pool,
  runId,
  totals,
  error = null
) {
  const failedItems = Number(totals?.failed) || 0;

  const status = error
    ? 'failed'
    : failedItems > 0
      ? 'partial_failure'
      : 'success';

  await pool.execute(
    `UPDATE automation_runs
     SET status = ?,
         completed_at = NOW(),
         items_processed = ?,
         items_created = ?,
         items_published = ?,
         items_rejected = ?,
         error_count = ?,
         error_message = ?,
         metadata = ?
     WHERE id = ?`,
    [
      status,
      Number(totals?.discovered) || 0,
      Number(totals?.created) || 0,
      Number(totals?.published) || 0,
      Number(totals?.rejected) || 0,
      error ? 1 : failedItems,
      error?.message || null,
      totals ? JSON.stringify(totals) : null,
      runId,
    ]
  );
}

async function tickArticleAutomation(pool) {
  if (inFlight.article) {
    return {
      skipped: true,
      reason: 'Already running in this process',
    };
  }

  inFlight.article = true;

  try {
    const result = await runArticleAutomation(pool, {
      triggeredBy: 'scheduler',
    });

    console.log(
      '[Scheduler] article_generation tick:',
      JSON.stringify(result)
    );

    return result;
  } catch (error) {
    console.error(
      '[Scheduler] Unexpected error in article automation tick:',
      error
    );

    return {
      success: false,
      reason: 'unexpected_error',
      error: error.message,
    };
  } finally {
    inFlight.article = false;
  }
}

async function tickJobDiscovery(pool, options = {}) {
  if (inFlight.jobDiscovery) {
    return {
      skipped: true,
      reason: 'Already running in this process',
    };
  }

  const {
    sourceId = null,
    includeDisabled = false,
    triggeredBy = 'scheduler',
  } = options;

  inFlight.jobDiscovery = true;

  let lock = null;

  try {
    lock = await acquireJobDiscoveryLock(
      pool,
      triggeredBy
    );

    if (!lock) {
      return {
        skipped: true,
        reason: 'Another job_discovery run is already in progress',
      };
    }

    const totals = await runJobDiscovery(pool, {
      runId: lock.runId,
      sourceId,
      includeDisabled,
    });

    await completeJobDiscoveryRun(
      pool,
      lock.runId,
      totals
    );

    console.log(
      '[Scheduler] job_discovery tick:',
      JSON.stringify(totals)
    );

    return {
      success: true,
      runId: lock.runId,
      ...totals,
    };
  } catch (error) {
    console.error(
      '[Scheduler] job_discovery tick failed:',
      error
    );

    if (lock?.runId) {
      await completeJobDiscoveryRun(
        pool,
        lock.runId,
        null,
        error
      ).catch((completionError) => {
        console.error(
          '[Scheduler] Failed to record job discovery failure:',
          completionError.message
        );
      });
    }

    return {
      success: false,
      runId: lock?.runId ?? null,
      error: error.message,
    };
  } finally {
    if (lock) {
      await releaseJobDiscoveryLock(lock);
    }

    inFlight.jobDiscovery = false;
  }
}

async function tickJobExpiration(pool) {
  if (inFlight.jobExpiration) {
    return {
      skipped: true,
      reason: 'Already running in this process',
    };
  }

  inFlight.jobExpiration = true;

  try {
    const result = await expireStaleJobs(pool);

    if (result.expired > 0) {
      console.log(
        `[Scheduler] job_expiration tick: expired ${result.expired} job(s)`
      );
    }

    return {
      success: true,
      ...result,
    };
  } catch (error) {
    console.error(
      '[Scheduler] job_expiration tick failed:',
      error
    );

    return {
      success: false,
      error: error.message,
    };
  } finally {
    inFlight.jobExpiration = false;
  }
}

export function startScheduler(pool) {
  if (process.env.AI_ARTICLE_AUTOMATION_ENABLED === 'true') {
    const articleSchedule =
      process.env.AI_ARTICLE_CRON || '0 8,16 * * *';

    cron.schedule(articleSchedule, () =>
      tickArticleAutomation(pool)
    );

    console.log(
      `[Scheduler] Article automation scheduled: "${articleSchedule}"`
    );
  } else {
    console.log(
      '[Scheduler] Article automation is disabled (AI_ARTICLE_AUTOMATION_ENABLED != true)'
    );
  }

  if (process.env.JOB_AUTOMATION_ENABLED === 'true') {
    const jobDiscoverySchedule =
      process.env.JOB_DISCOVERY_CRON || '0 */3 * * *';

    cron.schedule(jobDiscoverySchedule, () =>
      tickJobDiscovery(pool)
    );

    console.log(
      `[Scheduler] Job discovery scheduled: "${jobDiscoverySchedule}"`
    );

    const jobExpirationSchedule =
      process.env.JOB_EXPIRATION_CRON || '0 */6 * * *';

    cron.schedule(jobExpirationSchedule, () =>
      tickJobExpiration(pool)
    );

    console.log(
      `[Scheduler] Job expiration scheduled: "${jobExpirationSchedule}"`
    );
  } else {
    console.log(
      '[Scheduler] Job automation is disabled (JOB_AUTOMATION_ENABLED != true)'
    );
  }
}

export {
  tickArticleAutomation,
  tickJobDiscovery,
  tickJobExpiration,
};
