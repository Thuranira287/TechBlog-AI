const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function getPositiveIntegerEnv(name, fallback, {
  min = 1,
  max = 300000,
} = {}) {
  const raw = process.env[name];

  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }

  const value = Number(raw);

  if (
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    console.warn(
      `[AI] Invalid ${name}; using default value ${fallback}.`
    );

    return fallback;
  }

  return value;
}

const DEFAULT_TIMEOUT_MS = getPositiveIntegerEnv(
  'AI_API_TIMEOUT_MS',
  60000,
  { min: 1000, max: 300000 }
);

const DEFAULT_MAX_RETRIES = getPositiveIntegerEnv(
  'AI_API_MAX_RETRIES',
  2,
  { min: 0, max: 5 }
);

const DEFAULT_MIN_REQUEST_INTERVAL_MS = getPositiveIntegerEnv(
  'AI_MIN_REQUEST_INTERVAL_MS',
  7000,
  { min: 0, max: 120000 }
);

const DEFAULT_MAX_RETRY_WAIT_MS = getPositiveIntegerEnv(
  'AI_MAX_RETRY_WAIT_MS',
  60000,
  { min: 1000, max: 300000 }
);

let requestQueue = Promise.resolve();
let nextRequestAt = 0;

async function waitForRequestSlot() {
  let release;

  const previous = requestQueue;

  requestQueue = new Promise((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    const waitMs = Math.max(0, nextRequestAt - Date.now());

    if (waitMs > 0) {
      await sleep(waitMs);
    }

    nextRequestAt = Date.now() + DEFAULT_MIN_REQUEST_INTERVAL_MS;
  } finally {
    release();
  }
}
class ClaudeServiceError extends Error {
  constructor(message, { retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'ClaudeServiceError';
    this.retryable = retryable;
    this.cause = cause;
  }
}

function getProvider() {
  const provider = (process.env.AI_PROVIDER || 'anthropic').trim().toLowerCase();

  if (!['anthropic', 'gemini'].includes(provider)) {
    throw new ClaudeServiceError(
      `Unsupported AI_PROVIDER: ${provider}`,
      { retryable: false }
    );
  }

  return provider;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getBackoffDelayMs(attempt) {
  return Math.min(
    DEFAULT_MAX_RETRY_WAIT_MS,
    1000 * (2 ** attempt)
  );
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

function getRetryDelayMs(response, responseText, attempt) {
  const retryAfter = response.headers.get('retry-after');

  if (retryAfter) {
    const seconds = Number(retryAfter);

    if (Number.isFinite(seconds)) {
      return Math.max(0, seconds * 1000);
    }

    const retryDate = Date.parse(retryAfter);

    if (!Number.isNaN(retryDate)) {
      return Math.max(0, retryDate - Date.now());
    }
  }

  try {
    const parsed = JSON.parse(responseText);
    const details = parsed.error?.details || [];

    for (const detail of details) {
      if (typeof detail.retryDelay === 'string') {
        const match = detail.retryDelay.match(/^([\d.]+)s$/);

        if (match) {
          return Math.ceil(Number(match[1]) * 1000);
        }
      }
    }
  } catch {
    // Continue to inspect the textual error.
  }

  const match = responseText.match(/retry in\s+([\d.]+)\s*s/i);

  if (match) {
    return Math.ceil(Number(match[1]) * 1000);
  }

  if (response.status >= 500 || response.status === 408) {
  return Math.min(
    DEFAULT_MAX_RETRY_WAIT_MS, 2000 * (2 ** attempt));
  }

  return null;
}

async function requestWithRetry({
  provider,
  url,
  headers,
  body,
  timeoutMs,
  maxRetries,
}) {
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let controller;
    let timeout;

    try {
      // Queue waiting must not consume the API request timeout.
      await waitForRequestSlot();

      controller = new AbortController();
      timeout = setTimeout(
        () => controller.abort(),
        timeoutMs
      );

      const response = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify(body),
      });

      const responseText = await response.text();
      clearTimeout(timeout);
      timeout = null;

      if (!response.ok) {
        let providerMessage = responseText.slice(0, 500);

        try {
          const parsed = JSON.parse(responseText);

          providerMessage =
            parsed.error?.message ||
            parsed.message ||
            providerMessage;
        } catch {
          // Keep safely truncated response text.
        }

        const retryable = isRetryableStatus(response.status);

        console.error(
          `[${provider}] HTTP ${response.status} ` +
          `(attempt ${attempt + 1}/${maxRetries + 1}): ` +
          providerMessage.slice(0, 300)
        );

        if (!retryable || attempt === maxRetries) {
          throw new ClaudeServiceError(
            `${provider} API returned HTTP ${response.status}: ${providerMessage}`,
            { retryable }
          );
        }

        const retryDelayMs = getRetryDelayMs(
          response,
          responseText,
          attempt
        );

        if (response.status === 429 && retryDelayMs === null) {
          throw new ClaudeServiceError(
            `${provider} rate limit reached. Retry in a later run.`,
            { retryable: true }
          );
        }

        if (
          retryDelayMs === null ||
          retryDelayMs > DEFAULT_MAX_RETRY_WAIT_MS
        ) {
          throw new ClaudeServiceError(
            `${provider} temporarily unavailable. Retry in a later run.`,
            { retryable: true }
          );
        }

        console.warn(
          `[${provider}] Waiting ${(retryDelayMs / 1000).toFixed(1)}s before retry`
        );

        lastError = new ClaudeServiceError(
          `${provider} API returned HTTP ${response.status}`,
          { retryable: true }
        );

        await sleep(retryDelayMs);
        continue;
      }

      try {
        return JSON.parse(responseText);
      } catch (error) {
        throw new ClaudeServiceError(
          `${provider} API returned invalid JSON`,
          { retryable: false, cause: error }
        );
      }
    } catch (error) {
      if (error instanceof ClaudeServiceError) {
        if (!error.retryable || attempt === maxRetries) {
          throw error;
        }

        lastError = error;
        await sleep(getBackoffDelayMs(attempt));
        continue;
      }

      const isAbort = error.name === 'AbortError';
      const isNetwork = error.name === 'TypeError';

      if ((isAbort || isNetwork) && attempt < maxRetries) {
        console.warn(
          `[${provider}] ${isAbort ? 'Timeout' : 'Network error'} ` +
          `(attempt ${attempt + 1}/${maxRetries + 1}), retrying...`
        );

        lastError = error;
        await sleep(getBackoffDelayMs(attempt));
        continue;
      }

      if (isAbort) {
        throw new ClaudeServiceError(
          `${provider} API request timed out`,
          { retryable: true, cause: error }
        );
      }

      if (isNetwork) {
        throw new ClaudeServiceError(
          `${provider} API network error`,
          { retryable: true, cause: error }
        );
      }

      throw error;
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  throw lastError || new ClaudeServiceError(
    `${provider} API call failed after retries`,
    { retryable: true }
  );
}

async function callAnthropic({
  system,
  prompt,
  maxTokens,
  temperature,
  model,
  timeoutMs,
  maxRetries,
}) {
  const apiKey = process.env.ANTHROPIC_API_KEY;

  if (!apiKey) {
    throw new ClaudeServiceError(
      'ANTHROPIC_API_KEY is not configured',
      { retryable: false }
    );
  }

  const selectedModel =
    model && !model.startsWith('gemini-')
      ? model
      : process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929';

  const data = await requestWithRetry({
    provider: 'Anthropic',
    url: ANTHROPIC_API_URL,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: {
      model: selectedModel,
      max_tokens: maxTokens,
      temperature,
      system,
      messages: [{ role: 'user', content: prompt }],
    },
    timeoutMs,
    maxRetries,
  });

  const textBlock = (data.content || []).find(
    (block) => block.type === 'text'
  );

  if (!textBlock?.text) {
    throw new ClaudeServiceError(
      'Anthropic response contained no text block',
      { retryable: false }
    );
  }

  return {
    text: textBlock.text,
    model: data.model,
    stopReason: data.stop_reason,
    usage: data.usage || {},
  };
}

async function callGemini({
  system,
  prompt,
  maxTokens,
  temperature,
  model,
  timeoutMs,
  maxRetries,
  responseMimeType,
}) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new ClaudeServiceError(
      'GEMINI_API_KEY is not configured',
      { retryable: false }
    );
  }

  const selectedModel =
    model && !model.startsWith('claude-')
      ? model
      : process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const url =
    `${GEMINI_API_BASE}/${encodeURIComponent(selectedModel)}:generateContent`;

  const generationConfig = {
    maxOutputTokens: maxTokens,
    temperature,
  };

  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }

  const requestBody = {
    systemInstruction: {
      parts: [{ text: system || 'You are a helpful assistant.' }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig,
  };

  const data = await requestWithRetry({
    provider: 'Gemini',
    url,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: requestBody,
    timeoutMs,
    maxRetries,
  });

  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((part) => typeof part.text === 'string')
    .map((part) => part.text)
    .join('');

  if (!text) {
    const reason =
      data.promptFeedback?.blockReason ||
      candidate?.finishReason ||
      'No text returned';

    throw new ClaudeServiceError(
      `Gemini response contained no usable text: ${reason}`,
      { retryable: false }
    );
  }

  return {
    text,
    model: data.modelVersion || selectedModel,
    stopReason: candidate.finishReason || null,
    usage: data.usageMetadata || {},
  };
}

export async function callClaude({
  system,
  prompt,
  maxTokens = 4096,
  temperature = 0.7,
  model,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  responseMimeType,
}) {
  const provider = getProvider();

  const options = {
    system,
    prompt,
    maxTokens,
    temperature,
    model,
    timeoutMs,
    maxRetries,
    responseMimeType,
  };

  if (provider === 'gemini') {
    return callGemini(options);
  }

  return callAnthropic(options);
}

export async function callClaudeForJSON(opts) {
  const { validate, ...aiOpts } = opts;

  const jsonSystemSuffix = `
IMPORTANT: Respond with ONLY a single valid JSON object.
No markdown code fences, no preamble, no explanation before or after.
The response must be parseable by JSON.parse() as-is.`;

  const result = await callClaude({
    ...aiOpts,
    system: `${aiOpts.system || ''}\n${jsonSystemSuffix}`,
    responseMimeType: 'application/json',
  });

  let cleaned = result.text.trim();

  cleaned = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  let parsed;

  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new ClaudeServiceError(
      `AI provider did not return valid JSON: ${error.message}`,
      { retryable: false }
    );
  }

  if (validate) {
    const validationError = validate(parsed);

    if (validationError) {
      throw new ClaudeServiceError(
        `AI JSON failed validation: ${validationError}`,
        { retryable: false }
      );
    }
  }

  return {
    data: parsed,
    model: result.model,
    usage: result.usage,
  };
}

export { ClaudeServiceError };
