/**
 * Workshop — agent-built features for the Hermes Webapp.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/workshop/plugin.js, which
 * links to this file. The page lets the owner ask an agent to build a feature (a `builder-worker` turn
 * run by the backend), watch the build, and manage what agents built: on/off, roll back, history,
 * delete. Features themselves are separate disk plugins (ws-<slug>) published by the `workshop` CLI;
 * this plugin also exposes window.hermesWorkshop so their UIs can reach their backend actions.
 */

import { Codicon, ConfirmDialog, host, PALETTE_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, Tip, useI18n, useQuery, useQueryClient } from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'

const ID = 'workshop'
const PATH = '/workshop'
const FEATURES_KEY = ['workshop', 'features']
const JOBS_KEY = ['workshop', 'jobs']
const STATUS_KEY = ['workshop', 'status']

let rest = null
let bootRevs = null // live revision of each feature when this page loaded (to spot updates needing a reload)

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  Workshop: '工坊',
  'Open Workshop (agent-built features)': '打开工坊（智能体构建的功能）',
  'Add a sidebar page that shows my next 3 scheduled jobs': '添加一个侧边栏页面，显示我接下来的 3 个定时任务',
  'Add a status-bar button that copies today’s email digest summary': '在状态栏添加一个按钮，复制今天的邮件摘要',
  'Add a page with a 25-minute focus timer': '添加一个 25 分钟专注计时器页面',
  'Hermes is restarting. Try again in a few seconds.': 'Hermes 正在重启，请过几秒再试。',
  'just now': '刚刚',
  '{0} min ago': '{0} 分钟前',
  '{0} h ago': '{0} 小时前',
  'What should the agent build?': '想让智能体构建什么？',
  'Describe a button, page or panel to add — e.g. “add a sidebar page that shows my next 3 scheduled jobs”':
    '描述想添加的按钮、页面或面板，例如“添加一个侧边栏页面，显示我接下来的 3 个定时任务”',
  'Sending…': '发送中…',
  'Build it': '开始构建',
  Queued: '排队中',
  'Building…': '构建中…',
  Done: '已完成',
  Failed: '失败',
  Stop: '停止',
  Open: '打开',
  'Starting the builder agent…': '正在启动构建智能体…',
  Off: '已关闭',
  On: '已开启',
  'by {0}': '由 {0} 构建',
  'by {0}, last change by {1}': '由 {0} 构建，最近由 {1} 修改',
  backend: '含后端',
  'network: {0}': '联网：{0}',
  'unpublished edits': '有未发布的修改',
  'Turn off': '关闭',
  'Turn on': '开启',
  'Go back to {0}': '回到 {0}',
  'Only one version: rolling back turns it off': '只有一个版本：回滚会将它关闭',
  'Rolling back…': '回滚中…',
  'Roll back': '回滚',
  History: '历史',
  'Hide check': '收起检查',
  'Last check': '上次检查',
  Delete: '删除',
  'Last check failed: {0}': '上次检查未通过：{0}',
  current: '当前',
  Restore: '恢复',
  'No smoke screenshot yet.': '还没有检查截图。',
  'Smoke render': '检查截图',
  'Delete “{0}”?': '删除“{0}”？',
  'It disappears from the Webapp now. Every version stays in the workshop git history, so it can be recovered.':
    '它会立即从 Webapp 中消失。所有版本都保留在工坊的 git 历史里，之后还能找回。',
  'Deleting…': '删除中…',
  'Restore “{0}” to {1}?': '将“{0}”恢复到 {1}？',
  'Roll back “{0}”?': '回滚“{0}”？',
  'The page reloads afterwards so the restored version takes effect.': '完成后页面会重新加载，让恢复的版本生效。',
  'The page reloads afterwards so the previous version takes effect.': '完成后页面会重新加载，让上一个版本生效。',
  'It only has one version, so rolling back turns it off.': '它只有一个版本，回滚会将它关闭。',
  'Ask an agent to add a button, page or panel to this Webapp. It builds, checks and switches it on; everything here can be turned off or rolled back.':
    '让智能体为这个 Webapp 添加按钮、页面或面板。它会自行构建、检查并启用；这里的每一项都可以关闭或回滚。',
  'A feature was updated since this page loaded.': '此页面加载后有一个功能已更新。',
  '{0} features were updated since this page loaded.': '此页面加载后有 {0} 个功能已更新。',
  'Reload to apply': '重新加载以生效',
  Builds: '构建记录',
  'Built for you': '为你构建的功能',
  'Loading…': '加载中…',
  'Nothing built yet. Describe something above, or ask any agent to “add a button that …”.':
    '还没有构建任何功能。在上方描述你的想法，或者让任意智能体“添加一个……的按钮”。',
  Cancel: '取消',
  OK: '确定'
}
let LOCALE = 'en'
const isZh = () => String(LOCALE).toLowerCase().startsWith('zh')
/** Translate an English UI string; `{0}`, `{1}` are filled from args. */
const tr = (s, ...args) => {
  let out = (isZh() && ZH[s]) || s
  args.forEach((a, i) => { out = out.replaceAll(`{${i}}`, String(a)) })
  return out
}
/** Wrap a registered root component: tracks the app locale and remounts on a switch. */
const localized = Component => props => {
  const { locale } = useI18n()
  LOCALE = locale
  return h(Component, { ...props, key: locale })
}

const api = {
  features: () => rest('/features'),
  feature: slug => rest(`/features/${slug}`),
  status: () => rest('/status'),
  jobs: () => rest('/jobs'),
  build: (request, source) => rest('/build', { method: 'POST', body: { request, source } }),
  stop: id => rest(`/jobs/${id}/stop`, { method: 'POST' }),
  disable: slug => rest(`/features/${slug}/disable`, { method: 'POST' }),
  enable: slug => rest(`/features/${slug}/enable`, { method: 'POST' }),
  revert: (slug, to) => rest(`/features/${slug}/revert`, { method: 'POST', body: { to: to || null } }),
  remove: slug => rest(`/features/${slug}`, { method: 'DELETE' }),
  call: (slug, action, args) => rest(`/call/${slug}/${action}`, { method: 'POST', body: { args: args || {} }, timeoutMs: 40_000 })
}

const EXAMPLES = [
  'Add a sidebar page that shows my next 3 scheduled jobs',
  'Add a status-bar button that copies today’s email digest summary',
  'Add a page with a 25-minute focus timer'
]

// ---------------------------------------------------------------- helpers

const errText = err => {
  const raw = err instanceof Error ? err.message : String(err)
  if (/gateway_not_ready|draining/.test(raw)) return tr('Hermes is restarting. Try again in a few seconds.')
  const m = raw.match(/"detail"\s*:\s*"((?:[^"\\]|\\.)+)"/)

  return m ? m[1].replace(/\\"/g, '"') : raw.replace(/^\d{3}:\s*/, '')
}

const ago = ts => {
  if (!ts) return ''
  const s = Math.max(0, Date.now() / 1000 - ts)
  if (s < 60) return tr('just now')
  if (s < 3600) return tr('{0} min ago', Math.floor(s / 60))
  if (s < 86400) return tr('{0} h ago', Math.floor(s / 3600))

  return new Date(ts * 1000).toLocaleDateString(isZh() ? 'zh-CN' : undefined)
}

const toolLabel = t => {
  let input = t.input || ''
  try {
    const obj = JSON.parse(input)
    input = obj.command || obj.path || obj.file_path || obj.name || obj.query || input
  } catch {
    // keep the raw text
  }

  return `${t.name}${input ? ` · ${String(input).slice(0, 140)}` : ''}`
}

// ---------------------------------------------------------------- build box

function BuildBox({ onQueued }) {
  const [text, setText] = useState(() => {
    try {
      const v = window.sessionStorage.getItem('hermes-workshop-draft') || ''
      window.sessionStorage.removeItem('hermes-workshop-draft')

      return v
    } catch {
      return ''
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const submit = async () => {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.build(value, 'workshop')
      setText('')
      onQueued()
    } catch (err) {
      setError(errText(err))
    } finally {
      setBusy(false)
    }
  }

  return h(
    'div',
    { className: 'ws-card ws-build' },
    h('textarea', {
      'aria-label': tr('What should the agent build?'),
      className: 'ws-input',
      onChange: e => setText(e.target.value),
      onKeyDown: e => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          submit()
        }
      },
      placeholder: tr('Describe a button, page or panel to add — e.g. “add a sidebar page that shows my next 3 scheduled jobs”'),
      rows: 3,
      value: text
    }),
    h(
      'div',
      { className: 'ws-build-bar' },
      h(
        'div',
        { className: 'ws-chips' },
        EXAMPLES.map(ex => h('button', { className: 'ws-chip', key: ex, onClick: () => setText(tr(ex)), type: 'button' }, tr(ex)))
      ),
      h(
        'button',
        { className: 'ws-btn is-primary', disabled: !text.trim() || busy, onClick: submit, type: 'button' },
        h(Codicon, { name: 'tools' }),
        busy ? tr('Sending…') : tr('Build it')
      )
    ),
    error ? h('div', { className: 'ws-error' }, error) : null
  )
}

// ---------------------------------------------------------------- jobs

const STATUS_LABEL = { queued: 'Queued', running: 'Building…', done: 'Done', error: 'Failed' }

function Job({ job, features, onChanged }) {
  const active = job.status === 'queued' || job.status === 'running'
  const [open, setOpen] = useState(active)
  const tools = job.tools || []
  const built = (job.features || []).map(slug => features.find(f => f.slug === slug)).filter(Boolean)

  return h(
    'div',
    { className: `ws-job is-${job.status}` },
    h(
      'div',
      { className: 'ws-job-head' },
      h('span', { className: `ws-pill is-${job.status}` }, tr(STATUS_LABEL[job.status] || job.status)),
      h('button', { className: 'ws-job-title', onClick: () => setOpen(o => !o), type: 'button' }, job.request),
      h('span', { className: 'ws-muted' }, `${job.profile} · ${ago(job.created_at)}`),
      active
        ? h(
            'button',
            {
              className: 'ws-btn is-small',
              onClick: () => api.stop(job.id).then(onChanged).catch(err => host.notify({ kind: 'error', message: errText(err) })),
              type: 'button'
            },
            tr('Stop')
          )
        : null
    ),
    built.length
      ? h(
          'div',
          { className: 'ws-job-built' },
          built.map(f =>
            h(
              'span',
              { className: 'ws-built', key: f.slug },
              h(Codicon, { name: f.enabled ? 'pass-filled' : 'circle-slash' }),
              h('b', null, f.title),
              ` — ${f.where}`,
              f.routes && f.routes[0]
                ? h('button', { className: 'ws-link', onClick: () => host.navigate(f.routes[0]), type: 'button' }, tr('Open'))
                : null
            )
          )
        )
      : null,
    open
      ? h(
          'div',
          { className: 'ws-job-body' },
          tools.length
            ? h(
                'ol',
                { className: 'ws-steps' },
                tools.slice(-14).map((t, i) =>
                  h('li', { className: t.is_error ? 'is-error' : '', key: t.id || i }, h(Codicon, { name: t.output === undefined ? 'loading' : t.is_error ? 'error' : 'check' }), toolLabel(t))
                )
              )
            : active
              ? h('div', { className: 'ws-muted' }, tr('Starting the builder agent…'))
              : null,
          job.text ? h('div', { className: 'ws-reply' }, job.text) : null,
          job.error ? h('div', { className: 'ws-error' }, job.error) : null
        )
      : null
  )
}

// ---------------------------------------------------------------- features

function Feature({ f, onChanged, onAsk }) {
  const [busy, setBusy] = useState(null)
  const [showHistory, setShowHistory] = useState(false)
  const [shot, setShot] = useState(null)

  const run = async (label, fn, after) => {
    setBusy(label)
    try {
      const res = await fn()
      onChanged()
      if (after) after(res)
    } catch (err) {
      host.notify({ kind: 'error', message: errText(err) })
    } finally {
      setBusy(null)
    }
  }

  const toggleShot = async () => {
    if (shot) return setShot(null)
    try {
      const d = await api.feature(f.slug)
      setShot(d.screenshot || 'none')
    } catch (err) {
      host.notify({ kind: 'error', message: errText(err) })
    }
  }

  const route = f.routes && f.routes[0]
  const versions = f.versions || []

  return h(
    'div',
    { className: `ws-card ws-feature${f.enabled ? '' : ' is-off'}` },
    h(
      'div',
      { className: 'ws-feature-head' },
      h(
        'div',
        { className: 'ws-feature-main' },
        h('div', { className: 'ws-feature-title' }, f.title, f.enabled ? null : h('span', { className: 'ws-pill is-off' }, tr('Off'))),
        h('div', { className: 'ws-feature-where' }, h(Codicon, { name: 'location' }), f.where || '—'),
        h(
          'div',
          { className: 'ws-muted' },
          [
            f.updated_by && f.updated_by !== f.author ? tr('by {0}, last change by {1}', f.author, f.updated_by) : tr('by {0}', f.author),
            ago(f.updated_at || f.created_at),
            `v${f.version_count || 0}`,
            f.has_backend ? tr('backend') : '',
            f.network && f.network.length ? tr('network: {0}', f.network.join(', ')) : '',
            f.dirty ? tr('unpublished edits') : ''
          ]
            .filter(Boolean)
            .join(' · ')
        ),
        f.description ? h('div', { className: 'ws-feature-desc' }, f.description) : null
      ),
      h(
        'label',
        { className: 'ws-switch', title: f.enabled ? tr('Turn off') : tr('Turn on') },
        h('input', {
          checked: !!f.enabled,
          disabled: !!busy,
          onChange: () => run(f.enabled ? 'off' : 'on', () => (f.enabled ? api.disable(f.slug) : api.enable(f.slug))),
          type: 'checkbox'
        }),
        h('span', null, f.enabled ? tr('On') : tr('Off'))
      )
    ),
    h(
      'div',
      { className: 'ws-actions' },
      route && f.enabled ? h('button', { className: 'ws-btn', onClick: () => host.navigate(route), type: 'button' }, h(Codicon, { name: 'link-external' }), tr('Open')) : null,
      h(
        'button',
        {
          className: 'ws-btn',
          disabled: !!busy || !versions.length,
          onClick: () => onAsk({ kind: 'revert', f }),
          title: versions.length > 1 ? tr('Go back to {0}', versions[1].short) : tr('Only one version: rolling back turns it off'),
          type: 'button'
        },
        h(Codicon, { name: 'discard' }),
        busy === 'revert' ? tr('Rolling back…') : tr('Roll back')
      ),
      h('button', { className: 'ws-btn', onClick: () => setShowHistory(s => !s), type: 'button' }, h(Codicon, { name: 'history' }), tr('History')),
      h('button', { className: 'ws-btn', onClick: toggleShot, type: 'button' }, h(Codicon, { name: 'device-camera' }), shot ? tr('Hide check') : tr('Last check')),
      h('span', { className: 'ws-spacer' }),
      h('button', { className: 'ws-btn is-danger', disabled: !!busy, onClick: () => onAsk({ kind: 'delete', f }), type: 'button' }, h(Codicon, { name: 'trash' }), tr('Delete'))
    ),
    f.check && f.check.ok === false
      ? h('div', { className: 'ws-error' }, tr('Last check failed: {0}', (f.check.errors || []).join(' · ').slice(0, 400)))
      : null,
    showHistory
      ? h(
          'ol',
          { className: 'ws-history' },
          versions.map((v, i) =>
            h(
              'li',
              { key: v.sha },
              h('code', null, v.short),
              ` ${v.subject} · ${ago(v.at)}`,
              i === 0 ? h('span', { className: 'ws-pill' }, tr('current')) : h('button', { className: 'ws-link', onClick: () => onAsk({ kind: 'revert', f, to: v }), type: 'button' }, tr('Restore'))
            )
          )
        )
      : null,
    shot ? (shot === 'none' ? h('div', { className: 'ws-muted' }, tr('No smoke screenshot yet.')) : h('img', { alt: tr('Smoke render'), className: 'ws-shot', src: shot })) : null,
    f.request ? h('div', { className: 'ws-request' }, h(Codicon, { name: 'quote' }), f.request) : null
  )
}

// ---------------------------------------------------------------- page

function WorkshopPage() {
  const qc = useQueryClient()
  const [ask, setAsk] = useState(null)
  const featuresQ = useQuery({ queryFn: api.features, queryKey: FEATURES_KEY, refetchInterval: 8000 })
  const jobsQ = useQuery({
    queryFn: api.jobs,
    queryKey: JOBS_KEY,
    refetchInterval: q => ((q?.state?.data?.jobs || []).some(j => j.status === 'queued' || j.status === 'running') ? 2000 : 10000)
  })
  const statusQ = useQuery({ queryFn: api.status, queryKey: STATUS_KEY, refetchInterval: 5000 })

  const refresh = () => {
    qc.invalidateQueries({ queryKey: FEATURES_KEY })
    qc.invalidateQueries({ queryKey: JOBS_KEY })
    qc.invalidateQueries({ queryKey: STATUS_KEY })
  }

  // A job finishing changes the feature list.
  const lastBusy = useRef(0)
  useEffect(() => {
    const busy = (jobsQ.data?.jobs || []).filter(j => j.status === 'running' || j.status === 'queued').length
    if (busy < lastBusy.current) refresh()
    lastBusy.current = busy
  }, [jobsQ.data])

  const features = featuresQ.data?.features || []
  const jobs = jobsQ.data?.jobs || []
  const revs = statusQ.data?.revs || {}
  const stale = bootRevs ? Object.keys(bootRevs).filter(s => revs[s] && bootRevs[s] && revs[s] !== bootRevs[s]) : []

  const confirm = ask
    ? ask.kind === 'delete'
      ? {
          title: tr('Delete “{0}”?', ask.f.title),
          description: tr('It disappears from the Webapp now. Every version stays in the workshop git history, so it can be recovered.'),
          confirmLabel: tr('Delete'),
          busyLabel: tr('Deleting…'),
          destructive: true,
          onConfirm: async () => {
            await api.remove(ask.f.slug)
            refresh()
          }
        }
      : {
          title: ask.to ? tr('Restore “{0}” to {1}?', ask.f.title, ask.to.short) : tr('Roll back “{0}”?', ask.f.title),
          description:
            ask.to || (ask.f.versions || []).length > 1
              ? ask.to
                ? tr('The page reloads afterwards so the restored version takes effect.')
                : tr('The page reloads afterwards so the previous version takes effect.')
              : tr('It only has one version, so rolling back turns it off.'),
          confirmLabel: ask.to ? tr('Restore') : tr('Roll back'),
          busyLabel: tr('Rolling back…'),
          destructive: false,
          onConfirm: async () => {
            const res = await api.revert(ask.f.slug, ask.to?.sha)
            refresh()
            if (res.reverted_to && res.enabled) setTimeout(() => window.location.reload(), 600)
          }
        }
    : null

  return h(
    'div',
    { className: 'ws-page' },
    h(
      'div',
      { className: 'ws-inner' },
      h(
        'header',
        { className: 'ws-header' },
        h('h1', null, tr('Workshop')),
        h('p', null, tr('Ask an agent to add a button, page or panel to this Webapp. It builds, checks and switches it on; everything here can be turned off or rolled back.'))
      ),
      stale.length
        ? h(
            'div',
            { className: 'ws-banner' },
            h(Codicon, { name: 'info' }),
            stale.length === 1 ? tr('A feature was updated since this page loaded.') : tr('{0} features were updated since this page loaded.', stale.length),
            h('button', { className: 'ws-btn is-small', onClick: () => window.location.reload(), type: 'button' }, tr('Reload to apply'))
          )
        : null,
      h(BuildBox, { onQueued: refresh }),
      jobs.length
        ? h(
            Fragment,
            null,
            h('h2', { className: 'ws-h2' }, tr('Builds')),
            h('div', { className: 'ws-jobs' }, jobs.slice(0, 6).map(j => h(Job, { features, job: j, key: j.id, onChanged: refresh })))
          )
        : null,
      h('h2', { className: 'ws-h2' }, `${tr('Built for you')}${features.length ? ` · ${features.length}` : ''}`),
      featuresQ.error
        ? h('div', { className: 'ws-error' }, errText(featuresQ.error))
        : features.length
          ? h('div', { className: 'ws-features' }, features.map(f => h(Feature, { f, key: f.slug, onAsk: setAsk, onChanged: refresh })))
          : h('div', { className: 'ws-empty' }, featuresQ.isLoading ? tr('Loading…') : tr('Nothing built yet. Describe something above, or ask any agent to “add a button that …”.'))
    ),
    h(ConfirmDialog, {
      cancelLabel: tr('Cancel'),
      description: confirm?.description || '',
      destructive: !!confirm?.destructive,
      busyLabel: confirm?.busyLabel,
      confirmLabel: confirm?.confirmLabel || tr('OK'),
      onClose: () => setAsk(null),
      onConfirm: async () => {
        try {
          await confirm.onConfirm()
          setAsk(null)
        } catch (err) {
          throw new Error(errText(err))
        }
      },
      open: !!ask,
      title: confirm?.title || ''
    })
  )
}

const CSS = `
.ws-page{height:100%;overflow:auto;color:var(--ui-text-primary)}
.ws-inner{max-width:880px;margin:0 auto;padding:28px 24px 64px;display:flex;flex-direction:column;gap:14px}
.ws-header h1{font-size:1.45rem;font-weight:650;margin:0 0 4px}
.ws-header p{margin:0;color:var(--ui-text-secondary);font-size:.9rem;line-height:1.5}
.ws-h2{font-size:.78rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ui-text-tertiary);margin:10px 0 0}
.ws-card{border:1px solid var(--ui-stroke-secondary);border-radius:12px;background:var(--ui-widget-surface-background);padding:14px 16px}
.ws-build{display:flex;flex-direction:column;gap:10px}
.ws-input{width:100%;resize:vertical;min-height:4.2rem;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.95rem;line-height:1.5;outline:none}
.ws-input::placeholder{color:var(--ui-text-quaternary)}
.ws-build-bar{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}
.ws-chips{display:flex;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.ws-chip{border:1px solid var(--ui-stroke-tertiary);border-radius:999px;background:transparent;color:var(--ui-text-secondary);font:inherit;font-size:.75rem;padding:3px 10px;cursor:pointer;text-align:left}
.ws-chip:hover{background:var(--ui-control-hover-background);color:var(--ui-text-primary)}
.ws-btn{display:inline-flex;align-items:center;gap:6px;height:2rem;padding:0 .8rem;border-radius:8px;border:1px solid var(--ui-stroke-secondary);background:var(--ui-bg-quaternary);color:var(--ui-text-primary);font:inherit;font-size:.8125rem;cursor:pointer;white-space:nowrap}
.ws-btn:hover:not(:disabled){background:var(--ui-control-hover-background)}
.ws-btn:disabled{opacity:.5;cursor:default}
.ws-btn.is-primary{background:var(--ui-accent);border-color:var(--ui-accent);color:var(--ui-bg-editor,white);font-weight:600}
.ws-btn.is-danger{color:var(--ui-red)}
.ws-btn.is-small{height:1.6rem;padding:0 .6rem;font-size:.75rem}
.ws-link{border:0;background:transparent;color:var(--ui-accent);font:inherit;font-size:inherit;cursor:pointer;padding:0 0 0 8px}
.ws-error{color:var(--ui-red);font-size:.8125rem;white-space:pre-wrap}
.ws-muted{color:var(--ui-text-tertiary);font-size:.78rem}
.ws-banner{display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;border:1px solid var(--ui-accent);font-size:.85rem}
.ws-jobs,.ws-features{display:flex;flex-direction:column;gap:10px}
.ws-job{border:1px solid var(--ui-stroke-tertiary);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.ws-job-head{display:flex;align-items:center;gap:10px}
.ws-job-title{flex:1;min-width:0;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.875rem;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ws-pill{display:inline-flex;align-items:center;height:1.3rem;padding:0 .5rem;border-radius:999px;font-size:.7rem;font-weight:600;border:1px solid var(--ui-stroke-secondary);color:var(--ui-text-secondary);margin-left:6px}
.ws-pill.is-running,.ws-pill.is-queued{border-color:var(--ui-accent);color:var(--ui-accent)}
.ws-pill.is-error{border-color:var(--ui-red);color:var(--ui-red)}
.ws-job-head .ws-pill{margin-left:0}
.ws-job-built{display:flex;flex-direction:column;gap:4px;font-size:.84rem}
.ws-built{display:flex;align-items:center;gap:6px}
.ws-job-body{display:flex;flex-direction:column;gap:8px}
.ws-steps{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px;font:12px ui-monospace,monospace;color:var(--ui-text-tertiary)}
.ws-steps li{display:flex;gap:6px;align-items:flex-start;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ws-steps li.is-error{color:var(--ui-red)}
.ws-reply{white-space:pre-wrap;font-size:.875rem;line-height:1.55;border-left:2px solid var(--ui-accent);padding-left:10px}
.ws-feature{display:flex;flex-direction:column;gap:10px}
.ws-feature.is-off{opacity:.75}
.ws-feature-head{display:flex;gap:12px;align-items:flex-start}
.ws-feature-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.ws-feature-title{font-weight:600;font-size:1rem}
.ws-feature-where{display:flex;align-items:center;gap:6px;font-size:.85rem;color:var(--ui-text-secondary)}
.ws-feature-desc{font-size:.84rem;color:var(--ui-text-secondary)}
.ws-switch{display:inline-flex;align-items:center;gap:6px;font-size:.8rem;color:var(--ui-text-secondary);cursor:pointer}
.ws-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.ws-spacer{flex:1}
.ws-history{margin:0;padding-left:18px;font-size:.8rem;color:var(--ui-text-secondary);display:flex;flex-direction:column;gap:3px}
.ws-history code{font-size:.75rem}
.ws-shot{max-width:100%;border-radius:8px;border:1px solid var(--ui-stroke-tertiary)}
.ws-request{display:flex;gap:6px;font-size:.78rem;color:var(--ui-text-tertiary);font-style:italic}
.ws-empty{color:var(--ui-text-tertiary);font-size:.875rem;padding:18px 0}
`

// ---------------------------------------------------------------- plugin

export default {
  id: ID,
  name: 'Workshop',
  description: 'Ask agents to build buttons, pages and panels for this Webapp; manage what they built.',
  register(ctx) {
    rest = ctx.rest

    const style = document.createElement('style')
    style.dataset.plugin = ID
    style.textContent = CSS
    document.head.appendChild(style)

    // The bridge agent-built features use to reach their backend actions (they have no
    // ctx.rest namespace of their own), and that other pages use to hand over a build request.
    window.hermesWorkshop = {
      call: async (slug, action, args) => (await api.call(slug, action, args)).result,
      build: (request, source = 'webapp') => api.build(request, source),
      open: draft => {
        try {
          if (draft) window.sessionStorage.setItem('hermes-workshop-draft', draft)
        } catch {
          // storage blocked: open without the draft
        }
        host.navigate(PATH)
      }
    }

    api
      .status()
      .then(s => {
        bootRevs = s.revs || {}
      })
      .catch(() => {
        bootRevs = {}
      })

    ctx.onDispose(() => {
      style.remove()
      if (window.hermesWorkshop) delete window.hermesWorkshop
      rest = null
    })

    const LocalWorkshopPage = localized(WorkshopPage)
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalWorkshopPage) })

    // Plain-string labels are read at registration, so they are re-registered when the app language changes.
    ctx.i18n.register({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })
    const registerLabels = () => {
      LOCALE = ctx.i18n.t('loc')
      return ctx.registerMany([
        { id: 'nav', area: SIDEBAR_NAV_AREA, data: { codicon: 'tools', label: tr('Workshop'), path: PATH } },
        {
          id: 'open',
          area: PALETTE_AREA,
          data: { id: 'workshop.open', label: tr('Open Workshop (agent-built features)'), keywords: ['workshop', 'build', 'feature', 'button', 'agent', '工坊', '构建', '功能'], run: () => host.navigate(PATH) }
        }
      ])
    }
    let disposeLabels = registerLabels()
    ctx.i18n.onLocaleChange(() => {
      disposeLabels()
      disposeLabels = registerLabels()
    })
  }
}
