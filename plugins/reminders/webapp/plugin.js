/**
 * Reminders — the Webapp page for the Reminders plugin.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/reminders/plugin.js, which
 * links to this directory. Data comes from the plugin's REST router (dashboard/plugin_api.py) through
 * ctx.rest. Every reminder is a Hermes cron job:
 *   Scheduled — an agent prompt on an interval / daily time; every run files a report.
 *   Watch     — a monitor_script fetches the page each check; cron wakes the agent only when the page
 *               text changed, and the agent answers [SILENT] unless the user's condition is met.
 *
 * Also hides the built-in "Scheduled jobs" nav row (sidebarNav.prefs); its route stays reachable from
 * the "Other Hermes jobs" section.
 */

import {
  Button,
  Codicon,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorState,
  GlyphSpinner,
  host,
  Input,
  Loader,
  MessageTextContent,
  PALETTE_AREA,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ROUTES_AREA,
  SearchField,
  SegmentedControl,
  SIDEBAR_NAV_AREA,
  SIDEBAR_NAV_PREFS_AREA,
  STATUSBAR_AREAS,
  Switch,
  Textarea,
  Tip,
  useMutation,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useEffect, useMemo, useRef, useState } from 'react'

const PATH = '/reminders'
const CRON_PATH = '/cron'
const KEY = ['reminders']
const OVERVIEW_KEY = [...KEY, 'overview']
const timelineKey = id => [...KEY, 'timeline', id]
const RULES_SKILL = 'claude-code-rules'

let rest = null

const api = {
  overview: () => rest('/overview'),
  callStatus: () => rest('/notify/call', { timeoutMs: 90_000 }),
  timeline: id => rest(`/reminders/${id}/timeline`),
  snapshot: id => rest(`/reminders/${id}/snapshot`),
  create: body => rest('/reminders', { method: 'POST', body }),
  update: (id, body) => rest(`/reminders/${id}`, { method: 'PUT', body }),
  pause: id => rest(`/reminders/${id}/pause`, { method: 'POST' }),
  resume: id => rest(`/reminders/${id}/resume`, { method: 'POST' }),
  run: id => rest(`/reminders/${id}/run`, { method: 'POST' }),
  remove: id => rest(`/reminders/${id}/delete`, { method: 'POST', body: { confirm: true } })
}

// ---------------------------------------------------------------- helpers

const errText = err => {
  const raw = err instanceof Error ? err.message : String(err)
  const m = raw.match(/"detail"\s*:\s*"([^"]+)"/)

  return m ? m[1] : raw.replace(/^\d{3}:\s*/, '')
}

function ago(iso) {
  if (!iso) return ''
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  const d = Math.round(hr / 24)

  return d < 14 ? `${d}d ago` : new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function until(iso) {
  if (!iso) return ''
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
  if (min <= 0) return 'due now'
  if (min < 60) return `in ${min}m`
  const hr = Math.round(min / 60)
  if (hr < 24) return `in ${hr}h`

  return `in ${Math.round(hr / 24)}d`
}

const fmtTime = iso => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

function fmtWhen(iso) {
  const d = new Date(iso)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return `Today ${fmtTime(iso)}`
  if (new Date(today.getTime() - 86400000).toDateString() === d.toDateString()) return `Yesterday ${fmtTime(iso)}`

  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

function useNarrow(ref, px) {
  const [narrow, setNarrow] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const ro = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < px))
    ro.observe(el)

    return () => ro.disconnect()
  }, [ref, px])

  return narrow
}

/** One status for a reminder, in the order a person cares about. */
function statusOf(r) {
  const job = r.job
  if (!job) return { tone: 'error', label: 'Missing', hint: 'The cron job behind this reminder is gone.' }
  if (job.running) return { tone: 'live', label: r.kind === 'watch' ? 'Checking' : 'Running' }
  if (job.queued) return { tone: 'live', label: 'Starting' }
  if (!job.enabled) return { tone: 'paused', label: 'Paused' }
  if (job.last_status && job.last_status !== 'ok') return { tone: 'error', label: 'Last run failed', hint: job.last_error }

  return { tone: 'ok', label: 'Active' }
}

const busy = r => Boolean(r?.job?.running || r?.job?.queued)

// ---------------------------------------------------------------- list

function KindIcon({ kind, size = '0.95rem' }) {
  return h(
    'span',
    { className: `rm-kind rm-kind-${kind}`, 'aria-hidden': true },
    h(Codicon, { name: kind === 'watch' ? 'eye' : 'history', size })
  )
}

function StatusDot({ status }) {
  return h('span', { className: `rm-dot rm-tone-${status.tone}`, title: status.hint || status.label })
}

function ReminderRow({ r, selected, onSelect }) {
  const status = statusOf(r)
  const last = r.latest
  const sub =
    r.kind === 'watch'
      ? r.watch?.checked_at
        ? `${hostOf(r.url)} · checked ${ago(r.watch.checked_at)}`
        : hostOf(r.url)
      : r.schedule_label

  return h(
    'button',
    {
      'aria-selected': selected,
      className: `rm-row${selected ? ' is-selected' : ''}${r.job?.enabled === false ? ' is-paused' : ''}`,
      onClick: () => onSelect(r.id),
      role: 'option',
      type: 'button'
    },
    h(KindIcon, { kind: r.kind }),
    h(
      'span',
      { className: 'rm-row-main' },
      h('span', { className: 'rm-row-top' }, h('span', { className: 'rm-row-name' }, r.name), h(StatusDot, { status })),
      h('span', { className: 'rm-row-sub' }, sub),
      last
        ? h('span', { className: 'rm-row-last' }, h('span', { className: 'rm-row-when' }, ago(last.at)), ' ', last.headline)
        : h('span', { className: 'rm-row-last is-empty' }, r.kind === 'watch' ? 'No changes reported yet' : 'No reports yet')
    ),
    r.counts.reports ? h('span', { className: 'rm-row-count', title: `${r.counts.reports} reports` }, r.counts.reports) : null
  )
}

function OtherJobs({ jobs }) {
  const [open, setOpen] = useState(false)
  if (!jobs.length) return null

  return h(
    'section',
    { className: 'rm-others' },
    h(
      'button',
      { className: 'rm-others-head', onClick: () => setOpen(o => !o), type: 'button', 'aria-expanded': open },
      h(Codicon, { name: open ? 'chevron-down' : 'chevron-right', size: '0.8rem' }),
      h('span', null, 'Other Hermes jobs'),
      h('span', { className: 'rm-faint' }, jobs.length)
    ),
    open
      ? h(
          Fragment,
          null,
          jobs.map(j =>
            h(
              'div',
              { className: `rm-other${j.enabled ? '' : ' is-paused'}`, key: j.id },
              h(StatusDot, {
                status: !j.enabled ? { tone: 'paused', label: 'Paused' } : j.last_status && j.last_status !== 'ok' ? { tone: 'error', label: 'Failing' } : { tone: 'ok', label: 'Active' }
              }),
              h('span', { className: 'rm-other-name', title: j.name }, j.name),
              h('span', { className: 'rm-other-meta' }, j.enabled ? (j.next_run_at ? until(j.next_run_at) : j.schedule) : 'paused')
            )
          ),
          h(
            'button',
            { className: 'rm-others-link', onClick: () => host.navigate(CRON_PATH), type: 'button' },
            'Manage in the classic Scheduled jobs view',
            h(Codicon, { name: 'arrow-right', size: '0.75rem' })
          )
        )
      : null
  )
}

function RulesNote({ rules }) {
  if (!rules) return null
  if (rules.error) return h('div', { className: 'rm-rules is-error' }, h(Codicon, { name: 'warning', size: '0.8rem' }), `Rules skill: ${rules.error}`)

  return h(
    Tip,
    { label: `Every reminder loads the ${RULES_SKILL} skill, generated from ~/.claude/CLAUDE.md and your Claude Code memory index, plus Hermes' own memory and SOUL.md. Re-synced when they change.` },
    h(
      'div',
      { className: 'rm-rules' },
      h(Codicon, { name: 'book', size: '0.8rem' }),
      h(
        'span',
        null,
        `Runs know your Claude rules + ${rules.memory_files} memory files`,
        rules.synced_at ? h('span', { className: 'rm-faint' }, ` · synced ${ago(rules.synced_at)}`) : null
      )
    )
  )
}

// ---------------------------------------------------------------- timeline

function Markdown({ text }) {
  return h('div', { className: 'rm-md' }, h(MessageTextContent, { text, media: false }))
}

function ReportCard({ item, kind, first }) {
  const [expanded, setExpanded] = useState(first)
  const long = item.body.length > 900 || item.body.split('\n').length > 18

  return h(
    'article',
    { className: `rm-report${first ? ' is-latest' : ''}` },
    h('span', { className: 'rm-tl-node' }),
    h(
      'header',
      { className: 'rm-report-head' },
      h('span', { className: 'rm-report-when' }, fmtWhen(item.at)),
      first ? h('span', { className: 'rm-badge' }, 'Latest') : null,
      kind === 'watch' ? h('span', { className: 'rm-badge is-change' }, 'Change') : null,
      h('span', { className: 'rm-spacer' }),
      h(
        Tip,
        { label: 'Copy report' },
        h(
          Button,
          {
            'aria-label': 'Copy report',
            onClick: () => navigator.clipboard?.writeText(item.body).then(() => host.notify({ kind: 'success', message: 'Report copied' })),
            size: 'icon-xs',
            variant: 'ghost'
          },
          h(Codicon, { name: 'copy', size: '0.75rem' })
        )
      )
    ),
    h('div', { className: `rm-report-body${long && !expanded ? ' is-clamped' : ''}` }, h(Markdown, { text: item.body })),
    long
      ? h(
          'button',
          { className: 'rm-more', onClick: () => setExpanded(e => !e), type: 'button' },
          expanded ? 'Show less' : 'Show full report'
        )
      : null
  )
}

function QuietRow({ item, kind }) {
  const label =
    kind === 'watch'
      ? `Checked ${item.count}× — no change worth reporting`
      : `${item.count} quiet run${item.count === 1 ? '' : 's'} — nothing to report`
  const span = item.count > 1 ? `${fmtWhen(item.from)} – ${fmtWhen(item.to)}` : fmtWhen(item.to)

  return h('div', { className: 'rm-quiet' }, h('span', { className: 'rm-tl-node is-quiet' }), h('span', null, label), h('span', { className: 'rm-quiet-when' }, span))
}

function ErrorRow({ item }) {
  const [open, setOpen] = useState(false)

  return h(
    'div',
    { className: 'rm-err' },
    h('span', { className: 'rm-tl-node is-error' }),
    h(
      'button',
      { className: 'rm-err-head', onClick: () => setOpen(o => !o), type: 'button', 'aria-expanded': open },
      h(Codicon, { name: 'error', size: '0.8rem' }),
      h('span', null, 'Run failed'),
      h('span', { className: 'rm-quiet-when' }, fmtWhen(item.at)),
      h(Codicon, { name: open ? 'chevron-down' : 'chevron-right', size: '0.75rem' })
    ),
    open ? h('div', { className: 'rm-err-body' }, h(Markdown, { text: item.body })) : null
  )
}

function Timeline({ r }) {
  const q = useQuery({
    queryFn: () => api.timeline(r.id),
    queryKey: timelineKey(r.id),
    refetchInterval: busy(r) ? 4000 : 60_000
  })

  if (q.isLoading) return h('div', { className: 'rm-tl-loading' }, h(GlyphSpinner, { ariaLabel: 'loading' }), ' Loading reports…')
  if (q.error) return h(ErrorState, { className: 'rm-inline-error', description: errText(q.error), title: 'Could not load reports' })
  const items = q.data?.items ?? []
  if (!items.length) {
    return h(
      'div',
      { className: 'rm-tl-empty' },
      h(Codicon, { name: r.kind === 'watch' ? 'eye' : 'history', size: '1.4rem' }),
      h('strong', null, r.kind === 'watch' ? 'Watching quietly' : 'No reports yet'),
      h(
        'span',
        null,
        r.kind === 'watch'
          ? 'The first check records a baseline. You get a report only when the page changes in a way that matches your condition.'
          : `The first report lands ${r.job?.next_run_at ? until(r.job.next_run_at) : 'on the next run'}. Use Run now to get one immediately.`
      )
    )
  }
  let firstReport = true

  return h(
    'div',
    { className: 'rm-tl' },
    items.map((it, i) => {
      if (it.type === 'quiet') return h(QuietRow, { item: it, key: `q${i}`, kind: r.kind })
      if (it.type === 'error') return h(ErrorRow, { item: it, key: it.id })
      const first = firstReport
      firstReport = false

      return h(ReportCard, { first, item: it, key: it.id, kind: r.kind })
    })
  )
}

// ---------------------------------------------------------------- detail

function NotifyChips({ r, call }) {
  return h(
    'div',
    { className: 'rm-chips' },
    h('span', { className: 'rm-chip' }, h(Codicon, { name: 'bell', size: '0.7rem' }), 'Reminders'),
    r.notify.discord ? h('span', { className: 'rm-chip' }, h(Codicon, { name: 'comment-discussion', size: '0.7rem' }), 'Discord') : null,
    r.notify.call
      ? h(
          Tip,
          { label: call?.configured ? 'Places a real phone call through Twilio when a report is written.' : 'Twilio is not set up yet, so the call runs as a dry run and the report says so.' },
          h('span', { className: `rm-chip${call?.configured ? '' : ' is-warn'}` }, h(Codicon, { name: 'call-outgoing', size: '0.7rem' }), call?.configured ? 'Call' : 'Call · dry run')
        )
      : null,
    r.skills.map(s => h('span', { className: 'rm-chip is-skill', key: s }, h(Codicon, { name: 'library', size: '0.7rem' }), s))
  )
}

function WatchCard({ r }) {
  const w = r.watch || {}
  const [showSnap, setShowSnap] = useState(false)
  const snap = useQuery({ enabled: showSnap, queryFn: () => api.snapshot(r.id), queryKey: [...KEY, 'snapshot', r.id, w.checked_at] })

  return h(
    'section',
    { className: 'rm-watch' },
    h(
      'div',
      { className: 'rm-watch-url' },
      h(Codicon, { name: 'globe', size: '0.85rem' }),
      h('a', { href: r.url, rel: 'noopener noreferrer', target: '_blank', title: r.url }, r.url.replace(/^https?:\/\//, ''))
    ),
    h(
      'div',
      { className: 'rm-watch-cond' },
      h('span', { className: 'rm-label' }, 'Report when'),
      h('span', null, r.condition || 'the page’s meaningful content changes')
    ),
    h(
      'div',
      { className: 'rm-watch-stats' },
      w.checked_at
        ? h(
            'span',
            { className: w.ok === false ? 'is-error' : '' },
            w.ok === false ? `Last check failed ${ago(w.checked_at)}: ${w.error}` : `Last checked ${ago(w.checked_at)}${w.title ? ` · “${w.title.slice(0, 60)}”` : ''}`
          )
        : h('span', null, 'Not checked yet'),
      h('span', null, `${w.checks || 0} check${w.checks === 1 ? '' : 's'} · ${w.changes || 0} page change${w.changes === 1 ? '' : 's'} · ${r.counts.reports} reported`),
      w.checks
        ? h('button', { className: 'rm-link', onClick: () => setShowSnap(s => !s), type: 'button' }, showSnap ? 'Hide what Hermes sees' : 'What Hermes sees')
        : null
    ),
    showSnap
      ? h(
          'pre',
          { className: 'rm-snap' },
          snap.isLoading ? 'Loading…' : snap.data?.text ?? 'No snapshot yet.'
        )
      : null
  )
}

function Detail({ r, call, narrow, onBack, onEdit }) {
  const qc = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const status = statusOf(r)
  const paused = r.job?.enabled === false
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: OVERVIEW_KEY })
    void qc.invalidateQueries({ queryKey: timelineKey(r.id) })
  }
  const useAction = (fn, done) =>
    useMutation({
      mutationFn: () => fn(r.id),
      onError: err => host.notify({ kind: 'error', message: errText(err) }),
      onSuccess: res => {
        if (done) done(res)
        refresh()
      }
    })
  const run = useAction(api.run, res =>
    host.notify({
      kind: 'info',
      title: res.already_running ? 'Already running' : r.kind === 'watch' ? 'Checking the page' : 'Run queued',
      message: res.already_running ? 'This reminder is running right now.' : 'Hermes picks it up on the next scheduler tick, usually within a minute.'
    })
  )
  const pause = useAction(api.pause)
  const resume = useAction(api.resume)

  return h(
    'div',
    { className: 'rm-detail' },
    h(
      'div',
      { className: 'rm-detail-bar' },
      narrow ? h(Button, { 'aria-label': 'Back to reminders', onClick: onBack, size: 'icon-sm', variant: 'ghost' }, h(Codicon, { name: 'arrow-left' })) : null,
      h('span', { className: `rm-pill rm-tone-${status.tone}` }, h('span', { className: `rm-dot rm-tone-${status.tone}` }), status.label),
      h('span', { className: 'rm-spacer' }),
      h(
        Tip,
        { label: paused ? 'Resume it first' : r.kind === 'watch' ? 'Check the page now' : 'Run once now (on top of the schedule)' },
        h(
          Button,
          { disabled: paused || busy(r) || run.isPending, onClick: () => run.mutate(), size: 'sm', variant: 'secondary' },
          busy(r) ? h(GlyphSpinner, { ariaLabel: 'running' }) : h(Codicon, { name: 'play', size: '0.8rem' }),
          busy(r) ? (r.job.running ? 'Running…' : 'Starting…') : r.kind === 'watch' ? 'Check now' : 'Run now'
        )
      ),
      h(
        Button,
        { disabled: pause.isPending || resume.isPending || !r.job, onClick: () => (paused ? resume : pause).mutate(), size: 'sm', variant: 'ghost' },
        h(Codicon, { name: paused ? 'debug-start' : 'debug-pause', size: '0.8rem' }),
        narrow ? null : paused ? 'Resume' : 'Pause'
      ),
      h(Tip, { label: 'Edit' }, h(Button, { 'aria-label': 'Edit reminder', onClick: onEdit, size: 'icon-sm', variant: 'ghost' }, h(Codicon, { name: 'edit', size: '0.85rem' }))),
      h(
        Tip,
        { label: 'Delete' },
        h(Button, { 'aria-label': 'Delete reminder', onClick: () => setConfirmDelete(true), size: 'icon-sm', variant: 'ghost' }, h(Codicon, { name: 'trash', size: '0.85rem' }))
      )
    ),
    h(
      'div',
      { className: 'rm-detail-scroll' },
      h(
        'header',
        { className: 'rm-detail-head' },
        h('div', { className: 'rm-detail-title' }, h(KindIcon, { kind: r.kind, size: '1.05rem' }), h('h2', null, r.name)),
        h(
          'div',
          { className: 'rm-detail-meta' },
          h('span', null, r.kind === 'watch' ? `Watch · checks ${r.schedule_label.toLowerCase()}` : `Scheduled · ${r.schedule_label}`),
          r.job?.enabled && r.job?.next_run_at ? h('span', null, `Next ${until(r.job.next_run_at)}`) : null,
          r.job?.last_run_at ? h('span', null, `Last ran ${ago(r.job.last_run_at)}`) : null
        ),
        status.tone === 'error' && status.hint ? h('div', { className: 'rm-banner is-error' }, h(Codicon, { name: 'warning', size: '0.8rem' }), String(status.hint).slice(0, 400)) : null,
        h(NotifyChips, { call, r }),
        r.kind === 'scheduled' ? h('p', { className: 'rm-prompt' }, r.prompt) : null
      ),
      r.kind === 'watch' ? h(WatchCard, { r }) : null,
      h(
        'div',
        { className: 'rm-tl-title' },
        h('h3', null, 'Reports'),
        h(
          'span',
          { className: 'rm-faint' },
          r.counts.runs
            ? `${r.counts.reports} report${r.counts.reports === 1 ? '' : 's'} · ${r.counts.quiet} quiet ${r.kind === 'watch' ? 'check' : 'run'}${r.counts.quiet === 1 ? '' : 's'}${r.counts.errors ? ` · ${r.counts.errors} failed` : ''}`
            : ''
        )
      ),
      h(Timeline, { r })
    ),
    h(ConfirmDialog, {
      busyLabel: 'Deleting…',
      confirmLabel: 'Delete reminder',
      description: 'Removes its Hermes cron job and every saved report. This cannot be undone.',
      destructive: true,
      doneLabel: 'Deleted',
      onClose: () => setConfirmDelete(false),
      onConfirm: async () => {
        await api.remove(r.id)
        host.notify({ kind: 'success', message: `Deleted “${r.name}”` })
        onBack()
        void qc.invalidateQueries({ queryKey: OVERVIEW_KEY })
      },
      open: confirmDelete,
      title: `Delete “${r.name}”?`
    })
  )
}

// ---------------------------------------------------------------- create / edit dialog

const KINDS = [
  { id: 'scheduled', icon: 'history', title: 'Scheduled', text: 'Hermes runs a task every few hours or days and files a report each time.' },
  { id: 'watch', icon: 'eye', title: 'Watch', text: 'Hermes checks a page in the background and reports only when it changes.' }
]

const WATCH_PRESETS = [
  { id: '15m', label: '15 min', schedule: { mode: 'minutes', every: 15 } },
  { id: '30m', label: '30 min', schedule: { mode: 'minutes', every: 30 } },
  { id: '1h', label: '1 hr', schedule: { mode: 'hours', every: 1 } },
  { id: '3h', label: '3 hr', schedule: { mode: 'hours', every: 3 } },
  { id: '6h', label: '6 hr', schedule: { mode: 'hours', every: 6 } },
  { id: '1d', label: 'Daily', schedule: { mode: 'days', every: 1 } }
]

const SCHED_MODES = [
  { id: 'hours', label: 'Hours' },
  { id: 'days', label: 'Days' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'cron', label: 'Cron' }
]

const presetOf = s => WATCH_PRESETS.find(p => p.schedule.mode === s.mode && p.schedule.every === s.every)?.id ?? '30m'

function SchedulePicker({ kind, value, onChange }) {
  if (kind === 'watch') {
    return h(SegmentedControl, {
      className: 'rm-seg',
      onChange: id => onChange(WATCH_PRESETS.find(p => p.id === id).schedule),
      options: WATCH_PRESETS.map(p => ({ id: p.id, label: p.label })),
      value: presetOf(value)
    })
  }
  const mode = ['hours', 'days', 'daily', 'weekdays', 'cron'].includes(value.mode) ? value.mode : 'hours'
  const setMode = m =>
    onChange(
      m === 'hours' ? { mode: m, every: value.every && value.mode === 'hours' ? value.every : 6 }
        : m === 'days' ? { mode: m, every: value.every && value.mode === 'days' ? value.every : 1 }
          : m === 'cron' ? { mode: m, expr: value.expr || '0 9 * * 1' }
            : { mode: m, at: value.at || '08:30' }
    )

  return h(
    'div',
    { className: 'rm-sched' },
    h(SegmentedControl, { className: 'rm-seg', onChange: setMode, options: SCHED_MODES, value: mode }),
    h(
      'div',
      { className: 'rm-sched-row' },
      mode === 'hours' || mode === 'days'
        ? h(
            Fragment,
            null,
            h('span', null, 'Every'),
            h(Input, {
              'aria-label': `Every N ${mode}`,
              className: 'rm-num',
              max: mode === 'hours' ? 168 : 60,
              min: 1,
              onChange: e => onChange({ mode, every: Math.max(1, parseInt(e.target.value || '1', 10)) }),
              type: 'number',
              value: value.every ?? 1
            }),
            h('span', null, mode === 'hours' ? (value.every === 1 ? 'hour' : 'hours') : value.every === 1 ? 'day' : 'days')
          )
        : mode === 'cron'
          ? h(
              Fragment,
              null,
              h(Input, { 'aria-label': 'Cron expression', className: 'rm-cron', onChange: e => onChange({ mode, expr: e.target.value }), placeholder: '0 9 * * 1', value: value.expr ?? '' }),
              h('span', { className: 'rm-faint' }, 'min hour day month weekday')
            )
          : h(
              Fragment,
              null,
              h('span', null, mode === 'daily' ? 'Every day at' : 'Mon–Fri at'),
              h('input', { 'aria-label': 'Time of day', className: 'rm-time', onChange: e => onChange({ mode, at: e.target.value }), type: 'time', value: value.at ?? '08:30' })
            )
    )
  )
}

function SkillChips({ selected, onChange }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const skillsQ = useQuery({ enabled: open, queryFn: () => host.skills.list(), queryKey: [...KEY, 'skills'], staleTime: 300_000 })
  const list = useMemo(() => {
    const term = search.trim().toLowerCase()
    const all = (skillsQ.data || []).filter(s => s.enabled !== false && s.name !== RULES_SKILL && s.name !== 'call-me')

    return term ? all.filter(s => `${s.name} ${s.description} ${s.category}`.toLowerCase().includes(term)) : all
  }, [skillsQ.data, search])
  const toggle = name => onChange(selected.includes(name) ? selected.filter(s => s !== name) : [...selected, name])

  return h(
    'div',
    { className: 'rm-skills' },
    h(
      Tip,
      { label: 'Always loaded: your ~/.claude rules and Claude Code memory index' },
      h('span', { className: 'rm-chip is-locked' }, h(Codicon, { name: 'book', size: '0.7rem' }), 'Your rules')
    ),
    selected.map(s =>
      h(
        'span',
        { className: 'rm-chip is-skill', key: s },
        h(Codicon, { name: 'library', size: '0.7rem' }),
        s,
        h('button', { 'aria-label': `Remove ${s}`, className: 'rm-chip-x', onClick: () => toggle(s), type: 'button' }, h(Codicon, { name: 'close', size: '0.65rem' }))
      )
    ),
    h(
      Popover,
      { onOpenChange: setOpen, open },
      h(
        PopoverTrigger,
        { asChild: true },
        h('button', { className: 'rm-chip is-add', type: 'button' }, h(Codicon, { name: 'add', size: '0.7rem' }), 'Add skill')
      ),
      h(
        PopoverContent,
        { align: 'start', className: 'rm-pop', style: { padding: 0, width: 340 } },
        h('div', { className: 'rm-pop-head' }, h(SearchField, { onChange: setSearch, placeholder: 'Find a skill…', value: search, variant: 'underline' })),
        h(
          'div',
          { className: 'rm-pop-list' },
          skillsQ.isLoading
            ? h('div', { className: 'rm-pop-hint' }, h(GlyphSpinner, { ariaLabel: 'loading' }), ' Loading skills…')
            : skillsQ.error
              ? h('div', { className: 'rm-pop-hint' }, errText(skillsQ.error))
              : list.length === 0
                ? h('div', { className: 'rm-pop-hint' }, 'No skills match.')
                : list.slice(0, 120).map(s =>
                    h(
                      'button',
                      { className: `rm-skill-row${selected.includes(s.name) ? ' is-on' : ''}`, key: s.name, onClick: () => toggle(s.name), type: 'button' },
                      h(Codicon, { className: 'rm-skill-check', name: selected.includes(s.name) ? 'check' : 'blank', size: '0.8rem' }),
                      h('span', { className: 'rm-skill-text' }, h('span', { className: 'rm-skill-name' }, s.name), h('span', { className: 'rm-skill-desc' }, s.description))
                    )
                  )
        )
      )
    )
  )
}

function NotifyRow({ icon, title, note, hint, checked, onChange, disabled, warn }) {
  return h(
    'label',
    { className: `rm-notify${disabled ? ' is-disabled' : ''}`, title: hint },
    h(Codicon, { className: 'rm-notify-icon', name: icon, size: '0.9rem' }),
    h('span', { className: 'rm-notify-text' }, h('span', { className: 'rm-notify-title' }, title), note ? h('span', { className: `rm-notify-note${warn ? ' is-warn' : ''}` }, note) : null),
    h(Switch, { 'aria-label': title, checked, disabled, onCheckedChange: onChange })
  )
}

const EMPTY = {
  kind: 'scheduled',
  name: '',
  prompt: '',
  url: '',
  condition: '',
  schedule: { mode: 'hours', every: 6 },
  skills: [],
  notify: { discord: false, call: false }
}

function ReminderDialog({ open, editing, initialKind, discord, onClose, onSaved }) {
  const qc = useQueryClient()
  const [form, setForm] = useState(EMPTY)
  const callQ = useQuery({ enabled: open, queryFn: api.callStatus, queryKey: [...KEY, 'call'], staleTime: 300_000 })
  const call = callQ.data

  useEffect(() => {
    if (!open) return
    setForm(
      editing
        ? { kind: editing.kind, name: editing.name, prompt: editing.prompt, url: editing.url, condition: editing.condition, schedule: editing.schedule, skills: editing.skills, notify: editing.notify }
        : { ...EMPTY, kind: initialKind || 'scheduled', schedule: initialKind === 'watch' ? { mode: 'minutes', every: 30 } : EMPTY.schedule }
    )
  }, [open, editing?.id, initialKind])

  const set = patch => setForm(f => ({ ...f, ...patch }))
  const setKind = kind => set({ kind, schedule: kind === 'watch' ? { mode: 'minutes', every: 30 } : { mode: 'hours', every: 6 } })
  const isWatch = form.kind === 'watch'
  const urlOk = /^https?:\/\/\S+\.\S+|^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(form.url.trim())
  const valid = isWatch ? urlOk : form.prompt.trim().length > 0

  const save = useMutation({
    mutationFn: () => (editing ? api.update(editing.id, { ...form, kind: undefined }) : api.create(form)),
    onError: err => host.notify({ kind: 'error', title: editing ? 'Could not save' : 'Could not create the reminder', message: errText(err) }),
    onSuccess: res => {
      host.notify({ kind: 'success', title: editing ? 'Reminder updated' : 'Reminder created', message: res.name })
      qc.setQueryData(OVERVIEW_KEY, prev =>
        prev ? { ...prev, reminders: [res, ...prev.reminders.filter(r => r.id !== res.id)] } : prev
      )
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY })
      onSaved(res.id)
    }
  })

  const callNote = !call
    ? 'Checking Twilio setup…'
    : call.configured
      ? 'Places a real phone call through Twilio when a report is written.'
      : 'Twilio isn’t set up yet, so this runs as a dry run: no call is placed and the report says so.'

  return h(
    Dialog,
    { onOpenChange: v => !v && onClose(), open },
    h(
      DialogContent,
      { className: 'rm-dialog', style: { maxWidth: 640 } },
      h(
        DialogHeader,
        null,
        h(DialogTitle, null, editing ? 'Edit reminder' : 'New reminder'),
        h(DialogDescription, null, editing ? 'Changes apply from the next run.' : 'Each reminder runs as a Hermes cron job in the background, even when this page is closed.')
      ),
      h(
        'div',
        { className: 'rm-form' },
        editing
          ? null
          : h(
              'div',
              { className: 'rm-kinds', role: 'radiogroup', 'aria-label': 'Kind of reminder' },
              KINDS.map(k =>
                h(
                  'button',
                  { 'aria-checked': form.kind === k.id, className: `rm-kind-card${form.kind === k.id ? ' is-on' : ''}`, key: k.id, onClick: () => setKind(k.id), role: 'radio', type: 'button' },
                  h('span', { className: `rm-kind rm-kind-${k.id}` }, h(Codicon, { name: k.icon, size: '1.05rem' })),
                  h('span', { className: 'rm-kind-title' }, k.title),
                  h('span', { className: 'rm-kind-text' }, k.text)
                )
              )
            ),
        isWatch
          ? h(
              Fragment,
              null,
              h(
                'label',
                { className: 'rm-field' },
                h('span', { className: 'rm-label' }, 'Page to watch'),
                h(Input, { autoFocus: !editing, inputMode: 'url', onChange: e => set({ url: e.target.value }), placeholder: 'https://www.costco.com/…', type: 'url', value: form.url, 'aria-invalid': form.url && !urlOk ? true : undefined })
              ),
              h(
                'label',
                { className: 'rm-field' },
                h('span', { className: 'rm-label' }, 'Report when…'),
                h(Input, { onChange: e => set({ condition: e.target.value }), placeholder: 'a deal appears, or the price drops under $40 (blank = any real change)', value: form.condition })
              ),
              h(
                'label',
                { className: 'rm-field' },
                h('span', { className: 'rm-label' }, 'Anything else Hermes should know (optional)'),
                h(Textarea, { onChange: e => set({ prompt: e.target.value }), placeholder: 'Only care about the 64 GB model. Include the checkout link.', rows: 2, value: form.prompt })
              )
            )
          : h(
              'label',
              { className: 'rm-field' },
              h('span', { className: 'rm-label' }, 'What should Hermes do each time?'),
              h(Textarea, {
                autoFocus: !editing,
                onChange: e => set({ prompt: e.target.value }),
                placeholder: 'Check arXiv for new agent-tooling papers since the last report and summarize the three most relevant, with links.',
                rows: 4,
                value: form.prompt
              })
            ),
        h(
          'div',
          { className: 'rm-field' },
          h('span', { className: 'rm-label' }, isWatch ? 'Check every' : 'Schedule'),
          h(SchedulePicker, { kind: form.kind, onChange: schedule => set({ schedule }), value: form.schedule })
        ),
        h(
          'label',
          { className: 'rm-field' },
          h('span', { className: 'rm-label' }, 'Name (optional)'),
          h(Input, { onChange: e => set({ name: e.target.value }), placeholder: isWatch ? 'Costco gift card restock' : 'Agent papers digest', value: form.name })
        ),
        h('div', { className: 'rm-field' }, h('span', { className: 'rm-label' }, 'Skills'), h(SkillChips, { onChange: skills => set({ skills }), selected: form.skills })),
        h(
          'div',
          { className: 'rm-field' },
          h('span', { className: 'rm-label' }, 'Notify'),
          h(
            'div',
            { className: 'rm-notify-list' },
            h(NotifyRow, { checked: true, disabled: true, icon: 'bell', note: 'Every report lands in this timeline.', title: 'Show in Reminders' }),
            h(NotifyRow, {
              checked: form.notify.discord,
              disabled: !discord?.configured,
              icon: 'comment-discussion',
              note: discord?.configured ? 'Posts each report to your Discord home channel.' : 'Discord is not connected to Hermes.',
              onChange: v => set({ notify: { ...form.notify, discord: v } }),
              title: 'Send to Discord'
            }),
            h(NotifyRow, {
              checked: form.notify.call,
              hint: call && !call.configured && call.missing?.length ? `Missing in ~/hermes-portal/.env: ${call.missing.join(', ')}` : undefined,
              icon: 'call-outgoing',
              note: callNote,
              onChange: v => set({ notify: { ...form.notify, call: v } }),
              title: 'Call me',
              warn: call && !call.configured
            })
          )
        )
      ),
      h(
        DialogFooter,
        null,
        h(Button, { onClick: onClose, variant: 'ghost' }, 'Cancel'),
        h(
          Button,
          { disabled: !valid || save.isPending, onClick: () => save.mutate() },
          save.isPending ? h(GlyphSpinner, { ariaLabel: 'saving' }) : h(Codicon, { name: editing ? 'check' : 'add', size: '0.8rem' }),
          editing ? 'Save changes' : isWatch ? 'Start watching' : 'Create reminder'
        )
      )
    )
  )
}

// ---------------------------------------------------------------- page

function Welcome({ onNew }) {
  return h(
    'div',
    { className: 'rm-welcome' },
    h(Codicon, { className: 'rm-welcome-icon', name: 'bell', size: '2rem' }),
    h('h3', null, 'Hermes keeps an eye on things for you'),
    h('p', null, 'Two kinds of reminders, both running in the background as Hermes cron jobs:'),
    h(
      'div',
      { className: 'rm-welcome-kinds' },
      KINDS.map(k =>
        h(
          'button',
          { className: 'rm-kind-card', key: k.id, onClick: () => onNew(k.id), type: 'button' },
          h('span', { className: `rm-kind rm-kind-${k.id}` }, h(Codicon, { name: k.icon, size: '1.05rem' })),
          h('span', { className: 'rm-kind-title' }, k.title),
          h('span', { className: 'rm-kind-text' }, k.text)
        )
      )
    )
  )
}

function RemindersPage() {
  const qc = useQueryClient()
  const [selectedId, setSelectedId] = useState(null)
  const [mobileDetail, setMobileDetail] = useState(false)
  const [dialog, setDialog] = useState(null) // null | { editing?: reminder, kind?: string }
  const rootRef = useRef(null)
  const narrow = useNarrow(rootRef, 820)

  const overviewQ = useQuery({ queryFn: api.overview, queryKey: OVERVIEW_KEY, refetchInterval: q => (q.state.data?.reminders?.some(busy) ? 4000 : 30_000) })
  const callQ = useQuery({ queryFn: api.callStatus, queryKey: [...KEY, 'call'], staleTime: 300_000 })
  const data = overviewQ.data
  const reminders = data?.reminders ?? []
  const selected = reminders.find(r => r.id === selectedId) || null

  useEffect(() => {
    if (!narrow && reminders.length && (selectedId === null || (!selected && !overviewQ.isFetching))) setSelectedId(reminders[0].id)
  }, [narrow, reminders.length, selected, overviewQ.isFetching])

  // Notify when a run the user is waiting on finishes.
  const seen = useRef({})
  useEffect(() => {
    for (const r of reminders) {
      const prev = seen.current[r.id]
      if (prev && prev.busy && !busy(r) && r.job?.last_run_at !== prev.last) {
        const newReport = r.counts.reports > prev.reports
        host.notify({
          kind: r.job?.last_status && r.job.last_status !== 'ok' ? 'error' : newReport ? 'success' : 'info',
          title: r.name,
          message: r.job?.last_status && r.job.last_status !== 'ok' ? 'The run failed — see the timeline.' : newReport ? 'New report' : r.kind === 'watch' ? 'Checked — no change worth reporting' : 'Run finished with nothing to report'
        })
        void qc.invalidateQueries({ queryKey: timelineKey(r.id) })
      }
      seen.current[r.id] = { busy: busy(r), last: r.job?.last_run_at, reports: r.counts.reports }
    }
  }, [data])

  const select = id => {
    setSelectedId(id)
    setMobileDetail(true)
  }

  const active = reminders.filter(r => r.job?.enabled).length
  const next = reminders
    .filter(r => r.job?.enabled && r.job?.next_run_at)
    .map(r => r.job.next_run_at)
    .sort()[0]

  let body
  if (overviewQ.isLoading) {
    body = h('div', { className: 'rm-center' }, h(Loader, { className: 'rm-loader', type: 'lemniscate-bloom' }), h('span', { className: 'rm-faint' }, 'Loading reminders'))
  } else if (overviewQ.error) {
    body = h(
      'div',
      { className: 'rm-center' },
      h(ErrorState, { description: errText(overviewQ.error), title: 'The Reminders backend did not answer' }, h(Button, { onClick: () => overviewQ.refetch(), size: 'sm', variant: 'secondary' }, 'Try again'))
    )
  } else {
    const list = h(
      'div',
      { className: 'rm-list' },
      reminders.length
        ? h(
            'div',
            { role: 'listbox', 'aria-label': 'Reminders' },
            reminders.map(r => h(ReminderRow, { key: r.id, onSelect: select, r, selected: r.id === selectedId }))
          )
        : h('div', { className: 'rm-list-empty' }, h('strong', null, 'No reminders yet'), h('span', null, 'Create one and it shows up here with every report it files.')),
      h('div', { className: 'rm-list-foot' }, h(RulesNote, { rules: data.rules }), data.upkeep?.error ? h('div', { className: 'rm-rules is-error' }, `Upkeep job: ${data.upkeep.error}`) : null),
      h(OtherJobs, { jobs: data.others })
    )
    const detail = selected
      ? h(Detail, { call: callQ.data, key: selected.id, narrow, onBack: () => setMobileDetail(false), onEdit: () => setDialog({ editing: selected }), r: selected })
      : reminders.length
        ? h('div', { className: 'rm-detail rm-detail-empty' }, h(Codicon, { name: 'bell', size: '1.6rem' }), h('span', null, 'Select a reminder to see its reports.'))
        : h(Welcome, { onNew: kind => setDialog({ kind }) })

    body = h('div', { className: `rm-split${narrow ? ' is-narrow' : ''}${narrow && (mobileDetail && selected) ? ' show-detail' : ''}${!reminders.length ? ' is-empty' : ''}` }, list, detail)
  }

  const reading = narrow && mobileDetail && Boolean(selected)

  return h(
    'div',
    { className: `rm-root${reading ? ' is-reading' : ''}`, ref: rootRef },
    h(
      'header',
      { className: 'rm-head' },
      h(
        'div',
        { className: 'rm-title' },
        h('h1', null, 'Reminders'),
        data ? h('span', { className: 'rm-meta' }, reminders.length ? `${active} active${next ? ` · next ${until(next)}` : ''}` : 'Scheduled reports and page watches') : null
      ),
      h('span', { className: 'rm-spacer' }),
      h(Button, { onClick: () => setDialog({}), size: 'sm' }, h(Codicon, { name: 'add', size: '0.8rem' }), 'New reminder')
    ),
    body,
    h(ReminderDialog, {
      discord: data?.notify?.discord,
      editing: dialog?.editing || null,
      initialKind: dialog?.kind,
      onClose: () => setDialog(null),
      onSaved: id => {
        setDialog(null)
        select(id)
      },
      open: Boolean(dialog)
    })
  )
}

// ---------------------------------------------------------------- status bar

function StatusPill() {
  const { data } = useQuery({ queryFn: api.overview, queryKey: OVERVIEW_KEY, refetchInterval: 120_000 })
  const failing = (data?.reminders ?? []).filter(r => statusOf(r).tone === 'error').length
  if (!failing) return null

  return h(
    Tip,
    { label: `${failing} reminder${failing === 1 ? '' : 's'} failing` },
    h('button', { className: 'rm-statuspill', onClick: () => host.navigate(PATH), type: 'button' }, h(Codicon, { name: 'bell', size: '0.7rem' }), h('span', null, failing))
  )
}

// ---------------------------------------------------------------- styles

const CSS = `
.rm-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--ui-text-primary);font-size:.8125rem;container-type:inline-size;
  --rm-sched:var(--ui-accent);--rm-watch:var(--ui-cyan)}
.rm-spacer{flex:1}
.rm-faint{color:var(--ui-text-tertiary)}
.rm-head{display:flex;align-items:center;gap:.75rem;padding:1.1rem 1.5rem .9rem;border-bottom:1px solid var(--ui-stroke-tertiary)}
.rm-title{display:flex;align-items:baseline;gap:.75rem;min-width:0}
.rm-title h1{font-size:1.25rem;font-weight:600;letter-spacing:-.01em;margin:0}
.rm-meta{color:var(--ui-text-tertiary);font-size:.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rm-split{flex:1;min-height:0;display:grid;grid-template-columns:minmax(18rem,23rem) 1fr}
.rm-split.is-narrow{grid-template-columns:1fr}
.rm-split.is-narrow .rm-detail,.rm-split.is-narrow .rm-welcome{display:none}
.rm-split.is-narrow.is-empty .rm-welcome{display:flex}
.rm-split.is-narrow.is-empty .rm-list{display:none}
.rm-split.is-narrow.show-detail .rm-list{display:none}
.rm-split.is-narrow.show-detail .rm-detail{display:flex}
.rm-list{overflow-y:auto;min-height:0;border-right:1px solid var(--ui-stroke-tertiary);padding:.5rem .5rem 1.25rem;display:flex;flex-direction:column;gap:.25rem}
.rm-split.is-narrow .rm-list{border-right:0}
.rm-row{display:flex;align-items:flex-start;gap:.65rem;width:100%;text-align:left;border:0;background:transparent;cursor:pointer;color:inherit;
  padding:.65rem .7rem;border-radius:8px;transition:background-color .1s;margin:1px 0}
.rm-row:hover{background:var(--ui-row-hover-background);transition:none}
.rm-row.is-selected{background:var(--ui-row-active-background)}
.rm-row:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.rm-row.is-paused .rm-row-main{opacity:.6}
.rm-kind{display:grid;place-items:center;width:1.9rem;height:1.9rem;border-radius:8px;flex:none;
  color:var(--k);background:color-mix(in srgb,var(--k) 13%,transparent)}
.rm-kind-scheduled{--k:var(--rm-sched,var(--ui-accent))}.rm-kind-watch{--k:var(--rm-watch,var(--ui-cyan))}
.rm-row-main{display:flex;flex-direction:column;gap:.1rem;min-width:0;flex:1}
.rm-row-top{display:flex;align-items:center;gap:.45rem;min-width:0}
.rm-row-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.rm-row-sub{color:var(--ui-text-tertiary);font-size:.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rm-row-last{color:var(--ui-text-secondary);font-size:.75rem;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:.15rem}
.rm-row-last.is-empty{color:var(--ui-text-quaternary)}
.rm-row-when{color:var(--ui-text-tertiary);font-variant-numeric:tabular-nums}
.rm-row-count{flex:none;font-size:.6875rem;font-variant-numeric:tabular-nums;color:var(--ui-text-tertiary);background:var(--ui-bg-quaternary);border-radius:999px;padding:.1rem .45rem;margin-top:.15rem}
.rm-dot{width:.45rem;height:.45rem;border-radius:999px;flex:none;display:inline-block;background:var(--tone)}
.rm-tone-ok{--tone:var(--ui-green)}.rm-tone-paused{--tone:var(--ui-text-quaternary)}.rm-tone-error{--tone:var(--ui-red)}.rm-tone-live{--tone:var(--ui-accent)}
.rm-dot.rm-tone-live{animation:rm-pulse 1.2s ease-in-out infinite}
@keyframes rm-pulse{50%{opacity:.35}}
.rm-list-empty{display:flex;flex-direction:column;gap:.25rem;padding:1rem .75rem;color:var(--ui-text-tertiary);font-size:.75rem;line-height:1.45}
.rm-list-empty strong{color:var(--ui-text-secondary);font-weight:600;font-size:.8125rem}
.rm-list-foot{margin-top:auto;padding:.9rem .5rem .25rem;display:flex;flex-direction:column;gap:.4rem}
.rm-rules{display:flex;align-items:center;gap:.4rem;color:var(--ui-text-secondary);font-size:.72rem;line-height:1.35}
.rm-rules.is-error{color:var(--ui-red)}
.rm-others{border-top:1px solid var(--ui-stroke-quaternary);margin-top:.5rem;padding-top:.35rem}
.rm-others-head{display:flex;align-items:center;gap:.4rem;width:100%;background:none;border:0;cursor:pointer;color:var(--ui-text-tertiary);
  font-size:.6875rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;padding:.5rem .5rem}
.rm-others-head:hover{color:var(--ui-text-secondary)}
.rm-other{display:flex;align-items:center;gap:.5rem;padding:.3rem .6rem;font-size:.75rem;color:var(--ui-text-secondary);min-width:0}
.rm-other.is-paused{opacity:.55}
.rm-other-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rm-other-meta{color:var(--ui-text-tertiary);font-size:.6875rem;white-space:nowrap;font-variant-numeric:tabular-nums}
.rm-others-link{display:inline-flex;align-items:center;gap:.3rem;margin:.4rem .6rem .2rem;border:0;background:none;color:var(--ui-accent);cursor:pointer;font-size:.72rem;padding:0}
.rm-others-link:hover{text-decoration:underline}
.rm-detail{display:flex;flex-direction:column;min-height:0;min-width:0}
.rm-detail-empty{align-items:center;justify-content:center;gap:.6rem;color:var(--ui-text-quaternary)}
.rm-detail-bar{display:flex;align-items:center;gap:.3rem;padding:.5rem 1rem .5rem 1.25rem;border-bottom:1px solid var(--ui-stroke-quaternary)}
.rm-pill{display:inline-flex;align-items:center;gap:.4rem;font-size:.6875rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-secondary)}
.rm-pill.rm-tone-error{color:var(--ui-red)}
.rm-detail-scroll{flex:1;overflow-y:auto;min-height:0;padding:1.25rem 1.5rem 3rem}
.rm-detail-scroll>*{max-width:48rem}
.rm-detail-head{display:flex;flex-direction:column;gap:.55rem;margin-bottom:1rem}
.rm-detail-title{display:flex;align-items:center;gap:.6rem;min-width:0}
.rm-detail-title h2{margin:0;font-size:1.15rem;font-weight:600;line-height:1.3;letter-spacing:-.005em;overflow-wrap:anywhere}
.rm-detail-meta{display:flex;flex-wrap:wrap;gap:.2rem .9rem;color:var(--ui-text-tertiary);font-size:.75rem}
.rm-prompt{margin:0;padding:.65rem .8rem;border-radius:8px;background:var(--ui-bg-quinary);box-shadow:inset 0 0 0 1px var(--ui-stroke-quaternary);
  color:var(--ui-text-secondary);line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.rm-banner{display:flex;align-items:flex-start;gap:.45rem;padding:.5rem .7rem;border-radius:6px;font-size:.75rem;line-height:1.45;overflow-wrap:anywhere}
.rm-banner.is-error{background:color-mix(in srgb,var(--ui-red) 9%,transparent);color:var(--ui-red)}
.rm-chips{display:flex;flex-wrap:wrap;gap:.3rem}
.rm-chip{display:inline-flex;align-items:center;gap:.3rem;font-size:.6875rem;line-height:1;padding:.28rem .5rem;border-radius:999px;
  background:var(--ui-bg-quaternary);color:var(--ui-text-secondary);border:0;white-space:nowrap}
.rm-chip.is-warn{background:color-mix(in srgb,var(--ui-yellow) 15%,transparent);color:var(--ui-yellow)}
.rm-chip.is-skill{background:color-mix(in srgb,var(--ui-accent) 10%,transparent);color:var(--ui-accent)}
.rm-chip.is-locked{background:color-mix(in srgb,var(--ui-green) 12%,transparent);color:var(--ui-green)}
.rm-chip.is-add{cursor:pointer;background:transparent;box-shadow:inset 0 0 0 1px var(--ui-stroke-secondary)}
.rm-chip.is-add:hover{background:var(--chrome-action-hover)}
.rm-chip-x{display:inline-grid;place-items:center;border:0;background:none;color:inherit;cursor:pointer;padding:0;margin-left:.05rem;opacity:.7}
.rm-chip-x:hover{opacity:1}
.rm-watch{display:flex;flex-direction:column;gap:.5rem;padding:.8rem .9rem;border-radius:10px;background:var(--ui-widget-surface-background);
  box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);margin-bottom:1.25rem}
.rm-watch-url{display:flex;align-items:center;gap:.45rem;min-width:0;color:var(--rm-watch)}
.rm-watch-url a{color:var(--ui-text-primary);font-weight:500;text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rm-watch-url a:hover{text-decoration:underline}
.rm-watch-cond{display:flex;flex-direction:column;gap:.15rem;line-height:1.45}
.rm-label{font-size:.6875rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-tertiary)}
.rm-watch-stats{display:flex;flex-wrap:wrap;gap:.2rem .9rem;color:var(--ui-text-tertiary);font-size:.72rem}
.rm-watch-stats .is-error{color:var(--ui-red)}
.rm-link{border:0;background:none;padding:0;color:var(--ui-accent);cursor:pointer;font-size:.72rem}
.rm-link:hover{text-decoration:underline}
.rm-snap{max-height:16rem;overflow:auto;margin:0;padding:.6rem .7rem;border-radius:6px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary);
  font-size:.7rem;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}
.rm-tl-title{display:flex;align-items:baseline;gap:.75rem;margin:.25rem 0 .8rem;flex-wrap:wrap}
.rm-tl-title h3{margin:0;font-size:.9375rem;font-weight:600}
.rm-tl-title .rm-faint{font-size:.72rem}
.rm-tl{position:relative;display:flex;flex-direction:column;gap:.6rem;padding-left:1.1rem}
.rm-tl::before{content:"";position:absolute;left:.3rem;top:.5rem;bottom:.5rem;width:1px;background:var(--ui-stroke-tertiary)}
.rm-tl-node{position:absolute;left:-1.1rem;top:.85rem;width:.65rem;height:.65rem;border-radius:999px;background:var(--ui-accent);
  box-shadow:0 0 0 3px var(--ui-chat-surface-background);margin-left:-.025rem}
.rm-tl-node.is-quiet{width:.4rem;height:.4rem;top:.55rem;left:-.97rem;background:var(--ui-text-quaternary)}
.rm-tl-node.is-error{background:var(--ui-red);top:.6rem}
.rm-report{position:relative;padding:.75rem .9rem .8rem;border-radius:10px;background:var(--ui-widget-surface-background);box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary)}
.rm-report.is-latest{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 35%,var(--ui-stroke-tertiary))}
.rm-report-head{display:flex;align-items:center;gap:.45rem;margin-bottom:.4rem}
.rm-report-when{font-size:.72rem;font-weight:600;color:var(--ui-text-secondary);font-variant-numeric:tabular-nums}
.rm-badge{font-size:.625rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;padding:.15rem .4rem;border-radius:4px;
  background:color-mix(in srgb,var(--ui-accent) 13%,transparent);color:var(--ui-accent)}
.rm-badge.is-change{background:color-mix(in srgb,var(--rm-watch) 14%,transparent);color:var(--rm-watch)}
.rm-report-body{position:relative}
.rm-report-body.is-clamped{max-height:15rem;overflow:hidden}
.rm-report-body.is-clamped::after{content:"";position:absolute;left:0;right:0;bottom:0;height:3.5rem;
  background:linear-gradient(transparent,var(--ui-widget-surface-background))}
.rm-more{margin-top:.35rem;border:0;background:none;padding:0;color:var(--ui-accent);cursor:pointer;font-size:.72rem;font-weight:500}
.rm-md{font-size:.8125rem;line-height:1.55;min-width:0;overflow-wrap:anywhere}
.rm-md :where(p,ul,ol){margin:.35rem 0}.rm-md :where(h1,h2,h3,h4){font-size:.875rem;margin:.6rem 0 .3rem}
.rm-quiet{position:relative;display:flex;align-items:baseline;gap:.6rem;flex-wrap:wrap;padding:.15rem .1rem;color:var(--ui-text-quaternary);font-size:.72rem}
.rm-quiet-when{color:var(--ui-text-quaternary);font-size:.6875rem;font-variant-numeric:tabular-nums}
.rm-err{position:relative}
.rm-err-head{display:flex;align-items:center;gap:.4rem;border:0;background:none;cursor:pointer;color:var(--ui-red);font-size:.75rem;padding:.25rem .1rem}
.rm-err-body{margin:.25rem 0 .35rem;padding:.55rem .7rem;border-radius:6px;background:color-mix(in srgb,var(--ui-red) 6%,transparent);font-size:.75rem;max-height:18rem;overflow:auto}
.rm-tl-loading{display:flex;align-items:center;gap:.4rem;color:var(--ui-text-tertiary);padding:1rem 0}
.rm-tl-empty{display:flex;flex-direction:column;align-items:center;gap:.35rem;padding:2.25rem 1rem;text-align:center;color:var(--ui-text-tertiary);
  border:1px dashed var(--ui-stroke-tertiary);border-radius:10px;line-height:1.5}
.rm-tl-empty strong{color:var(--ui-text-primary);font-weight:600}
.rm-tl-empty span{max-width:30rem}
.rm-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.75rem;padding:2rem;text-align:center}
.rm-loader{width:3rem;height:3rem}
.rm-inline-error{padding:1rem 0}
.rm-welcome{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6rem;padding:2rem 1.5rem;text-align:center}
.rm-welcome h3{margin:.25rem 0 0;font-size:1.05rem;font-weight:600}
.rm-welcome p{margin:0;color:var(--ui-text-tertiary);max-width:30rem;line-height:1.5}
.rm-welcome-icon{color:var(--ui-text-quaternary)}
.rm-welcome-kinds{display:grid;grid-template-columns:repeat(2,minmax(0,15rem));gap:.75rem;margin-top:.5rem}
.rm-kinds{display:grid;grid-template-columns:1fr 1fr;gap:.6rem}
.rm-kind-card{display:flex;flex-direction:column;align-items:flex-start;gap:.35rem;text-align:left;padding:.8rem .9rem;border-radius:10px;border:0;cursor:pointer;
  background:var(--ui-bg-quinary);box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);color:inherit;transition:box-shadow .1s,background-color .1s}
.rm-kind-card:hover{background:var(--chrome-action-hover)}
.rm-kind-card.is-on{background:color-mix(in srgb,var(--ui-accent) 7%,transparent);box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.rm-kind-card:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
.rm-kind-title{font-weight:600;font-size:.875rem}
.rm-kind-text{color:var(--ui-text-tertiary);font-size:.75rem;line-height:1.4}
.rm-dialog{max-height:min(92dvh,54rem);display:flex!important;flex-direction:column;overflow:hidden}
.rm-form{display:flex;flex-direction:column;gap:1rem;padding:.25rem .2rem .75rem;overflow-y:auto;min-height:0;flex:1;margin:0 -.2rem}
.rm-field{display:flex;flex-direction:column;gap:.4rem;min-width:0}
.rm-sched{display:flex;flex-direction:column;gap:.55rem}
.rm-seg{align-self:flex-start;max-width:100%;overflow-x:auto}
.rm-sched-row{display:flex;align-items:center;gap:.5rem;color:var(--ui-text-secondary);flex-wrap:wrap}
.rm-num{width:5rem!important}
.rm-cron{width:11rem!important;font-family:var(--font-mono,ui-monospace,monospace)}
.rm-time{height:2rem;padding:0 .55rem;border-radius:6px;border:1px solid var(--ui-stroke-secondary);background:transparent;color:var(--ui-text-primary);font:inherit;color-scheme:light dark}
.rm-skills{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center}
.rm-pop-head{padding:.35rem .5rem;border-bottom:1px solid var(--ui-stroke-quaternary)}
.rm-pop-list{max-height:18rem;overflow-y:auto;padding:.25rem}
.rm-pop-hint{padding:.75rem;color:var(--ui-text-tertiary);font-size:.75rem;display:flex;align-items:center;gap:.4rem}
.rm-skill-row{display:flex;align-items:flex-start;gap:.5rem;width:100%;text-align:left;border:0;background:none;cursor:pointer;color:inherit;padding:.4rem .5rem;border-radius:6px}
.rm-skill-row:hover{background:var(--ui-row-hover-background)}
.rm-skill-check{margin-top:.1rem;color:var(--ui-accent);flex:none}
.rm-skill-text{display:flex;flex-direction:column;min-width:0}
.rm-skill-name{font-weight:500;font-size:.78rem}
.rm-skill-desc{color:var(--ui-text-tertiary);font-size:.7rem;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rm-notify-list{display:flex;flex-direction:column;border-radius:10px;box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);overflow:hidden}
.rm-notify{display:flex;align-items:center;gap:.65rem;padding:.6rem .8rem;cursor:pointer}
.rm-notify+.rm-notify{border-top:1px solid var(--ui-stroke-quaternary)}
.rm-notify.is-disabled{cursor:default}
.rm-notify-icon{color:var(--ui-text-tertiary);flex:none}
.rm-notify-text{display:flex;flex-direction:column;gap:.1rem;flex:1;min-width:0}
.rm-notify-title{font-weight:500}
.rm-notify-note{color:var(--ui-text-tertiary);font-size:.72rem;line-height:1.4}
.rm-notify-note.is-warn{color:var(--ui-yellow)}
.rm-statuspill{display:inline-flex;height:100%;align-items:center;gap:.25rem;padding:0 .4rem;border:0;background:transparent;cursor:pointer;color:var(--ui-red);font-size:.6875rem}
.rm-statuspill:hover{background:var(--chrome-action-hover)}
@container (max-width: 640px){
  .rm-head{padding:.9rem 1rem .75rem}
  .rm-detail-scroll{padding:1rem 1rem 2.5rem}
  .rm-detail-bar{padding:.45rem .6rem}
  .rm-kinds,.rm-welcome-kinds{grid-template-columns:1fr}
  .rm-meta{display:none}
}
@media (prefers-reduced-motion: reduce){.rm-row,.rm-kind-card{transition:none}.rm-dot.rm-tone-live{animation:none}}
`

// ---------------------------------------------------------------- plugin

export default {
  id: 'reminders',
  name: 'Reminders',
  description: 'Scheduled reports and page watches, each a Hermes cron job running in the background.',
  register(ctx) {
    rest = ctx.rest

    const style = document.createElement('style')
    style.dataset.plugin = 'reminders'
    style.textContent = CSS
    document.head.appendChild(style)
    ctx.onDispose(() => style.remove())

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(RemindersPage) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, order: 46, data: { codicon: 'bell', label: 'Reminders', path: PATH } },
      // Reminders replaces the built-in "Scheduled jobs" row; its page stays reachable from here.
      { id: 'hide-cron', area: SIDEBAR_NAV_PREFS_AREA, data: { hide: ['cron'] } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'reminders.open', label: 'Open Reminders', keywords: ['reminders', 'schedule', 'cron', 'watch', 'monitor', 'jobs'], run: () => host.navigate(PATH) }
      },
      { id: 'failing', area: STATUSBAR_AREAS.right, order: 78, render: () => h(StatusPill) }
    ])
  }
}
