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
import { readFileSync } from 'node:fs'

import {
  DEFAULT_DIR_NAME,
  listReports,
  putReport,
  readReportFile,
  resolveSessionDir,
  setArchived,
} from './lib/store.js'

export const name = 'dsh-html-reports'

export { resolveReportsDir, resolveSessionDir } from './lib/store.js'

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const SKILL_URL = new URL('./skills/html-report/SKILL.md', import.meta.url)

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
  }
}

/** Resolve the reports directory for one session workspace (empty cwd = fallback). */
function dirFor(options, cwd) {
  return resolveSessionDir({ configured: options.configuredDir, dirName: options.dirName, cwd })
}

/** The session workspace attached to a tool execution, if any. */
function cwdOf(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === 'string' ? cwd : ''
}

function contentSecurityPolicy(allowExternalAssets) {
  const sandbox = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"
  const assets = allowExternalAssets
    ? "default-src https: http: data: blob:; img-src * data: blob:; media-src * data: blob:; style-src 'unsafe-inline' https: http:; script-src 'unsafe-inline' 'unsafe-eval' https: http:; font-src * data:; connect-src *"
    : "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; font-src data:; connect-src 'none'"
  return `${sandbox}; ${assets}; frame-ancestors 'self'`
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
  // The tool runtime accepts a JSON Schema subset: an object root with no
  // property constraints is the supported "any JSON object" declaration.
  const output = {
    schema: { type: 'object' },
    render: (_args, value) => textOf(value),
  }

  const publish = {
    name: 'html_report',
    description:
      'Publish a self-contained HTML report to the Web UI Reports tab. Writes a single .html file into the current project\'s reports directory (`.dsh-html-reports` inside the session workspace unless configured otherwise), indexes it (title, summary, timestamp) and returns a relative URL plus the absolute path. Use this for deliverables that benefit from layout, tables or charts (analysis reports, dashboards, comparisons, visual explainers) instead of long chat prose. The file must be one complete HTML document with inline CSS and no external dependencies unless the user asks otherwise.',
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
      const record = await putReport(dir, {
        title: args?.title,
        html: args?.html,
        summary: args?.summary,
        filename: args?.filename,
        overwrite: args?.overwrite,
        sessionId: sessionIdOf(exec),
        maxBytes,
      })
      return {
        ok: true,
        dir,
        ...record,
        hint: 'Reply with a Markdown link to `url`; the report is also listed in the Web UI 「报告」 tab.',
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
      return {
        ok: true,
        dir: result.dir,
        exists: result.exists,
        total: items.length,
        items: items.slice(0, limit).map(item => ({
          rel: item.rel,
          title: item.title,
          summary: item.summary,
          url: item.url,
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

  return [publish, list, archive]
}

function systemPromptText(options) {
  const target = options.configuredDir
    ? `the configured directory ${options.configuredDir}`
    : 'a `.dsh-html-reports` subdirectory of the current project (the session workspace)'
  return [
    `HTML reports (dsh-html-reports): the Web UI has a 「报告」 (Reports) tab that lists the HTML files in ${target}.`,
    'Use the html_report tool to publish a deliverable as one self-contained HTML document; it writes the file, indexes it and returns a relative URL.',
    'Prefer HTML over long prose for reports, dashboards, comparisons with tables and charts, and visual explainers. Keep it self-contained: inline CSS, inline SVG or data: images, no external network dependencies unless the user asks for them.',
    'After publishing, reply with a Markdown link to the returned URL and mention that the report is also listed in the 报告 tab.',
    'Other tools: html_report_list (list existing reports) and html_report_archive (archive or restore one).',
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
  const resolveDir = (cwd) => dirFor(options, cwd)

  ctx.provide('htmlReports', {
    resolveDir,
    publish: (input, cwd) => putReport(resolveDir(cwd), { ...input, maxBytes: options.maxBytes }),
    list: (cwd) => listReports(resolveDir(cwd)),
    archive: (rel, archived, cwd) => setArchived(resolveDir(cwd), rel, archived),
  })

  ctx.inject(['tools'], (inner) => {
    for (const tool of createTools({ resolveDir, maxBytes: options.maxBytes })) {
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
    /** Resolve the request's session workspace to a reports directory. */
    const fromRequest = (req) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sessionId = (url.searchParams.get('session') ?? '').trim()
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

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: '/html-reports/list',
      handler: async (req, res) => {
        if ((req.method ?? 'GET') !== 'GET') return fail(res, 405, 'method not allowed')
        try {
          const { dir, sessionId } = fromRequest(req)
          sendJson(res, 200, { ...(await listReports(dir)), sessionId })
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
          const { dir } = fromRequest(req)
          const body = await readJsonBody(req)
          const record = await setArchived(dir, body.rel, body.archived !== false)
          sendJson(res, 200, { ok: true, dir, ...record })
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
          const { url, dir } = fromRequest(req)
          const file = await readReportFile(dir, url.searchParams.get('rel'))
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': file.buffer.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': contentSecurityPolicy(options.allowExternalAssets),
          })
          res.end(file.buffer)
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
