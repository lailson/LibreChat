import { logger } from '@librechat/data-schemas';
import { CohereConstants } from 'librechat-data-provider';

/**
 * Extracts a valid OpenAI baseURL from a given string, matching "url/v1," followed by an optional suffix.
 * The suffix can be one of several predefined values (e.g., 'openai', 'azure-openai', etc.),
 * accommodating different proxy patterns like Cloudflare, LiteLLM, etc.
 * Returns the original URL if no valid pattern is found.
 *
 * Examples:
 * - `https://open.ai/v1/chat` -> `https://open.ai/v1`
 * - `https://open.ai/v1/chat/completions` -> `https://open.ai/v1`
 * - `https://gateway.ai.cloudflare.com/v1/account/gateway/azure-openai/completions` -> `https://gateway.ai.cloudflare.com/v1/account/gateway/azure-openai`
 * - `https://open.ai/v1/hi/openai` -> `https://open.ai/v1/hi/openai`
 * - `https://api.example.com/v1/replicate` -> `https://api.example.com/v1/replicate`
 *
 * @param url - The URL to be processed.
 * @returns The matched pattern or input if no match is found.
 */
export function extractBaseURL(url: string): string | null | undefined {
  if (!url || typeof url !== 'string') {
    return undefined;
  }

  if (url.startsWith(CohereConstants.API_URL)) {
    return null;
  }

  if (!url.includes('/v1')) {
    return url;
  }

  const v1Index = url.indexOf('/v1');
  let baseUrl = url.substring(0, v1Index + 3);

  const openai = 'openai';
  const suffixes = [
    'azure-openai',
    openai,
    'aws-bedrock',
    'anthropic',
    'cohere',
    'deepseek',
    'google-ai-studio',
    'google-vertex-ai',
    'grok',
    'groq',
    'mistral',
    'openrouter',
    'perplexity-ai',
    'replicate',
    'huggingface',
    'workers-ai',
    'aws-bedrock',
  ];
  const suffixUsed = suffixes.find((suffix) => url.includes(`/${suffix}`));

  if (suffixUsed === 'azure-openai') {
    return url.split(/\/(chat|completion)/)[0];
  }

  const openaiIndex = url.indexOf(`/${openai}`, v1Index + 3);
  const suffixIndex =
    suffixUsed === openai ? openaiIndex : url.indexOf(`/${suffixUsed}`, v1Index + 3);

  if (openaiIndex === v1Index + 3) {
    const nextSlashIndex = url.indexOf('/', openaiIndex + 7);
    if (nextSlashIndex === -1) {
      baseUrl = url.substring(0, openaiIndex + 7);
    } else {
      baseUrl = url.substring(0, nextSlashIndex);
    }
  } else if (suffixIndex > 0) {
    baseUrl = url.substring(0, suffixIndex + (suffixUsed?.length ?? 0) + 1);
  }

  return baseUrl;
}

/**
 * Extracts the base URL (protocol + hostname + port) from the provided URL.
 * Used primarily for Ollama endpoints to derive the host.
 * @param fullURL - The full URL.
 * @returns The base URL (protocol://hostname:port).
 */
export function deriveBaseURL(fullURL: string): string {
  try {
    const parsedUrl = new URL(fullURL);
    const protocol = parsedUrl.protocol;
    const hostname = parsedUrl.hostname;
    const port = parsedUrl.port;

    if (!protocol || !hostname) {
      return fullURL;
    }

    return `${protocol}//${hostname}${port ? `:${port}` : ''}`;
  } catch (error) {
    logger.error('Failed to derive base URL', error);
    return fullURL;
  }
}

/** An http(s) URL with no credentials, query or fragment: what a rewrite target or upstream must be. */
export function parsePlainHttpUrl(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const plain =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash;
  return plain ? url : undefined;
}

/** One path label: no separators, no `.`/`..` (checked apart), ASCII only, bounded. */
const PATH_SEGMENT = /^[A-Za-z0-9._~-]{1,200}$/;

/** Whether a decoded segment is a path label, and not `.` or `..`. */
export function isPathSegment(segment: string): boolean {
  return segment !== '.' && segment !== '..' && PATH_SEGMENT.test(segment);
}

/**
 * Decodes each raw segment of a path separately (an encoded `%2F` never becomes a separator) and
 * validates it: no `.`/`..` — encoded or not —, no empty segment (`a//b`), only path labels.
 * Leading and trailing slashes are tolerated. The single rule for a document path, shared by the
 * route that serves one and the filter that rewrites links to it.
 */
export function decodePathSegments(rawPath: string): string[] | undefined {
  const clean = rawPath.replace(/^\/+|\/+$/g, '');
  if (!clean) {
    return undefined;
  }
  const segments: string[] = [];
  for (const rawSegment of clean.split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return undefined;
    }
    if (!isPathSegment(segment)) {
      return undefined;
    }
    segments.push(segment);
  }
  return segments;
}
