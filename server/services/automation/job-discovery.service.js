import Parser from 'rss-parser';
import { fetchSecureFeed } from './feed-fetcher.js';
import {
  normalizeJob,
  validateNormalizedJob,
} from '../ai/job-normalizer.service.js';
import {
  computeJobFingerprint,
  computeApplicationUrlFingerprint,
  isSafePublicUrl,
} from '../automation/utils.js';
import { purgeSsrCache } from '../automation/cache-purge.js';

const rssParser = new Parser();
const DAY_MS = 24 * 60 * 60 * 1000;

function formatSalaryRange(min, max, currency) {
  if (min == null && max == null) return null;

  const cur = currency || 'USD';

  if (min != null && max != null) {
    return `${cur} ${min.toLocaleString()} - ${max.toLocaleString()}`;
  }

  if (min != null) {
    return `${cur} ${min.toLocaleString()}+`;
  }

  return `Up to ${cur} ${max.toLocaleString()}`;
}

export function normalizeDeadlineDate(value) {
  if (typeof value !== 'string') return null;

  const input = value.trim();
  const match = input.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return `${input} 23:59:59`;
}



async function fetchSourceItems(source) {
  if (!source.feed_url) {
    throw new Error('Job source feed URL is missing');
  }

  if (!['rss', 'json_api'].includes(source.source_type)) {
    throw new Error(
      `source_type "${source.source_type}" has no automated fetcher configured`
    );
  }

  const responseBody = await fetchSecureFeed(source.feed_url);

  if (typeof responseBody !== 'string' || !responseBody.trim()) {
    throw new Error('Job source returned an empty response');
  }

  if (source.source_type === 'rss') {
    const feed = await rssParser.parseString(responseBody);

    return (feed.items || []).map((item) => ({
      raw: item,
      title: item.title,
      application_url: item.link,
      source_url: item.link,
      posted_at: item.pubDate || item.isoDate || null,
      description:
        item['content:encodedSnippet'] ||
        item['content:encoded'] ||
        item.contentSnippet ||
        item.content ||
        item.summary ||
        '',
    }));
  }

  let data;

  try {
    data = JSON.parse(responseBody);
  } catch {
    throw new Error('Job source returned invalid JSON');
  }

  const items = Array.isArray(data)
    ? data
    : data !== null && typeof data === 'object'
      ? data.jobs || data.results || data.data || []
      : [];

  if (!Array.isArray(items)) {
    throw new Error('JSON source did not return a valid jobs array');
  }

  if (
    !items.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item)
    )
  ) {
    throw new Error('JSON source contains invalid job entries');
  }

  return items.map((item) => ({
    raw: item,
    title: item.title,
    application_url:
      item.url ||
      item.application_url ||
      item.link,
    source_url:
      item.url ||
      item.application_url ||
      item.link,
    posted_at:
      item.posted_at ||
      item.date ||
      item.created_at ||
      null,
    description:
      item.description ||
      item.summary ||
      '',
  }));
}

function isFreshItem(item, freshnessCutoff) {
  if (!item.posted_at) return true;

  const timestamp = new Date(item.posted_at).getTime();

  return (
    Number.isNaN(timestamp) ||
    timestamp >= freshnessCutoff
  );
}

export async function refreshExistingListing(pool, existing, expiresAt) {
  if (!expiresAt || existing.expires_at) {
    return false;
  }

  if (
    !['pending_review', 'approved', 'published'].includes(
      existing.status
    )
  ) {
    return false;
  }

  const [result] = await pool.execute(
    `UPDATE job_listings
     SET expires_at = ?
     WHERE id = ?
       AND expires_at IS NULL
       AND status IN ('pending_review', 'approved', 'published')`,
    [expiresAt, existing.id]
  );

  if (
    result.affectedRows > 0 &&
    existing.status === 'published'
  ) {
    purgeSsrCache({ jobId: existing.id }).catch(() => {});
  }

  return result.affectedRows > 0;
}

async function findExistingListing(
  pool,
  applicationUrl,
  urlFingerprint,
  legacyContentFingerprint
) {
  const [byUrl] = await pool.execute(
    `SELECT id, status, is_active, expires_at
     FROM job_listings
     WHERE application_url = ?
     LIMIT 1`,
    [applicationUrl]
  );

  if (byUrl.length > 0) {
    return byUrl[0];
  }

  const [byUrlFingerprint] = await pool.execute(
    `SELECT id, status, is_active, expires_at
     FROM job_listings
     WHERE fingerprint = ?
     LIMIT 1`,
    [urlFingerprint]
  );

  if (byUrlFingerprint.length > 0) {
    return byUrlFingerprint[0];
  }

  if (legacyContentFingerprint) {
    const [byLegacyFingerprint] = await pool.execute(
      `SELECT id, status, is_active, expires_at
       FROM job_listings
       WHERE fingerprint = ?
       LIMIT 1`,
      [legacyContentFingerprint]
    );

    return byLegacyFingerprint[0] || null;
  }

  return null;
}

function hasDeadlineHint(raw) {
  let text = '';

  try {
    text = typeof raw === 'string'
      ? raw
      : JSON.stringify(raw || {});
  } catch {
    return false;
  }

  return /\b(deadline|closing date|closing on|applications close|application closes|apply by|apply before|submit applications by|last date to apply)\b/i.test(
    text
  );
}

async function findExistingListingsByUrls(pool, urls) {
  const existingByUrl = new Map();
  const chunkSize = 500;

  for (let index = 0; index < urls.length; index += chunkSize) {
    const chunk = urls.slice(index, index + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');

    const [rows] = await pool.execute(
      `SELECT application_url, id, status, is_active, expires_at
       FROM job_listings
       WHERE application_url IN (${placeholders})`,
      chunk
    );

    for (const row of rows) {
      existingByUrl.set(row.application_url, row);
    }
  }

  return existingByUrl;
}

function getPositiveInteger(value, fallback, maximum) {
  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return fallback;
  }

  return Math.min(parsed, maximum);
}

function selectRotatingBatch(items, batchSize, batchSlot) {
  if (items.length <= batchSize) {
    return items;
  }

  const startIndex =
    (batchSlot * batchSize) % items.length;

  const selected = [];

  for (let index = 0; index < batchSize; index++) {
    selected.push(
      items[(startIndex + index) % items.length]
    );
  }

  return selected;
}

async function processSource(
  pool,
  source,
  runId,
  dependencies = {}
) {
  const stats = {
    sourceId: source.id,
    discovered: 0,
    duplicates: 0,
    refreshed: 0,
    created: 0,
    published: 0,
    rejected: 0,
    failed: 0,
  };

  const fetchItems =
    dependencies.fetchSourceItems || fetchSourceItems;

  const normalize =
    dependencies.normalizeJob || normalizeJob;

  const validate =
    dependencies.validateNormalizedJob || validateNormalizedJob;

  let items;

  try {
    items = await fetchItems(source);
  } catch (error) {
    console.error(
      `[JobDiscovery] Source "${source.name}" fetch failed:`,
      error.message
    );

    await pool.execute(
      `UPDATE job_sources
       SET last_checked_at = NOW(),
           last_error = ?,
           consecutive_failures = consecutive_failures + 1
       WHERE id = ?`,
      [String(error.message).slice(0, 1000), source.id]
    );

    stats.failed = 1;
    return stats;
  }


const freshnessCutoff = Date.now() - 14 * DAY_MS;

  const freshItems = items.filter((item) =>
    isFreshItem(item, freshnessCutoff)
  );

  const validItems = [];
  const seenUrls = new Set();

  for (const item of freshItems) {
    stats.discovered++;

    if (
      !item.title ||
      !item.application_url ||
      !isSafePublicUrl(item.application_url)
    ) {
      stats.rejected++;
      continue;
    }

    if (seenUrls.has(item.application_url)) {
      stats.duplicates++;
      continue;
    }

    seenUrls.add(item.application_url);
    validItems.push(item);
  }

  // Check existing application URLs before spending AI calls.
  let existingByUrl;

  try {
    const findExistingByUrls =
      dependencies.findExistingListingsByUrls ||
      findExistingListingsByUrls;

    existingByUrl = await findExistingByUrls(
      pool,
      validItems.map((item) => item.application_url)
    );
  } catch (error) {
    console.error(
      `[JobDiscovery] Bulk duplicate lookup failed for "${source.name}":`,
      error.message
    );

    stats.failed++;
    return stats;
  }

    // Skip known duplicates unless their source content may contain
    // new deadline evidence that needs to be verified.
    const candidates = [];

    for (const item of validItems) {
      const existing = existingByUrl.get(item.application_url);

      if (existing && !hasDeadlineHint(item.raw)) {
        stats.duplicates++;
        continue;
      }

      candidates.push(item);
    }

    // Configurable AI-processing batch.
    const batchSize = getPositiveInteger(
      dependencies.batchSize ??
        process.env.JOB_DISCOVERY_BATCH_SIZE,
      15,
      100
    );

    const intervalMinutes = getPositiveInteger(
      dependencies.batchIntervalMinutes ??
        process.env.JOB_DISCOVERY_BATCH_INTERVAL_MINUTES,
      180,
      1440
    );

    const currentTime =
      typeof dependencies.now === 'function'
        ? dependencies.now()
        : Date.now();

    const batchSlot = Math.floor(
      currentTime / (intervalMinutes * 60 * 1000)
    );

    const batchItems = selectRotatingBatch(
      candidates,
      batchSize,
      batchSlot
    );

    if (candidates.length > batchItems.length) {
      console.info(
        `[JobDiscovery] Source "${source.name}": processing ${batchItems.length} of ${candidates.length} AI candidates. Remaining candidates will be considered in subsequent batches.`
      );
    }

    for (const item of batchItems) {

    let normalized;

    try {
      normalized = await normalize(item.raw);
    } catch (error) {
      console.error(
        `[JobDiscovery] Normalization failed for "${item.title}":`,
        error.message
      );

      stats.failed++;
      continue;
    }

    if (!normalized || typeof normalized !== 'object') {
      console.warn(
        `[JobDiscovery] Invalid normalized output for "${item.title}"`
      );

      stats.rejected++;
      continue;
    }

    if (
      normalized.is_employment_vacancy !== true ||
      normalized.listing_type !== 'employment'
    ) {
      console.info(
        `[JobDiscovery] Excluded non-employment listing "${item.title}":`,
        normalized.classification_reason || 'Not classified as an employment vacancy'
      );

      stats.rejected++;
      continue;
    }

    if (
      typeof normalized.geographic_eligibility === 'string' &&
      normalized.geographic_eligibility.trim()
    ) {
      const eligibility = `Geographic eligibility: ${normalized.geographic_eligibility.trim()}`;

      normalized.qualifications = [
        normalized.qualifications,
        eligibility,
      ]
        .filter(Boolean)
        .join('\n\n');
    }

    normalized.application_url = item.application_url;
    normalized.source_url = item.source_url;
    normalized.source_name = source.name;

    const validationErrors = validate(
      normalized,
      item.raw
    );

    if (validationErrors.length > 0) {
      console.warn(
        `[JobDiscovery] Rejected "${item.title}": ${validationErrors.join('; ')}`
      );

      stats.rejected++;
      continue;
    }

    const expiresAt = normalized.deadline
      ? normalizeDeadlineDate(normalized.deadline)
      : null;

    // Fail closed if a supplied deadline cannot be converted safely.
    if (normalized.deadline && !expiresAt) {
      console.warn(
        `[JobDiscovery] Rejected "${item.title}": validated deadline could not be converted`
      );

      stats.rejected++;
      continue;
    }

    const contentFingerprint = computeJobFingerprint({
      company: normalized.company_name,
      title: normalized.title,
      location: normalized.location,
      applicationUrl: normalized.application_url,
    });

    const fingerprint = computeApplicationUrlFingerprint(
      normalized.application_url
    );

    let existing;

    try {
      existing = await findExistingListing(
        pool,
        normalized.application_url,
        fingerprint,
        contentFingerprint
      );
    } catch (error) {
      console.error(
        `Duplicate lookup failed for "${item.title}":`,
        error.message
      );

      stats.failed++;
      continue;
    }

    if (existing) {
      stats.duplicates++;

      try {
        const refreshed = await refreshExistingListing(
          pool,
          existing,
          expiresAt
        );

        if (refreshed) {
          stats.refreshed++;
        }
      } catch (error) {
        console.error(
          `Existing listing refresh failed for ID ${existing.id}:`,
          error.message
        );

        stats.failed++;
      }

      continue;
    }

    const autoPublish =
      process.env.AUTO_PUBLISH_JOBS === 'true';

    const status =
      autoPublish && Boolean(source.trusted)
        ? 'published'
        : 'pending_review';

    const salaryRange = formatSalaryRange(
      normalized.salary_min,
      normalized.salary_max,
      normalized.salary_currency
    );

    try {
      const [insertResult] = await pool.execute(
        `INSERT INTO job_listings (
          title,
          company_name,
          location,
          job_type,
          category,
          description,
          requirements,
          salary_range,
          salary_min,
          salary_max,
          salary_currency,
          application_url,
          expires_at,
          featured,
          is_active,
          status,
          source_id,
          source_url,
          source_name,
          remote_type,
          experience_level,
          responsibilities,
          qualifications,
          skills,
           fingerprint,
          discovered_at,
          automation_run_id,
          technology_relevance
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          FALSE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?
        )`,
        [
          normalized.title,
          normalized.company_name,
          normalized.location || null,
          normalized.job_type || 'full-time',
          normalized.category || 'Software Engineering',
          normalized.description || '',
          normalized.requirements || null,
          salaryRange,
          normalized.salary_min ?? null,
          normalized.salary_max ?? null,
          normalized.salary_currency ?? null,
          normalized.application_url,
          expiresAt,
          status === 'published' ? 1 : 0,
          status,
          source.id,
          normalized.source_url,
          normalized.source_name,
          normalized.remote_type || null,
          normalized.experience_level || null,
          normalized.responsibilities || null,
          normalized.qualifications || null,
          JSON.stringify(normalized.skills || []),
          fingerprint,
          runId ?? null,
          normalized.technology_relevance,
        ]
      );
      stats.created++;

      if (status === 'published') {
        stats.published++;

        purgeSsrCache({
          jobId: insertResult.insertId,
        }).catch(() => {});
      }
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        stats.duplicates++;
        continue;
      }

      console.error(
        `[JobDiscovery] Insert failed for "${normalized.title}":`,
        error.message
      );

      stats.failed++;
    }
  }

  await pool.execute(
    `UPDATE job_sources
     SET last_checked_at = NOW(),
         last_success_at = NOW(),
         last_error = NULL,
         consecutive_failures = 0
     WHERE id = ?`,
    [source.id]
  );

  return stats;
}

export async function runJobDiscovery(
  pool,
  {
    runId,
    sourceId = null,
    includeDisabled = false,
    dependencies = {},
  } = {}
) {
  let sources;

  if (sourceId !== null) {
    const id = Number(sourceId);

    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('Invalid job source ID');
    }

    const [rows] = await pool.execute(
      includeDisabled
        ? 'SELECT * FROM job_sources WHERE id = ?'
        : 'SELECT * FROM job_sources WHERE id = ? AND enabled = TRUE',
      [id]
    );

    if (rows.length === 0) {
      throw new Error(
        `Job source ${id} was not found or is not enabled`
      );
    }

    sources = rows;
  } else {
    const [rows] = await pool.execute(
      'SELECT * FROM job_sources WHERE enabled = TRUE'
    );

    sources = rows;
  }

  const totals = {
    sourceId: sourceId === null ? null : Number(sourceId),
    sourcesChecked: 0,
    discovered: 0,
    duplicates: 0,
    refreshed: 0,
    created: 0,
    published: 0,
    rejected: 0,
    failed: 0,
  };

  for (const source of sources) {
    const stats = await processSource(
      pool,
      source,
      runId,
      dependencies
    );

    totals.sourcesChecked++;
    totals.created += stats.created;
    totals.discovered += stats.discovered;
    totals.duplicates += stats.duplicates;
    totals.refreshed += stats.refreshed;
    totals.published += stats.published;
    totals.rejected += stats.rejected;
    totals.failed += stats.failed;
  }

  return totals;
}

export async function expireStaleJobs(pool) {
  const [result] = await pool.execute(
    `UPDATE job_listings
     SET status = 'expired',
         is_active = FALSE
     WHERE expires_at IS NOT NULL
       AND expires_at < NOW()
       AND status IN ('published', 'approved')`
  );

  return {
    expired: result.affectedRows,
  };
}
