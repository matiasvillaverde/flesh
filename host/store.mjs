import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { entry } from './entries.mjs'
import { requireThat, strictObject } from './errors.mjs'

export const id = () => randomBytes(16).toString('hex')
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const defaultHome = () => process.env.FLESH_HOME || join(homedir(), '.local', 'share', 'flesh')
const reviewWindow = 15 * 60_000
const validID = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const normalize = title => title.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim()

function assertPrivate(path, dir) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && !dir) return
  requireThat(stat && (dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) &&
    stat.uid === process.getuid() && !(stat.mode & 0o077), 'unsafe_storage',
    'Use a private directory you own (0700) and regular, private database files (0600).', 403)
}

function openStore(home) {
  requireThat(isAbsolute(home) && resolve(home) !== '/', 'unsafe_storage', 'Choose an absolute, private data directory.')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  assertPrivate(home, true)
  const file = join(realpathSync(home), 'flesh.sqlite')
  for (const suffix of ['', '-journal', '-wal', '-shm']) assertPrivate(file + suffix, false)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 2000; PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE;')
  const version = db.prepare('PRAGMA user_version').get().user_version
  requireThat(version <= 1, 'db_version', 'This data was created by a newer version of Flesh.', 409)
  if (version === 0) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      due INTEGER NOT NULL, urgent INTEGER NOT NULL, expires INTEGER NOT NULL, done INTEGER NOT NULL,
      origin TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pending (
      id TEXT PRIMARY KEY, target TEXT NOT NULL, until INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, operation TEXT NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    PRAGMA user_version = 1;
    COMMIT;`)
  return db
}

const row = value => value && ({ ...value, urgent: !!value.urgent, done: !!value.done })
const unpack = p => ({ ...JSON.parse(p.payload), digest: p.digest })

export class Store {
  #db
  constructor(home, clock = Date.now) {
    this.#db = openStore(home)
    this.clock = clock
  }
  close() { this.#db.close() }
  #tx(work) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (e) {
      this.#db.exec('ROLLBACK')
      throw e
    }
  }

  #receipt(identity, operation, outcome, at) {
    this.#db.prepare('INSERT INTO receipts VALUES (?,?,?,?)').run(identity, operation, outcome, at)
    this.#db.exec('DELETE FROM receipts WHERE rowid NOT IN (SELECT rowid FROM receipts ORDER BY rowid DESC LIMIT 100)')
  }

  // Keep expired memories inspectable for explicit deletion, never for retrieval.
  #expirePending(now) {
    const expired = this.#db.prepare('SELECT id FROM pending WHERE until <= ?').all(now)
    for (const { id } of expired) this.#receipt(id, 'review', 'expired', now)
    if (expired.length) this.#db.prepare('DELETE FROM pending WHERE until <= ?').run(now)
  }
  get(key) {
    requireThat(validID(key), 'invalid_id', 'Check the entry ID.')
    const result = this.#db.prepare('SELECT * FROM entries WHERE id = ?').get(key)
    requireThat(result, 'missing_entry', 'Entry no longer exists. Refresh the list.', 404)
    return row(result)
  }
  list(active = true) {
    const cond = active ? 'WHERE done = 0 AND (expires = 0 OR expires > ?)' : ''
    return this.#db.prepare(`SELECT * FROM entries ${cond} ORDER BY updated DESC, rowid DESC`)
      .all(...(active ? [this.clock()] : [])).map(row)
  }
  reviews() {
    this.#tx(() => this.#expirePending(this.clock()))
    return this.#db.prepare('SELECT * FROM pending ORDER BY rowid DESC').all().map(unpack)
  }
  receipts() {
    return this.#db.prepare('SELECT * FROM receipts ORDER BY rowid DESC LIMIT 25').all()
  }
  startInference(key) {
    this.#tx(() => this.#receipt(key, 'chatgpt', 'unconfirmed', this.clock()))
  }
  finishInference(key) {
    this.#db.prepare("UPDATE receipts SET outcome='completed' WHERE id=? AND operation='chatgpt'").run(key)
  }
  setting(name) {
    return this.#db.prepare('SELECT value FROM preferences WHERE name=?').get(name)?.value
  }
  set(name, value) {
    this.#db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?)').run(name, value)
  }

  // Binding the full before + after values gives both clients an identical review.
  propose(change, origin = 'owner') {
    strictObject(change, ['op', 'entry', 'id', 'version'])
    const { op } = change
    requireThat(['create', 'update', 'forget', 'finish', 'reopen'].includes(op),
      'invalid_operation', 'Unknown operation.')
    return this.#tx(() => {
      const now = this.clock()
      this.#expirePending(now)
      requireThat(this.#db.prepare('SELECT count(*) AS n FROM pending').get().n < 32,
        'review_limit', 'Review or discard some pending items first.', 409)
      let before = null, after = null
      if (op === 'create') {
        requireThat(change.id === undefined && change.version === undefined, 'invalid_target', 'A new entry has no target.')
      } else {
        before = this.get(change.id)
        requireThat(change.version === before.version, 'stale', 'This entry changed. Reopen it before editing.', 409)
      }
      if (op === 'create' || op === 'update') {
        after = entry(change.entry, now)
        requireThat(!before || before.kind === after.kind, 'bad_kind', 'Keep the original kind.')
        if (after.kind === 'memory') this.#checkMemory(after.title, before?.id)
      } else {
        requireThat(change.entry === undefined, 'invalid_fields', 'This action takes no replacement content.')
        if (op !== 'forget') {
          requireThat(before.kind === 'task' && before.done === (op === 'reopen'),
            'bad_state', 'Check the current task state.', 409)
        }
      }
      const payload = { id: id(), op, before, after, origin, created: now, until: now + reviewWindow }
      const hash = digest(payload)
      this.#db.prepare('INSERT INTO pending VALUES (?,?,?,?,?)')
        .run(payload.id, before?.id ?? '', payload.until, JSON.stringify(payload), hash)
      return { ...payload, digest: hash }
    })
  }
  #checkMemory(title, except) {
    const all = this.#db.prepare("SELECT id,title FROM entries WHERE kind='memory'").all()
    requireThat(!all.some(x => x.id !== except && normalize(x.title) === normalize(title)),
      'duplicate_memory', 'That memory already exists. Edit it to replace the old value.', 409)
  }

  resolve({ id: key, digest: expected, accept }) {
    requireThat(validID(key) && typeof accept === 'boolean' && typeof expected === 'string',
      'invalid_review', 'Review the complete proposal before deciding.')
    return this.#tx(() => {
      const now = this.clock()
      const p = this.#db.prepare('SELECT * FROM pending WHERE id=?').get(key)
      requireThat(p && now < p.until, 'review_gone', 'Already decided or expired. Refresh your reviews.', 409)
      const proposal = JSON.parse(p.payload)
      requireThat(proposal.id === key && proposal.until === p.until && digest(proposal) === expected &&
        p.digest === expected, 'review_changed', 'Review changed. Open the current version.', 409)
      const { op, before, after, origin } = proposal
      this.#db.prepare('DELETE FROM pending WHERE id = ?').run(key)
      if (!accept) {
        this.#receipt(key, op, 'discarded', now)
        return { id: key, outcome: 'discarded' }
      }
      if (before) {
        const current = this.get(before.id)
        requireThat(current.version === before.version, 'stale', 'Entry changed. Review it again.', 409)
        // Retire concurrent previews, including any previous contents, in this transaction.
        this.#db.prepare('DELETE FROM pending WHERE target = ?').run(before.id)
      }
      const target = before?.id ?? id()
      if (op === 'create' || op === 'update') {
        const e = entry(after, now)
        if (e.kind === 'memory') this.#checkMemory(e.title, before?.id)
        if (!before) {
          requireThat(this.#db.prepare('SELECT count(*) AS n FROM entries').get().n < 500,
            'entry_limit', 'The local library is full. Export and remove an entry first.', 409)
        }
        this.#db.prepare('INSERT OR REPLACE INTO entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(target, e.kind, e.title, e.body, e.due, +e.urgent, e.expires, +(before?.done ?? false),
            before?.origin ?? origin, before?.created ?? now, now, (before?.version ?? 0) + 1)
      } else if (op === 'forget') {
        this.#db.prepare('DELETE FROM entries WHERE id = ?').run(target)
      } else {
        requireThat(op === 'finish' || op === 'reopen', 'invalid_operation', 'Unknown operation.')
        this.#db.prepare('UPDATE entries SET done = ?, updated = ?, version = version + 1 WHERE id = ?')
          .run(+(op === 'finish'), now, target)
      }
      this.#receipt(key, op, 'applied', now)
      return { id: key, op, outcome: 'applied', entry: op === 'forget' ? null : this.get(target) }
    })
  }
}
