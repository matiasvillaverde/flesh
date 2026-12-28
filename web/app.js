import { $, node, div, span, p, heading, button, icon, iconButton, input, field,
  clock, stamp, formatDate, localInput, manage, link, names, kindIcon, details, exportNote } from './view.js'

const token = location.hash.slice(1)
if (/^[a-f0-9]{64}$/.test(token)) sessionStorage.setItem('flesh', token)
history.replaceState(null, '', '/')
const session = sessionStorage.getItem('flesh')
let state, page = 'today', timer, pending, lastAnswer = '', selectedModel, showDone = false
let previousFocus, busyModal = false, watchingSignIn = false, selected
const modal = $('modal')
const question = $('question')
const lookup = id => state.entries.find(e => e.id === id)
const labels = { today:'Today', review:'Review', memory:'Memory', vault:'Vault' }
const posts = (method, body = {}, signal) => fetch('/api/' + method, {
  method: 'POST', credentials: 'omit', redirect: 'error', signal,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session },
  body: JSON.stringify(body)
})
const apiError = data => Object.assign(Error(data.message),{code:data.code})

async function api(method, body) {
  const response = await posts(method, body)
  const data = await response.json()
  if (!response.ok) throw apiError(data.error)
  return data
}

function notify(message) {
  clearTimeout(timer)
  $('toast').textContent = message
  $('toast').hidden = false
  timer = setTimeout(() => { $('toast').hidden = true }, 3400)
}
function error(e) {
  if (e.code === 'usage_limit' && $('mode').value === 'chatgpt') {
    const action = manage()
    action.className = 'btn primary'
    return show('ChatGPT usage limit', p(e.message), div('actions', button('Close',hide), action))
  }
  const box = modal.open ? $('modal-error') : $('banner')
  box.hidden = false
  box.textContent = e instanceof TypeError ? 'Cannot reach Flesh. Check the terminal and reopen its link.' : e.message
}
const safely = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(error)
function hide() { if (!busyModal && modal.open) modal.close() }
function show(title, ...content) {
  if (!modal.open) previousFocus = document.activeElement
  const head = heading(title)
  head.id = 'modal-title'
  const alert = div('error')
  alert.id = 'modal-error'
  alert.setAttribute('role', 'alert')
  alert.hidden = true
  modal.replaceChildren(div('modal-head', head, iconButton('close', 'Close', hide)), alert, ...content)
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  ;(modal.querySelector('[autofocus]') || modal.querySelector('button')).focus()
}
modal.addEventListener('cancel', e => { if (busyModal) e.preventDefault() })
modal.addEventListener('close', () => {
  if (!modal.open) {
    modal.replaceChildren()
    const focus = previousFocus?.isConnected ? previousFocus : $('main')
    focus.focus({ preventScroll: true })
  }
})
async function guard(fn) {
  if (busyModal) return
  busyModal = true
  modal.setAttribute('aria-busy', 'true')
  try { await fn() } catch (e) { error(e) }
  finally { busyModal = false; modal.removeAttribute('aria-busy') }
}

function reviewText(op) {
  return { create:'Save', update:'Update', forget:'Forget', finish:'Mark done', reopen:'Reopen' }[op]
}
function scope(r) {
  const kind = names[(r.after ?? r.before).kind].toLowerCase()
  if (r.op === 'create') return 'New ' + kind
  if (r.op === 'update') return 'Change ' + kind
  return reviewText(r.op)
}
function review(r) {
  const resolve = accept => guard(async () => {
    await api('review', { id: r.id, digest: r.digest, accept })
    modal.close()
    clearAnswer()
    await refresh()
    const past = { create:'Saved', update:'Updated', forget:'Forgotten', finish:'Done', reopen:'Reopened' }
    notify(accept ? past[r.op] : 'Discarded')
  })
  const content = []
  if (r.op === 'update') content.push(p('Current', 'muted'), details(r.before), p('Replacement', 'muted'))
  content.push(details(r.after || r.before))
  if (r.op === 'forget') content.push(p('This removes the entry and its pending changes from this device. You cannot undo it.', 'danger'))
  if (r.after?.kind === 'task' && !r.after.due) content.push(p('No deadline detected. This goes on the list without a time.', 'meta'))
  show(scope(r), ...content,
    p('Draft stored locally · review expires at ' + clock(r.until), 'meta'),
    div('actions', button('Discard', () => resolve(false), 'btn muted-btn'),
      button(reviewText(r.op), () => resolve(true), 'btn ' + (r.op === 'forget' ? 'destructive' : 'primary'))))
}

function change(op, item, entry) {
  const body = { op, ...(item && { id:item.id, version:item.version }), ...(entry && { entry }) }
  return guard(async () => {
    const proposal = await api('propose', body)
    review(proposal)
    await refresh()
  })
}

function editor(kind, item = null, initial = {}) {
  const raw = item || initial
  const form = node('form', 'edit')
  const title = input('text', raw.title ?? '')
  title.placeholder = { task:'Book the ferry', memory:'Coffee order', note:'Island trip' }[kind]
  title.required = true
  title.maxLength = 160
  title.setAttribute('autofocus', '')
  const body = node('textarea', 'control')
  body.rows = kind === 'note' ? 8 : 3
  body.placeholder = { task:'Details, if needed', memory:'Flat white with oat milk', note:'Write or paste Markdown…' }[kind]
  body.value = raw.body || ''
  body.maxLength = kind === 'note' ? 24000 : 1600
  const date = input('datetime-local', localInput(raw.due || raw.expires))
  const urgent = input('checkbox')
  urgent.checked = !!raw.urgent
  form.append(field(kind === 'memory' ? 'What to remember' : 'Title', title), field(
    { task:'Details', memory:'Value', note:'Note' }[kind], body))
  if (kind !== 'note') {
    form.append(field(kind === 'task' ? 'Due' : 'Use until', date,
      kind === 'task' ? 'Optional. Shown in your daybook. No background alerts.' : 'Optional. Expired facts stay visible here and leave search.'))
  }
  if (kind === 'task') form.append(node('label', 'check-label', urgent, 'Important'))
  const submit = node('button', 'btn primary', 'Review change')
  submit.type = 'submit'
  form.append(div('actions', button('Cancel', hide), submit))
  form.addEventListener('submit', event => {
    event.preventDefault()
    const entry = { kind, title:title.value, body:body.value }
    if (kind === 'task') entry.urgent = urgent.checked
    if (kind !== 'note' && date.value) {
      const ms = new Date(date.value).getTime()
      if (localInput(ms) !== date.value) return error(Error('Check the local date and time.'))
      entry[kind === 'task' ? 'due' : 'expires'] = ms
    }
    change(item ? 'update' : 'create', item, entry)
  })
  show((item ? 'Edit ' : 'Add ') + names[kind].toLowerCase(), form)
}

function chooseEntry() {
  const actions = [
    ['task', 'Task', 'Add a deadline or mark a priority.'],
    ['memory', 'Memory', 'Keep a fact until you change it or it expires.'],
    ['note', 'Note', 'Add Markdown to your vault.']
  ]
  show('Add to Flesh', ...actions.map(([key, title, detail]) =>
    row(key, title, detail, () => editor(key))))
}

const openEntry = safely(async (key, source) => {
  const e = await api('entry', { id: key })
  const actions = [button('Forget', () => change('forget', e), 'btn muted-btn danger')]
  const provider = $('mode').value === 'offline' ?
    state.settings.local ? 'local' : state.chatgpt.models.length ? 'chatgpt' : null : $('mode').value
  if (provider && !pending && !e.done && (!e.expires || state.now < e.expires)) {
    actions.push(button('Ask about this', () => {
      hide()
      navigate('today')
      $('mode').value = provider
      $('context').checked = false
      $('previous').checked = false
      selected = {id:e.id,version:e.version,title:e.title}
      modeControls()
      requestAnimationFrame(() => { question.focus(); question.scrollIntoView({block:'center'}) })
    }, 'btn ask-source'))
  }
  if (e.kind === 'note') actions.push(button('Export .md', () => exportNote(e)))
  if (e.kind === 'task') actions.push(button(e.done ? 'Reopen' : 'Mark done', () => change(e.done ? 'reopen' : 'finish', e)))
  actions.push(button('Edit', () => editor(e.kind, e), 'btn primary', 'edit'))
  show(names[e.kind], details(e),
    p(`${e.origin === 'example' ? 'Example' : 'Added by you'} · Updated ${stamp(e.updated)} · Version ${e.version}`, 'meta'),
    div('actions', ...actions))
  if (source && source.version !== e.version) error(Error('This source changed since the result. Showing the current version.'))
  else if (source?.body && source.offset > 0) {
    const body = modal.querySelector('.summary .prose')
    const text = [...source.body].slice(source.offset, source.offset + 42).join('').replace(/…$/, '')
    const pos = text && body?.textContent.indexOf(text)
    if (Number.isInteger(pos) && pos >= 0) {
      const mark = node('mark', '', text)
      body.replaceChildren(e.body.slice(0, pos), mark, e.body.slice(pos + text.length))
      mark.scrollIntoView({block:'center'})
    }
  }
})

function row(kind, title, hint, fn) {
  const b = button('', fn, 'line')
  b.append(kindIcon(kind), div('line-body', node('strong', '', title), hint && span('meta', hint)), icon('chevron', 16))
  return b
}
function subtitle(title, action) {
  return div('subhead', heading(title), action)
}
function dateLabel(ts) {
  if (!ts) return 'No date'
  const d = new Date(state.now)
  if (new Date(ts).toDateString() === d.toDateString()) return clock(ts)
  d.setDate(d.getDate() + 1)
  if (new Date(ts).toDateString() === d.toDateString()) return 'Tomorrow · ' + clock(ts)
  return formatDate(ts) + ' · ' + clock(ts)
}
function taskRow(item) {
  const mark = iconButton('tick', (item.done ? 'Reopen ' : 'Complete ') + item.title,
    () => change(item.done ? 'reopen' : 'finish', item), 'checkmark' + (item.done ? ' checked' : ''))
  const open = button('', () => openEntry(item.id), 'plain open-task')
  open.append(span('task-title', item.title), span(item.due && item.due <= state.now && !item.done ? 'late' : 'meta', dateLabel(item.due)))
  return div('task-line', mark, open)
}

function renderToday() {
  const tasks = state.agenda.map(pick => ({ ...lookup(pick.id), why:pick.why }))
  const first = tasks[0]
  const focus = $('focus')
  const primary = button(first ? 'Open task' : 'Add a task',
    () => first ? openEntry(first.id) : editor('task'), 'action-link')
  primary.append(icon('next', 16))
  focus.replaceChildren(div('focus-copy',
    div('kicker', span('dot'), first ? 'Up first' : 'Open day',
      first && span('sep', '/'), first && (first.due ? dateLabel(first.due) : first.why)),
    node('h2', '', first?.title || 'What matters today?'),
    p(first?.excerpt || (first ? first.why : 'Give one thing your attention. I’ll keep track of the rest.')), primary))
  const done = state.entries.filter(x => x.kind === 'task' && x.done)
  const toggle = done.length && button(showDone ? 'Hide completed' : `${done.length} completed`,
    () => { showDone = !showDone; renderToday() }, 'action-link')
  $('tasks').replaceChildren(subtitle('Your list', toggle || iconButton('add', 'Add a task', () => editor('task'))),
    ...(tasks.length ? tasks.map(taskRow) : [p('No open tasks. Try “Remind me to call Sam in 20 minutes”.', 'empty')]),
    ...(showDone ? done.map(taskRow) : []))
  const recent = state.entries.filter(e => e.kind !== 'task' && !e.expired).slice(0, 3)
  const pending = state.reviews[0]
  const panel = div('review-panel', subtitle('Needs review',
    state.reviews.length > 1 ? button('All ' + state.reviews.length, () => navigate('review'), 'action-link') : null))
  if (pending) {
    const e = pending.after || pending.before
    const action = button('Review', () => review(pending), 'btn dark')
    action.append(icon('next', 16))
    panel.append(div('review-box', div('kicker', icon(e.kind, 17), scope(pending)),
      node('h3', '', e.title), e.body && p(e.body, 'short'), action))
  } else panel.append(p('All caught up. New changes will appear here before they’re applied.', 'empty'))
  const recentBox = div('recent', subtitle('Recently saved'))
  if (recent.length) recentBox.append(...recent.map(e => row(e.kind, e.title, names[e.kind], () => openEntry(e.id))))
  else recentBox.append(p('Your saved notes and preferences will appear here.', 'empty'))
  $('rail').replaceChildren(panel, recentBox)
  if (!state.entries.length && !state.settings.local && !state.chatgpt.models.length) {
    $('rail').append(div('recent setup-intro', subtitle('Answer with a model'),
      p(state.demo ? 'Try a local model with these examples.' : 'Use a local model or connect an eligible ChatGPT plan.', 'intro'),
      button('Set up models', settings, 'btn', 'settings')))
  }
}

function library() {
  const area = $('library')
  if (page === 'review') {
    const changes = state.reviews.map(r => {
      const e = r.after || r.before
      return row(e.kind, e.title, scope(r) + ' · expires ' + clock(r.until), () => review(r))
    })
    area.replaceChildren(p('Pending changes are stored locally for review. They expire after 15 minutes.', 'intro'),
      ...(changes.length ? changes : [p('No changes are waiting for you.', 'empty')]), heading('Activity'),
      p('Only actions and outcomes are recorded here. No note or question text.', 'intro'),
      ...state.receipts.map(r => div('receipt', span('', r.operation), span('', r.outcome), span('meta', stamp(r.at)))))
    return
  }
  const memory = page === 'memory'
  const search = input('search')
  search.placeholder = memory ? 'Filter memories' : 'Filter notes'
  search.setAttribute('aria-label', search.placeholder)
  const list = div('list')
  const toolbar = div('lib-controls', search)
  if (!memory) {
    const file = markdownPicker()
    toolbar.append(file, button('Import .md', () => file.click(), 'btn', 'upload'))
  }
  function update() {
    const query = search.value.toLowerCase().trim()
    const entries = state.entries.filter(e => e.kind === (memory ? 'memory' : 'note') &&
      (e.title + ' ' + e.excerpt).toLowerCase().includes(query))
    list.replaceChildren(...entries.map(e => row(e.kind, e.title, (e.expired ? 'Expired · ' : '') +
      (e.excerpt || stamp(e.updated)), () => openEntry(e.id))))
    if (!entries.length) list.append(p(query ? 'No matching titles or previews.' :
      memory ? 'No memories yet. Save a preference with “Remember Coffee = Flat white”.' :
      'No notes yet. Add one or import a Markdown file.', 'empty'))
  }
  search.addEventListener('input', update)
  area.replaceChildren(p(memory ? 'Facts you chose to keep. Edit, expire or forget them here.' :
    'Markdown stored on this device. Import makes a copy and leaves the original alone.', 'intro'), toolbar, list)
  update()
}

function markdownPicker() {
  const file = input('file')
  file.hidden = true
  file.accept = '.md,.markdown,text/markdown'
  file.addEventListener('change', safely(async () => {
    const doc = file.files[0]
    file.value = ''
    if (!doc) return
    if (doc.size > 96000 || !/\.(md|markdown)$/i.test(doc.name)) throw Error('Choose a Markdown file under 96 KB.')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await doc.arrayBuffer())
    if ([...text].length > 24000) throw Error('Use a note up to 24,000 characters.')
    const title = /^# ([^\n]+)/.exec(text)?.[1]?.trim()
    editor('note', null, { title: title || doc.name.replace(/\.[^.]+$/, ''),
      body: title ? text.replace(/^# [^\n]+\n?/, '').trim() : text })
  }))
  return file
}

function browserInfo() {
  const b = state.tools.browse
  return b.ready ? b.name + ' ' + b.version + ' · ' + b.description : b.message
}

function webHint() {
  const hint = $('web-hint')
  hint.hidden = !state || !!selected || !/(https?:\/\/|^\s*\/browse\b)/i.test(question.value)
  if (hint.hidden) return
  const b = state.tools.browse
  hint.textContent = b.ready ? 'Asking about a link contacts that site. Use /browse for a public HTTPS page. Keep private links out.' : b.message
}

function browse() {
  const tool = state.tools.browse
  if (!tool.ready) return show(tool.name, p(tool.message), div('actions', button('Close', hide)))
  const draft = question.value.trim()
  const pasted = /^https:\/\/\S+$/i.test(draft)
  const address = input('url', pasted ? draft : '')
  address.placeholder = 'https://example.com/'
  address.required = true
  address.maxLength = 2048
  address.spellcheck = false
  address.setAttribute('autofocus', '')
  const mode = $('mode').value
  const ask = input('text')
  ask.maxLength = 2500
  ask.placeholder = 'What are the main points?'
  const form = node('form', 'read-page', field('Public HTTPS address', address,
    'The site sees this request. Leave out private links, sign-ins and query strings.'))
  if (mode !== 'offline') form.append(field('Question about the page (optional)', ask,
    mode === 'chatgpt' ? 'Review the exact excerpt and question before sending them to ChatGPT.' :
      'With a question, your local model receives an excerpt. Your notes stay out of this request.'))
  const submit = node('button', 'btn primary', 'Read page')
  submit.type = 'submit'
  form.append(div('actions', button('Cancel', hide), submit))
  form.onsubmit = e => {
    e.preventDefault()
    const text = ('/browse ' + address.value.trim() + ' ' + ask.value.trim()).trim()
    const keep = !!draft && !pasted
    if (!keep) { question.value = text; webHint() }
    hide()
    run('ask', { text, mode, ...(mode === 'chatgpt' && { model:selectedModel }) }, keep)
  }
  show(tool.name, p(tool.description, 'intro'), form)
}

function pageView(source, result) {
  const { url, title, body, readAt, until, clipped } = source
  const site = new URL(url).hostname
  const original = link(url, url)
  original.title = 'Open in your usual browser'
  const reading = result.type === 'page'
  const article = node('article', 'page-reading',
    node('h3', '', title),
    p(original, 'meta'),
    p('Read ' + stamp(readAt) + (clipped ? ' · Excerpt' : '') + ' · Unsaved', 'meta'))
  const copy = p(reading && body.startsWith(title + '\n') ?
    body.slice(title.length).trimStart() || body : body, 'prose page-text')
  copy.tabIndex = 0
  copy.setAttribute('role', 'region')
  copy.setAttribute('aria-label', 'Page text')
  const actions = div('actions page-actions')
  actions.append(button('Ask about this page', () => {
    const provider = $('mode').value !== 'offline' ? $('mode').value :
      state.settings.local ? 'local' : state.chatgpt.models.length ? 'chatgpt' : null
    if (!provider) return settings()
    $('mode').value = provider
    $('context').checked = $('previous').checked = false
    selected = { page:source.id, title:site, until }
    if (!question.value.trim() && result.question) question.value = result.question
    modeControls()
    question.focus()
    question.scrollIntoView({ block:'center' })
  }, 'btn ask-page', 'web'))
  actions.append(button(clipped ? 'Save excerpt to Vault' : 'Save to Vault', () => editor('note', null, { title,
    body:url + '\nRead ' + new Date(readAt).toISOString() + (clipped ? ' · Excerpt' : '') + '\n\n' + body
  }), 'btn save-page', 'note'))
  article.append(copy, actions)
  if (reading) return article
  return node('details', 'page-citation', node('summary', '', '[1] ' + site + ' · View source'), article)
}

function modeControls() {
  const mode = $('mode').value
  $('mode').dataset.active = mode
  if (mode === 'offline') selected = null
  const chip = $('selected')
  chip.hidden = !selected
  chip.replaceChildren()
  if (selected) chip.append(span('', selected.page ?
    'Only ' + selected.title + ' · up to 4,800 characters · until ' + clock(selected.until) :
    'Only ' + selected.title + ' · v' + selected.version + ' · up to 900 characters'),
    iconButton('close', 'Remove selected source', () => { selected = null; modeControls(); question.focus() }))
  $('compare').hidden = mode !== 'offline'
  $('matches').hidden = mode === 'offline' || !!selected
  $('earlier').hidden = mode === 'offline' || !lastAnswer || !!selected
  $('commands').hidden = !!selected
  $('browse').hidden = !!selected
  for (const action of document.querySelectorAll('.ask-page')) {
    action.lastChild.textContent = state.settings.local || state.chatgpt.models.length ?
      'Ask about this page' : 'Set up a model'
  }
  webHint()
  const usage = $('usage')
  usage.hidden = mode === 'offline'
  if (mode === 'chatgpt') {
    const models = node('select', 'model-select')
    models.setAttribute('aria-label', 'ChatGPT model')
    for (const m of state.chatgpt.models) models.add(new Option(m.name, m.slug))
    if (state.chatgpt.models.some(m => m.slug === selectedModel)) models.value = selectedModel
    selectedModel = models.value
    models.onchange = () => { selectedModel = models.value }
    const label = state.chatgpt.accounts.find(a => a.key === state.chatgpt.active)?.label
    usage.replaceChildren(models, span('', 'Using ChatGPT plan · ' + (label || '')), manage())
  } else if (mode === 'local') {
    usage.textContent = state.settings.local.name + (state.settings.decision ? ' · Routing with ' + state.settings.decision.name : '')
  }
}

function render() {
  document.title = 'Flesh · ' + labels[page]
  $('demo').hidden = !state.demo
  $('badge').textContent = state.reviews.length
  $('badge').hidden = !state.reviews.length
  for (const btn of document.querySelectorAll('nav button')) {
    if (btn.dataset.page === page) btn.setAttribute('aria-current', 'page')
    else btn.removeAttribute('aria-current')
  }
  const today = page === 'today'
  const title = node('h1', '', labels[page])
  const action = page === 'review' ? iconButton('refresh', 'Refresh reviews', safely(refresh)) :
    button(today ? 'Add' : page === 'vault' ? 'Add note' : 'Add memory',
      today ? chooseEntry : () => editor(page === 'vault' ? 'note' : 'memory'), 'btn add', 'add')
  $('heading').replaceChildren(div('title', title, today && span('date',
    formatDate(state.now, { weekday:'long', day:'numeric', month:'long' }))), action)
  $('home').hidden = !today
  $('library').hidden = today
  if (today) renderToday()
  else library()
  const mode = $('mode')
  const oldMode = mode.value
  mode.replaceChildren(new Option('No model', 'offline'))
  if (state.settings.local) mode.add(new Option('Local', 'local'))
  if (state.chatgpt.active && state.chatgpt.models.length) mode.add(new Option('ChatGPT', 'chatgpt'))
  mode.add(new Option('Set up models…', 'configure'))
  if ([...mode.options].some(o => o.value === oldMode)) mode.value = oldMode
  modeControls()
  $('status').replaceChildren(span('dot'), span('', state.demo ? 'Temporary demo' : 'Private daybook'),
    span('sep', '/'), span('', state.zone), button('Refresh', safely(refresh), 'plain small-link'))
}

function navigate(key) {
  if (!state) return
  page = key
  $('banner').hidden = true
  render()
  $('main').focus({ preventScroll: true })
  window.scrollTo(0, 0)
}
let refreshVersion = 0
async function refresh() {
  const version = ++refreshVersion
  const next = await api('state')
  if (version !== refreshVersion) return
  state = next
  render()
  $('banner').hidden = true
}

function clearAnswer() {
  $('answer').hidden = true
  $('answer').replaceChildren()
  lastAnswer = ''
  $('previous').checked = false
  $('earlier').hidden = true
}

function localSetup(server) {
  return guard(async () => {
    const list = await api('local/models', {server})
    const pick = optional => {
      const el = node('select', 'control')
      if (optional) el.add(new Option('Use Blood rules only', ''))
      for (const name of list.models) el.add(new Option(name,name))
      return el
    }
    const local = pick(false), decision = pick(true)
    const select = () => guard(async () => {
      await api('local/select', { id:list.id, local:local.value, decision:decision.value })
      await refresh()
      $('mode').value = 'local'
      $('context').checked = false
      $('previous').checked = false
      modeControls()
      modal.close()
      notify('Local model ready for this session')
    })
    show('Choose local models', p(server + ' · 127.0.0.1:' + list.port, 'meta'),
      field('Answers',local), field('Routing',decision,'Optional. Classifies questions before answering. Adds a model call.'),
      p('Choose models that actually run here. A local server can forward requests elsewhere. Check its privacy settings.', 'meta'),
      div('actions',button('Back',settings),button('Use local models',select,'btn primary')))
  })
}

function settings() {
  const { local, decision } = state.settings
  const account = state.chatgpt
  const contents = [
    p('Tasks, comparisons and search run offline. Choose a provider in the question box when you want a model.', 'intro'),
    heading('Blood Browser'),
    p(browserInfo(), 'meta'),
    heading('Local models'),
    p(local ? 'Answer · ' + local.name + ' on port ' + local.port :
      'Start a local model server. Choose one below to see its installed models.'),
    decision && p('Decisions · ' + decision.name + ' on port ' + decision.port, 'meta'),
    div('connect',button('Ollama · 11434',()=>localSetup('ollama')),button('llama.cpp · 8080',()=>localSetup('llama.cpp'))),
    p('Use a trusted local server. “Use matches” adds up to four relevant entries. “Last answer” includes only the previous reply.', 'meta'),
    heading('ChatGPT plan')
  ]
  if (state.demo) contents.push(p('Sign-in is off for temporary demos. Run ./flesh for your own daybook.'))
  else {
    contents.push(p('Eligible requests use your ChatGPT plan or credits. You’ll see the exact request before it leaves this device. Sign in again after restarting.'), manage())
    async function signIn(key) {
      const result = await api('account/start', { key })
      const url = new URL(result.url)
      if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize') throw Error('Unexpected sign-in address.')
      const go = link('Continue with ChatGPT', url.href)
      go.className = 'btn dark'
      go.onclick = () => { watchingSignIn = true }
      show('Connect ChatGPT', p('Choose an account and workspace. Allow plan usage to see the available models. Return here when the browser finishes.'), go,
        div('actions', button('Check connection', safely(checkAccount))))
    }
    for (const accountRow of account.accounts) {
      const { key, label, signedIn, disabled } = accountRow
      const activate = safely(async () => {
        if (!signedIn || disabled) return signIn(key)
        await api('account/select', { key })
        await refresh()
        settings()
      })
      const out = safely(async () => {
        const { revoked } = await api('account/out', { key })
        clearAnswer()
        await refresh()
        settings()
        if (!revoked) error(Error('Signed out here. Remote revocation was not confirmed. Disconnect Flesh in ChatGPT settings.'))
      })
      const controls = div('actions', button(disabled ? 'Enable plan usage' :
        !signedIn ? 'Sign in' : key === account.active ? 'Reload models' : 'Switch', activate))
      if (signedIn) controls.append(button('Sign out', out))
      contents.push(div('account', p(label + (key === account.active ? ' · Active' : '')), controls))
    }
    contents.push(button(account.accounts.length ? 'Add ChatGPT account' : 'Sign in with ChatGPT',
      safely(() => signIn()), 'btn dark'))
  }
  contents.push(heading('Storage'), p('Local SQLite on this computer. No conversation archive. Notes are stored in plaintext. Keep disk encryption enabled.'),
    p(state.isolated ? 'Blood runs in a separate Bubblewrap sandbox.' : 'Blood runs as a child process without an extra OS sandbox.', 'meta'))
  show('Settings', ...contents.filter(Boolean))
}
async function checkAccount() {
  watchingSignIn = false
  await refresh()
  if (state.chatgpt.welcome) {
    await api('account/welcome')
    show('ChatGPT connected',
      p('Eligible requests use your ChatGPT plan. Check your limits and access in ChatGPT settings.'), manage(),
      div('actions', button('Continue', hide, 'btn primary')))
  } else settings()
}
function compare(choices = []) {
  const form = node('form', 'compare')
  const items = div('options')
  const add = button('Add option', () => option(), 'action-link', 'add')
  const submit = node('button', 'btn primary', 'Compare')
  submit.type = 'submit'
  function option(c = {}) {
    const i = items.childElementCount
    const name = input('text', c.name || '')
    name.required = true
    name.maxLength = 100
    name.placeholder = ['Take the train', 'Drive'][i] || 'Another option'
    if (!i) name.setAttribute('autofocus', '')
    const controls = ['Value','Effort','Risk'].map(label => {
      const score = node('select', 'control')
      for (let n = 1; n <= 5; n++) score.add(new Option(String(n), String(n)))
      score.value = String(c[label.toLowerCase()] ?? 3)
      return field(label, score)
    })
    const group = node('fieldset', '', node('legend', '', 'Option ' + (i + 1)),
      field('Name', name), div('ratings', controls))
    items.append(group)
    add.disabled = items.childElementCount === 6
    if (i > 1) {
      group.append(button('Remove', () => {
        group.remove()
        add.disabled = false
        items.querySelectorAll('legend').forEach((el, n) => { el.textContent = 'Option ' + (n + 1) })
        add.focus()
      }, 'action-link danger'))
    }
    if (modal.contains(form)) name.focus()
  }
  if (choices.length) choices.forEach(option)
  else { option(); option() }
  form.append(items, div('actions', add, submit))
  form.onsubmit = event => {
    event.preventDefault()
    const names = new Set()
    const options = []
    for (const group of items.children) {
      const name = group.querySelector('input').value.trim()
      if (!name || /[:|]/.test(name) || names.has(name.toLowerCase()) || new TextEncoder().encode(name).length > 100) {
        group.querySelector('input').focus()
        return error(Error('Choose a short, distinct name without a colon or vertical bar.'))
      }
      names.add(name.toLowerCase())
      options.push(name + ': ' + [...group.querySelectorAll('select')].map(e=>e.value).join(','))
    }
    hide()
    run('ask', { text:'/weigh ' + options.join(' | '), mode:'offline' }, true)
  }
  show('Weigh your options', p('Score each from 1 (low) to 5 (high). Value counts twice. Effort and risk reduce the score. Works offline.', 'intro'), form)
}

function examples() {
  show('Try a tool', p('Choose a starting point. Edit it before you ask.', 'intro'),
    button('Compare options offline', () => compare(), 'btn'),
    button('Read a page with Blood Browser', browse, 'btn', 'web'),
    ...state.examples.map(([name, text]) => button('', () => {
      hide()
      question.value = text
      webHint()
      requestAnimationFrame(() => { question.focus(); question.select() })
    }, 'example')).map((b, i) => {
      const [name, text] = state.examples[i]
      b.append(node('strong', '', name), span('meta', text))
      return b
    }), p('For Weigh, rate value, effort and risk from 1 to 5. Separate options with |. Model answers require Local or ChatGPT.', 'meta'))
}

function resultView(result, keepDraft) {
  const area = $('answer')
  area.hidden = false
  const title = { blocked:'Outside my tools', review:'Waiting for review', preview:'Check before sending',
    page:'Blood Browser',
    today:'Today', answer:result.model, search:'Local search', help:'Tools', decision:'Comparison', discarded:'Discarded' }[result.type]
  const label = result.type === 'page' ? node('h2','kicker reader-label',icon('web',16), title) : heading(title)
  const head = div('subhead', label, iconButton('close', 'Clear result', clearAnswer))
  const text = p(result.text, 'prose')
  area.replaceChildren(head)
  if (result.type !== 'page' || result.question) area.append(text)
  if (result.choices) {
    for (const c of result.choices) area.append(div('score', node('strong', '', c.name),
      span('meta', `2 × ${c.value} − ${c.effort} − ${c.risk}`), node('strong', '', c.score)))
    area.append(button('Adjust scores', () => compare(result.choices)))
  }
  for (const s of result.sources || []) {
    if (s.kind === 'web') {
      area.append(pageView(s, result))
      continue
    }
    const hint = s.offset > 18 ? '…' + [...s.body].slice(s.offset - 18).join('') : s.body
    const b = row(s.kind, `[${s.ref}] ${s.title}`, hint || s.why, () => openEntry(s.id, s))
    area.append(b)
  }
  if (result.type === 'answer') {
    lastAnswer = result.text
    area.append(p('Generated text · Nothing saved', 'meta'),
      button('Save as note', () => editor('note', null, { body: lastAnswer }), 'btn', 'note'))
  }
  if (result.review) {
    area.append(button('Open review', () => review(result.review), 'btn'))
    review(result.review)
  }
  if (result.preview) {
    const request = result.preview
    const source = request.sources.find(s => s.kind === 'web')
    if (source && !selected && !keepDraft) {
      // Discarding and rewording a question should reuse the reviewed page.
      selected = { page:source.id, title:new URL(source.url).hostname, until:source.until }
      question.value = JSON.parse(request.prompt.input).request
      $('context').checked = $('previous').checked = false
    }
    const see = () => {
      const decision = accept => {
        hide()
        run('cloud', { id: request.id, digest: request.digest, accept }, keepDraft)
      }
      show('Send to ChatGPT?', p(`${request.binding.account} · ${request.binding.model}`),
        p('This one request uses your ChatGPT plan or credits. Review by ' + clock(request.until) + '.'), manage(),
        ...(source ? [heading('Page source'), p(source.url), p('Read ' + stamp(source.readAt) +
          ' · No saved entries included. Discarding stops the model request.', 'meta')] : []),
        heading('Instructions'), p(request.prompt.instructions, 'prose'),
        heading('Exact input'), node('pre', 'payload', request.prompt.input),
        div('actions', button('Discard', () => decision(false)), button('Send once', () => decision(true), 'btn primary')))
    }
    area.append(button('Preview request', see, 'btn'))
    see()
  }
  if (result.stats) {
    const { ms, calls, decision, tool } = result.stats
    const cost = Number.isSafeInteger(result.tokens) ? ` · ${result.tokens} answer-call tokens` : ''
    area.append(p(`${tool ? '1 page' : decision} · ${calls} model call${calls === 1 ? '' : 's'}${cost} · ${ms} ms`, 'meta stats'))
  }
  modeControls()
}

async function stream(path, payload, signal, onDelta, onStatus) {
  const response = await posts(path, payload, signal)
  if (!response.ok) throw apiError((await response.json()).error)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      const lines = (text + part.value).split('\n')
      text = lines.pop()
      for (const line of lines) {
        const item = JSON.parse(line)
        if (item.error) throw apiError(item.error)
        if (item.status) onStatus(item.status)
        if (item.delta) onDelta(item.delta)
        if (item.result) return item.result
      }
    }
  } finally { reader.releaseLock() }
  throw Error('Response interrupted. Refresh to check the review queue.')
}
async function run(path, payload, keepDraft = false) {
  if (pending) return
  $('toast').hidden = true
  const active = new AbortController()
  pending = active
  clearAnswer()
  $('banner').hidden = true
  const area = $('answer')
  const progress = p('Working…', 'meta')
  progress.setAttribute('role', 'status')
  const elapsed = span('meta')
  elapsed.setAttribute('aria-hidden', 'true')
  const output = p('', 'prose')
  const started = performance.now()
  const timer = setInterval(() => {
    const seconds = Math.floor((performance.now() - started) / 1000)
    elapsed.textContent = seconds + 's'
    if (seconds >= 5 && !output.textContent && !progress.dataset.waiting) {
      progress.dataset.waiting = 'true'
      progress.textContent = payload.mode === 'local' ?
        'Waiting for the local model. Loading it can take a minute. You can stop at any time.' :
        'Still waiting for an answer. You can stop at any time.'
    }
  },1000)
  area.hidden = false
  area.replaceChildren(div('subhead', progress, elapsed), output)
  $('submit').replaceChildren(icon('stop', 21))
  $('submit').setAttribute('aria-label', 'Stop')
  const controls = [$('mode'), $('context'), $('previous'), $('commands'), $('compare'), $('browse'), question]
  for (const control of controls) control.disabled = true
  try {
    const result = await stream(path, payload, active.signal, delta => {
      if (active.signal.aborted) return
      if (!output.textContent) progress.textContent = 'Writing…'
      output.textContent += delta
    }, status => {
      progress.dataset.waiting = 'true'
      progress.textContent = status
    })
    active.signal.throwIfAborted()
    if (!keepDraft && !['blocked','preview','discarded'].includes(result.type)) {
      question.value = ''
      selected = null
      $('context').checked = false
    }
    await refresh()
    resultView(result, keepDraft)
    if (!modal.open && page === 'today') {
      area.focus({preventScroll:true})
      area.scrollIntoView({ block: 'nearest' })
    }
  } catch (e) {
    clearAnswer()
    if (active.signal.aborted) notify('Stopped. Check Review for any pending changes.')
    else error(e)
  } finally {
    clearInterval(timer)
    pending = null
    for (const control of controls) control.disabled = false
    $('submit').replaceChildren(icon('up', 22))
    $('submit').setAttribute('aria-label', 'Ask')
  }
}

document.querySelectorAll('[data-page]').forEach(btn => btn.onclick = () => navigate(btn.dataset.page))
$('settings').append(icon('settings', 22))
$('settings').onclick = () => { if (state) settings() }
$('commands').prepend(icon('commands',16))
$('commands').onclick = examples
$('browse').prepend(icon('web', 16))
$('browse').onclick = () => { if (state) browse() }
question.addEventListener('input', webHint)
$('compare').onclick = () => compare()
$('submit').append(icon('up', 22))
$('mode').onchange = () => {
  if ($('mode').value === 'configure') {
    $('mode').value = $('mode').dataset.active || 'offline'
    return settings()
  }
  $('context').checked = false
  $('previous').checked = false
  modeControls()
}
$('ask').onsubmit = e => {
  e.preventDefault()
  if (pending) return pending.abort()
  if (!question.value.trim()) return question.focus()
  const mode = $('mode').value
  const text = selected && !/^\s*\/(ask|draft|decide)\s/i.test(question.value) ? '/ask ' + question.value : question.value
  run('ask', { text, mode, ...(mode === 'chatgpt' ? { model:selectedModel } : {}),
    ...(selected?.page ? { page:selected.page } : selected && {selected:{id:selected.id,version:selected.version}}),
    context: !selected && mode !== 'offline' && $('context').checked,
    previous: !selected && mode !== 'offline' && $('previous').checked ? [...lastAnswer].slice(0,3600).join('') : '' })
}
question.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    $('ask').requestSubmit()
  }
})
document.addEventListener('keydown', e => {
  if (!state || modal.open) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    navigate('today')
    question.focus()
  } else if (e.key === 'Escape' && pending) pending.abort()
})
window.addEventListener('focus', safely(async () => {
  if (watchingSignIn) await checkAccount()
  else if (state && page === 'today' && !pending && !modal.open) await refresh()
}))
safely(async () => {
  await refresh()
  if (state.settings.local) { $('mode').value = 'local'; modeControls() }
})()
