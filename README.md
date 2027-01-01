# dsh-html-reports

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that turns finished work into **browsable HTML reports**:

- a **Reports** tab beside the conversation lists every `*.html` file in the **current project** (default `<workspace>/.dsh-html-reports`, recursively scanned, newest first);
- a global **HTML Reports** entry in the sidebar lists reports from **every remembered project**; DSH Go shows this same panel under **All features › Plugins** and **Chat details › Plugins**;
- **click a row to preview** it in a sandboxed iframe, or open it in a new tab;
- **archive / restore** reports without deleting anything;
- the model can publish a report with the **`html_report`** tool, and the bundled **`html-report` skill** tells it when and how;
- hand-written HTML files dropped into the directory show up automatically.

No runtime dependencies, no build step: `index.js` and `client.js` are the shipped files.

## Requirements

- DeepSeek Harness (`dsh`) **0.2.x, 0.3.x or 0.4.x**: the package declares
  `engines.dsh: ">=0.2.1-rc.2 <0.5.0"`.
- Tested end to end on **0.2.1-rc.2**, **0.3.0-rc.2** and **0.4.0-rc.1**: the
  Reports tab, the data tools, the interactive `DSHReports` bridge, per-project
  report directories, saving submissions and reading them back all work.

## Install

From npm (recommended):

```bash
dsh plugin --profile web add dsh-html-reports
```

From GitHub (source):

```bash
dsh plugin --profile web add github:jackhui1988/dsh-html-reports
```

From a local checkout / folder:

```bash
dsh plugin --profile web add link:/path/to/dsh-html-reports
```

Then restart the Web server (`~/.local/bin/dsh-web-ensure.sh` on a typical install, or however you launch `dsh web`). The Reports tab appears next to Chat / Trajectory / OKF, the global **HTML Reports** entry appears in the sidebar, and the tools and skill are registered at startup.

### Manual install (no pnpm reinstall)

If you keep a heavily patched profile and do not want a dependency reinstall, wire it by hand:

1. Add the dependency to `<DSH_HOME>/profiles/web/package.json`:
   `"dsh-html-reports": "link:/path/to/dsh-html-reports"`
2. Symlink `<DSH_HOME>/profiles/web/node_modules/dsh-html-reports` to the checkout.
3. Add the row to `<DSH_HOME>/profiles/web/cordis.patch.yml`:

   ```yaml
   - insert:
       - id: html-reports
         name: dsh-html-reports
         config:
           dirName: .dsh-html-reports
   ```

4. Restart the Web server.

## Configure

Since 0.1.1 reports belong to the project. By default the plugin writes and
scans `<session workspace>/.dsh-html-reports`, so every workspace keeps its own
reports and the Reports tab follows the conversation's project.

```yaml
- id: html-reports
  config:
    dirName: .dsh-html-reports    # project subdirectory (default)
    # reportsDir: /shared/reports # optional: one shared directory for every project
    maxBytes: 8388608             # largest accepted html_report payload (8 MiB)
    allowExternalAssets: false    # true lets previews load remote CSS/JS/images
    isolate: false                # true: sandboxed static only (no storage/network)
    # publicBaseUrl: http://100.82.250.0:3080  # force the base of chat links
```

- `reportsDir` (or the `HTML_REPORTS_DIR` environment variable) overrides the
  per-project default and restores one shared directory. It expands `~`,
  `${HOME}`, `${DSH_HOME}` and `${cwd}`; relative paths resolve against the
  server process working directory.
- `dirName` changes the subdirectory created under each session workspace.
- A session without a workspace falls back to `$DSH_HOME/html-reports`.
- The directory is created on the first publish; until then the tab shows the
  resolved path.
- `publicBaseUrl` (or `HTML_REPORTS_BASE_URL`) forces the absolute base URL
  used in report links returned to the model. Without it the plugin learns the
  origin from the browser that opened the Reports tab (persisted in
  `$DSH_HOME/html-reports-origins.json`) and falls back to the advertised GUI
  URL.

## Tools

| Tool | Arguments | What it does |
| --- | --- | --- |
| `html_report` | `title`, `html`, `summary?`, `filename?`, `overwrite?` | Writes one HTML file, indexes it, returns `{ rel, url, relativeUrl, path, size, created }` (absolute `url`). Overwrites the same file stem by default; pass `overwrite: false` to keep both. |
| `html_report_list` | `archived?`, `limit?` | Lists reports (newest first) with `url`, size, timestamps and archive state. |
| `html_report_archive` | `rel`, `archived?` | Archives (`true`, default) or restores a report; the file stays on disk. |
| `html_report_data` | `rel`, `limit?` | Reads the report's saved data: questionnaire submissions and mirrored localStorage. |

The system prompt tells the model to reply with a Markdown link to the returned **absolute** `url` (the chat drops relative links).

## Links in chat, the global panel, and DSH Go

- The web chat renders only absolute `http(s)` links; a relative
  `/html-reports/view?...` link is removed by the Markdown sanitizer, so the
  tools return absolute URLs.
- The global **HTML Reports** sidebar entry lists reports from every remembered
  project directory. The conversation **Reports** view still lists the current
  project only.
- In **DSH Go**, an absolute link in a reply opens in the app's in-app browser.
  **Native mode is enough; no switch to Web mode is required.**
- DSH Go also lists the global panel under **All features › Plugins** and, in a
  chat, **Chat details › Plugins** → **HTML Reports**. Tapping it opens the
  report list in an in-app web island. This needs DSH Go's `dsh-go-bridge`
  installed on the host and an HTTP connection to it: an SSH host over
  Tailscale works; a DSH Remote/relay host does not pass `/dsh-go/*`, so only
  the chat links work there.
- Loopback origins from an SSH tunnel (or DSH Go's web island) never overwrite
  a routable origin such as the Tailscale IP, so chat links keep working after
  the app reconnects on a different local port. Set `publicBaseUrl` to force
  the base if needed.
- Because the right-sidebar HTML preview is sandboxed (no storage), links are
  meant to open the report page, not the sidebar preview. The `html-report` skill (bundled, registered at startup) explains when HTML is a better deliverable than prose and sets the quality bar: one self-contained document, inline CSS/SVG, no network dependencies, print-friendly, dark-mode aware.

### DSH Go host bridge

The plugin itself declares the web panel (`main` + `sidebar.panellist`) and the
conversation view; DSH Go discovers them through its `dsh-go-bridge` package.
On an SSH host, install the bridge from the DSH Go checkout into the host's
profile (`web`) once (see DSH Go's *Hosts, install, fallbacks*). The app then
shows **HTML Reports** under All features › Plugins. The bridge is not needed
for the chat links or for the normal DSH Web UI.

## HTTP routes

| Route | Purpose |
| --- | --- |
| `GET /html-reports/list?session=…` | `{ dir, exists, items[] }` for the conversation tab |
| `GET /html-reports/list?all=1` | Reports from every remembered project; items carry `dir`, `project` |
| `POST /html-reports/archive?session=…&dir=…` | `{ rel, archived }` toggles the index flag |
| `GET /html-reports/view?rel=…&session=…&dir=…` | Serves one HTML file |
| `POST /html-reports/save?rel=…&session=…&dir=…` | Saves submissions / mirrors localStorage |
| `GET /html-reports/data?rel=…&session=…&dir=…` | Reads saved submissions / localStorage |

`session` is the conversation id; the host resolves its workspace to the
per-project directory. `dir` names one report directory explicitly and is
accepted only when it is that session's directory or one of the remembered
project directories (the global panel passes it to keep same-named reports
apart). `all=1` aggregates those remembered directories. Omit both to use the
configured/fallback directory.

Routes live on the same origin as the GUI, so a relative link is enough.

## Interactive reports and saved data

Reports are **interactive by default**: they are served same-origin, so
`localStorage` and `fetch` work. That is what makes a questionnaire possible.

Every interactive report gets a small bridge injected before `</head>`:

```js
// submit any JSON payload; it is appended to <report>.data.json
await window.DSHReports.submit({ name: 'Ada', answers: [1, 3, 2] })
// read everything saved for this report
const data = await window.DSHReports.load()
```

Plain `localStorage` also works and is **mirrored server-side**: every
`setItem`/`removeItem`/`clear` is written to `<report>.data.json`, and on load
the bridge restores keys that are missing locally (so answers survive another
browser or device). Read submissions from chat with `html_report_data`.

Saved data lives next to the report, e.g. `survey.html` + `survey.html.data.json`
in the project's reports directory.

## Security

Interactive mode means a report page runs with the GUI's origin. That is the
trade-off that makes saving possible: a report can also call harness routes.

- static reports you do not trust can be served isolated: set `isolate: true`
  in the plugin config. They then carry
  `Content-Security-Policy: sandbox ...` (opaque origin, no storage, no
  network) and are rendered in a sandboxed iframe;
- external CSS/JS/images/fonts/network are blocked unless
  `allowExternalAssets: true` (same-origin requests stay available so the
  bridge works);
- `rel` paths are normalized and realpath-checked against the reports
  directory, so `..` and symlinks cannot escape it;
- only `.html` / `.htm` can be requested; publishing is capped by `maxBytes`,
  submissions by 256 KB each and 4 MB per data file;
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store` on every response.

Archiving never deletes files: it only flips `archivedAt` in
`.dsh-html-reports.json` inside the reports directory.

## Development

```bash
node --test test/*.test.mjs
```

Layout:

```
index.js               host half: config, routes, tools, prompt section, skill
client.js              browser half: the Reports tab (no build step)
lib/store.js           filesystem store (scan, write, index, archive, safety)
skills/html-report/    bundled skill
locale/                plugin metadata for the plugin manager
test/                  node:test suite for the store and tools
```

To try a checkout without installing: point `reportsDir` at a scratch folder, publish a report with the tool, then open `/html-reports/list`.

## License

MIT
