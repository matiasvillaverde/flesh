import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { sourceDigest, binary } from '../host/engine.mjs'

const fileHash = createHash('sha256').update(readFileSync(binary)).digest('hex')
writeFileSync(binary + '.sha256', sourceDigest() + ' ' + fileHash + '\n', { mode: 0o600 })
