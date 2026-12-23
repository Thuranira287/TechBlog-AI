-- Career pages are catalogued for admin review, but remain disabled until a
-- supported RSS or JSON feed is configured for automated discovery.
INSERT INTO job_sources (
  name,
  base_url,
  source_type,
  feed_url,
  enabled,
  trusted,
  check_interval_minutes
)
SELECT
  seed.name,
  seed.base_url,
  'career_page',
  seed.feed_url,
  FALSE,
  FALSE,
  180
FROM (
  SELECT
    'BrighterMonday Kenya' AS name,
    'https://www.brightermonday.co.ke/jobs' AS base_url,
    'https://www.brightermonday.co.ke/jobs' AS feed_url
  UNION ALL SELECT
    'MyJobMag Kenya',
    'https://www.myjobmag.co.ke/jobs',
    'https://www.myjobmag.co.ke/jobs'
  UNION ALL SELECT
    'Fuzu Kenya',
    'https://www.fuzu.com/kenya/jobs',
    'https://www.fuzu.com/kenya/jobs'
  UNION ALL SELECT
    'Career Point Kenya',
    'https://www.careerpointkenya.co.ke/',
    'https://www.careerpointkenya.co.ke/'
  UNION ALL SELECT
    'Jobs in Kenya',
    'https://www.jobsinkenya.co.ke/',
    'https://www.jobsinkenya.co.ke/'
  UNION ALL SELECT
    'Public Service Commission of Kenya',
    'https://www.publicservice.go.ke/',
    'https://www.publicservice.go.ke/'
  UNION ALL SELECT
    'Kenya Revenue Authority Careers',
    'https://www.kra.go.ke/careers',
    'https://www.kra.go.ke/careers'
  UNION ALL SELECT
    'Jobberman Nigeria',
    'https://www.jobberman.com/',
    'https://www.jobberman.com/'
  UNION ALL SELECT
    'Jobberman Ghana',
    'https://www.jobberman.com.gh/',
    'https://www.jobberman.com.gh/'
  UNION ALL SELECT
    'Careers24 South Africa',
    'https://www.careers24.com/',
    'https://www.careers24.com/'
  UNION ALL SELECT
    'African Development Bank Careers',
    'https://www.afdb.org/en/about-us/careers',
    'https://www.afdb.org/en/about-us/careers'
  UNION ALL SELECT
    'African Union Careers',
    'https://au.int/en/careers',
    'https://au.int/en/careers'
  UNION ALL SELECT
    'ReliefWeb Jobs',
    'https://reliefweb.int/jobs',
    'https://reliefweb.int/jobs'
  UNION ALL SELECT
    'Impactpool Jobs',
    'https://www.impactpool.org/jobs',
    'https://www.impactpool.org/jobs'
  UNION ALL SELECT
    'UN Careers (Africa opportunities)',
    'https://careers.un.org/',
    'https://careers.un.org/'
) AS seed
WHERE NOT EXISTS (
  SELECT 1
  FROM job_sources AS existing
  WHERE BINARY existing.name = BINARY seed.name
     OR BINARY existing.base_url = BINARY seed.base_url
);
