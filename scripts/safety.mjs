import { createHmac, randomBytes } from 'node:crypto'

export class CaptureError extends Error {}

export function web(input) {
  let url
  try {
    url = new URL(input)
  } catch {}
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new CaptureError('Use a public HTTP(S) URL without credentials.')
  for (const key of url.searchParams.keys()) {
    if (
      /token|credential|password|passwd|auth|cookie|session|secret|signature|(?:api|access|private)[-_]?key|^sig$|^key$|^code$/i.test(
        key,
      )
    )
      throw new CaptureError('Remove sensitive query parameters.')
  }
  return url
}

// Keep aliases comparable inside one report without publishing URL components.
export function aliases() {
  const key = randomBytes(32)
  return (value) =>
    value ? 'source-' + createHmac('sha256', key).update(value).digest('hex').slice(0, 20) : null
}

export function networkDenied(error) {
  const denied =
    /\b(?:EACCES|EPERM|NS_ERROR_OFFLINE|NS_ERROR_PORT_ACCESS_NOT_ALLOWED|(?:ERR_)?(?:NETWORK_ACCESS_DENIED|BLOCKED_BY_ADMINISTRATOR|INTERNET_DISCONNECTED|ACCESS_DENIED))\b/i
  return [error?.code, error?.cause?.code, error?.message, error?.cause?.message].some((value) =>
    denied.test(value),
  )
}

export const restrictedStatus = (status) => [401, 403, 407, 429].includes(status)

export function summary(error) {
  if (error instanceof CaptureError) return error.message
  if (networkDenied(error)) return 'Access denied by the environment. Stop and check permissions.'
  if (error?.name === 'TimeoutError') return 'Capture timed out.'
  if (
    /Target crashed|browser has been closed|Target page, context or browser has been closed/i.test(
      error?.message,
    )
  )
    return 'Browser stopped unexpectedly. Check browser and sandbox compatibility.'
  if (error?.code === 'EEXIST') return 'Choose a new output directory.'
  return 'Capture failed. Check browser installation, network policy and output permissions.'
}

// Fresh fetch, no page cookies, redirects, referrer or page-supplied headers.
export async function download(input, origins, max, request = fetch, signal) {
  const url = web(input)
  if (!origins.includes(url.origin)) throw new CaptureError('Unfetched external origin')
  const timeout = AbortSignal.timeout(10000)
  const response = await request(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    credentials: 'omit',
    redirect: 'manual',
  })
  const chunks = []
  let length = 0
  try {
    if (!response.ok) {
      const error = new CaptureError('HTTP ' + response.status)
      error.status = response.status
      throw error
    }
    if (Number(response.headers.get('content-length')) > max) throw new CaptureError('File size limit')
    for await (const chunk of response.body ?? []) {
      length += chunk.length
      if (length > max) throw new CaptureError('File size limit')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}
