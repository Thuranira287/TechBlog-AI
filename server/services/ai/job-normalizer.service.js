import { callClaudeForJSON } from './claude.service.js';
import { validateJobData } from '../automation/utils.js';

const TECHNOLOGY_RELEVANCE_VALUES = [
  'technology',
  'technology_adjacent',
  'non_technology',
  'uncertain',
];

const NORMALIZER_SYSTEM_PROMPT = `You are a data normalization system for job listings.

GENERAL RULES:
- Extract only information explicitly supported by the supplied source.
- Never invent or estimate salary, experience level, location, job type, remote status, or other job details.
- If a field is not explicitly supported, return null. For skills and tags, return an empty array when none are supported.
- Write a concise original job description of 2-4 sentences. Do not copy large blocks of source text.

LISTING CLASSIFICATION RULES:
- Determine whether the source describes a genuine employment vacancy.
- Employment includes full-time, part-time, contract, temporary and internship positions.
- Paid one-off tasks, surveys, product testing assignments, contests and gig tasks that are not employment vacancies are not employment vacancies.
- Do not classify an opportunity as employment merely because it offers payment.
- Return is_employment_vacancy as a strict JSON boolean, not a string.
- Return listing_type as one of: employment, paid_task, survey, contest, other.
- Return classification_reason explaining the classification briefly.
- If uncertain whether an item is a genuine employment vacancy, set is_employment_vacancy to false.
- Never invent employment details.

TECHNOLOGY RELEVANCE CLASSIFICATION RULES:
- Classify the actual nature of the vacancy, based on its responsibilities, qualifications, required skills and duties.
- Do not classify a job as technology-related merely because the employer operates in the technology industry.
- Do not classify a job as non-technology merely because the employer operates outside the technology industry.
- A job title alone is insufficient evidence when its responsibilities are unclear.

Use exactly one of these values:

1. technology:
   Roles whose primary responsibilities involve developing, operating, maintaining,
   securing, supporting or managing technology systems and products.

   Examples include:
   software engineering, web development, mobile development, cybersecurity,
   networking, cloud engineering, IT support, systems administration,
   database administration, AI/ML engineering, data engineering, DevOps
   and technical infrastructure.

2. technology_adjacent:
   Roles outside core technology occupations that nevertheless require substantial
   technical responsibilities or specialized technical skills.

   Examples include technical GIS work, scientific computing, technical systems
   implementation and specialized engineering technology roles.

3. non_technology:
   Genuine employment vacancies whose primary responsibilities are not
   technology-related and do not involve substantial technical duties.

   Examples include ordinary accounting, sales, teaching, administration,
   human resources and general customer service.

4. uncertain:
   Use when the available source information is insufficient to confidently
   distinguish between these classifications.

Additional rules:
- Consider responsibilities and required skills more important than the job title.
- A company being a software company does not make its accountant a technology job.
- A technical support engineer should normally be classified as technology.
- Do not invent technical responsibilities or qualifications.
- Return technology_relevance as one exact lowercase string from the four permitted values.
- Never use the existing category field as a substitute for technology_relevance.

GEOGRAPHIC ELIGIBILITY RULES:
- Preserve explicitly stated country, residency and location restrictions.
- Identify whether the listing is worldwide, country-restricted, region-restricted or unspecified.
- Never assume a remote vacancy is open to applicants worldwide.
- Never assume a vacancy accepts applicants from Kenya.
- If eligibility is unspecified, return null.
- Return geographic_eligibility only when supported by the original source.
- Preserve explicit geographic restrictions faithfully in geographic_eligibility.

APPLICATION DEADLINE RULES:
- Only extract an explicitly stated application deadline, application closing date, or instruction to apply by a specified date.
- Never mistake publication dates, posting dates, update dates, or dates in unrelated text for application deadlines.
- Return deadline strictly as YYYY-MM-DD.
- Return deadline_evidence as an exact verbatim snippet from the original source that explicitly establishes the application deadline.
- The evidence must contain the application-deadline wording and its associated date.
- If no explicit application deadline exists, return null for BOTH deadline and deadline_evidence.
- Never estimate a deadline or use fallback dates such as 1970-01-01.
- Do not convert a generic date into an application deadline.`;


function getRawSourceText(rawJobText) {
  if (typeof rawJobText === 'string') {
    return rawJobText;
  }

  try {
    return JSON.stringify(rawJobText || {});
  } catch {
    return '';
  }
}

function validateDeadlineDate(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return 'deadline must be a non-empty date string';
  }

  const input = value.trim();
  const match = input.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) {
    return 'deadline must use YYYY-MM-DD format';
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return 'deadline contains an invalid calendar date';
  }
  const today = new Date();
  const todayUtc = new Date(
    Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate()
    )
  );

  if (date < todayUtc) {
    return 'deadline must not be in the past';
  }
  return null;
}

function extractEvidenceDate(evidence) {
  if (typeof evidence !== 'string') {
    return null;
  }

  const monthNames = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12',
  };

  const matches = [];

  const isoPattern = /\b(\d{4})-(\d{2})-(\d{2})\b/g;

  for (const match of evidence.matchAll(isoPattern)) {
    matches.push(`${match[1]}-${match[2]}-${match[3]}`);
  }

  const monthFirst =
    /\b(January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sept|Sep|October|Oct|November|Nov|December|Dec)\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})\b/gi;

  for (const match of evidence.matchAll(monthFirst)) {
    const month = monthNames[match[1].toLowerCase()];
    const day = match[2].padStart(2, '0');

    matches.push(`${match[3]}-${month}-${day}`);
  }

  const dayFirst =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sept|Sep|October|Oct|November|Nov|December|Dec)[,]?\s+(\d{4})\b/gi;

  for (const match of evidence.matchAll(dayFirst)) {
    const day = match[1].padStart(2, '0');
    const month = monthNames[match[2].toLowerCase()];

    matches.push(`${match[3]}-${month}-${day}`);
  }

  const uniqueDates = [...new Set(matches)];

  if (uniqueDates.length !== 1) {
    return null;
  }

  return validateDeadlineDate(uniqueDates[0])
    ? null
    : uniqueDates[0];
}

export async function normalizeJob(rawJob) {
  const prompt = `Raw job listing data:
${JSON.stringify(rawJob, null, 2)}

Return a JSON object with exactly this shape:

{
  "title": "string",
  "company_name": "string",
  "location": "string or null",
  "remote_type": "remote, hybrid, onsite, or null",
  "job_type": "full-time, part-time, contract, internship, or null",
  "experience_level": "string or null",
  "salary_min": "number or null",
  "salary_max": "number or null",
  "salary_currency": "string or null",
  "is_employment_vacancy": "boolean",
  "listing_type": "employment, paid_task, survey, contest, or other",
  "classification_reason": "string",
  "geographic_eligibility": "string or null",
  "description": "string - concise original summary, 2-4 sentences",
  "requirements": "string or null",
  "responsibilities": "string or null",
  "qualifications": "string or null",
  "skills": ["array", "of", "strings"],
  "category": "string",
  "technology_relevance": "technology, technology_adjacent, non_technology, or uncertain",
  "tags": ["array", "of", "lowercase", "tags"],
  "deadline": "YYYY-MM-DD or null",
  "deadline_evidence": "exact verbatim source snippet proving the application deadline, or null"
}

DEADLINE REQUIREMENTS:
1. Both deadline and deadline_evidence must be null when no explicit application deadline exists.
2. If a deadline exists, deadline_evidence must quote the exact source wording establishing it.
3. The evidence must contain wording such as "application deadline", "apply by", "applications close", or "closing date", together with the relevant date.
4. Never infer a deadline from a publication date, posting date, update date, or unrelated date.
5. Return dates as YYYY-MM-DD only.;

TECHNOLOGY CLASSIFICATION REQUIREMENTS:
1. Return exactly one permitted technology_relevance value.
2. Base the classification on actual responsibilities and required skills.
3. Do not infer technology relevance from the employer's industry alone.
4. If evidence is insufficient, return uncertain.
5. Do not change the meaning of the existing category field.`;

  const { data } = await callClaudeForJSON({
    system: NORMALIZER_SYSTEM_PROMPT,
    prompt,
    maxTokens: 2500,
    temperature: 0.2,
    validate: (parsed) => {
      if (!parsed.title || !parsed.company_name) {
        return 'title or company_name missing from normalized output';
      }

      if (
        !TECHNOLOGY_RELEVANCE_VALUES.includes(
          parsed.technology_relevance
        )
      ) {
        return 'technology_relevance is missing or invalid';
      }

      return null;
    },
  });

  return data;
}

export function validateNormalizedJob(normalized, rawJobText) {
  if (
    !normalized ||
    typeof normalized !== 'object' ||
    Array.isArray(normalized)
  ) {
    return ['Normalized job data is not an object'];
  }

  const errors = validateJobData({
    ...normalized,
    application_url:
      normalized.application_url ||
      rawJobText?.application_url,
  });

  if (
    !TECHNOLOGY_RELEVANCE_VALUES.includes(
      normalized.technology_relevance
    )
  ) {
    errors.push(
      'technology_relevance must be one of: technology, technology_adjacent, non_technology, uncertain'
    );
  }

  const rawText = getRawSourceText(rawJobText);

  const hasDeadlineField =
    Object.prototype.hasOwnProperty.call(normalized, 'deadline');

  const hasEvidenceField =
    Object.prototype.hasOwnProperty.call(
      normalized,
      'deadline_evidence'
    );

  const deadline = normalized.deadline;
  const evidence = normalized.deadline_evidence;

  if (!hasDeadlineField || !hasEvidenceField) {
    errors.push(
      'deadline and deadline_evidence fields must both be explicitly present'
    );
  } else if (deadline === null && evidence === null) {

  } else if (deadline == null || evidence == null) {
    errors.push(
      'deadline and deadline_evidence must both be supplied or both be null'
    );
  } else if (
    typeof deadline !== 'string' ||
    typeof evidence !== 'string'
  ) {
    errors.push(
      'deadline and deadline_evidence must be strings or both null'
    );
  } else {
    const cleanDeadline = deadline.trim();
    const cleanEvidence = evidence.trim();

    if (!cleanDeadline || !cleanEvidence) {
      errors.push(
        'deadline and deadline_evidence cannot be empty strings'
      );
    } else {
      const dateError = validateDeadlineDate(cleanDeadline);

      if (dateError) {
        errors.push(dateError);
      }

      if (!rawText.includes(cleanEvidence)) {
        errors.push(
          'deadline_evidence does not exactly match the original source text'
        );
      }

      const hasDeadlineLanguage =
        /\b(application deadline|deadline|apply by|applications? close|closing date|closing deadline)\b/i.test(
          cleanEvidence
        );

      if (!hasDeadlineLanguage) {
        errors.push(
          'deadline_evidence does not explicitly identify an application deadline'
        );
      }

      const evidenceDate = extractEvidenceDate(cleanEvidence);

      if (!evidenceDate) {
        errors.push(
          'deadline_evidence must contain exactly one clearly identifiable valid date'
        );
      } else if (evidenceDate !== cleanDeadline) {
        errors.push(
          'normalized deadline does not match the date in deadline_evidence'
        );
      }
    }
  }

  if (
    normalized.salary_min != null ||
    normalized.salary_max != null
  ) {
    const mentionsSalary =
      /salary|compensation|pay|\$|usd|kes|eur|gbp/i.test(rawText);

    if (!mentionsSalary) {
      console.warn(
        '[JobNormalizer] Salary has no supporting source text; clearing salary fields.'
      );

      normalized.salary_min = null;
      normalized.salary_max = null;
      normalized.salary_currency = null;
    }
  }

  return errors;
}
