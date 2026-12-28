export const $ = id => document.getElementById(id)
export function node(tag, cls, ...children) {
  const part = document.createElement(tag)
  if (cls) part.className = cls
  part.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false))
  return part
}
export const div = (cls, ...children) => node('div', cls, ...children)
export const span = (cls, ...children) => node('span', cls, ...children)
export const p = (text, cls = '') => node('p', cls, text)
export const heading = title => node('h2', '', title)

const icons = {
  web: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c5.5 5.4 5.5 14.6 0 20C6.5 16.6 6.5 7.4 12 2Z',
  add: 'M12 5v14M5 12h14',
  up: 'M12 20V4m-7 7 7-7 7 7',
  next: 'M4 12h16m-7-7 7 7-7 7',
  close: 'M6 6l12 12M6 18 18 6',
  tick: 'm4 12 5 5L20 6',
  stop: 'M6 6h12v12H6z',
  down: 'm6 9 6 6 6-6',
  chevron: 'm9 6 6 6-6 6',
  task: 'M6 3.8h12A2.2 2.2 0 0 1 20.2 6v12a2.2 2.2 0 0 1-2.2 2.2H6A2.2 2.2 0 0 1 3.8 18V6A2.2 2.2 0 0 1 6 3.8ZM8 12l3 3 6-6',
  note: 'M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm7 0v6h6M8 13h7m-7 4h5',
  memory: 'M12 21C8 21 3 17.5 3 12c0-5.3 4-9 9-9s9 4.1 9 8.6c0 3-2.9 5.4-5.5 4C13 14 15 11 12 9c-2.3-1.6-5.5 1-4.2 4.5.7 2.3 3.4 4.2 8.6 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l3 2',
  settings: 'M4 6h9m4 0h3m-16 6h3m4 0h9M4 18h9m4 0h3M17 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  commands: 'M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V9',
  refresh: 'M20 5v6h-6m6 0a8 8 0 1 0-2 7',
  edit: 'M16 4 20 8M4 20l5-1L21 7 17 3 5 15z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  upload: 'M4 15v5h16v-5M12 15V3m-5 5 5-5 5 5',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5m8-5v5',
  pin: 'm6 3 12 0v18l-6-4-6 4z'
}

export function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', icons[name])
  for (const [k,v] of Object.entries({ viewBox:'0 0 24 24', width:size, height:size,
    fill:'none', stroke:'currentColor', 'stroke-width':1.7, 'stroke-linecap':'round',
    'stroke-linejoin':'round', 'aria-hidden':true })) svg.setAttribute(k, v)
  svg.append(path)
  return svg
}
export function button(label, fn, cls = 'btn', glyph) {
  const b = node('button', cls, glyph ? icon(glyph) : null, label)
  b.type = 'button'
  b.addEventListener('click', fn)
  return b
}
export function iconButton(name, label, fn, cls = 'plain icon-btn') {
  const b = button('', fn, cls, name)
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}

export function field(caption, input, hint) {
  return node('label', 'field', span('', caption), input, hint ? span('muted help', hint) : null)
}
export function input(type, value = '') {
  const e = node('input', 'control')
  e.type = type
  e.autocomplete = 'off'
  e.value = value
  return e
}
export function formatDate(ts, options = { month: 'short', day: 'numeric' }) {
  return new Date(ts).toLocaleString('en-GB', options)
}
export const clock = time => formatDate(time, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const stamp = time => formatDate(time, { year: 'numeric', month: 'short', day: 'numeric',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23' })
export function localInput(time) {
  if (!time) return ''
  return new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export function link(label, url) {
  const a = node('a', '', label)
  a.href = url
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}
export const manage = () => link('Manage usage', 'https://chatgpt.com/settings/usage')
export const names = { memory: 'Memory', note: 'Note', task: 'Task' }
export function kindIcon(kind) { return span('symbol ' + kind, icon(kind)) }
export function details(e) {
  return div('summary', div('kicker', icon(e.kind, 16), names[e.kind], e.urgent && ' · Important'),
    node('h3', 'proposed-title', e.title), e.body && p(e.body, 'prose'),
    e.due && e.due !== 0 ? p('Due ' + stamp(e.due), 'meta') : null,
    e.expires ? p('Expires ' + stamp(e.expires), 'meta') : null)
}
export function exportNote(entry) {
  const url = URL.createObjectURL(new Blob(['# ', entry.title, '\n\n', entry.body, '\n'], { type: 'text/markdown' }))
  const a = node('a')
  a.href = url
  a.download = entry.title.replace(/[^a-zA-Z0-9 _-]/g, '_').slice(0, 96) + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
