
const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const DEFAULT_TIMEOUT_MS = parseInt(process.env.AI_API_TIMEOUT_MS || '60000', 10);
const DEFAULT_MAX_RETRIES = parseInt(process.env.AI_API_MAX_RETRIES || '2', 10);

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

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify(body),
      });

      const responseText = await response.text();

      if (!response.ok) {
        let providerMessage = responseText.slice(0, 500);

        try {
          const parsed = JSON.parse(responseText);
          providerMessage =
            parsed.error?.message ||
            parsed.message ||
            providerMessage;
        } catch {
          // Keep the safely truncated response text.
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

        lastError = new ClaudeServiceError(
          `${provider} API returned HTTP ${response.status}`,
          { retryable: true }
        );

        await sleep(2 ** attempt * 1000);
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
        await sleep(2 ** attempt * 1000);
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
        await sleep(2 ** attempt * 1000);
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
      clearTimeout(timeout);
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
