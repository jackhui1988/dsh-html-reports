import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import {
  DEFAULT_DIR_NAME,
  normalizeRel,
  readReportFile,
  reportUrl,
  resolveReportsDir,
  resolveSessionDir,
  setArchived,
  slugify,
  titleFromHtml,
  listReports,
  putReport,
} from '../lib/store.js'
import { createTools } from '../index.js'

let root

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'dsh-html-reports-'))
})

after(async () => {
  await rm(root, { recursive: true, force: true })
})

test('slugify keeps unicode letters and collapses punctuation', () => {
  assert.equal(slugify('2026 Q3 Review'), '2026-q3-review')
  assert.equal(slugify('季度报告：用户增长 (Q3)'), '季度报告-用户增长-q3')
  assert.equal(slugify('  ---  '), '')
  assert.equal(slugify(''), '')
})

test('normalizeRel rejects escapes and accepts nested HTML paths', () => {
  assert.equal(normalizeRel('report.html'), 'report.html')
  assert.equal(normalizeRel('nested/dir/report.html'), 'nested/dir/report.html')
  assert.equal(normalizeRel('a\\b\\c.html'), 'a/b/c.html')
  assert.equal(normalizeRel('../etc/passwd'), null)
  assert.equal(normalizeRel('/etc/passwd'), null)
  assert.equal(normalizeRel('a/../../b'), null)
  assert.equal(normalizeRel(''), null)
  assert.equal(normalizeRel('..'), null)
})

test('titleFromHtml reads and decodes the document title', () => {
  assert.equal(titleFromHtml('<html><head><title>A &amp; B</title></head></html>'), 'A & B')
  assert.equal(titleFromHtml('<html><head><title>季度报告</title></head></html>'), '季度报告')
  assert.equal(titleFromHtml('<html></html>'), '')
})

test('resolveReportsDir honours config, env and defaults', () => {
  const previous = process.env.HTML_REPORTS_DIR
  process.env.HTML_REPORTS_DIR = '/tmp/from-env'
  try {
    assert.equal(resolveReportsDir('/tmp/from-config'), path.normalize('/tmp/from-config'))
    assert.equal(resolveReportsDir(''), path.normalize('/tmp/from-env'))
    process.env.HTML_REPORTS_DIR = ''
    assert.match(resolveReportsDir(''), /html-reports$/)
  } finally {
    if (previous === undefined) delete process.env.HTML_REPORTS_DIR
    else process.env.HTML_REPORTS_DIR = previous
  }
})

test('resolveSessionDir defaults to the project subdirectory and honours overrides', () => {
  const previous = process.env.HTML_REPORTS_DIR
  delete process.env.HTML_REPORTS_DIR
  try {
    assert.equal(
      resolveSessionDir({ cwd: '/data/projects/Mimo Training' }),
      path.normalize(`/data/projects/Mimo Training/${DEFAULT_DIR_NAME}`),
    )
    assert.equal(resolveSessionDir({ cwd: '/data/projects/x', dirName: 'reports' }), path.normalize('/data/projects/x/reports'))
    assert.equal(resolveSessionDir({ configured: '/shared/reports', cwd: '/x' }), path.normalize('/shared/reports'))
    assert.match(resolveSessionDir({}), /html-reports$/)

    process.env.HTML_REPORTS_DIR = '/tmp/env-reports'
    assert.equal(resolveSessionDir({ cwd: '/x' }), path.normalize('/tmp/env-reports'))
  } finally {
    if (previous === undefined) delete process.env.HTML_REPORTS_DIR
    else process.env.HTML_REPORTS_DIR = previous
  }
})

test('putReport writes the file, indexes it and lists it', async () => {
  const missing = await listReports(path.join(root, 'absent'))
  assert.equal(missing.exists, false)
  assert.deepEqual(missing.items, [])

  const report = await putReport(root, {
    title: 'Quarterly Review',
    summary: 'Q3 numbers',
    html: '<!doctype html><html><head><title>Quarterly Review</title></head><body><h1>Q3</h1></body></html>',
    sessionId: 'session-1',
  })
  assert.equal(report.rel, 'quarterly-review.html')
  assert.equal(report.created, true)
  assert.equal(report.url, reportUrl('quarterly-review.html'))
  assert.equal(await readFile(report.path, 'utf8'), '<!doctype html><html><head><title>Quarterly Review</title></head><body><h1>Q3</h1></body></html>')

  const listed = await listReports(root)
  assert.equal(listed.exists, true)
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].title, 'Quarterly Review')
  assert.equal(listed.items[0].summary, 'Q3 numbers')
  assert.equal(listed.items[0].archived, false)
  assert.equal(listed.items[0].sessionId, 'session-1')
})

test('putReport keeps both files when overwrite is false', async () => {
  const second = await putReport(root, {
    title: 'Quarterly Review',
    html: '<!doctype html><title>Second</title>',
    overwrite: false,
  })
  assert.equal(second.rel, 'quarterly-review-2.html')
  assert.equal(second.created, true)

  const third = await putReport(root, {
    title: 'Quarterly Review',
    html: '<!doctype html><title>Third</title>',
    overwrite: false,
  })
  assert.equal(third.rel, 'quarterly-review-3.html')
})

test('setArchived toggles the index flag and keeps the file', async () => {
  const archived = await setArchived(root, 'quarterly-review.html', true)
  assert.equal(archived.archived, true)
  assert.ok(archived.archivedAt)

  let listed = await listReports(root)
  assert.equal(listed.items.find(item => item.rel === 'quarterly-review.html').archived, true)

  const restored = await setArchived(root, 'quarterly-review.html', false)
  assert.equal(restored.archived, false)

  listed = await listReports(root)
  assert.equal(listed.items.find(item => item.rel === 'quarterly-review.html').archived, false)
})

test('setArchived rejects an unknown report', async () => {
  await assert.rejects(() => setArchived(root, 'nope.html', true), /not found/)
})

test('readReportFile refuses non-HTML files and traversal', async () => {
  await assert.rejects(() => readReportFile(root, '../outside.html'), /invalid report path/)
  await writeFile(path.join(root, 'notes.txt'), 'hello')
  await assert.rejects(() => readReportFile(root, 'notes.txt'), /not an HTML report/)
  await assert.rejects(() => readReportFile(root, 'ghost.html'), /not found/)
})

test('files dropped in by hand are listed with their <title>', async () => {
  await writeFile(path.join(root, 'hand-made.html'), '<!doctype html><html><head><title>Hand made</title></head></html>')
  const listed = await listReports(root)
  const item = listed.items.find(entry => entry.rel === 'hand-made.html')
  assert.equal(item.title, 'Hand made')
  assert.equal(item.archived, false)
})

test('createTools publishes, lists and archives', async () => {
  const tools = createTools({ dir: root, maxBytes: 1024 * 1024 })
  assert.deepEqual(tools.map(tool => tool.name), ['html_report', 'html_report_list', 'html_report_archive'])

  const publish = tools[0]
  const result = await publish.execute({
    title: 'Tool made',
    summary: 'from a tool',
    html: '<!doctype html><title>Tool made</title>',
  }, { agent: { id: 'session-2' } })
  assert.equal(result.ok, true)
  assert.equal(result.rel, 'tool-made.html')
  assert.match(result.hint, /报告/)

  const list = tools[1]
  const listing = await list.execute({ archived: false }, {})
  assert.equal(listing.ok, true)
  assert.ok(listing.items.some(item => item.rel === 'tool-made.html'))

  const archive = tools[2]
  const archived = await archive.execute({ rel: 'tool-made.html' }, {})
  assert.equal(archived.archived, true)

  const afterArchive = await list.execute({ archived: true }, {})
  assert.ok(afterArchive.items.some(item => item.rel === 'tool-made.html'))
  const active = await list.execute({ archived: false }, {})
  assert.equal(active.items.some(item => item.rel === 'tool-made.html'), false)
})

test('html_report rejects an oversized document', async () => {
  const tools = createTools({ dir: root, maxBytes: 16 })
  await assert.rejects(() => tools[0].execute({ title: 'big', html: 'x'.repeat(64) }, {}), /too large/)
})

test('tools resolve the reports directory from the session workspace', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'dsh-html-reports-session-'))
  try {
    const tools = createTools({
      resolveDir: (cwd) => path.join(cwd || '/fallback', '.dsh-html-reports'),
      maxBytes: 1024 * 1024,
    })
    const exec = { agent: { id: 'session-3', session: { header: { cwd: base } } } }
    const result = await tools[0].execute({ title: 'Project report', html: '<!doctype html><title>Project report</title>' }, exec)
    assert.equal(result.dir, path.join(base, '.dsh-html-reports'))
    assert.equal(result.rel, 'project-report.html')
    const listed = await tools[1].execute({}, exec)
    assert.equal(listed.dir, result.dir)
    assert.ok(listed.items.some(item => item.rel === 'project-report.html'))
    assert.equal(await readFile(result.path, 'utf8'), '<!doctype html><title>Project report</title>')

    const noCwd = await tools[1].execute({}, {})
    assert.equal(noCwd.dir, path.join('/fallback', '.dsh-html-reports'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
