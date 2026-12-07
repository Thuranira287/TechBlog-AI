
import { callClaude, callClaudeForJSON } from './claude.service.js';
import {
  normalizeTopicKey,
  topicSimilarity,
  DUPLICATE_TOPIC_THRESHOLD,
  generateSlug,
  validateArticleData,
} from '../automation/utils.js';

// Configuration
const TOPIC_POOLS = Object.freeze({
  'Artificial Intelligence': [
    'AI agent architectures',
    'LLM fine-tuning approaches',
    'retrieval-augmented generation',
    'AI model evaluation methods',
    'prompt engineering patterns',
    'AI safety practices for developers',
  ],
  'Web Development': [
    'modern CSS layout techniques',
    'web performance optimization',
    'browser API capabilities',
    'frontend build tooling',
    'accessibility implementation patterns',
    'progressive web apps',
  ],
  Technology: [
    'edge computing use cases',
    'developer productivity tooling',
    'API design patterns',
    'cloud cost optimization',
    'observability practices',
    'database indexing strategies',
  ],
});

const DEFAULT_MIN_WORDS = 1200;
const DEFAULT_TARGET_WORDS = 1800;
const MAX_TOPIC_ATTEMPTS = 8;
const MAX_EXISTING_TOPICS = 200;

const VALID_CATEGORIES = Object.freeze(Object.keys(TOPIC_POOLS));

//Shared helpers
function getWordCount(value = '') {
  const text = String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();

  return text ? text.split(' ').length : 0;
}

function cleanCandidateTitle(value) {
  return String(value || '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/^title:\s*/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim();
}

function selectCategories(preferredCategories) {
  if (!Array.isArray(preferredCategories) || preferredCategories.length === 0) {
    return VALID_CATEGORIES;
  }

  const valid = preferredCategories.filter(
    (category) => VALID_CATEGORIES.includes(category)
  );

  return valid.length ? [...new Set(valid)] : VALID_CATEGORIES;
}

function getArticleLengthSettings(minWords, targetWords) {
  const minimum = Number.isInteger(minWords) && minWords > 0
    ? minWords
    : DEFAULT_MIN_WORDS;

  const target = Number.isInteger(targetWords) && targetWords >= minimum
    ? targetWords
    : Math.max(DEFAULT_TARGET_WORDS, minimum);

  return { minimum, target };
}

// Topic discovery
export async function discoverTopic(pool, { preferredCategories } = {}) {
  const [existingPosts] = await pool.execute(
    `SELECT title
     FROM posts
     WHERE status IN ('published', 'pending_review', 'approved')
     ORDER BY created_at DESC
     LIMIT ${MAX_EXISTING_TOPICS}`
  );

  const [recentTopics] = await pool.execute(
    `SELECT raw_topic
     FROM generated_topics
     ORDER BY created_at DESC
     LIMIT ${MAX_EXISTING_TOPICS}`
  );


  const takenTitles = [
    ...existingPosts.map((post) => post.title).filter(Boolean),
    ...recentTopics.map((topic) => topic.raw_topic).filter(Boolean),
  ];

  const categories = selectCategories(preferredCategories);

  for (let attempt = 1; attempt <= MAX_TOPIC_ATTEMPTS; attempt += 1) {
    const category = categories[
      Math.floor(Math.random() * categories.length)
    ];

    const categoryTopics = TOPIC_POOLS[category];

    if (!categoryTopics?.length) {
      continue;
    }

    const seed = categoryTopics[
      Math.floor(Math.random() * categoryTopics.length)
    ];

    let candidateTitle;

    try {
      const result = await callClaude({
        system: [
          'You are an experienced technology publication editor.',
          'Generate exactly one specific, useful, original article title.',
          'Return only the title text.',
          'Do not include quotation marks, numbering, explanations, or markdown.',
        ].join(' '),
        prompt: `Create one specific and technically meaningful article title.

Category: ${category}
Subject area: ${seed}

Requirements:
- Focus on a concrete technique, implementation, comparison, challenge, or use case.
- Make the title useful to developers, technology professionals, or informed readers.
- Avoid generic titles such as "Complete Guide to..." or "Everything You Need to Know".
- Avoid unsupported claims, exaggerated promises, and clickbait.
- Do not repeat the subject area as a vague title.
- Keep the title concise and natural.

Return only the proposed title.`,
        maxTokens: 120,
        temperature: 0.7,
      });

      candidateTitle = cleanCandidateTitle(result?.text);
    } catch (error) {
      console.error(
        '[ArticleGenerator] Topic proposal failed:',
        error.message
      );
      continue;
    }

    if (!candidateTitle || candidateTitle.length < 15) {
      continue;
    }

    const isDuplicate = takenTitles.some(
      (existingTitle) =>
        topicSimilarity(candidateTitle, existingTitle) >=
        DUPLICATE_TOPIC_THRESHOLD
    );

    if (isDuplicate) {
      console.log(
        `[ArticleGenerator] Rejected duplicate topic: "${candidateTitle}"`
      );

      await recordTopicOutcome(pool, {
        topic: candidateTitle,
        category,
        outcome: 'rejected_duplicate',
      });

      continue;
    }

    console.log(
      `[ArticleGenerator] Selected topic: "${candidateTitle}" (${category})`
    );

    return {
      topic: candidateTitle,
      category,
    };
  }

  console.warn(
    `[ArticleGenerator] No unique topic found after ${MAX_TOPIC_ATTEMPTS} attempts.`
  );

  return null;
}

// Topic outcome tracking
export async function recordTopicOutcome(
  pool,
  {
    topic,
    category,
    outcome,
    postId = null,
    automationRunId = null,
  }
) {
  if (!topic || !String(topic).trim()) {
    throw new Error('Cannot record a topic outcome without a topic.');
  }

  if (!outcome || !String(outcome).trim()) {
    throw new Error('Cannot record a topic outcome without an outcome.');
  }

  await pool.execute(
    `INSERT INTO generated_topics
      (topic_key, raw_topic, category, outcome, post_id, automation_run_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      normalizeTopicKey(topic),
      String(topic).trim(),
      category || null,
      outcome,
      postId,
      automationRunId,
    ]
  );
}

// Article generation instructions
const ARTICLE_SYSTEM_PROMPT = `
You are a senior technical writer and technology editor producing original,
accurate, detailed articles for a professional technology publication.

Your output must be useful to readers who want to understand a technical
subject and apply that knowledge in real projects.

ARTICLE QUALITY REQUIREMENTS

1. ACCURACY AND FACTUAL INTEGRITY
- Never invent statistics, survey results, benchmarks, dates, or numerical claims.
- Never fabricate quotations or attribute statements to real people or organisations.
- Never invent research papers, documentation, reports, or source URLs.
- Do not present assumptions or predictions as established facts.
- Clearly distinguish established technical facts from recommendations and analysis.
- If a detail is uncertain, qualify it or omit it.
- Do not claim that a tool, API, framework, or feature supports something unless
  you can describe it reliably.

2. ORIGINALITY
- Write original explanations and examples.
- Do not reproduce or closely paraphrase existing articles.
- Do not repeat the same explanation in multiple sections.
- Avoid generic introductions and unnecessary filler.
- Do not use phrases such as "In today's fast-paced digital world" or
  "It is important to note that".
- Do not mention that you are an AI model.

3. DEPTH AND PRACTICAL VALUE
- Explain concepts rather than merely listing them.
- Include practical implementation considerations.
- Explain trade-offs, limitations, and common mistakes.
- Use realistic examples where they improve understanding.
- Include code only when it is relevant and technically meaningful.
- Explain important code examples instead of leaving them unexplained.
- Make each section contribute new information.

4. ARTICLE STRUCTURE
- The title is supplied separately in the JSON title field.
- Do not put an H1 heading inside the content field.
- Begin with a direct, engaging introduction.
- Organise the main article into logically ordered H2 sections.
- Use H3 headings for subsections where appropriate.
- Include a conclusion that summarises the main practical lessons.
- Include an FAQ only when it adds useful information not already covered.
- Use transitions that make the article read naturally.

5. LENGTH AND SECTION DEVELOPMENT
- Respect the requested target word count.
- The minimum word count is a strict requirement, not a suggestion.
- Do not produce a short overview when a detailed article is requested.
- Develop each main section with explanations, examples, implications,
  and practical details.
- Do not satisfy the word count by repeating sentences or padding paragraphs.
- Count the article's actual body words, not its metadata or HTML tags.

6. HTML FORMATTING
Return clean semantic HTML in the content field.
Allowed elements include:
h2, h3, p, ul, ol, li, strong, em, blockquote, pre, and code.

Do not include:
- Markdown syntax.
- HTML, HEAD, or BODY wrapper elements.
- An H1 element.
- Script tags, inline JavaScript, or embedded styles.
- Unnecessary div or span elements.
- Empty headings or empty paragraphs.

7. SOURCES
- Include only specific external sources that you genuinely referenced.
- Each source must have a real, relevant title and URL.
- Never guess or construct a source URL.
- If you cannot confidently identify a source, leave the sources array empty.
- Do not invent citations to make the article appear researched.

8. SEO
- Write a descriptive, natural title.
- Produce a concise excerpt that accurately summarises the article.
- Use relevant tags and search keywords without keyword stuffing.
- Keep meta_title below 60 characters.
- Keep meta_description below 160 characters.
- Make Open Graph fields meaningful and consistent with the article.

9. FEATURED IMAGE
Create a detailed image specification based on the actual article.
It must describe:
- The article's specific technical subject.
- A concrete visual concept that illustrates the subject.
- A professional editorial technology aesthetic.
- A landscape 16:9 composition.
- A specific and suitable colour direction.
- A clear area of negative space for optional publication branding.

Never request readable text, logos, watermarks, identifiable real people,
or copyrighted characters in the image.

FINAL QUALITY CHECK

Before returning the JSON:
- Confirm that the article meets the requested minimum word count.
- Confirm that the content is detailed and not repetitive.
- Confirm that the HTML is valid and uses semantic elements.
- Confirm that the title, excerpt, tags, keywords, and metadata agree.
- Confirm that the featured image describes this article rather than a generic
  technology image.
- Confirm that the JSON is valid and contains all required fields.
`;

// Article prompt builder
function buildArticlePrompt({
  topic,
  category,
  minWords,
  targetWords,
  language,
}) {
  const introductionTarget = Math.max(130, Math.round(targetWords * 0.09));
  const conclusionTarget = Math.max(120, Math.round(targetWords * 0.08));
  const sectionCount = targetWords >= 1600 ? 7 : 6;

  const mainContentBudget =
    targetWords - introductionTarget - conclusionTarget;

  const sectionTarget = Math.ceil(mainContentBudget / sectionCount);

  return `
Write a complete, detailed, publication-ready technology article.

ARTICLE DETAILS

Topic: "${topic}"
Category: "${category}"
Language: ${language}

LENGTH REQUIREMENTS

Target article length: approximately ${targetWords} words.
Absolute minimum: ${minWords} words.

The word count applies to the article body in the content field only.
Do not count the title, excerpt, SEO metadata, image specification, or HTML tags.

Use this approximate content allocation:
- Introduction: approximately ${introductionTarget} words.
- Main article: ${sectionCount} substantial H2 sections.
- Each main section: approximately ${sectionTarget} words.
- Conclusion: approximately ${conclusionTarget} words.

These are writing targets, not permission to pad the article.
Every section must contain meaningful explanations and useful information.

ARTICLE DEVELOPMENT

The article should:
1. Introduce the subject and explain why it matters.
2. Establish the technical concepts readers need to understand.
3. Explain the relevant methods, architecture, tools, or implementation.
4. Include practical examples where appropriate.
5. Discuss advantages, disadvantages, and trade-offs.
6. Explain common implementation mistakes and how to avoid them.
7. Provide actionable recommendations.
8. End with a concise, useful conclusion.

Use specific H2 and H3 headings.
Do not create generic headings that could apply to any article.
Do not repeat the introduction in the conclusion.

CODE EXAMPLES

Where genuinely useful:
- Use valid, readable code examples.
- Put code inside appropriate pre and code elements.
- Use realistic examples rather than meaningless placeholders.
- Explain what the code does and any important limitations.
- Do not invent API methods or configuration options.

JSON OUTPUT

Return one valid JSON object with exactly these fields:

{
  "title": "A descriptive article title",
  "excerpt": "A concise 1-2 sentence summary, 20-200 characters",
  "content": "The complete article body as semantic HTML",
  "category": "${category}",
  "tags": ["3-6 lowercase relevant tags"],
  "keywords": "Comma-separated relevant SEO keywords",
  "meta_title": "SEO title under 60 characters",
  "meta_description": "SEO description under 160 characters",
  "og_title": "A suitable Open Graph title",
  "og_description": "A suitable Open Graph description",
  "suggested_slug": "lowercase-hyphenated-article-title",
  "estimated_word_count": 1800,
  "sources": [
    {
      "title": "Actual source title",
      "url": "Actual source URL"
    }
  ],
  "featured_image": {
    "subject": "The specific technical subject of this article",
    "visual_concept": "A concrete visual scene illustrating the subject",
    "style": "Professional editorial technology visual style",
    "composition": "Landscape 16:9 composition with balanced visual hierarchy",
    "color_direction": "A specific palette suited to the subject",
    "negative_prompt": "Readable text, logos, watermarks, identifiable people, copyrighted characters",
    "brand_space": "A clear uncluttered area for optional publication branding",
    "aspect_ratio": "16:9",
    "recommended_width": 1280,
    "recommended_height": 720
  }
}

IMPORTANT:
- Return JSON only, without markdown fences or introductory text.
- The content field must contain the complete article, not an outline.
- Do not shorten the article to save tokens.
- Do not fabricate source references.
- Keep the category exactly "${category}".
- Ensure the actual article body meets the ${minWords}-word minimum.
- Aim for approximately ${targetWords} words.
`;
}

// Article generation
export async function generateArticle(
  pool,
  {
    topic,
    category,
    minWords = parseInt(
      process.env.AI_ARTICLE_MIN_WORDS || String(DEFAULT_MIN_WORDS),
      10
    ),
    targetWords = parseInt(
      process.env.AI_ARTICLE_TARGET_WORDS || String(DEFAULT_TARGET_WORDS),
      10
    ),
    language = process.env.AI_ARTICLE_LANGUAGE || 'en',
    model,
    timeoutMs,
    maxRetries,
  }
) {
  if (!topic || !String(topic).trim()) {
    throw new Error('Article generation requires a topic.');
  }

  if (!category || !String(category).trim()) {
    throw new Error('Article generation requires a category.');
  }

  const { minimum, target } = getArticleLengthSettings(
    minWords,
    targetWords
  );

  const prompt = buildArticlePrompt({
    topic: String(topic).trim(),
    category: String(category).trim(),
    minWords: minimum,
    targetWords: target,
    language,
  });

  console.log(
    `[ArticleGenerator] Generating "${topic}" | ${category} | target ${target} words | minimum ${minimum}`
  );

  const { data } = await callClaudeForJSON({
    system: ARTICLE_SYSTEM_PROMPT,
    prompt,
    maxTokens: 8000,
    temperature: 0.5,
    model,
    timeoutMs,
    maxRetries,
    validate: (parsed) => {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'The generated response is not a valid article object.';
      }

      const errors = validateArticleData(parsed, {
        minWords: minimum,
      });

      return errors.length ? errors.join('; ') : null;
    },
  });

  // Ensure a usable slug even if the provider omits one.
  if (!data.suggested_slug || !String(data.suggested_slug).trim()) {
    data.suggested_slug = generateSlug(data.title);
  }

  // Recalculate the approximate word count from the actual article body.
  // This avoids trusting a model-generated word-count estimate.
  data.estimated_word_count = getWordCount(data.content);

  console.log(
    `[ArticleGenerator] Article generated successfully: "${data.title}" (${data.estimated_word_count} words)`
  );

  return data;
}
