/**
 * dsh-html-reports: filesystem store for HTML reports.
 *
 * Pure Node helpers shared by the host half (tools + HTTP routes) and the test
 * suite. Nothing here imports DeepSeek Harness packages, so it can be unit
 * tested with plain `node --test` and reused by other integrations.
 */
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** Index file kept inside the reports directory; dot-prefixed so scans skip it. */
export const INDEX_FILE = '.dsh-html-reports.json'

/** Extensions treated as an HTML report. */
export const HTML_EXTENSIONS = Object.freeze(['.html', '.htm'])

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg'])
const MAX_SCAN_FILES = 4000
const DEFAULT_MAX_DEPTH = 4
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

/** Default subdirectory (relative to the session workspace) holding reports. */
export const DEFAULT_DIR_NAME = '.dsh-html-reports'

/** The effective DSH home directory (`DSH_HOME`, else `~/.dsh`). */
export function dshHome() {
  const value = process.env.DSH_HOME?.trim()
  return value ? path.resolve(value) : path.join(homedir(), '.dsh')
}

/**
 * Resolve the directory that holds reports.
 *
 * Precedence: the plugin `reportsDir` config, then `HTML_REPORTS_DIR`, then
 * `<DSH_HOME>/html-reports`. `~`, `${HOME}`, `${DSH_HOME}` and `${cwd}` are
 * expanded; relative paths resolve against the server process working
 * directory.
 *
 * @param {unknown} configured - plugin config value (`reportsDir`).
 * @returns {string} absolute, normalized directory path.
 */
export function resolveReportsDir(configured) {
  const fromConfig = typeof configured === 'string' ? configured.trim() : ''
  const fromEnv = typeof process.env.HTML_REPORTS_DIR === 'string' ? process.env.HTML_REPORTS_DIR.trim() : ''
  let dir = fromConfig || fromEnv || path.join(dshHome(), 'html-reports')
  dir = dir
    .replace(/\$\{DSH_HOME\}/g, dshHome())
    .replace(/\$\{HOME\}/g, homedir())
    .replace(/\$\{cwd\}/g, process.cwd())
  if (dir === '~') dir = homedir()
  else if (dir.startsWith('~/')) dir = path.join(homedir(), dir.slice(2))
  if (!path.isAbsolute(dir)) dir = path.resolve(process.cwd(), dir)
  return path.normalize(dir)
}

/**
 * Resolve the reports directory for ONE session.
 *
 * The 0.1.1 default ties reports to the project: `<session cwd>/<dirName>`
 * (`dirName` defaults to {@link DEFAULT_DIR_NAME}). An explicit `reportsDir`
 * config or `HTML_REPORTS_DIR` still wins, which keeps a shared directory
 * possible; without a session cwd the plugin falls back to
 * `<DSH_HOME>/html-reports`.
 *
 * @param {{ configured?: string, dirName?: string, cwd?: string }} [options]
 * @returns {string} absolute, normalized directory path.
 */
export function resolveSessionDir(options = {}) {
  const configured = typeof options.configured === 'string' ? options.configured.trim() : ''
  if (configured !== '') return resolveReportsDir(configured)
  const fromEnv = typeof process.env.HTML_REPORTS_DIR === 'string' ? process.env.HTML_REPORTS_DIR.trim() : ''
  if (fromEnv !== '') return resolveReportsDir(fromEnv)
  const name = typeof options.dirName === 'string' && options.dirName.trim() !== ''
    ? options.dirName.trim()
    : DEFAULT_DIR_NAME
  const cwd = typeof options.cwd === 'string' ? options.cwd.trim() : ''
  if (cwd !== '') return path.join(path.resolve(cwd), name)
  return path.join(dshHome(), 'html-reports')
}

/**
 * Turn a report title into a portable file stem.
 *
 * Keeps Unicode letters (including CJK), digits, `-` and `_`; everything else
 * collapses into a single dash. Returns an empty string when nothing usable
 * is left.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function slugify(value) {
  const text = String(value ?? '').normalize('NFKC').trim().toLowerCase()
  if (!text) return ''
  return text
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')
}

/**
 * Normalize a report-relative path and reject anything that could escape the
 * reports directory (absolute paths, `..` segments, NUL bytes, dotfiles).
 *
 * @param {unknown} rel
 * @returns {string | null} POSIX-style relative path, or null when unsafe.
 */
export function normalizeRel(rel) {
  if (typeof rel !== 'string') return null
  const value = rel.trim().replace(/\\/g, '/')
  if (!value || value.includes('\0')) return null
  const normalized = path.posix.normalize(value)
  if (normalized === '.' || normalized === '..') return null
  if (normalized.startsWith('../')) return null
  if (path.posix.isAbsolute(normalized)) return null
  if (normalized.split('/').some(segment => segment === '..')) return null
  return normalized
}

/**
 * Resolve a report-relative path to an absolute path inside `root`.
 *
 * @param {string} root
 * @param {unknown} rel
 * @returns {string}
 * @throws {Error} when the relative path is unsafe.
 */
export function resolveInside(root, rel) {
  const normalized = normalizeRel(rel)
  if (normalized === null) throw Object.assign(new Error('invalid report path'), { status: 400 })
  const abs = path.join(root, normalized)
  const relative = path.relative(root, abs)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw Object.assign(new Error('report path escapes the reports directory'), { status: 400 })
  }
  return abs
}

/** True when `abs` resolves (through symlinks) inside `root`. */
export async function isInsideRoot(root, abs) {
  let realRoot
  let real
  try {
    realRoot = await fs.realpath(root)
    real = await fs.realpath(abs)
  } catch {
    return false
  }
  return real === realRoot || real.startsWith(realRoot + path.sep)
}

/** Extract the document title from the first chunk of an HTML string. */
export function titleFromHtml(text) {
  const source = String(text ?? '')
  const match = /<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(source)
  if (match === null) return ''
  return decodeEntities(match[1]).replace(/\s+/g, ' ').trim().slice(0, 200)
}

function decodeEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_all, hex) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_all, dec) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function safeCodePoint(code) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/** Format an ISO timestamp for a fallback file stem. */
export function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('')
}

/** The public URL path used by the Web UI to open one report. */
export function reportUrl(rel) {
  return `/html-reports/view?rel=${encodeURIComponent(rel)}`
}

async function readIndex(root) {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(root, INDEX_FILE), 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && parsed.version === 1
      && parsed.entries !== null && typeof parsed.entries === 'object') {
      return parsed
    }
  } catch {
    // Missing or unreadable index: start from an empty one.
  }
  return { version: 1, entries: {} }
}

async function writeIndex(root, index) {
  await fs.mkdir(root, { recursive: true })
  const target = path.join(root, INDEX_FILE)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  await fs.rename(tmp, target)
}

async function walkFiles(root, dir, depth, maxDepth, out) {
  if (depth > maxDepth || out.length >= MAX_SCAN_FILES) return
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_SCAN_FILES) return
    const name = entry.name
    if (name.startsWith('.') || SKIP_DIRS.has(name)) continue
    const abs = path.join(dir, name)
    if (entry.isDirectory()) {
      await walkFiles(root, abs, depth + 1, maxDepth, out)
      continue
    }
    if (!entry.isFile()) continue
    if (!HTML_EXTENSIONS.includes(path.extname(name).toLowerCase())) continue
    out.push(abs)
  }
}

/**
 * List every HTML report under `root`, newest first.
 *
 * Files written by hand (or by another tool) are picked up automatically;
 * titles come from the index when present, else from `<title>`, else from the
 * file name.
 *
 * @param {string} root
 * @param {{ maxDepth?: number }} [options]
 * @returns {Promise<{ dir: string, exists: boolean, items: object[] }>}
 */
export async function listReports(root, options = {}) {
  let stat
  try {
    stat = await fs.stat(root)
  } catch {
    return { dir: root, exists: false, items: [] }
  }
  if (!stat.isDirectory()) return { dir: root, exists: false, items: [] }

  const index = await readIndex(root)
  const files = []
  await walkFiles(root, root, 0, options.maxDepth ?? DEFAULT_MAX_DEPTH, files)

  const items = []
  for (const abs of files) {
    let fileStat
    try {
      fileStat = await fs.stat(abs)
    } catch {
      continue
    }
    if (!fileStat.isFile() || !(await isInsideRoot(root, abs))) continue
    const rel = path.relative(root, abs).split(path.sep).join('/')
    const meta = index.entries[rel] ?? {}
    const title = typeof meta.title === 'string' && meta.title.trim()
      ? meta.title.trim()
      : (await readTitle(abs)) || path.basename(rel, path.extname(rel))
    items.push({
      rel,
      name: path.posix.basename(rel),
      title,
      summary: typeof meta.summary === 'string' ? meta.summary : '',
      size: fileStat.size,
      mtime: fileStat.mtime.toISOString(),
      createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : fileStat.birthtime.toISOString(),
      updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : fileStat.mtime.toISOString(),
      archived: typeof meta.archivedAt === 'string' && meta.archivedAt !== '',
      archivedAt: typeof meta.archivedAt === 'string' ? meta.archivedAt : null,
      sessionId: typeof meta.sessionId === 'string' ? meta.sessionId : '',
      url: reportUrl(rel),
    })
  }
  items.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : a.rel.localeCompare(b.rel)))
  return { dir: root, exists: true, items }
}

async function readTitle(abs) {
  try {
    const handle = await fs.open(abs, 'r')
    try {
      const buffer = Buffer.alloc(64 * 1024)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return titleFromHtml(buffer.subarray(0, bytesRead).toString('utf8'))
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}

/**
 * Write (or overwrite) one report and update the index.
 *
 * @param {string} root - reports directory.
 * @param {{
 *   title: string,
 *   html: string,
 *   summary?: string,
 *   filename?: string,
 *   sessionId?: string,
 *   overwrite?: boolean,
 *   maxBytes?: number,
 * }} input
 * @returns {Promise<object>} the stored report record.
 */
export async function putReport(root, input) {
  const title = String(input?.title ?? '').trim()
  if (title === '') throw Object.assign(new Error('title is required'), { status: 400 })
  const html = String(input?.html ?? '')
  if (html.trim() === '') throw Object.assign(new Error('html is required'), { status: 400 })
  const maxBytes = Number.isFinite(input?.maxBytes) ? input.maxBytes : DEFAULT_MAX_BYTES
  const bytes = Buffer.byteLength(html, 'utf8')
  if (bytes > maxBytes) {
    throw Object.assign(new Error(`html is too large (${bytes} bytes, limit ${maxBytes})`), { status: 413 })
  }

  await fs.mkdir(root, { recursive: true })
  const base = slugify(input?.filename || title) || `report-${stamp()}`
  let rel = `${base}.html`
  let counter = 2
  const overwrite = input?.overwrite !== false
  while (!overwrite && await pathExists(path.join(root, rel))) {
    rel = `${base}-${counter}.html`
    counter += 1
    if (counter > 999) {
      rel = `${base}-${stamp()}.html`
      break
    }
  }

  const abs = path.join(root, rel)
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, html, 'utf8')
  await fs.rename(tmp, abs)

  const index = await readIndex(root)
  const before = index.entries[rel] ?? {}
  const now = new Date().toISOString()
  const entry = {
    ...before,
    title,
    createdAt: typeof before.createdAt === 'string' ? before.createdAt : now,
    updatedAt: now,
    bytes,
  }
  if (typeof input?.summary === 'string' && input.summary.trim() !== '') entry.summary = input.summary.trim()
  else if (typeof input?.summary === 'string') delete entry.summary
  if (typeof input?.sessionId === 'string' && input.sessionId !== '') entry.sessionId = input.sessionId
  index.entries[rel] = entry
  await writeIndex(root, index)

  return {
    rel,
    title,
    summary: typeof entry.summary === 'string' ? entry.summary : '',
    path: abs,
    url: reportUrl(rel),
    size: bytes,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    archived: typeof entry.archivedAt === 'string' && entry.archivedAt !== '',
    created: Object.keys(before).length === 0,
  }
}

/**
 * Archive or restore one report. Archiving only changes the index; the file
 * stays on disk and can be restored at any time.
 *
 * @param {string} root
 * @param {unknown} rel
 * @param {boolean} archived
 * @returns {Promise<object>} the updated record.
 */
export async function setArchived(root, rel, archived) {
  const abs = resolveInside(root, rel)
  let stat
  try {
    stat = await fs.stat(abs)
  } catch {
    throw Object.assign(new Error('report not found'), { status: 404 })
  }
  if (!stat.isFile() || !(await isInsideRoot(root, abs))) {
    throw Object.assign(new Error('report not found'), { status: 404 })
  }
  const normalized = normalizeRel(rel)
  const index = await readIndex(root)
  const before = index.entries[normalized] ?? {}
  const now = new Date().toISOString()
  const entry = {
    ...before,
    createdAt: typeof before.createdAt === 'string' ? before.createdAt : now,
  }
  if (archived) entry.archivedAt = typeof before.archivedAt === 'string' && before.archivedAt !== '' ? before.archivedAt : now
  else delete entry.archivedAt
  index.entries[normalized] = entry
  await writeIndex(root, index)
  return {
    rel: normalized,
    title: typeof entry.title === 'string' ? entry.title : path.basename(normalized, path.extname(normalized)),
    archived: archived === true,
    archivedAt: typeof entry.archivedAt === 'string' ? entry.archivedAt : null,
    url: reportUrl(normalized),
  }
}

/**
 * Read one report's bytes for the HTTP viewer.
 *
 * @param {string} root
 * @param {unknown} rel
 * @returns {Promise<{ rel: string, abs: string, buffer: Buffer, size: number }>}
 */
export async function readReportFile(root, rel) {
  const normalized = normalizeRel(rel)
  if (normalized === null) throw Object.assign(new Error('invalid report path'), { status: 400 })
  if (!HTML_EXTENSIONS.includes(path.extname(normalized).toLowerCase())) {
    throw Object.assign(new Error('not an HTML report'), { status: 415 })
  }
  const abs = path.join(root, normalized)
  if (!(await isInsideRoot(root, abs))) {
    throw Object.assign(new Error('report not found'), { status: 404 })
  }
  let stat
  try {
    stat = await fs.stat(abs)
  } catch {
    throw Object.assign(new Error('report not found'), { status: 404 })
  }
  if (!stat.isFile()) throw Object.assign(new Error('report not found'), { status: 404 })
  const buffer = await fs.readFile(abs)
  return { rel: normalized, abs, buffer, size: stat.size }
}

/** Where the plugin records report directories it has served or written. */
export function dirsRegistryFile() {
  return path.join(dshHome(), 'html-reports-dirs.json')
}

/**
 * Remember one reports directory so links can be resolved without a live
 * session later (the registry lives in DSH_HOME, not in the report folder).
 * Best effort: failures never break a request.
 */
export async function rememberReportsDir(dir) {
  try {
    const file = dirsRegistryFile()
    let dirs = []
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (Array.isArray(parsed?.dirs)) dirs = parsed.dirs.filter(item => typeof item === 'string')
    } catch {
      // first run
    }
    if (!dirs.includes(dir)) {
      dirs.push(dir)
      if (dirs.length > 100) dirs = dirs.slice(-100)
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      await fs.writeFile(tmp, `${JSON.stringify({ version: 1, dirs }, null, 2)}\n`, 'utf8')
      await fs.rename(tmp, file)
    }
  } catch {
    // ignore registry failures
  }
  return dir
}

/** Directories remembered by {@link rememberReportsDir}. */
export async function knownReportsDirs() {
  try {
    const parsed = JSON.parse(await fs.readFile(dirsRegistryFile(), 'utf8'))
    return Array.isArray(parsed?.dirs) ? parsed.dirs.filter(item => typeof item === 'string') : []
  } catch {
    return []
  }
}

/**
 * Find which directory holds one report: the session-resolved directory first,
 * then every remembered directory. Returns null when none has the file.
 */
export async function findReportDir(primary, rel, extraDirs) {
  const normalized = normalizeRel(rel)
  if (normalized === null) return null
  const extras = Array.isArray(extraDirs) ? extraDirs : await knownReportsDirs()
  const seen = new Set()
  for (const dir of [primary, ...extras]) {
    if (typeof dir !== 'string' || dir === '') continue
    const resolved = path.resolve(dir)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    try {
      const abs = path.join(resolved, normalized)
      if (!(await isInsideRoot(resolved, abs))) continue
      const stat = await fs.stat(abs)
      if (stat.isFile()) return resolved
    } catch {
      // try the next candidate
    }
  }
  return null
}

/** Max number of questionnaire submissions kept per report. */
const MAX_SUBMISSIONS = 5000
/** Max serialized size of one submission payload. */
const MAX_SUBMISSION_BYTES = 256 * 1024
/** Max size of the whole sidecar data file. */
const MAX_DATA_FILE_BYTES = 4 * 1024 * 1024

/**
 * The sidecar data file for one report (`<report>.data.json`). Questionnaire
 * answers and mirrored localStorage entries live there, next to the report.
 */
export function dataFileFor(root, rel) {
  return `${resolveInside(root, rel)}.data.json`
}

/**
 * Read the sidecar data of one report. Missing/corrupt files read as empty.
 *
 * @param {string} root
 * @param {unknown} rel
 * @returns {Promise<{ version: 1, rel: string, updatedAt: string | null, localStorage: Record<string, string>, submissions: object[] }>}
 */
export async function readData(root, rel) {
  const normalized = normalizeRel(rel)
  if (normalized === null || !HTML_EXTENSIONS.includes(path.extname(normalized).toLowerCase())) {
    throw Object.assign(new Error('invalid report path'), { status: 400 })
  }
  let parsed = null
  try {
    parsed = JSON.parse(await fs.readFile(`${path.join(root, normalized)}.data.json`, 'utf8'))
  } catch {
    // no data yet
  }
  const data = parsed !== null && typeof parsed === 'object' ? parsed : {}
  const store = data.localStorage !== null && typeof data.localStorage === 'object' && !Array.isArray(data.localStorage)
    ? data.localStorage
    : {}
  return {
    version: 1,
    rel: normalized,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    localStorage: store,
    submissions: Array.isArray(data.submissions) ? data.submissions : [],
  }
}

async function writeData(root, data) {
  const target = `${path.join(root, data.rel)}.data.json`
  const text = `${JSON.stringify(data, null, 2)}\n`
  if (Buffer.byteLength(text) > MAX_DATA_FILE_BYTES) {
    throw Object.assign(new Error('report data file is too large'), { status: 413 })
  }
  await fs.mkdir(root, { recursive: true })
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, text, 'utf8')
  await fs.rename(tmp, target)
  return { rel: data.rel, bytes: Buffer.byteLength(text) }
}

/**
 * Append one questionnaire submission to a report's sidecar data.
 *
 * @param {string} root
 * @param {unknown} rel
 * @param {unknown} data - any JSON-serializable value
 * @returns {Promise<{ rel: string, count: number, receivedAt: string }>}
 */
export async function appendSubmission(root, rel, data) {
  const current = await readData(root, rel)
  const serialized = JSON.stringify(data ?? null)
  if (Buffer.byteLength(serialized) > MAX_SUBMISSION_BYTES) {
    throw Object.assign(new Error('submission is too large'), { status: 413 })
  }
  const receivedAt = new Date().toISOString()
  current.submissions.push({ receivedAt, data: data ?? null })
  if (current.submissions.length > MAX_SUBMISSIONS) {
    current.submissions = current.submissions.slice(-MAX_SUBMISSIONS)
  }
  current.updatedAt = receivedAt
  await writeData(root, current)
  return { rel: current.rel, count: current.submissions.length, receivedAt }
}

/**
 * Mirror one localStorage write into the report's sidecar data.
 * @returns {Promise<{ rel: string, keys: number }>}
 */
export async function mergeLocalStorage(root, rel, key, value) {
  if (typeof key !== 'string' || key === '' || key.length > 512) {
    throw Object.assign(new Error('invalid localStorage key'), { status: 400 })
  }
  if (typeof value !== 'string') {
    throw Object.assign(new Error('localStorage value must be a string'), { status: 400 })
  }
  if (Buffer.byteLength(value, 'utf8') > 1024 * 1024) {
    throw Object.assign(new Error('localStorage value is too large'), { status: 413 })
  }
  const current = await readData(root, rel)
  current.localStorage[key] = value
  current.updatedAt = new Date().toISOString()
  await writeData(root, current)
  return { rel: current.rel, keys: Object.keys(current.localStorage).length }
}

/**
 * Mirror one localStorage removal.
 * @returns {Promise<{ rel: string, keys: number }>}
 */
export async function removeLocalStorage(root, rel, key) {
  const current = await readData(root, rel)
  if (typeof key === 'string') delete current.localStorage[key]
  current.updatedAt = new Date().toISOString()
  await writeData(root, current)
  return { rel: current.rel, keys: Object.keys(current.localStorage).length }
}

/**
 * Mirror a localStorage.clear() call.
 * @returns {Promise<{ rel: string, keys: number }>}
 */
export async function clearLocalStorage(root, rel) {
  const current = await readData(root, rel)
  current.localStorage = {}
  current.updatedAt = new Date().toISOString()
  await writeData(root, current)
  return { rel: current.rel, keys: 0 }
}

async function pathExists(abs) {
  try {
    await fs.access(abs)
    return true
  } catch {
    return false
  }
}
