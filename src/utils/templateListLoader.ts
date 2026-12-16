import { isApiErrorResponse, normalizeListResponse } from './apiResponses.ts';

export type TemplateListLoadResult<T> =
  | { ok: true; data: T[] }
  | { ok: false; error: string; cancelled?: boolean };

interface TemplateListLoaderOptions {
  isCurrent?: () => boolean;
  delay?: (milliseconds: number) => Promise<void>;
}

const defaultDelay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** Fetches legacy or enveloped template lists, retaining the existing two-retry policy. */
export async function fetchTemplateListWithRetry<T>(
  fetcher: () => Promise<Response>,
  isTemplate: (value: unknown) => value is T,
  options: TemplateListLoaderOptions = {},
): Promise<TemplateListLoadResult<T>> {
  const isCurrent = options.isCurrent || (() => true);
  const delay = options.delay || defaultDelay;

  if (!isCurrent()) return { ok: false, error: '', cancelled: true };
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    if (!isCurrent()) return { ok: false, error: '', cancelled: true };
    try {
      const response = await fetcher();
      if (!isCurrent()) return { ok: false, error: '', cancelled: true };

      if (!response.ok) {
        if ((response.status === 401 || response.status >= 500) && attempt < 2) {
          await delay(800);
          continue;
        }
        const body: unknown = await response.json().catch(() => null);
        if (!isCurrent()) return { ok: false, error: '', cancelled: true };
        return {
          ok: false,
          error: isApiErrorResponse(body) ? body.error : 'Unable to load saved tests.',
        };
      }

      const body: unknown = await response.json();
      if (!isCurrent()) return { ok: false, error: '', cancelled: true };
      const normalized = normalizeListResponse(body, isTemplate);
      if (!normalized.ok) {
        return { ok: false, error: 'Unable to load saved tests because the server returned an invalid response.' };
      }
      return { ok: true, data: normalized.data };
    } catch {
      if (!isCurrent()) return { ok: false, error: '', cancelled: true };
      if (attempt < 2) {
        await delay(1000);
        continue;
      }
      return { ok: false, error: 'Unable to connect to server. Please check your connection.' };
    }
  }
  return { ok: false, error: 'Unable to load saved tests.' };
}
