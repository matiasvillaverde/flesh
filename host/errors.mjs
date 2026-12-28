export class Problem extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

// Only curated messages cross the interface. System and provider errors can
// include local paths, private input, or account details.
export function problem(error) {
  if (error instanceof Problem) return error
  if (error?.name === 'AbortError') return new Problem('cancelled', 'Stopped. No answer was saved.', 409)
  if (error?.name === 'TimeoutError') return new Problem('timeout', 'The model timed out. Check its status before trying again.', 504)
  return new Problem('internal', 'Flesh could not finish. Check local storage and the runtime.', 500)
}

export function requireThat(ok, code, message, status) {
  if (!ok) throw new Problem(code, message, status)
}

export function clean(value, max, label = 'Text', empty = false) {
  requireThat(typeof value === 'string' && value.isWellFormed() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value),
    'invalid_text', `${label} contains unsupported characters.`)
  const text = value.replaceAll('\r\n', '\n').trim()
  requireThat((empty || text.length > 0) && [...text].length <= max, 'invalid_length',
    `${label} must contain ${empty ? 'at most' : '1 to'} ${max} characters.`)
  return text
}

export function strictObject(obj, keys) {
  requireThat(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k => keys.includes(k)), 'invalid_fields', 'Check the request fields.')
}
