import type { Question } from '../../shared/types/question.ts';
import { authenticatedFetch } from '../auth/authClient.ts';

export interface QuestionPage<T = Question> {
  questions: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  difficultyCounts?: Record<string, number>;
}

export interface QuestionQuery {
  page?: number;
  limit?: number;
  groupId?: string;
  groupName?: string;
  difficulty?: string;
  search?: string;
}

export function buildQuestionQuery(query: QuestionQuery = {}): string {
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('limit', String(query.limit ?? 50));
  if (query.groupId) params.set('groupId', query.groupId);
  if (query.groupName) params.set('groupName', query.groupName);
  if (query.difficulty) params.set('difficulty', query.difficulty);
  if (query.search?.trim()) params.set('search', query.search.trim());
  return params.toString();
}

export async function requestQuestionPage<T = Question>(
  query: QuestionQuery,
  headers: HeadersInit,
  fetcher: typeof fetch = authenticatedFetch,
): Promise<QuestionPage<T>> {
  const response = await fetcher(`/api/questions?${buildQuestionQuery(query)}`, { headers });
  if (!response.ok) throw new Error(`Question Bank request failed (${response.status}).`);
  const body = await response.json() as QuestionPage<T>;
  if (!Array.isArray(body.questions) || !Number.isFinite(body.total) || !Number.isFinite(body.totalPages)) {
    throw new Error('Question Bank response has an invalid pagination shape.');
  }
  return body;
}

export async function requestAllQuestionPages<T = Question>(
  query: Omit<QuestionQuery, 'page' | 'limit'>,
  headers: HeadersInit,
  fetcher: typeof fetch = authenticatedFetch,
): Promise<{ questions: T[]; total: number }> {
  const firstPage = await requestQuestionPage<T>({ ...query, page: 1, limit: 100 }, headers, fetcher);
  const questions = [...firstPage.questions];
  for (let first = 2; first <= firstPage.totalPages; first += 4) {
    const pages = await Promise.all(Array.from(
      { length: Math.min(4, firstPage.totalPages - first + 1) },
      (_, index) => requestQuestionPage<T>({ ...query, page: first + index, limit: 100 }, headers, fetcher),
    ));
    for (const page of pages) questions.push(...page.questions);
  }
  return { questions, total: firstPage.total };
}

export function mergeOrderedQuestionIds(existing: string[], additions: string[]): string[] {
  const seen = new Set(existing);
  const merged = [...existing];
  for (const id of additions) {
    if (id && !seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}

export function toggleQuestionIds(existing: string[], ids: string[], selected: boolean): string[] {
  const idSet = new Set(ids);
  return selected
    ? mergeOrderedQuestionIds(existing, ids)
    : existing.filter((id) => !idSet.has(id));
}

export function filterQuestionsForRandomPool<T extends { groupName?: string; difficulty?: string }>(
  questions: T[],
  selectedGroupDifficulties: Set<string>,
): T[] {
  return questions.filter((question) => {
    const groupName = (question.groupName || 'General').trim();
    const rawDifficulty = (question.difficulty || 'Medium').trim();
    const normalizedDifficulty = rawDifficulty.charAt(0).toUpperCase() + rawDifficulty.slice(1).toLowerCase();
    const difficulty = ['Easy', 'Medium', 'Hard'].includes(normalizedDifficulty)
      ? normalizedDifficulty
      : rawDifficulty;
    return selectedGroupDifficulties.has(`${groupName}::${difficulty}`) ||
      selectedGroupDifficulties.has(`${groupName}::${rawDifficulty}`);
  });
}
