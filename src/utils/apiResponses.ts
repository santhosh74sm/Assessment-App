import type { ApiErrorResponse, ApiPagination, ApiSuccessResponse } from '../../shared/types/api.ts';

export interface NormalizedListResponse<T> {
  ok: true;
  data: T[];
  /** Original endpoint-specific fields, retained for existing pagination and selection metadata. */
  metadata: Record<string, unknown>;
}

export interface InvalidListResponse {
  ok: false;
  error: 'INVALID_LIST_RESPONSE' | 'INVALID_PAGINATION';
}

export type ListResponseResult<T> = NormalizedListResponse<T> | InvalidListResponse;

export interface NormalizedPaginatedResponse<T> extends NormalizedListResponse<T> {
  pagination: ApiPagination | null;
}

export type PaginatedResponseResult<T> = NormalizedPaginatedResponse<T> | InvalidListResponse;

const LEGACY_LIST_KEYS = ['items', 'students', 'questions', 'results', 'admins', 'schools'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= minimum;
}

function findList(value: unknown): { data: unknown[]; sourceKey?: string } | null {
  if (Array.isArray(value)) return { data: value };
  if (!isRecord(value)) return null;

  if (Array.isArray(value.data)) return { data: value.data, sourceKey: 'data' };
  for (const key of LEGACY_LIST_KEYS) {
    if (Array.isArray(value[key])) return { data: value[key], sourceKey: key };
  }
  return null;
}

function responseMetadata(value: unknown, sourceKey?: string): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const metadata = { ...value };
  if (sourceKey) delete metadata[sourceKey];
  return metadata;
}

function normalizeItems<T>(items: unknown[], isItem?: (item: unknown) => item is T): unknown[] | T[] | null {
  if (!isItem) return items;
  const normalized: T[] = [];
  for (const item of items) {
    if (!isItem(item)) return null;
    normalized.push(item);
  }
  return normalized;
}

/** Reads raw arrays and legacy or standard wrapped lists; malformed shapes are explicit failures. */
export function normalizeListResponse(value: unknown): ListResponseResult<unknown>;
export function normalizeListResponse<T>(value: unknown, isItem: (item: unknown) => item is T): ListResponseResult<T>;
export function normalizeListResponse<T>(value: unknown, isItem?: (item: unknown) => item is T): ListResponseResult<T | unknown> {
  const list = findList(value);
  if (!list) return { ok: false, error: 'INVALID_LIST_RESPONSE' };
  const data = normalizeItems(list.data, isItem);
  if (!data) return { ok: false, error: 'INVALID_LIST_RESPONSE' };
  return { ok: true, data, metadata: responseMetadata(value, list.sourceKey) };
}

function isApiSuccessEnvelope(value: unknown): value is ApiSuccessResponse<unknown> {
  if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, 'data')) return false;
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'data' && key !== 'requestId')) return false;
  return !Object.prototype.hasOwnProperty.call(value, 'requestId') || typeof value.requestId === 'string';
}

/** Unwraps standard envelopes and preserves legacy objects with domain fields alongside `data`. */
export function unwrapSuccessResponse(value: unknown): unknown {
  return isApiSuccessEnvelope(value) ? value.data : value;
}

function readPagination(value: unknown): ApiPagination | null {
  if (!isRecord(value)) return null;
  const nested = isRecord(value.pagination) ? value.pagination : value;
  const page = nested.page;
  const pageSize = nested.pageSize ?? nested.limit;
  const total = nested.total;
  const totalPages = nested.totalPages;
  if (!isIntegerAtLeast(page, 1) || !isIntegerAtLeast(pageSize, 1) ||
      !isIntegerAtLeast(total, 0) || !isIntegerAtLeast(totalPages, 0)) return null;
  return { page, pageSize, total, totalPages };
}

/** Reads legacy top-level pagination, wrapped standard pagination, and raw arrays. */
export function normalizePaginatedResponse(value: unknown): PaginatedResponseResult<unknown>;
export function normalizePaginatedResponse<T>(value: unknown, isItem: (item: unknown) => item is T): PaginatedResponseResult<T>;
export function normalizePaginatedResponse<T>(value: unknown, isItem?: (item: unknown) => item is T): PaginatedResponseResult<T | unknown> {
  const list = findList(value);
  if (!list) return { ok: false, error: 'INVALID_LIST_RESPONSE' };
  const data = normalizeItems(list.data, isItem);
  if (!data) return { ok: false, error: 'INVALID_LIST_RESPONSE' };
  const hasPaginationFields = isRecord(value) && (
    Object.prototype.hasOwnProperty.call(value, 'pagination') ||
    ['page', 'pageSize', 'limit', 'total', 'totalPages'].some((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
  const pagination = readPagination(value);
  if (hasPaginationFields && !pagination) return { ok: false, error: 'INVALID_PAGINATION' };
  return {
    ok: true,
    data,
    metadata: responseMetadata(value, list.sourceKey),
    pagination,
  };
}

/** Type guard for API-02 and legacy flat error bodies; it does not transform or throw errors. */
export function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (!isRecord(value) || typeof value.error !== 'string' || value.error.trim().length === 0) return false;
  return (value.message === undefined || typeof value.message === 'string') &&
    (value.code === undefined || typeof value.code === 'string') &&
    (value.requestId === undefined || typeof value.requestId === 'string') &&
    (value.retryAfterSeconds === undefined || isFiniteNumber(value.retryAfterSeconds)) &&
    (value.isConnected === undefined || typeof value.isConnected === 'boolean');
}
