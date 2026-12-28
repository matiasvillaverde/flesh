import { core, ranked, isolated } from './engine.mjs'
import { clean, requireThat, strictObject } from './errors.mjs'
import { parseCapture } from './entries.mjs'
import { id, digest } from './store.mjs'
import { classify, localAnswer, discover, modelSettings } from './models.mjs'
import { BloodBrowser } from './browser.mjs'
import { pageRequest } from './public-page.mjs'

export const examples = [
  ['Today', 'What should I do first?'],
  ['Blood Browser', '/browse https://bloodbrowser.context.dev/'],
  ['Memory', 'Remember Coffee = Flat white for 30 days'],
  ['Vault', 'Note Ferry | The last boat leaves at 18:20.'],
  ['Task', 'Remind me to book the ferry tomorrow at 9am'],
  ['Search', 'Find ferry'],
  ['Weigh', 'Weigh Train: 4,2,1 | Drive: 5,4,3'],
  ['Ask', '/ask What can I cook with chickpeas?'],
  ['Decision', 'Decide between a day trip and a weekend away'],
  ['Draft', 'Draft a friendly invitation to dinner']
]

// Blood returns a byte index in folded UTF-8. Work with Unicode scalars here
// so the preview, the exact provider payload and the displayed source agree.
function excerpt({ body, anchor }, limit = 900) {
  const chars = [...body]
  const before = Buffer.from(body.toLowerCase()).subarray(0, anchor).toString('utf8')
  const offset = [...before].length
  if (chars.length <= limit) return { body, offset }
  const start = Math.min(chars.length - limit + 1, Math.max(0, offset - Math.floor(limit * 0.29)))
  const end = Math.min(chars.length, start + limit - (start ? 1 : 0))
  const stop = end < chars.length ? end - 1 : end
  return { body: (start ? '…' : '') + chars.slice(start, stop).join('') + (end < chars.length ? '…' : ''),
    offset: offset - start + (start ? 1 : 0) }
}
const source = (e, index) => ({ ref: index + 1, id: e.id, version: e.version, kind: e.kind,
  title: e.title, ...excerpt(e), why: e.why })
const brief = tasks => {
  if (!tasks.length) return 'Nothing on your list. Add a task or leave the time open.'
  const [first, next] = tasks
  return `Start with “${first.title}”. ${first.why}.` + (next ? ` Then “${next.title}”.` : '')
}

function requestPrompt(plan, sources, previous) {
  const evidence = sources.map(({ ref, kind, title, body, url, readAt, clipped }) => ({ ref, kind, title, body,
    ...(kind === 'web' && { url, readAt:new Date(readAt).toISOString(), clipped }) }))
  const hint = sources[0]?.kind === 'web' ? 'web' : sources.length ? 'entries' : ''
  return { instructions: core('instructions', { text: plan.intent, hint }),
    input: JSON.stringify({ request: plan.value, ...(previous ? { previous } : {}), sources: evidence }) }
}

export class Assistant {
  #store
  #settings
  #cloud
  #previews = new Map()
  #pages = new Map()
  #browser
  #demo
  #catalog

  constructor(store, settings, cloud, demo = false, browser = new BloodBrowser()) {
    this.#store = store
    this.#settings = settings
    this.#cloud = cloud
    this.#demo = demo
    this.#browser = browser
  }

  async localModels(data) {
    strictObject(data, ['server'])
    const list = await discover(data.server)
    this.#catalog = { ...list, id: id(), until: this.#store.clock() + 120000 }
    return this.#catalog
  }

  useLocal(data) {
    strictObject(data, ['id', 'local', 'decision'])
    const list = this.#catalog
    requireThat(list && list.id === data.id && this.#store.clock() < list.until &&
      list.models.includes(data.local) && (!data.decision || list.models.includes(data.decision)),
      'stale_catalog', 'Refresh the local models and select again.', 409)
    this.#settings = modelSettings({ FLESH_LOCAL_MODEL:data.local, FLESH_DECISION_MODEL:data.decision,
      FLESH_LOCAL_PORT:list.port })
    this.#catalog = null
    return this.#settings
  }

  state() {
    const now = this.#store.clock()
    const active = this.#store.list()
    const rows = this.#store.list(false)
    const tasks = ranked('agenda', active.filter(r => r.kind === 'task'), '', now)
    // Keep large Markdown bodies off the dashboard. Fetch only the selected entry.
    const entries = rows.map(({ body, ...r }) => ({ ...r, excerpt: [...body].slice(0, 130).join(''),
      expired: !!r.expires && r.expires <= now }))
    return { now, demo: this.#demo, isolated, entries, examples, tools:{ browse:this.#browser.status() },
      agenda: tasks.map(({ id, why }) => ({ id, why })), brief: brief(tasks),
      reviews: this.#store.reviews(), receipts: this.#store.receipts(),
      settings: this.#settings, chatgpt: this.#cloud.status(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  }

  // Follow-ups use an opaque, short-lived handle. No client-supplied page
  // content can masquerade as fetched evidence, and no follow-up fetches again.
  #page(key) {
    const page = this.#pages.get(key)
    requireThat(page && page.until > this.#store.clock(), 'page_expired',
      'That page is no longer available. Read the link again.', 409)
    return page
  }

  async #read(url, signal) {
    const data = await this.#browser.read(url, signal)
    signal.throwIfAborted()
    const readAt = this.#store.clock()
    const ttl = 10 * 60 * 1000
    const page = Object.freeze({ ...data, id:id(), readAt, until:readAt + ttl })
    if (this.#pages.size >= 8) this.#pages.delete(this.#pages.keys().next().value)
    this.#pages.set(page.id, page)
    const key = page.id
    setTimeout(() => this.#pages.delete(key), ttl).unref()
    return page
  }

  async ask(data, signal, onText, onStatus) {
    strictObject(data, ['text', 'mode', 'model', 'context', 'previous', 'selected', 'page'])
    const text = clean(data.text, 5000, 'Request')
    const { mode = 'offline', model, context = false } = data
    const previous = data.previous ? clean(data.previous, 3600, 'Previous answer') : ''
    requireThat(typeof context === 'boolean' && ['offline', 'local', 'chatgpt'].includes(mode),
      'invalid_mode', 'Choose No model, Local or ChatGPT.')
    let selected, page, previewBinding
    if (data.page !== undefined) {
      requireThat(mode !== 'offline' && !context && !previous && data.selected === undefined,
        'source_scope', 'Choose a model and use only this page.', 409)
      page = this.#page(data.page)
    }
    if (data.selected !== undefined) {
      strictObject(data.selected, ['id','version'])
      requireThat(mode !== 'offline' && !context && !previous, 'source_scope',
        'Use just this entry or remove the selection.', 409)
      selected = this.#store.get(data.selected.id)
      requireThat(selected.version === data.selected.version && !selected.done &&
        (!selected.expires || selected.expires > this.#store.clock()), 'source_changed',
        'That entry changed, was completed or expired. Open it again.', 409)
    }
    const { local, decision } = this.#settings
    const judge = !selected && !page && mode === 'local' && decision
    const start = performance.now()
    const stats = { decision: 'Blood', calls: 0 }
    const result = payload => ({ ...payload, stats: { ...stats, ms: Math.round(performance.now() - start) } })
    let plan = core('plan', { text, mode, hint: judge ? 'route' : '' })
    requireThat(!(selected || page) || ['infer','preview'].includes(plan.action), 'source_scope',
      'Use /ask, /draft or /decide to work with the selected source.', 409)
    if (plan.action === 'classify' && judge) {
      stats.calls++
      const hint = await classify(judge, text, signal)
      signal.throwIfAborted()
      stats.decision = judge.name + ' → Blood'
      stats.suggestion = hint
      plan = core('plan', { text, mode, hint })
    }
    signal.throwIfAborted()
    if (plan.action === 'fetch') {
      requireThat(plan.intent === 'browse' && !stats.suggestion && !context && !previous,
        'source_scope', 'Turn off Use matches and Last answer to read a public page.', 409)
      const { url, question } = pageRequest(plan.value)
      if (question && mode === 'local') requireThat(local, 'model_missing', 'Choose a local model before asking a question.', 409)
      if (question && mode === 'chatgpt') previewBinding = this.#cloud.binding(model)
      stats.intent = 'browse'
      stats.tool = 'Blood Browser'
      onStatus?.('Reading ' + url.hostname + ' with Blood Browser…')
      page = await this.#read(url, signal)
      if (!question || mode === 'offline') {
        return result({ type:'page', text:question ? 'Choose a model to answer your question about this page.' :
          'Page read. Nothing saved.', sources:[page], ...(question && { question }) })
      }
      onStatus?.(mode === 'local' ? 'Answering from the page with your local model…' : 'Preparing a ChatGPT preview…')
      plan = core('plan', { text:'/ask ' + question, mode })
    }
    const { intent, action, reason, value } = plan
    stats.intent ??= intent
    const now = this.#store.clock()
    if (action === 'stop') return result({ type: 'blocked', text: reason })
    if (action === 'read') {
      if (intent === 'browser_info') {
        const tool = this.#browser.status()
        return result({ type:'help', text:tool.ready ?
          reason + ' Try /browse https://example.com/ with an optional question. The site sees your visit. ' +
          'Read without a model or use a local model or a reviewed ChatGPT request.' : tool.message })
      }
      if (intent === 'help') return result({ type: 'help', text: examples.map(([k, v]) => k + ' — ' + v).join('\n') })
      if (intent === 'today') {
        const tasks = ranked('agenda', this.#store.list().filter(r => r.kind === 'task'), '', now)
        return result({ type: 'today', text: brief(tasks), sources: tasks.slice(0, 8).map(source) })
      }
      if (intent === 'weigh') {
        const choices = core('weigh', { text: value })
        requireThat(choices.length, 'bad_choices',
          'Give 2 to 6 options. Score value, effort and risk from 1 to 5, like “Weigh Rail: 4,2,1 | Car: 5,4,3”.')
        const [a, b] = choices
        const tie = a.score === b.score
        const verdict = !tie ? `I’d choose ${a.name}.` : a.risk < b.risk ?
          `I’d choose ${a.name} for lower risk.` : a.effort < b.effort ?
          `I’d choose ${a.name} for less effort.` : 'It’s a tie. Try the more reversible option first.'
        return result({ type: 'decision', text: verdict + ' ' + reason, choices })
      }
      if (intent === 'find') {
        const hits = ranked('search', this.#store.list(), value, now)
        const message = hits.length ? `${hits.length} match${hits.length === 1 ? '' : 'es'}${hits.length > 8 ? ' · first 8 shown' : ''}.`
          : 'No matching saved material. Try a different phrase.'
        return result({ type: 'search', text: reason + ' ' + message, sources: hits.slice(0, 8).map(source) })
      }
    }
    if (action === 'review' && ['task', 'memory', 'note'].includes(intent)) {
      requireThat(!stats.suggestion, 'bad_plan', 'Use /task, /note or /remember to save an entry.')
      const proposed = parseCapture(intent, value, now)
      const review = this.#store.propose({ op: 'create', entry: proposed })
      return result({ type: 'review', text: reason, review })
    }

    requireThat(['draft', 'decide', 'answer'].includes(intent) &&
      ((action === 'infer' && mode === 'local') || (action === 'preview' && mode === 'chatgpt')),
      'bad_plan', 'The requested action is unavailable.')
    let sources = []
    if (page) {
      const [hit] = ranked('search', [{ ...page, updated:page.readAt, expires:page.until, due:0 }], value, now)
      const passage = excerpt({ body:page.body, anchor:hit?.anchor ?? 0 }, 4800)
      sources = [{ ...page, ...passage, clipped:page.clipped || page.body !== passage.body }]
    } else if (selected) {
      const [hit] = ranked('search', [selected], value, now)
      sources = [source({ ...selected, anchor:hit?.anchor ?? 0, why:'Selected by you' }, 0)]
    } else if (context) sources = ranked('search', this.#store.list(), value, now).slice(0, 4).map(source)
    const prompt = requestPrompt(plan, sources, previous)
    if (mode === 'chatgpt') {
      const binding = previewBinding ?? this.#cloud.binding(model)
      const preview = { id: id(), until: Math.min(now + 120000, page?.until ?? Infinity), binding, prompt, sources }
      this.#prune()
      requireThat(this.#previews.size < 8, 'preview_limit', 'Close a preview or let it expire.', 409)
      this.#previews.set(preview.id, preview)
      const key = preview.id
      setTimeout(() => this.#previews.delete(key), preview.until - now).unref()
      return result({ type: 'preview', text: reason, preview: { ...preview, digest: digest(preview) } })
    }
    stats.calls++
    const answer = await localAnswer(local, prompt, signal, onText)
    return result({ type: 'answer', ...answer, sources, model: local.name })
  }

  #prune() {
    const now = this.#store.clock()
    for (const [k, preview] of this.#previews) if (now >= preview.until) this.#previews.delete(k)
  }
  clearPreviews() { this.#previews.clear() }

  async reviewCloud(data, signal, onText) {
    strictObject(data, ['id', 'digest', 'accept'])
    const start = performance.now()
    this.#prune()
    const p = this.#previews.get(data.id)
    requireThat(p && digest(p) === data.digest && typeof data.accept === 'boolean',
      'preview_gone', 'Preview changed, expired or already used. Prepare a new one.', 409)
    this.#previews.delete(data.id)
    if (!data.accept) return p.sources[0]?.kind === 'web' ?
      { type:'discarded', text:'Nothing sent to ChatGPT.', sources:p.sources } :
      { type:'discarded', text:'Nothing sent.' }
    const validate = () => {
      const now = this.#store.clock()
      requireThat(p.until > now, 'preview_gone', 'Preview expired. Prepare a new request.', 409)
      for (const s of p.sources) {
        if (s.kind === 'web') {
          this.#page(s.id)
          continue
        }
        const current = this.#store.get(s.id)
        requireThat(!current.done && current.version === s.version && (!current.expires || current.expires > now),
          'source_changed', 'A source changed or expired. Review a new request.', 409)
      }
    }
    validate()
    signal.throwIfAborted()
    const answer = await this.#cloud.answer(p.binding, p.prompt, signal, onText, () => {
      // Renewal may have taken time. Recheck sources immediately before dispatch.
      validate()
      this.#store.startInference(p.id)
    })
    this.#store.finishInference(p.id)
    return { type: 'answer', ...answer, model: p.binding.model, sources: p.sources,
      stats: { decision: 'Reviewed', calls: 1, ms: Math.round(performance.now() - start) } }
  }
}
