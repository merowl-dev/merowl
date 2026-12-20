import type { Problem } from '@merowl/contracts'

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly id?: string,
  ) {
    super(code)
  }
}
export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  setupKey?: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const res = await fetch('/api/v1/' + path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(12000),
    headers: {
      ...headers,
      ...(method === 'GET' ? {} : { 'X-Merowl-Request': 'web' }),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(setupKey ? { 'X-Merowl-Setup': setupKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 204) return undefined as T
  if (!res.ok) {
    const problem: Partial<Problem> = await res.json().catch(() => ({}))
    throw new RequestError(res.status, problem.code ?? 'UNKNOWN', problem.requestId)
  }
  return res.json()
}
