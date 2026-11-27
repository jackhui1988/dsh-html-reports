# dsh-html-reports

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that turns finished work into **browsable HTML reports**:

- a **Reports** tab beside the conversation lists every `*.html` file in the **current project** (default `<workspace>/.dsh-html-reports`, recursively scanned, newest first);
- **click a row to preview** it in a sandboxed iframe, or open it in a new tab;
- **archive / restore** reports without deleting anything;
- the model can publish a report with the **`html_report`** tool, and the bundled **`html-report` skill** tells it when and how;
- hand-written HTML files dropped into the directory show up automatically.

No runtime dependencies, no build step: `index.js` and `client.js` are the shipped files.

## Requirements

- DeepSeek Harness Web GUI (`dsh web`) 0.2.x or newer (tested on `0.2.1-rc.2`).

## Install

From GitHub, with the bundled DSH CLI:

```bash
dsh plugin --profile web add github:jackhui1988/dsh-html-reports
```

From a local checkout / folder:

```bash
dsh plugin --profile web add link:/path/to/dsh-html-reports
```

Then restart the Web server (`~/.local/bin/dsh-web-ensure.sh` on a typical install, or however you launch `dsh web`). The Reports tab appears next to Chat / Trajectory / OKF; the three tools and the skill are registered at startup.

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
           reportsDir: /data/projects/web_report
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
```

- `reportsDir` (or the `HTML_REPORTS_DIR` environment variable) overrides the
  per-project default and restores one shared directory. It expands `~`,
  `${HOME}`, `${DSH_HOME}` and `${cwd}`; relative paths resolve against the
  server process working directory.
- `dirName` changes the subdirectory created under each session workspace.
- A session without a workspace falls back to `$DSH_HOME/html-reports`.
- The directory is created on the first publish; until then the tab shows the
  resolved path.

## Tools

| Tool | Arguments | What it does |
| --- | --- | --- |
| `html_report` | `title`, `html`, `summary?`, `filename?`, `overwrite?` | Writes one HTML file, indexes it, returns `{ rel, url, path, size, created }`. Overwrites the same file stem by default; pass `overwrite: false` to keep both. |
| `html_report_list` | `archived?`, `limit?` | Lists reports (newest first) with `url`, size, timestamps and archive state. |
| `html_report_archive` | `rel`, `archived?` | Archives (`true`, default) or restores a report; the file stays on disk. |

The system prompt tells the model to reply with a Markdown link to the returned `url`. The `html-report` skill (bundled, registered at startup) explains when HTML is a better deliverable than prose and sets the quality bar: one self-contained document, inline CSS/SVG, no network dependencies, print-friendly, dark-mode aware.

## HTTP routes

| Route | Purpose |
| --- | --- |
| `GET /html-reports/list?session=…` | `{ dir, exists, items[] }` for the tab |
| `POST /html-reports/archive?session=…` | `{ rel, archived }` toggles the index flag |
| `GET /html-reports/view?rel=…&session=…` | Serves one HTML file |

`session` is the conversation id; the host resolves its workspace to the
per-project directory. Omit it to use the configured/fallback directory.

Routes live on the same origin as the GUI, so a relative link is enough.

## Security

The Reports tab previews model-generated HTML, so the viewer is defensive:

- responses carry `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads` plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`;
- the iframe uses the same `sandbox` attribute, so the page gets an opaque origin and cannot reach the GUI, cookies, or harness APIs;
- external CSS/JS/images/fonts/network are blocked unless `allowExternalAssets: true`;
- `rel` paths are normalized and realpath-checked against the reports directory, so `..` and symlinks cannot escape it;
- only `.html` / `.htm` can be requested; publishing is capped by `maxBytes`.

Archiving never deletes files: it only flips `archivedAt` in `.dsh-html-reports.json` inside the reports directory.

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
