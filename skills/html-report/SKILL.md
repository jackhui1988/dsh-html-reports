---
name: html-report
description: Publish a finished analysis as a self-contained HTML report in the Reports tab
whenToUse: The user asks for a report, dashboard, visual summary or comparison, or the answer is long, table-heavy or benefits from charts and layout
---

# html-report

Turn a finished analysis into **one self-contained HTML document** and publish it
with the `html_report` tool, so it is listed in the Web UI 「报告」 (Reports) tab
and can be reopened later.

## When to use it

- The user asks for 报告 / 报告成 HTML / 分析报告 / dashboard / 可视化总结.
- The answer is long, comparative, table-heavy, or benefits from charts, sections
  and print output.
- The deliverable should outlive the chat and be reopened later.

Skip it for short answers, code edits, plain explanations, or when the user asked
for Markdown.

## Workflow

1. Decide the structure first: title, TL;DR, key metrics, tables, charts,
   sections, footnotes and sources.
2. Write exactly one complete HTML document: `<!doctype html>`, `<html lang>`,
   `<meta charset="utf-8">`, `<meta name="viewport">`, inline `<style>`, inline
   `<script>` only if needed, and inline SVG or `data:` images.
3. Call `html_report` with `{ title, summary, html }`. The tool writes
   `<project>/.dsh-html-reports/<slug>.html` (unless the deployment configures
   another directory), updates the index, and returns
   `{ rel, url, relativeUrl, path, size, created }`, where `url` is absolute.
4. Reply with a Markdown link to the returned **absolute** `url` and mention
   that the report is also listed in the Reports view (and in the global
   **HTML Reports** sidebar/plugin panel). The chat drops relative links
   (`/html-reports/...`), so use `url`, never `relativeUrl`.
5. In **DSH Go** (native mode), an absolute link opens in the app's in-app
   browser. The same report list is available under **All features › Plugins**
   → **HTML Reports** and **Chat details › Plugins** when the host has
   `dsh-go-bridge`; no switch to Web mode is needed.
6. To revise a report, call `html_report` again with the same title
   (overwrite defaults to true). Use `filename` when the title should not drive
   the file name.

## Quality bar

- **Self-contained**: inline CSS, inline SVG, `data:` images. No CDN, no fonts,
  no trackers, no network calls (external assets are blocked by default).
- **Readable**: system font stack, comfortable line height, max width for prose,
  monospace only for code or numbers.
- **Structured**: TL;DR box at the top, a table of contents for long reports,
  `<h2>` sections, a sources/notes block at the end.
- **Tables**: `<th scope>`, right-aligned numbers, units in the header, no
  invented figures; say where each number came from.
- **Charts**: hand-written SVG or a tiny inline script; label axes and units;
  no external chart library.
- **Print**: add an `@media print` block (page breaks between sections, hide
  navigation).
- **Themes**: support `prefers-color-scheme: dark` with CSS variables.
- **Security**: no cookies, no localStorage of secrets, no external beacons.
  Reports run same-origin in interactive mode; keep published pages trustworthy.

## Saving data (questionnaires, labelers, forms)

Reports are interactive by default: `localStorage` works and is mirrored to
`<report>.html.data.json` on the server. A report can also use the injected bridge:

```html
<script>
  async function saveAnswer(answer) {
    await window.DSHReports.submit({ answer, at: new Date().toISOString() });
  }
</script>
```

- `window.DSHReports.submit(data)` appends one JSON payload (a questionnaire
  submission) to the report's sidecar data file.
- `window.DSHReports.load()` returns everything saved for the report.
- Plain `localStorage.setItem(key, value)` works too and is mirrored; on load the
  bridge restores keys that are missing locally.
- Read the saved answers from chat with `html_report_data { rel }`.

When building a questionnaire or labeling page, render the form, call
`DSHReports.submit(...)` (or write `localStorage`) on submit, and show an inline
confirmation. Do not depend on an external form service.

## Tools

- `html_report { title, html, summary?, filename?, overwrite? }` publishes one report.
- `html_report_data { rel, limit? }` reads submissions and mirrored localStorage.
- `html_report_list { archived?, limit? }` lists reports, newest first.
- `html_report_archive { rel, archived? }` archives or restores a report.
