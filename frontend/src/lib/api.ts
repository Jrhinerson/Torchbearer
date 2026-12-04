export class ApiError extends Error {
  status: number
  body: unknown

  constructor(message: string, status = 0, body: unknown = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export class ApiTimeoutError extends ApiError {
  constructor() {
    super('The local service took too long to respond. Try again.')
  }
}

export async function requestJson<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  return (await requestJsonWithMetadata<T>(path, options)).data as T
}

export async function requestJsonWithMetadata<T>(
  path: string,
  options?: RequestInit,
): Promise<{ data: T | null; etag: string | null }> {
  const timeout = AbortSignal.timeout(
    path === 'projects/' && options?.method === 'POST' ? 130_000 : 30_000,
  )
  const signal = options?.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout
  let response: Response
  let body: unknown
  try {
    response = await fetch(`/api/v1/${path}`, {
      credentials: 'same-origin',
      ...options,
      signal,
    })
    if (response.status === 304)
      return { data: null, etag: response.headers.get('ETag') }
    body = await response.json().catch((error) => {
      if (signal.aborted) throw error
      return null
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError')
      throw error
    if (timeout.aborted) throw new ApiTimeoutError()
    throw new ApiError(
      'Could not reach the local service. Check that Torchbearer is running.',
    )
  }

  const etag = response.headers.get('ETag')
  if (!response.ok) {
    const messages = body && typeof body === 'object' ? Object.values(body) : []
    const message = messages
      .flat()
      .find((value): value is string => typeof value === 'string')
    throw new ApiError(
      message ?? 'The request failed. Please try again.',
      response.status,
      body,
    )
  }
  return { data: body as T, etag }
}
