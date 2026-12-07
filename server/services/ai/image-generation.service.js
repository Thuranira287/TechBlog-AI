
const DEFAULT_TIMEOUT_MS = parseInt(
  process.env.IMAGE_GENERATION_TIMEOUT_MS || '90000',
  10
);

const DEFAULT_MAX_RETRIES = parseInt(
  process.env.IMAGE_GENERATION_MAX_RETRIES || '2',
  10
);

const HF_DEFAULT_TIMEOUT_MS = parseInt(
  process.env.HUGGINGFACE_TIMEOUT_MS || '240000',
  10
);

class ImageGenerationError extends Error {
  constructor(message, { retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'ImageGenerationError';
    this.retryable = retryable;
    this.cause = cause;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status < 600);
}

function roundToMultipleOf32(n) {
  const rounded = Math.round(Number(n || 1024) / 32) * 32;
  return Math.min(2048, Math.max(512, rounded));
}

function createHeaders() {
  const headers = {
    'Content-Type': 'application/json',
  };

  const token =
    process.env.HUGGINGFACE_API_TOKEN ||
    process.env.HF_TOKEN;

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new ImageGenerationError(
        'Hugging Face request timed out',
        { retryable: true, cause: error }
      );
    }

    throw new ImageGenerationError(
      `Hugging Face network error: ${error.message}`,
      { retryable: true, cause: error }
    );
  } finally {
    clearTimeout(timeout);
  }
}


async function generateWithHuggingFace({
  prompt,
  width,
  height,
  timeoutMs,
}) {
  const baseUrl = (
    process.env.HUGGINGFACE_SPACE_URL ||
    'https://mrfakename-z-image-turbo.hf.space'
  ).replace(/\/+$/, '');

  const requestTimeout = Math.max(
    timeoutMs || DEFAULT_TIMEOUT_MS,
    HF_DEFAULT_TIMEOUT_MS
  );

  const imageWidth = roundToMultipleOf32(width || 1280);
  const imageHeight = roundToMultipleOf32(height || 720);

  const steps = Math.min(
    20,
    Math.max(1, Number(process.env.HUGGINGFACE_INFERENCE_STEPS || 9))
  );

  const headers = createHeaders();

  // Submit generation job using the verified Gradio endpoint.
  const submitResponse = await fetchWithTimeout(
    `${baseUrl}/gradio_api/call/generate_image`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        data: [
          prompt,
          imageHeight,
          imageWidth,
          steps,
          42,
          true,
        ],
      }),
    },
    requestTimeout
  );

  if (!submitResponse.ok) {
    const errorText = await submitResponse.text().catch(() => '');

    throw new ImageGenerationError(
      `Hugging Face submission failed: HTTP ${submitResponse.status} ${errorText.slice(0, 300)}`,
      { retryable: isRetryableStatus(submitResponse.status) }
    );
  }

  const submitData = await submitResponse.json();
  const eventId = submitData.event_id;

  if (!eventId) {
    throw new ImageGenerationError(
      'Hugging Face returned no event_id',
      { retryable: true }
    );
  }

  console.log(`[ImageGeneration] Hugging Face job submitted: ${eventId}`);

  // Retrieve the completed generation event.
  const resultResponse = await fetchWithTimeout(
    `${baseUrl}/gradio_api/call/generate_image/${encodeURIComponent(eventId)}`,
    {
      method: 'GET',
      headers: {
        ...headers,
        Accept: 'text/event-stream',
      },
    },
    requestTimeout
  );

  if (!resultResponse.ok) {
    const errorText = await resultResponse.text().catch(() => '');

    throw new ImageGenerationError(
      `Hugging Face result failed: HTTP ${resultResponse.status} ${errorText.slice(0, 300)}`,
      { retryable: isRetryableStatus(resultResponse.status) }
    );
  }

  const streamText = await resultResponse.text();

  let currentEvent = '';
  let completedData = null;
  let streamError = null;

  for (const line of streamText.split(/\r?\n/)) {
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
      continue;
    }

    if (!line.startsWith('data:')) continue;

    const rawData = line.slice(5).trim();

    if (currentEvent === 'complete') {
      try {
        completedData = JSON.parse(rawData);
      } catch {
        streamError = 'Invalid completed image response';
      }
    }

    if (currentEvent === 'error') {
      streamError = rawData || 'Hugging Face image generation failed';
    }
  }

  if (streamError) {
    throw new ImageGenerationError(
      `Hugging Face generation error: ${streamError}`,
      { retryable: false }
    );
  }

  const image = Array.isArray(completedData)
    ? completedData[0]
    : null;

  if (!image || (!image.url && !image.path)) {
    throw new ImageGenerationError(
      'Hugging Face returned no generated image URL or path',
      { retryable: true }
    );
  }

  const imageUrl = image.url
    ? new URL(image.url, baseUrl).toString()
    : `${baseUrl}/gradio_api/file=${image.path}`;

  console.log('[ImageGeneration] Hugging Face image generated successfully');

  return {
    url: imageUrl,
    width: imageWidth,
    height: imageHeight,
  };
}

async function generateWithFalAi({
  prompt,
  negativePrompt,
  width,
  height,
  timeoutMs,
  maxRetries,
}) {
  const apiKey = process.env.IMAGE_GENERATION_API_KEY;

  if (!apiKey) {
    throw new ImageGenerationError(
      'IMAGE_GENERATION_API_KEY is not configured on the server',
      { retryable: false }
    );
  }

  const model = process.env.IMAGE_GENERATION_MODEL || 'fal-ai/flux/dev';
  const endpoint = `https://fal.run/${model}`;

  const body = {
    prompt,
    image_size: {
      width: roundToMultipleOf32(width || 1280),
      height: roundToMultipleOf32(height || 720),
    },
    num_images: 1,
    output_format: 'jpeg',
    enable_safety_checker: true,
  };

  if (negativePrompt) {
    body.negative_prompt = negativePrompt;
  }

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      timeoutMs
    );

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const retryable = isRetryableStatus(response.status);

        console.error(
          `[ImageGeneration] fal.ai HTTP ${response.status}: ${bodyText.slice(0, 300)}`
        );

        if (!retryable || attempt === maxRetries) {
          throw new ImageGenerationError(
            `fal.ai returned HTTP ${response.status}`,
            { retryable }
          );
        }

        lastError = new ImageGenerationError(
          `fal.ai HTTP ${response.status}`,
          { retryable: true }
        );

        await sleep(2 ** attempt * 1500);
        continue;
      }

      const data = await response.json();
      const image = (data.images || [])[0];

      if (!image?.url) {
        throw new ImageGenerationError(
          'fal.ai response contained no image',
          { retryable: false }
        );
      }

      if (data.has_nsfw_concepts?.[0]) {
        throw new ImageGenerationError(
          'fal.ai flagged the generated image as NSFW',
          { retryable: false }
        );
      }

      return {
        url: image.url,
        width: image.width || body.image_size.width,
        height: image.height || body.image_size.height,
      };
    } catch (error) {
      clearTimeout(timeout);

      if (error instanceof ImageGenerationError && !error.retryable) {
        throw error;
      }

      if (error.name === 'AbortError' || error.name === 'TypeError') {
        if (attempt < maxRetries) {
          lastError = error;
          await sleep(2 ** attempt * 1500);
          continue;
        }

        throw new ImageGenerationError(
          'fal.ai request failed or timed out',
          { retryable: true, cause: error }
        );
      }

      throw error;
    }
  }

  throw lastError || new ImageGenerationError(
    'fal.ai call failed after retries',
    { retryable: true }
  );
}

const PROVIDERS = {
  fal: generateWithFalAi,
  falai: generateWithFalAi,
  huggingface: generateWithHuggingFace,
  hf: generateWithHuggingFace,
};

export async function generateImage({
  prompt,
  negativePrompt,
  width,
  height,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
}) {
  if (process.env.IMAGE_GENERATION_ENABLED !== 'true') {
    throw new ImageGenerationError(
      'Image generation is disabled (IMAGE_GENERATION_ENABLED != true)',
      { retryable: false }
    );
  }

  const providerName = (
    process.env.IMAGE_GENERATION_PROVIDER || 'fal'
  ).toLowerCase();

  const provider = PROVIDERS[providerName];

  if (!provider) {
    throw new ImageGenerationError(
      `Unknown IMAGE_GENERATION_PROVIDER "${providerName}" - supported: ${Object.keys(PROVIDERS).join(', ')}`,
      { retryable: false }
    );
  }

  if (!prompt || prompt.trim().length < 10) {
    throw new ImageGenerationError(
      'Image prompt is missing or too short',
      { retryable: false }
    );
  }

  return provider({
    prompt,
    negativePrompt,
    width,
    height,
    timeoutMs,
    maxRetries,
  });
}

export { ImageGenerationError };
