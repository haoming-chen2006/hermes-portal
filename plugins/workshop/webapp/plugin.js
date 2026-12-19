/**
 * Workshop — agent-built features for the Hermes Webapp.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/workshop/plugin.js, which
 * links to this file. The page lets Haoming ask an agent to build a feature (a `builder-worker` turn
 * run by the backend), watch the build, and manage what agents built: on/off, roll back, history,
 * delete. Features themselves are separate disk plugins (ws-<slug>) published by the `workshop` CLI;
 * this plugin also exposes window.hermesWorkshop so their UIs can reach their backend actions.
 */

import { Codicon, ConfirmDialog, host, PALETTE_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, Tip, useQuery, useQueryClient } from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'

const ID = 'workshop'
const PATH = '/workshop'
const FEATURES_KEY = ['workshop', 'features']
const JOBS_KEY = ['workshop', 'jobs']
const STATUS_KEY = ['workshop', 'status']

let rest = null
let bootRevs = null // live revision of each feature when this page loaded (to spot updates needing a reload)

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
  if (/gateway_not_ready|draining/.test(raw)) return 'Hermes is restarting. Try again in a few seconds.'
  const m = raw.match(/"detail"\s*:\s*"((?:[^"\\]|\\.)+)"/)

  return m ? m[1].replace(/\\"/g, '"') : raw.replace(/^\d{3}:\s*/, '')
}

const ago = ts => {
  if (!ts) return ''
  const s = Math.max(0, Date.now() / 1000 - ts)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`

  return new Date(ts * 1000).toLocaleDateString()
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
      'aria-label': 'What should the agent build?',
      className: 'ws-input',
      onChange: e => setText(e.target.value),
      onKeyDown: e => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          submit()
        }
      },
      placeholder: 'Describe a button, page or panel to add — e.g. “add a sidebar page that shows my next 3 scheduled jobs”',
      rows: 3,
      value: text
    }),
    h(
      'div',
      { className: 'ws-build-bar' },
      h(
        'div',
        { className: 'ws-chips' },
        EXAMPLES.map(ex => h('button', { className: 'ws-chip', key: ex, onClick: () => setText(ex), type: 'button' }, ex))
      ),
      h(
        'button',
        { className: 'ws-btn is-primary', disabled: !text.trim() || busy, onClick: submit, type: 'button' },
        h(Codicon, { name: 'tools' }),
        busy ? 'Sending…' : 'Build it'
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
      h('span', { className: `ws-pill is-${job.status}` }, STATUS_LABEL[job.status] || job.status),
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
            'Stop'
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
                ? h('button', { className: 'ws-link', onClick: () => host.navigate(f.routes[0]), type: 'button' }, 'Open')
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
              ? h('div', { className: 'ws-muted' }, 'Starting the builder agent…')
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
        h('div', { className: 'ws-feature-title' }, f.title, f.enabled ? null : h('span', { className: 'ws-pill is-off' }, 'Off')),
        h('div', { className: 'ws-feature-where' }, h(Codicon, { name: 'location' }), f.where || '—'),
        h(
          'div',
          { className: 'ws-muted' },
          `by ${f.author}${f.updated_by && f.updated_by !== f.author ? `, last change by ${f.updated_by}` : ''} · ${ago(f.updated_at || f.created_at)} · v${f.version_count || 0}`,
          f.has_backend ? ' · backend' : '',
          f.network && f.network.length ? ` · network: ${f.network.join(', ')}` : '',
          f.dirty ? ' · unpublished edits' : ''
        ),
        f.description ? h('div', { className: 'ws-feature-desc' }, f.description) : null
      ),
      h(
        'label',
        { className: 'ws-switch', title: f.enabled ? 'Turn off' : 'Turn on' },
        h('input', {
          checked: !!f.enabled,
          disabled: !!busy,
          onChange: () => run(f.enabled ? 'off' : 'on', () => (f.enabled ? api.disable(f.slug) : api.enable(f.slug))),
          type: 'checkbox'
        }),
        h('span', null, f.enabled ? 'On' : 'Off')
      )
    ),
    h(
      'div',
      { className: 'ws-actions' },
      route && f.enabled ? h('button', { className: 'ws-btn', onClick: () => host.navigate(route), type: 'button' }, h(Codicon, { name: 'link-external' }), 'Open') : null,
      h(
        'button',
        {
          className: 'ws-btn',
          disabled: !!busy || !versions.length,
          onClick: () => onAsk({ kind: 'revert', f }),
          title: versions.length > 1 ? `Go back to ${versions[1].short}` : 'Only one version: rolling back turns it off',
          type: 'button'
        },
        h(Codicon, { name: 'discard' }),
        busy === 'revert' ? 'Rolling back…' : 'Roll back'
      ),
      h('button', { className: 'ws-btn', onClick: () => setShowHistory(s => !s), type: 'button' }, h(Codicon, { name: 'history' }), 'History'),
      h('button', { className: 'ws-btn', onClick: toggleShot, type: 'button' }, h(Codicon, { name: 'device-camera' }), shot ? 'Hide check' : 'Last check'),
      h('span', { className: 'ws-spacer' }),
      h('button', { className: 'ws-btn is-danger', disabled: !!busy, onClick: () => onAsk({ kind: 'delete', f }), type: 'button' }, h(Codicon, { name: 'trash' }), 'Delete')
    ),
    f.check && f.check.ok === false
      ? h('div', { className: 'ws-error' }, `Last check failed: ${(f.check.errors || []).join(' · ').slice(0, 400)}`)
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
              i === 0 ? h('span', { className: 'ws-pill' }, 'current') : h('button', { className: 'ws-link', onClick: () => onAsk({ kind: 'revert', f, to: v }), type: 'button' }, 'Restore')
            )
          )
        )
      : null,
    shot ? (shot === 'none' ? h('div', { className: 'ws-muted' }, 'No smoke screenshot yet.') : h('img', { alt: 'Smoke render', className: 'ws-shot', src: shot })) : null,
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
          title: `Delete “${ask.f.title}”?`,
          description: 'It disappears from the Webapp now. Every version stays in the workshop git history, so it can be recovered.',
          confirmLabel: 'Delete',
          busyLabel: 'Deleting…',
          destructive: true,
          onConfirm: async () => {
            await api.remove(ask.f.slug)
            refresh()
          }
        }
      : {
          title: ask.to ? `Restore “${ask.f.title}” to ${ask.to.short}?` : `Roll back “${ask.f.title}”?`,
          description:
            ask.to || (ask.f.versions || []).length > 1
              ? `The page reloads afterwards so the ${ask.to ? 'restored' : 'previous'} version takes effect.`
              : 'It only has one version, so rolling back turns it off.',
          confirmLabel: ask.to ? 'Restore' : 'Roll back',
          busyLabel: 'Rolling back…',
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
        h('h1', null, 'Workshop'),
        h('p', null, 'Ask an agent to add a button, page or panel to this Webapp. It builds, checks and switches it on; everything here can be turned off or rolled back.')
      ),
      stale.length
        ? h(
            'div',
            { className: 'ws-banner' },
            h(Codicon, { name: 'info' }),
            `${stale.length === 1 ? 'A feature was' : `${stale.length} features were`} updated since this page loaded.`,
            h('button', { className: 'ws-btn is-small', onClick: () => window.location.reload(), type: 'button' }, 'Reload to apply')
          )
        : null,
      h(BuildBox, { onQueued: refresh }),
      jobs.length
        ? h(
            Fragment,
            null,
            h('h2', { className: 'ws-h2' }, 'Builds'),
            h('div', { className: 'ws-jobs' }, jobs.slice(0, 6).map(j => h(Job, { features, job: j, key: j.id, onChanged: refresh })))
          )
        : null,
      h('h2', { className: 'ws-h2' }, `Built for you${features.length ? ` · ${features.length}` : ''}`),
      featuresQ.error
        ? h('div', { className: 'ws-error' }, errText(featuresQ.error))
        : features.length
          ? h('div', { className: 'ws-features' }, features.map(f => h(Feature, { f, key: f.slug, onAsk: setAsk, onChanged: refresh })))
          : h('div', { className: 'ws-empty' }, featuresQ.isLoading ? 'Loading…' : 'Nothing built yet. Describe something above, or ask any agent to “add a button that …”.')
    ),
    h(ConfirmDialog, {
      cancelLabel: 'Cancel',
      description: confirm?.description || '',
      destructive: !!confirm?.destructive,
      busyLabel: confirm?.busyLabel,
      confirmLabel: confirm?.confirmLabel || 'OK',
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

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(WorkshopPage) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { codicon: 'tools', label: 'Workshop', path: PATH } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'workshop.open', label: 'Open Workshop (agent-built features)', keywords: ['workshop', 'build', 'feature', 'button', 'agent'], run: () => host.navigate(PATH) }
      }
    ])
  }
}
