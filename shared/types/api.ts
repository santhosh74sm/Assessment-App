/** Standard success payload used by API response contracts. */
export interface ApiSuccessResponse<T> {
  data: T;
  requestId?: string;
}

export interface ApiPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ApiPaginatedResponse<T> {
  data: T[];
  pagination: ApiPagination;
  requestId?: string;
}

export interface ApiEmptySuccessResponse {
  data: null;
  requestId?: string;
}

/** Compatible with API-02's flat error body and legacy optional fields. */
export interface ApiErrorResponse {
  error: string;
  message?: string;
  code?: string;
  requestId?: string;
  retryAfterSeconds?: number;
  isConnected?: boolean;
}
