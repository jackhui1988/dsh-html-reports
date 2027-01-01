/**
 * dsh-html-reports: host half.
 *
 * Registers three model tools (`html_report`, `html_report_list`,
 * `html_report_archive`), the authenticated-by-origin HTTP routes the Web UI
 * uses (`/html-reports/list`, `/html-reports/archive`, `/html-reports/view`),
 * a system-prompt section, and the bundled `html-report` skill.
 *
 * The plugin has no runtime dependencies: it imports Node built-ins plus its
 * own `lib/store.js`, so a plain `link:` install needs no build step.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import {
  DEFAULT_DIR_NAME,
  appendSubmission,
  clearLocalStorage,
  dshHome,
  findReportDir,
  knownReportsDirs,
  listReports,
  mergeLocalStorage,
  putReport,
  readData,
  readReportFile,
  rememberReportsDir,
  removeLocalStorage,
  resolveSessionDir,
  setArchived,
} from './lib/store.js'

export const name = 'dsh-html-reports'

export { resolveReportsDir, resolveSessionDir } from './lib/store.js'

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const SKILL_URL = new URL('./skills/html-report/SKILL.md', import.meta.url)
const MAX_SEEN_ORIGINS = 200

/** Per-session browser origins that opened the Reports tab, plus one global last origin. */
const seenOrigins = new Map()
let lastOrigin = ''
let originsLoaded = false

/** Validate one http(s) origin (`scheme://host[:port]`), else ''. */
export function normalizeOrigin(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.origin
  } catch {
    return ''
  }
}

/** Loopback origins only mean something to the device that made the request. */
export function isLoopbackOrigin(origin) {
  return /^https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?$/i.test(origin)
}

function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    const pathname = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${pathname === '/' ? '' : pathname}`
  } catch {
    return ''
  }
}

function originsPath() {
  return join(dshHome(), 'html-reports-origins.json')
}

function loadOrigins() {
  if (originsLoaded) return
  originsLoaded = true
  try {
    const parsed = JSON.parse(readFileSync(originsPath(), 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return
    if (typeof parsed.last === 'string') lastOrigin = normalizeOrigin(parsed.last)
    if (parsed.sessions !== null && typeof parsed.sessions === 'object') {
      for (const [sid, value] of Object.entries(parsed.sessions)) {
        if (seenOrigins.size >= MAX_SEEN_ORIGINS) break
        const normalized = normalizeOrigin(value)
        if (normalized !== '') seenOrigins.set(sid, normalized)
      }
    }
  } catch {
    // no remembered origins yet
  }
}

function saveOrigins() {
  try {
    const file = originsPath()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, last: lastOrigin, sessions: Object.fromEntries(seenOrigins) }, null, 2)}\n`, 'utf8')
    renameSync(tmp, file)
  } catch {
    // best effort
  }
}

/**
 * Remember the origin a Web GUI or DSH Go Web-mode page used, so report links
 * returned to the model are absolute and clickable in chat.
 */
export function recordOrigin(origin, sessionId = '') {
  loadOrigins()
  const normalized = normalizeOrigin(origin)
  if (normalized === '') return ''
  const trimmed = typeof sessionId === 'string' ? sessionId.trim().slice(0, 200) : ''
  // DSH Go opens SSH-host islands on a per-connection loopback forward. Never
  // let that replace a routable origin (Tailscale IP / public URL): chat links
  // must still work after the app reconnects on a different local port.
  if (isLoopbackOrigin(normalized)) {
    const routable = (lastOrigin !== '' && !isLoopbackOrigin(lastOrigin))
      || (trimmed !== '' && seenOrigins.has(trimmed) && !isLoopbackOrigin(seenOrigins.get(trimmed)))
    if (routable) return ''
  }
  let changed = false
  if (normalized !== lastOrigin) {
    lastOrigin = normalized
    changed = true
  }
  if (trimmed !== '' && seenOrigins.get(trimmed) !== normalized) {
    if (!seenOrigins.has(trimmed) && seenOrigins.size >= MAX_SEEN_ORIGINS) {
      const oldest = seenOrigins.keys().next().value
      if (oldest !== undefined) seenOrigins.delete(oldest)
    }
    seenOrigins.set(trimmed, normalized)
    changed = true
  }
  if (changed) saveOrigins()
  return normalized
}

/** The origin to prefix report links with for one session, or ''. */
export function originFor(sessionId) {
  loadOrigins()
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (trimmed !== '' && seenOrigins.has(trimmed)) return seenOrigins.get(trimmed)
  return lastOrigin
}

/** Make a report URL absolute against a base URL; an already-absolute URL is unchanged. */
export function absoluteUrl(url, base) {
  if (typeof url !== 'string' || url === '') return ''
  if (/^https?:\/\//i.test(url)) return url
  const normalizedBase = normalizeBaseUrl(base)
  if (normalizedBase === '') return url
  return `${normalizedBase}${url.startsWith('/') ? '' : '/'}${url}`
}

/**
 * Resolve plugin config into the values the host half uses.
 * @param {Record<string, unknown>} config
 */
function readOptions(config = {}) {
  const maxBytes = Number.isFinite(config.maxBytes) ? Number(config.maxBytes) : DEFAULT_MAX_BYTES
  return {
    configuredDir: typeof config.reportsDir === 'string' ? config.reportsDir : '',
    dirName: typeof config.dirName === 'string' && config.dirName.trim() !== '' ? config.dirName.trim() : DEFAULT_DIR_NAME,
    maxBytes,
    allowExternalAssets: config.allowExternalAssets === true,
    isolate: config.isolate === true,
    injectBridge: config.injectBridge !== false,
    publicBaseUrl: normalizeBaseUrl(config.publicBaseUrl ?? process.env.HTML_REPORTS_BASE_URL ?? ''),
  }
}

/** Resolve the reports directory for one session workspace (empty cwd = fallback). */
function dirFor(options, cwd) {
  return resolveSessionDir({ configured: options.configuredDir, dirName: options.dirName, cwd })
}

/** Append the session id to a report URL so the link resolves that workspace. */
export function withSession(url, sessionId) {
  return typeof sessionId === 'string' && sessionId !== ''
    ? `${url}&session=${encodeURIComponent(sessionId)}`
    : url
}

/** The session workspace attached to a tool execution, if any. */
function cwdOf(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === 'string' ? cwd : ''
}

/**
 * Content-Security-Policy for one report response.
 *
 * Interactive mode (default) is same-origin so localStorage and fetch work:
 * the whole point of a report may be a questionnaire that saves answers.
 * `isolate: true` restores the opaque-origin sandbox for static reports you do
 * not trust, at the cost of storage and network.
 */
export function contentSecurityPolicy(options = {}) {
  const external = options.allowExternalAssets === true
  if (options.isolate === true) {
    const sandbox = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"
    const assets = external
      ? "default-src https: http: data: blob:; img-src * data: blob:; media-src * data: blob:; style-src 'unsafe-inline' https: http:; script-src 'unsafe-inline' 'unsafe-eval' https: http:; font-src * data:; connect-src *"
      : "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; font-src data:; connect-src 'none'"
    return `${sandbox}; ${assets}; frame-ancestors 'self'`
  }
  const assets = external
    ? "default-src https: http: data: blob:; img-src * data: blob:; media-src * data: blob:; style-src 'unsafe-inline' https: http:; script-src 'unsafe-inline' 'unsafe-eval' https: http:; font-src * data:; connect-src *"
    : "default-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; font-src 'self' data:; connect-src 'self'"
  return `${assets}; frame-ancestors 'self'`
}

/** Small bridge injected into interactive reports: save/restore questionnaire data. */
function bridgeScript(rel) {
  const literal = JSON.stringify(rel).replace(/<\//g, '<\\/')
  const js = `(function(){try{var REL=${literal};`
    + `var Q=new URLSearchParams(location.search);`
    + `var X=(Q.get('session')?'&session='+encodeURIComponent(Q.get('session')):'')+(Q.get('dir')?'&dir='+encodeURIComponent(Q.get('dir')):'');`
    + `var SAVE='/html-reports/save?rel='+encodeURIComponent(REL)+X;`
    + `var DATA='/html-reports/data?rel='+encodeURIComponent(REL)+X;`
    + `function post(body){try{fetch(SAVE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:true}).catch(function(){})}catch(e){}}`
    + `try{var xhr=new XMLHttpRequest();xhr.open('GET',DATA,false);xhr.send(null);if(xhr.status===200){var d=JSON.parse(xhr.responseText||'{}');var store=window.localStorage;var saved=(d&&d.localStorage)||{};for(var k in saved){try{if(store.getItem(k)===null)store.setItem(k,saved[k])}catch(e){}}}}catch(e){}`
    + `try{var proto=Storage.prototype;var set=proto.setItem;var rem=proto.removeItem;var clr=proto.clear;`
    + `proto.setItem=function(k,v){try{if(this===window.localStorage)post({kind:'localStorage',key:String(k),value:String(v)})}catch(e){}return set.apply(this,arguments)};`
    + `proto.removeItem=function(k){try{if(this===window.localStorage)post({kind:'localStorage-remove',key:String(k)})}catch(e){}return rem.apply(this,arguments)};`
    + `proto.clear=function(){try{if(this===window.localStorage)post({kind:'localStorage-clear'})}catch(e){}return clr.apply(this,arguments)}}catch(e){}`
    + `window.DSHReports={rel:REL,`
    + `submit:function(data){return fetch(SAVE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'submission',data:data})}).then(function(r){if(!r.ok)throw new Error('save failed: '+r.status);return r.json()})},`
    + `load:function(){return fetch(DATA).then(function(r){if(!r.ok)throw new Error('load failed: '+r.status);return r.json()})}};`
    + `}catch(e){}})();`
  return `<script data-dsh-html-reports="bridge">${js}</script>`
}

/** Insert the bridge before `</head>` (or after `<body>`), idempotently. */
export function injectBridge(html, rel) {
  if (typeof html !== 'string' || html === '') return html
  if (html.includes('data-dsh-html-reports="bridge"')) return html
  const script = bridgeScript(rel)
  const headClose = /<\/head\s*>/i.exec(html)
  if (headClose !== null) return html.slice(0, headClose.index) + script + html.slice(headClose.index)
  const bodyOpen = /<body[^>]*>/i.exec(html)
  if (bodyOpen !== null) {
    const at = bodyOpen.index + bodyOpen[0].length
    return html.slice(0, at) + script + html.slice(at)
  }
  return script + html
}

function applyCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  res.setHeader('Access-Control-Max-Age', '86400')
}

function sendJson(res, status, value) {
  const text = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(text)
}

function fail(res, status, message) {
  sendJson(res, status, { ok: false, error: message })
}

async function readJsonBody(req, limit = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 })
  }
}

function statusOf(error) {
  return typeof error?.status === 'number' ? error.status : 500
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function textOf(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function sessionIdOf(exec) {
  const id = exec?.agent?.id ?? exec?.agent?.session?.id
  return typeof id === 'string' ? id : ''
}

/** Build the three tool definitions. `resolveDir(cwd)` picks the per-session directory. */
export function createTools(options) {
  const { maxBytes } = options
  const resolveDir = typeof options.resolveDir === 'function'
    ? options.resolveDir
    : () => options.dir
  const baseUrlFor = typeof options.baseUrlFor === 'function' ? options.baseUrlFor : () => ''
  // The tool runtime accepts a JSON Schema subset: an object root with no
  // property constraints is the supported "any JSON object" declaration.
  const output = {
    schema: { type: 'object' },
    render: (_args, value) => textOf(value),
  }

  const publish = {
    name: 'html_report',
    description:
      'Publish a self-contained HTML report to the Web UI Reports tab. Writes a single .html file into the current project\'s reports directory (`.dsh-html-reports` inside the session workspace unless configured otherwise), indexes it (title, summary, timestamp) and returns an absolute URL (plus a relative url and the absolute path). Use this for deliverables that benefit from layout, tables or charts (analysis reports, dashboards, comparisons, visual explainers) instead of long chat prose. The file must be one complete HTML document with inline CSS and no external dependencies unless the user asks otherwise.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Report title; also the default file name slug.' },
        html: { type: 'string', description: 'The complete self-contained HTML document (<!doctype html> ... </html>).', },
        summary: { type: 'string', description: 'Optional one-line summary shown under the title in the list.' },
        filename: { type: 'string', description: 'Optional file stem (without .html). Defaults to a slug of the title.' },
        overwrite: { type: 'boolean', description: 'Overwrite an existing report with the same stem (default true). Pass false to keep both.' },
      },
      required: ['title', 'html'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const dir = resolveDir(cwdOf(exec))
      const sessionId = sessionIdOf(exec)
      void rememberReportsDir(dir)
      const record = await putReport(dir, {
        title: args?.title,
        html: args?.html,
        summary: args?.summary,
        filename: args?.filename,
        overwrite: args?.overwrite,
        sessionId,
        maxBytes,
      })
      const relativeUrl = withSession(record.url, sessionId)
      const url = absoluteUrl(relativeUrl, baseUrlFor(sessionId))
      return {
        ok: true,
        dir,
        ...record,
        url,
        relativeUrl,
        hint: 'Reply with a Markdown link to the absolute `url` (the chat drops relative links); the report is also listed in the Web UI 「报告」 view and the global HTML Reports panel (DSH Go: All features › Plugins). In DSH Go the absolute link opens in the app browser without switching to Web mode.',
      }
    },
  }

  const list = {
    name: 'html_report_list',
    description:
      'List the HTML reports of the current project (newest first) with their URLs, sizes and archive state. Use it when the user asks which reports exist or wants to reopen an earlier one.',
    parameters: {
      type: 'object',
      properties: {
        archived: { type: 'boolean', description: 'true: only archived reports; false: only active ones; omit for all.' },
        limit: { type: 'number', description: 'Maximum rows to return (default 50, max 200).' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const dir = resolveDir(cwdOf(exec))
      const result = await listReports(dir)
      let items = result.items
      if (typeof args?.archived === 'boolean') items = items.filter(item => item.archived === args.archived)
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Number(args.limit), 1), 200) : 50
      const sessionId = sessionIdOf(exec)
      void rememberReportsDir(result.dir)
      return {
        ok: true,
        dir: result.dir,
        exists: result.exists,
        total: items.length,
        items: items.slice(0, limit).map(item => ({
          rel: item.rel,
          title: item.title,
          summary: item.summary,
          url: absoluteUrl(withSession(item.url, sessionId), baseUrlFor(sessionId)),
          size: item.size,
          updatedAt: item.updatedAt,
          archived: item.archived,
        })),
      }
    },
  }

  const archive = {
    name: 'html_report_archive',
    description:
      'Archive or restore one HTML report by its relative path (`rel` from html_report_list). Archiving hides it from the active list in the Reports tab; the file stays on disk and can be restored at any time.',
    parameters: {
      type: 'object',
      properties: {
        rel: { type: 'string', description: 'Report-relative path, e.g. "2026-q3-review.html".' },
        archived: { type: 'boolean', description: 'true archives (default), false restores.' },
      },
      required: ['rel'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const dir = resolveDir(cwdOf(exec))
      const record = await setArchived(dir, args?.rel, args?.archived !== false)
      return { ok: true, dir, ...record }
    },
  }

  const data = {
    name: 'html_report_data',
    description:
      'Read the saved data of one HTML report: questionnaire submissions (window.DSHReports.submit) and localStorage entries mirrored from the report page. Use it to summarize answers or check what users submitted.',
    parameters: {
      type: 'object',
      properties: {
        rel: { type: 'string', description: 'Report-relative path, e.g. "survey.html".' },
        limit: { type: 'number', description: 'Most recent submissions to return (default 200, max 5000).' },
      },
      required: ['rel'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const dir = resolveDir(cwdOf(exec))
      const stored = await readData(dir, args?.rel)
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Number(args.limit), 1), 5000) : 200
      return {
        ok: true,
        rel: stored.rel,
        updatedAt: stored.updatedAt,
        localStorage: stored.localStorage,
        submissionCount: stored.submissions.length,
        submissions: stored.submissions.slice(-limit),
      }
    },
  }

  return [publish, list, archive, data]
}

function systemPromptText(options) {
  const target = options.configuredDir
    ? `the configured directory ${options.configuredDir}`
    : 'a `.dsh-html-reports` subdirectory of the current project (the session workspace)'
  return [
    `HTML reports (dsh-html-reports): the Web UI has a 「报告」 (Reports) view for the conversation that lists the HTML files in ${target}, and a global HTML Reports panel (sidebar; DSH Go: All features › Plugins and Chat details › Plugins) that lists reports from every remembered project.`,
    'Use the html_report tool to publish a deliverable as one self-contained HTML document; it writes the file, indexes it and returns an absolute URL (the chat drops relative links).',
    'Prefer HTML over long prose for reports, dashboards, comparisons with tables and charts, and visual explainers. Keep it self-contained: inline CSS, inline SVG or data: images, no external network dependencies unless the user asks for them.',
    'After publishing, reply with a Markdown link using the returned absolute `url` and mention that the report is also listed in the 报告 view and the global HTML Reports panel.',
    'In DSH Go the absolute link opens in the app browser without switching to Web mode; the global panel also appears under All features › Plugins when the host runs dsh-go-bridge.',
    'Reports are interactive by default: a page can persist data with window.DSHReports.submit(data) / .load(), and localStorage writes are mirrored to a sidecar <report>.data.json. Read answers with html_report_data.',
    'Other tools: html_report_list (list existing reports), html_report_archive (archive or restore one), html_report_data (read saved answers).',
  ].join('\n')
}

/** Read and strip the bundled SKILL.md frontmatter. */
function loadSkill() {
  try {
    const raw = readFileSync(SKILL_URL, 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw)
    if (match === null) {
      return { name: 'html-report', description: 'Publish an HTML report', content: raw, whenToUse: undefined }
    }
    const meta = {}
    for (const line of match[1].split(/\r?\n/)) {
      const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
      if (pair !== null) meta[pair[1]] = pair[2].replace(/^['"]|['"]$/g, '').trim()
    }
    return {
      name: meta.name || 'html-report',
      description: meta.description || 'Publish an HTML report',
      whenToUse: meta.whenToUse || undefined,
      content: match[2],
    }
  } catch {
    return {
      name: 'html-report',
      description: 'Publish a self-contained HTML report to the Reports tab',
      content: '',
      whenToUse: undefined,
    }
  }
}

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config) {
  const options = readOptions(config ?? {})
  loadOrigins()
  const resolveDir = (cwd) => dirFor(options, cwd)
  let advertisedOrigin = ''
  let bindOrigin = () => ''
  ctx.inject(['webApp'], (inner) => {
    try {
      advertisedOrigin = normalizeOrigin(inner.webApp?.getAdvertisedUrl?.()) || advertisedOrigin
    } catch {
      // optional service
    }
  })
  const baseUrlFor = (sessionId) => {
    if (options.publicBaseUrl !== '') return options.publicBaseUrl
    return originFor(sessionId) || advertisedOrigin || bindOrigin()
  }

  ctx.provide('htmlReports', {
    resolveDir,
    publish: (input, cwd) => putReport(resolveDir(cwd), { ...input, maxBytes: options.maxBytes }),
    list: (cwd) => listReports(resolveDir(cwd)),
    archive: (rel, archived, cwd) => setArchived(resolveDir(cwd), rel, archived),
  })

  ctx.inject(['tools'], (inner) => {
    for (const tool of createTools({ resolveDir, maxBytes: options.maxBytes, baseUrlFor })) {
      inner.effect(() => inner.tools.register(tool))
    }
  })

  ctx.inject(['systemPrompt'], (inner) => {
    inner.effect(() => inner.systemPrompt.section({
      name: 'html-reports',
      order: 70,
      text: systemPromptText(options),
    }))
  })

  ctx.inject(['skills'], (inner) => {
    const skill = loadSkill()
    inner.effect(() => inner.skills.register({
      name: skill.name,
      description: skill.description,
      whenToUse: skill.whenToUse,
      content: skill.content,
      source: 'runtime',
    }))
  })

  ctx.inject(['webServer', 'agents'], (inner) => {
    const webServer = inner.webServer
    const agents = inner.agents
    bindOrigin = () => {
      try {
        return normalizeOrigin(webServer.getOrigin())
      } catch {
        return ''
      }
    }
    /** Resolve the request's session workspace to a reports directory. */
    const fromRequest = (req) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sessionId = (url.searchParams.get('session') ?? '').trim()
      // Learn the browser origin (Web GUI, DSH Go Web mode) so chat links are absolute.
      let origin = normalizeOrigin(url.searchParams.get('origin') ?? '')
      if (origin === '') origin = normalizeOrigin(String(req.headers.origin ?? ''))
      if (origin === '') {
        const referer = typeof req.headers.referer === 'string' ? req.headers.referer : ''
        if (referer !== '') {
          try {
            origin = normalizeOrigin(new URL(referer).origin)
          } catch {
            // ignore malformed referer
          }
        }
      }
      if (origin === '') {
        const forwardedHost = typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : ''
        const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'] : 'http'
        if (forwardedHost !== '') origin = normalizeOrigin(`${forwardedProto}://${forwardedHost}`)
      }
      if (origin === '') {
        const host = typeof req.headers.host === 'string' ? req.headers.host : ''
        const loopback = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/i.test(host)
        if (host !== '' && !loopback) origin = normalizeOrigin(`http://${host}`)
      }
      if (origin !== '') recordOrigin(origin, sessionId)
      let agent
      if (sessionId !== '') {
        try {
          agent = agents.get(sessionId)
        } catch {
          agent = undefined
        }
      }
      const cwd = agent?.session?.header?.cwd ?? ''
      return { url, sessionId, dir: resolveDir(cwd) }
    }

    /** Label one reports directory with the workspace it belongs to. */
    const projectOf = (dir) => {
      const absolute = resolve(dir)
      const parent = basename(absolute) === options.dirName ? dirname(absolute) : absolute
      return { project: basename(parent), projectDir: parent }
    }

    /**
     * Accept an explicit `dir` only when it is the session's directory or one
     * of the remembered report directories, so the API cannot read or archive
     * arbitrary HTML files.
     */
    const requestedDir = async (req, base) => {
      const raw = (base.url.searchParams.get('dir') ?? '').trim()
      if (raw === '') return { dir: base.dir, explicit: false }
      const known = await knownReportsDirs()
      const candidate = resolve(raw)
      const allowed = candidate === resolve(base.dir) || known.some(dir => resolve(dir) === candidate)
      return allowed ? { dir: candidate, explicit: true } : { dir: base.dir, explicit: false }
    }

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/list',
      handler: async (req, res) => {
        if ((req.method ?? 'GET') !== 'GET') return fail(res, 405, 'method not allowed')
        try {
          const base = fromRequest(req)
          const sessionId = base.sessionId
          if (base.url.searchParams.get('all') === '1') {
            const known = await knownReportsDirs()
            const seen = new Set()
            const dirs = []
            for (const dir of [base.dir, ...known]) {
              if (typeof dir !== 'string' || dir === '') continue
              const absolute = resolve(dir)
              if (seen.has(absolute)) continue
              seen.add(absolute)
              dirs.push(absolute)
            }
            const projects = []
            const items = []
            for (const dir of dirs) {
              const listed = await listReports(dir)
              if (!listed.exists) continue
              void rememberReportsDir(dir)
              const label = projectOf(dir)
              projects.push({ dir, ...label, count: listed.items.length })
              for (const item of listed.items) items.push({ ...item, dir, ...label })
            }
            items.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
            sendJson(res, 200, {
              mode: 'all',
              dirs: projects,
              items,
              exists: projects.length > 0,
              interactive: options.isolate !== true,
              sessionId,
            })
            return
          }
          const target = await requestedDir(req, base)
          void rememberReportsDir(target.dir)
          sendJson(res, 200, {
            ...(await listReports(target.dir)),
            sessionId,
            interactive: options.isolate !== true,
          })
        } catch (error) {
          fail(res, statusOf(error), messageOf(error))
        }
      },
    }))

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/archive',
      handler: async (req, res) => {
        if ((req.method ?? 'GET') !== 'POST') return fail(res, 405, 'method not allowed')
        try {
          const base = fromRequest(req)
          const target = await requestedDir(req, base)
          const body = await readJsonBody(req)
          const known = await knownReportsDirs()
          const found = await findReportDir(target.dir, body.rel, target.explicit ? [] : known)
          if (found === null) throw Object.assign(new Error('report not found'), { status: 404 })
          void rememberReportsDir(found)
          const record = await setArchived(found, body.rel, body.archived !== false)
          sendJson(res, 200, { ok: true, dir: found, ...record })
        } catch (error) {
          fail(res, statusOf(error), messageOf(error))
        }
      },
    }))

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/save',
      handler: async (req, res) => {
        applyCors(res)
        if ((req.method ?? 'GET') === 'OPTIONS') {
          res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' })
          res.end()
          return
        }
        if ((req.method ?? 'GET') !== 'POST') return fail(res, 405, 'method not allowed')
        try {
          const base = fromRequest(req)
          const target = await requestedDir(req, base)
          const url = base.url
          const rel = url.searchParams.get('rel')
          const found = await findReportDir(target.dir, rel, target.explicit ? [] : await knownReportsDirs())
          if (found === null) throw Object.assign(new Error('report not found'), { status: 404 })
          void rememberReportsDir(found)
          const body = await readJsonBody(req, 2 * 1024 * 1024)
          const kind = typeof body.kind === 'string' ? body.kind : 'submission'
          if (kind === 'localStorage') {
            sendJson(res, 200, { ok: true, ...(await mergeLocalStorage(found, rel, body.key, body.value)) })
          } else if (kind === 'localStorage-remove') {
            sendJson(res, 200, { ok: true, ...(await removeLocalStorage(found, rel, body.key)) })
          } else if (kind === 'localStorage-clear') {
            sendJson(res, 200, { ok: true, ...(await clearLocalStorage(found, rel)) })
          } else if (kind === 'submission') {
            sendJson(res, 200, { ok: true, ...(await appendSubmission(found, rel, body.data)) })
          } else {
            fail(res, 400, `unknown data kind: ${kind}`)
          }
        } catch (error) {
          fail(res, statusOf(error), messageOf(error))
        }
      },
    }))

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/data',
      handler: async (req, res) => {
        applyCors(res)
        if ((req.method ?? 'GET') === 'OPTIONS') {
          res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' })
          res.end()
          return
        }
        if ((req.method ?? 'GET') !== 'GET') return fail(res, 405, 'method not allowed')
        try {
          const base = fromRequest(req)
          const target = await requestedDir(req, base)
          const url = base.url
          const rel = url.searchParams.get('rel')
          const found = await findReportDir(target.dir, rel, target.explicit ? [] : await knownReportsDirs())
          if (found === null) throw Object.assign(new Error('report not found'), { status: 404 })
          const stored = await readData(found, rel)
          const limitParam = Number(url.searchParams.get('limit'))
          const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 5000) : 500
          sendJson(res, 200, { ok: true, ...stored, submissions: stored.submissions.slice(-limit) })
        } catch (error) {
          fail(res, statusOf(error), messageOf(error))
        }
      },
    }))

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/view',
      handler: async (req, res) => {
        if ((req.method ?? 'GET') !== 'GET') return fail(res, 405, 'method not allowed')
        try {
          const base = fromRequest(req)
          const target = await requestedDir(req, base)
          const url = base.url
          const rel = url.searchParams.get('rel')
          const known = await knownReportsDirs()
          const found = await findReportDir(target.dir, rel, target.explicit ? [] : known)
          if (found === null) throw Object.assign(new Error('report not found'), { status: 404 })
          void rememberReportsDir(found)
          const file = await readReportFile(found, rel)
          const wantRaw = url.searchParams.get('raw') === '1'
          const body = options.isolate !== true && options.injectBridge && !wantRaw
            ? Buffer.from(injectBridge(file.buffer.toString('utf8'), file.rel), 'utf8')
            : file.buffer
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': body.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': contentSecurityPolicy(options),
          })
          res.end(body)
        } catch (error) {
          const status = statusOf(error)
          res.writeHead(status, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(status === 404 ? 'report not found' : messageOf(error))
        }
      },
    }))
  })

  const destination = options.configuredDir !== ''
    ? `override ${options.configuredDir}`
    : `<session cwd>/${options.dirName}`
  ctx.logger?.info?.(`dsh-html-reports: report directory ${destination}`)
}
