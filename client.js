/**
 * dsh-html-reports: browser half.
 *
 * Registers a conversation view tab (「报告」/ Reports) that lists the HTML
 * files published by the host half, archives/restores them, and previews the
 * selected report in a sandboxed iframe.
 *
 * Shipped as hand-written CommonJS wrapped for the DSH client module loader, so
 * the package needs no build step. React comes from the platform seed.
 */
window.__ModuleLoader__.load({
  id: 'dsh-html-reports',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const NS = 'dsh-html-reports'
    /** Bound after apply(): components read the plugin locale through this. */
    let t = (key) => key
    const LIST_URL = '/html-reports/list'
    const ARCHIVE_URL = '/html-reports/archive'
    const currentOrigin = () => {
      try {
        return typeof window !== 'undefined' && window.location && typeof window.location.origin === 'string'
          ? window.location.origin
          : ''
      } catch {
        return ''
      }
    }
    const sessionQuery = (sessionId) => (typeof sessionId === 'string' && sessionId !== '' ? `&session=${encodeURIComponent(sessionId)}` : '')
    const originQuery = () => {
      const origin = currentOrigin()
      return origin === '' ? '' : `&origin=${encodeURIComponent(origin)}`
    }
    const viewUrl = (rel, sessionId) => `/html-reports/view?rel=${encodeURIComponent(rel)}${sessionQuery(sessionId)}${originQuery()}`

    const zh = {
      'tab.title': '报告',
      'view.refresh': '刷新',
      'view.mode.active': '未归档',
      'view.mode.archived': '已归档',
      'view.mode.all': '全部',
      'view.search': '搜索标题或路径',
      'view.empty.active': '还没有未归档的报告。让模型用 html_report 写成 HTML，或把自包含的 HTML 文件放进上面的目录。',
      'view.empty.archived': '没有已归档的报告。',
      'view.empty.missing': '目录还不存在：',
      'view.loading': '加载中…',
      'view.select': '选择左侧一份报告预览',
      'view.open': '新标签打开',
      'view.archive': '归档',
      'view.restore': '恢复',
      'view.archivedBadge': '已归档',
      'view.isolated': '静态预览（沙箱）',
      'view.error': '加载失败：',
      'view.count': '共 {count} 份',
    }
    const en = {
      'tab.title': 'Reports',
      'view.refresh': 'Refresh',
      'view.mode.active': 'Active',
      'view.mode.archived': 'Archived',
      'view.mode.all': 'All',
      'view.search': 'Search title or path',
      'view.empty.active': 'No active reports yet. Ask the model to publish one with html_report, or drop a self-contained HTML file into the directory above.',
      'view.empty.archived': 'No archived reports.',
      'view.empty.missing': 'The directory does not exist yet: ',
      'view.loading': 'Loading…',
      'view.select': 'Select a report on the left to preview it',
      'view.open': 'Open in new tab',
      'view.archive': 'Archive',
      'view.restore': 'Restore',
      'view.archivedBadge': 'Archived',
      'view.isolated': 'Static (sandboxed)',
      'view.error': 'Failed to load: ',
      'view.count': '{count} reports',
    }

    const palette = {
      border: '1px solid rgba(128, 128, 128, 0.22)',
      soft: 'rgba(128, 128, 128, 0.10)',
      softer: 'rgba(128, 128, 128, 0.06)',
      muted: 0.62,
    }

    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        padding: '14px 16px 16px',
        gap: '10px',
        fontFamily: 'var(--dsh-font-family-text, inherit)',
        fontSize: 'var(--dsh-content-font-size, 14px)',
        boxSizing: 'border-box',
      },
      header: {
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        flexWrap: 'wrap',
      },
      heading: { margin: 0, fontSize: '15px', fontWeight: 650, letterSpacing: '0.01em' },
      dir: {
        fontSize: '12px',
        opacity: palette.muted,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: '52ch',
      },
      controls: { display: 'flex', gap: '6px', alignItems: 'center', marginLeft: 'auto', flexWrap: 'wrap' },
      select: {
        appearance: 'none',
        background: 'transparent',
        color: 'inherit',
        border: palette.border,
        borderRadius: '7px',
        padding: '4px 8px',
        fontSize: '12px',
        fontFamily: 'inherit',
        cursor: 'pointer',
      },
      input: {
        background: 'transparent',
        color: 'inherit',
        border: palette.border,
        borderRadius: '7px',
        padding: '4px 9px',
        fontSize: '12px',
        fontFamily: 'inherit',
        minWidth: '16ch',
        outline: 'none',
      },
      button: {
        background: 'transparent',
        color: 'inherit',
        border: palette.border,
        borderRadius: '7px',
        padding: '4px 10px',
        fontSize: '12px',
        fontFamily: 'inherit',
        cursor: 'pointer',
      },
      body: {
        display: 'flex',
        gap: '12px',
        flex: 1,
        minHeight: 0,
      },
      listPane: {
        width: '320px',
        minWidth: '220px',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        overflowY: 'auto',
        paddingRight: '2px',
      },
      row: {
        border: palette.border,
        borderRadius: '9px',
        padding: '8px 10px',
        background: palette.softer,
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: '3px',
        textAlign: 'left',
        color: 'inherit',
        font: 'inherit',
      },
      rowSelected: {
        border: '1px solid var(--dsh-accent, #4f7cff)',
        background: palette.soft,
      },
      rowTop: { display: 'flex', alignItems: 'center', gap: '6px' },
      rowTitle: { fontWeight: 600, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
      badge: {
        fontSize: '10px',
        padding: '1px 6px',
        borderRadius: '999px',
        background: palette.soft,
        opacity: 0.75,
        flexShrink: 0,
      },
      rowMeta: { fontSize: '11px', opacity: palette.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      previewPane: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      },
      previewBar: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      previewTitle: { fontWeight: 600, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      previewMeta: { fontSize: '11px', opacity: palette.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      previewActions: { display: 'flex', gap: '8px', alignItems: 'center', marginLeft: 'auto' },
      frame: {
        flex: 1,
        width: '100%',
        minHeight: 0,
        border: palette.border,
        borderRadius: '9px',
        background: '#ffffff',
      },
      placeholder: {
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: '1px dashed rgba(128, 128, 128, 0.3)',
        borderRadius: '9px',
        opacity: palette.muted,
        fontSize: '13px',
        textAlign: 'center',
        padding: '16px',
      },
      notice: {
        border: '1px solid rgba(200, 90, 60, 0.35)',
        background: 'rgba(200, 90, 60, 0.08)',
        color: 'inherit',
        borderRadius: '8px',
        padding: '6px 10px',
        fontSize: '12px',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
      },
      listEmpty: { opacity: palette.muted, fontSize: '12px', lineHeight: 1.55, padding: '8px 2px' },
      count: { fontSize: '11px', opacity: palette.muted },
    }

    function formatSize(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    }

    function formatDate(value) {
      if (typeof value !== 'string' || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleString(undefined, {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      })
    }

    function useReports(sessionId) {
      const [state, setState] = useState({ loading: true, error: null, dir: '', exists: true, items: [], interactive: true })

      const load = useCallback(async () => {
        setState(previous => ({ ...previous, loading: true, error: null }))
        try {
          const parts = []
          if (typeof sessionId === 'string' && sessionId !== '') parts.push(`session=${encodeURIComponent(sessionId)}`)
          if (currentOrigin() !== '') parts.push(`origin=${encodeURIComponent(currentOrigin())}`)
          const query = parts.length > 0 ? `?${parts.join('&')}` : ''
          const response = await fetch(`${LIST_URL}${query}`, { cache: 'no-store', credentials: 'same-origin' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const data = await response.json()
          setState({
            loading: false,
            error: null,
            dir: typeof data.dir === 'string' ? data.dir : '',
            exists: data.exists !== false,
            items: Array.isArray(data.items) ? data.items : [],
            interactive: data.interactive !== false,
          })
        } catch (error) {
          setState(previous => ({ ...previous, loading: false, error: String(error?.message ?? error) }))
        }
      }, [])

      useEffect(() => { void load() }, [load, sessionId])
      return { state, load }
    }

    function ReportRow({ item, selected, busy, sessionId, onSelect, onToggleArchive, t }) {
      const meta = [formatDate(item.updatedAt), formatSize(item.size)].filter(Boolean).join('  ·  ')
      return h('div', {
        role: 'button',
        tabIndex: 0,
        style: selected ? { ...styles.row, ...styles.rowSelected } : styles.row,
        onClick: () => onSelect(item.rel),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect(item.rel)
          }
        },
      },
        h('div', { style: styles.rowTop },
          h('span', { style: styles.rowTitle, title: item.rel }, item.title || item.rel),
          item.archived ? h('span', { style: styles.badge }, t('view.archivedBadge')) : null,
        ),
        h('div', { style: styles.rowMeta }, item.summary || item.rel),
        h('div', { style: styles.rowMeta }, meta),
        h('div', { style: { ...styles.rowMeta, display: 'flex', gap: '8px', marginTop: '2px' } },
          h('a', {
            href: viewUrl(item.rel, sessionId),
            target: '_blank',
            rel: 'noreferrer noopener',
            style: { color: 'inherit', textDecoration: 'underline', opacity: 0.9 },
            onClick: (event) => event.stopPropagation(),
          }, t('view.open')),
          h('button', {
            style: { ...styles.button, padding: '0 6px', fontSize: '11px' },
            disabled: busy === item.rel,
            onClick: (event) => {
              event.stopPropagation()
              onToggleArchive(item)
            },
          }, item.archived ? t('view.restore') : t('view.archive')),
        ),
      )
    }

    function ReportsView(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const { state, load } = useReports(sessionId)
      const [mode, setMode] = useState('active')
      const [query, setQuery] = useState('')
      const [selectedRel, setSelectedRel] = useState(null)
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [tick, setTick] = useState(0)

      const items = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return state.items
          .filter(item => (mode === 'all' ? true : mode === 'archived' ? item.archived : !item.archived))
          .filter(item => needle === '' || `${item.title} ${item.rel} ${item.summary ?? ''}`.toLowerCase().includes(needle))
      }, [state.items, mode, query])

      const selected = useMemo(() => items.find(item => item.rel === selectedRel) ?? null, [items, selectedRel])

      useEffect(() => {
        if (selected !== null) return
        setSelectedRel(items.length > 0 ? items[0].rel : null)
      }, [items, selected])

      const toggleArchive = useCallback(async (item) => {
        setBusy(item.rel)
        setNotice(null)
        try {
          const parts = []
          if (sessionId !== '') parts.push(`session=${encodeURIComponent(sessionId)}`)
          if (currentOrigin() !== '') parts.push(`origin=${encodeURIComponent(currentOrigin())}`)
          const query = parts.length > 0 ? `?${parts.join('&')}` : ''
          const response = await fetch(`${ARCHIVE_URL}${query}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ rel: item.rel, archived: !item.archived }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          await load()
          setTick(value => value + 1)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        } finally {
          setBusy(null)
        }
      }, [load])

      const countLabel = t('view.count').replace('{count}', String(items.length))
      const showMissing = state.exists === false && state.items.length === 0

      return h('div', { style: styles.root },
        h('div', { style: styles.header },
          h('h3', { style: styles.heading }, t('tab.title')),
          h('span', { style: styles.count }, countLabel),
          h('span', { style: styles.dir, title: state.dir }, state.dir),
          h('div', { style: styles.controls },
            h('select', {
              style: styles.select,
              value: mode,
              onChange: event => setMode(event.target.value),
            },
              h('option', { value: 'active' }, t('view.mode.active')),
              h('option', { value: 'archived' }, t('view.mode.archived')),
              h('option', { value: 'all' }, t('view.mode.all')),
            ),
            h('input', {
              style: styles.input,
              value: query,
              placeholder: t('view.search'),
              onChange: event => setQuery(event.target.value),
            }),
            h('button', { style: styles.button, onClick: () => void load(), disabled: state.loading }, t('view.refresh')),
          ),
        ),
        notice === null ? null : h('div', { style: styles.notice },
          h('span', null, notice),
          h('button', { style: { ...styles.button, marginLeft: 'auto' }, onClick: () => setNotice(null) }, '×'),
        ),
        h('div', { style: styles.body },
          h('div', { style: styles.listPane },
            state.error === null ? null : h('div', { style: { ...styles.listEmpty, color: '#c0553f' } }, `${t('view.error')}${state.error}`),
            state.loading && state.items.length === 0 ? h('div', { style: styles.listEmpty }, t('view.loading')) : null,
            items.length === 0 && !state.loading
              ? h('div', { style: styles.listEmpty },
                showMissing
                  ? `${t('view.empty.missing')}${state.dir}`
                  : mode === 'archived' ? t('view.empty.archived') : t('view.empty.active'))
              : null,
            items.map(item => h(ReportRow, {
              key: item.rel,
              item,
              selected: selected !== null && selected.rel === item.rel,
              busy,
              sessionId,
              onSelect: setSelectedRel,
              onToggleArchive: toggleArchive,
              t,
            })),
          ),
          h('div', { style: styles.previewPane },
            selected === null
              ? h('div', { style: styles.placeholder }, t('view.select'))
              : h(React.Fragment, null,
                h('div', { style: styles.previewBar },
                  h('span', { style: styles.previewTitle, title: selected.rel }, selected.title || selected.rel),
                  state.interactive ? null : h('span', { style: styles.badge }, t('view.isolated')),
                  h('span', { style: styles.previewMeta }, [formatDate(selected.updatedAt), formatSize(selected.size)].filter(Boolean).join('  ·  ')),
                  h('div', { style: styles.previewActions },
                    h('a', {
                      href: viewUrl(selected.rel, sessionId),
                      target: '_blank',
                      rel: 'noreferrer noopener',
                      style: { ...styles.button, textDecoration: 'none' },
                    }, t('view.open')),
                    h('button', {
                      style: styles.button,
                      disabled: busy === selected.rel,
                      onClick: () => void toggleArchive(selected),
                    }, selected.archived ? t('view.restore') : t('view.archive')),
                  ),
                ),
                h('iframe', {
                  key: `${selected.rel}:${selected.mtime}:${tick}`,
                  title: selected.title || selected.rel,
                  src: `${viewUrl(selected.rel, sessionId)}&v=${encodeURIComponent(selected.mtime)}`,
                  ...(state.interactive
                    ? {}
                    : { sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads' }),
                  style: styles.frame,
                }),
              ),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-html-reports: dictionaries')
        t = ctx.locale.bind(NS)

        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'html-reports',
          order: 27,
          locale: NS,
          label: () => t('tab.title'),
        }, ReportsView))
      },
    }
  },
})
