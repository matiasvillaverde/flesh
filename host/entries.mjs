import { clean, requireThat, strictObject } from './errors.mjs'

const DAY = 86_400_000
const timeLimit = Date.UTC(9999, 11, 31)

function stamp(value, field) {
  requireThat(Number.isSafeInteger(value) && value >= 0 && value <= timeLimit,
    'bad_date', `Check the ${field} date.`)
  return value
}

export function entry(raw, now) {
  strictObject(raw, ['kind', 'title', 'body', 'due', 'expires', 'urgent'])
  const { kind, urgent = false } = raw
  requireThat(['task', 'memory', 'note'].includes(kind), 'bad_kind', 'Choose task, memory or note.')
  const title = clean(raw.title, 160, 'Title')
  const body = clean(raw.body ?? '', kind === 'note' ? 24000 : 1600, 'Body', true)
  requireThat(!title.includes('\n'), 'bad_title', 'Keep the title on one line.')
  requireThat(typeof urgent === 'boolean', 'bad_flag', 'Check the priority.')
  const due = stamp(raw.due ?? 0, 'due')
  const expires = stamp(raw.expires ?? 0, 'expiry')
  requireThat((kind === 'task' || (!urgent && !due)) && (kind === 'memory' || !expires),
    'bad_fields', 'Only tasks have priorities and deadlines. Only memories expire.')
  requireThat(!expires || expires > now, 'expired', 'Choose a future expiry.')
  return { kind, title, body, due, expires, urgent }
}

// Host-local wall clock. Reject normalized invalid dates (including skipped DST hours).
function wallTime(year, month, day, hour, minute) {
  const d = new Date(year, month - 1, day, hour, minute)
  requireThat(d.getFullYear() === year && d.getMonth() + 1 === month && d.getDate() === day &&
    d.getHours() === hour && d.getMinutes() === minute, 'bad_date', 'Choose a real date and local time.')
  return d.getTime()
}

function taskDate(text, now) {
  const relative = /\s+in\s+(\d{1,5})\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d)$/i.exec(text)
  if (relative) {
    const unit = { m: 60000, h: 3600000, d: DAY }[relative[2][0].toLowerCase()]
    requireThat(+relative[1] > 0, 'bad_date', 'Choose a positive interval.')
    return [text.slice(0, relative.index), now + Number(relative[1]) * unit]
  }
  const exact = /(?:\s+(today|tomorrow|\d{4}-\d{2}-\d{2}))?(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(text)
  const [, date, hours, mins, meridian] = exact
  if (!date && !hours) return [text, 0]
  let hour = hours ? Number(hours) : 9
  if (meridian) {
    requireThat(hour >= 1 && hour <= 12, 'bad_date', 'Use 1 through 12 with am or pm.')
    hour = hour % 12 + (meridian.toLowerCase() === 'pm' ? 12 : 0)
  }
  const day = new Date(now)
  if (date?.toLowerCase() === 'tomorrow') day.setDate(day.getDate() + 1)
  const calendar = () => [day.getFullYear(), day.getMonth() + 1, day.getDate()]
  const ymd = date?.includes('-') ? date.split('-').map(Number) : calendar()
  let at = wallTime(...ymd, hour, Number(mins ?? 0))
  if (!date && at <= now) {
    day.setDate(day.getDate() + 1)
    at = wallTime(...calendar(), hour, Number(mins ?? 0))
  }
  return [text.slice(0, exact.index), at]
}

export function parseCapture(kind, text, now) {
  let due = 0, urgent = false, expires = 0
  if (kind === 'task') {
    urgent = text.startsWith('! ')
    if (urgent) text = text.slice(2)
    ;[text, due] = taskDate(text, now)
  }
  if (kind === 'memory') {
    const expiry = /\s+for (\d{1,4}) days?$/i.exec(text)
    if (expiry) {
      expires = now + Number(expiry[1]) * DAY
      text = text.slice(0, expiry.index)
    }
  }
  const separator = kind === 'memory' ? /\s+=\s+|\n/ : /\s+\|\s+|\n/
  const [first, ...rest] = text.split(separator)
  const title = [...first].length > 160 ? [...first].slice(0, 100).join('') + '…' : first
  const body = title === first ? rest.join('\n') : text
  return entry({ kind, title, body, due, urgent, expires }, now)
}
