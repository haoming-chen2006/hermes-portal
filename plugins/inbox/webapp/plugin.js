/**
 * Email — the Webapp page for the Inbox plugin.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/inbox/plugin.js, which
 * links to this file. Data comes from the plugin's own REST router (dashboard/plugin_api.py) through
 * ctx.rest, so this file is only the view. The daily digest is produced by a Hermes cron job.
 *
 * Nothing here sends mail without the confirm dialog, and nothing deletes mail.
 */

import {
  Button,
  Codicon,
  ConfirmDialog,
  ErrorState,
  host,
  Kbd,
  Loader,
  PALETTE_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  STATUSBAR_AREAS,
  Textarea,
  Tip,
  useI18n,
  useMutation,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'

const PATH = '/email'
const DIGEST_KEY = ['inbox', 'digest']
const itemKey = id => ['inbox', 'item', id]

const LANES = [
  { id: 'urgent', label: 'Urgent', short: 'Urgent' },
  { id: 'needs_reply', label: 'Needs reply', short: 'Reply' },
  { id: 'fyi', label: 'FYI', short: 'FYI' },
  { id: 'low', label: 'Low priority', short: 'Low' }
]
const LANE_BY_ID = Object.fromEntries(LANES.map(l => [l.id, l]))

let rest = null

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  'Email': '邮件',
  'Open Email': '打开邮件',
  'Urgent': '紧急',
  'Needs reply': '待回复',
  'FYI': '知悉',
  'Low priority': '低优先级',
  'now': '刚刚',
  '{0}m': '{0} 分钟前',
  '{0}h': '{0} 小时前',
  '{0}d': '{0} 天前',
  'today {0}': '今天 {0}',
  'yesterday {0}': '昨天 {0}',
  'tomorrow {0}': '明天 {0}',
  'Sent': '已发送',
  'Archived': '已归档',
  'Draft ready': '草稿已备好',
  'Waiting on them': '等待对方回复',
  'Me': '我',
  'You': '你',
  '(no text)': '（无正文）',
  '(no subject)': '（无主题）',
  '{0} earlier message': '更早的 {0} 封邮件',
  '{0} earlier messages': '更早的 {0} 封邮件',
  'Draft not saved': '草稿未保存',
  'Could not regenerate': '无法重新生成',
  'Reply sent': '回复已发送',
  'To {0}': '收件人：{0}',
  'Instruction for Hermes': '给 Hermes 的指示',
  'Ask Hermes to change it: shorter, decline politely, propose Tuesday…': '让 Hermes 修改：短一点、礼貌拒绝、提议周二…',
  'Tell Hermes what to say (optional)': '告诉 Hermes 要说什么（可选）',
  'Writing…': '正在撰写…',
  'Regenerate': '重新生成',
  'Draft with Hermes': '让 Hermes 起草',
  'No draft': '暂无草稿',
  ' This is an automated sender, so Hermes did not draft a reply.': ' 这是自动发送的邮件，Hermes 没有起草回复。',
  ' Hermes did not draft a reply for this one.': ' Hermes 没有为这封邮件起草回复。',
  ' Hermes judged that this does not need a reply.': ' Hermes 判断这封邮件无需回复。',
  'Write my own': '自己写',
  'Saving…': '正在保存…',
  'Unsaved changes': '有未保存的更改',
  'Saved to Gmail drafts': '已保存到 Gmail 草稿',
  'Saved to Gmail drafts · just now': '已保存到 Gmail 草稿 · 刚刚',
  'Saved to Gmail drafts · {0} ago': '已保存到 Gmail 草稿 · {0}',
  'Not saved yet': '尚未保存',
  'Reply': '回复',
  'to {0}': '收件人：{0}',
  'Reply draft': '回复草稿',
  'Hermes is rewriting the draft…': 'Hermes 正在重写草稿…',
  'Send…': '发送…',
  'Save draft': '保存草稿',
  ' save  ': ' 保存  ',
  ' send': ' 发送',
  'Sending…': '正在发送…',
  'Send now': '立即发送',
  'To {0} · {1}': '收件人：{0} · {1}',
  'Send this reply from your Gmail?': '从你的 Gmail 发送这封回复？',
  'Back to list': '返回列表',
  'Move back to Inbox': '移回收件箱',
  'Archive in Gmail (E)': '在 Gmail 中归档 (E)',
  'Unarchive': '取消归档',
  'Archive': '归档',
  'Open the thread in Gmail (O)': '在 Gmail 中打开会话 (O)',
  'Why it’s here': '归入此类的原因',
  'Opening thread…': '正在打开邮件…',
  'Could not load this thread': '无法加载这封邮件',
  'Try again': '重试',
  'Triaging…': '正在整理…',
  'Run triage now': '立即整理',
  'Digest updated': '摘要已更新',
  '{0} emails triaged': '已整理 {0} 封邮件',
  'Triage run failed': '整理失败',
  'Could not start triage': '无法开始整理',
  'Undo': '撤销',
  'Archived “{0}”': '已归档“{0}”',
  'Archive failed': '归档失败',
  'Unarchive failed': '取消归档失败',
  'Reading today’s digest': '正在读取今日摘要',
  'The Email backend did not answer': '邮件后端没有响应',
  'Hermes is reading your inbox': 'Hermes 正在阅读你的收件箱',
  'No digest yet': '还没有摘要',
  'The first triage takes a few minutes: it reads today’s mail, labels each thread, and drafts replies into Gmail.': '首次整理需要几分钟：读取今天的邮件、为每封邮件分类，并把回复草稿存入 Gmail。',
  'Hermes triages your inbox every morning (next: {0}). Run it now to see today’s mail sorted by what needs you.': 'Hermes 每天早上整理你的收件箱（下次：{0}）。现在运行，即可按轻重缓急查看今天的邮件。',
  'Hermes triages your inbox every morning. Run it now to see today’s mail sorted by what needs you.': 'Hermes 每天早上整理你的收件箱。现在运行，即可按轻重缓急查看今天的邮件。',
  'Triaged emails': '已整理的邮件',
  'Nothing left in today’s digest': '今日摘要已全部处理',
  '{0} handled today.': '今天已处理 {0} 封。',
  'Hermes found nothing that needs you.': 'Hermes 没有发现需要你处理的邮件。',
  'No urgent email today.': '今天没有紧急邮件。',
  'No needs reply email today.': '今天没有待回复的邮件。',
  'No fyi email today.': '今天没有知悉类邮件。',
  'No low priority email today.': '今天没有低优先级邮件。',
  'Handled': '已处理',
  ' move ': ' 移动 ',
  ' archive ': ' 归档 ',
  ' reply ': ' 回复 ',
  'Select an email to read it and review the draft.': '选择一封邮件即可阅读并审阅草稿。',
  'Last digest {0} · {1} threads': '上次摘要：{0} · {1} 封',
  'Triaged {0} · {1} threads': '整理于 {0} · {1} 封',
  'Last digest {0} · {1} threads (more not shown)': '上次摘要：{0} · {1} 封（另有未显示）',
  'Triaged {0} · {1} threads (more not shown)': '整理于 {0} · {1} 封（另有未显示）',
  'Next run {0}': '下次运行：{0}',
  'Hermes is re-reading your inbox. The digest refreshes when it finishes (usually 2–5 min).': 'Hermes 正在重新阅读你的收件箱，完成后摘要会自动刷新（通常 2–5 分钟）。',
  'Focus': '重点',
  'Email: {0} urgent, {1} need a reply': '邮件：{0} 封紧急，{1} 封待回复',
  'No digest yet. Run triage first.': '还没有摘要，请先运行整理。',
  'That email is not in today\'s digest.': '这封邮件不在今天的摘要中。',
  'Gmail authorization expired. Re-run the google-workspace setup.': 'Gmail 授权已过期，请重新运行 google-workspace 设置。',
  'No triage cron job is configured (data/config.json).': '尚未配置整理邮件的定时任务（data/config.json）。',
  'Draft is empty.': '草稿为空。',
  'The model returned an empty draft.': '模型返回了空草稿。',
  'Sending requires explicit confirmation.': '发送前需要明确确认。',
  'This reply was already sent.': '这封回复已经发送过了。',
  'No Gmail draft to send. Save the draft first.': '没有可发送的 Gmail 草稿，请先保存草稿。',
  'Not classified by the triage run.': '本次整理未对其分类。'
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
  digest: () => rest('/digest'),
  status: () => rest('/status'),
  run: () => rest('/run', { method: 'POST' }),
  item: id => rest(`/items/${encodeURIComponent(id)}`),
  saveDraft: (id, body) => rest(`/items/${encodeURIComponent(id)}/draft`, { method: 'PUT', body: { body } }),
  regenerate: (id, instruction, current) =>
    rest(`/items/${encodeURIComponent(id)}/regenerate`, {
      method: 'POST',
      body: { instruction, current },
      timeoutMs: 180_000
    }),
  send: id => rest(`/items/${encodeURIComponent(id)}/send`, { method: 'POST', body: { confirm: true } }),
  archive: id => rest(`/items/${encodeURIComponent(id)}/archive`, { method: 'POST' }),
  unarchive: id => rest(`/items/${encodeURIComponent(id)}/unarchive`, { method: 'POST' })
}

// ---------------------------------------------------------------- helpers

const errText = err => {
  const raw = err instanceof Error ? err.message : String(err)
  const m = raw.match(/"detail"\s*:\s*"([^"]+)"/)

  return tr(m ? m[1] : raw.replace(/^\d{3}:\s*/, ''))
}

function age(iso) {
  const ms = Date.now() - new Date(iso).getTime()
  const min = Math.max(0, Math.round(ms / 60000))

  if (min < 1) return tr('now')
  if (min < 60) return tr('{0}m', min)
  const hr = Math.round(min / 60)
  if (hr < 24) return tr('{0}h', hr)
  const d = Math.round(hr / 24)

  return d < 7 ? tr('{0}d', d) : new Date(iso).toLocaleDateString(isZh() ? 'zh-CN' : undefined, { month: 'short', day: 'numeric' })
}

const fmtTime = iso =>
  new Date(iso).toLocaleTimeString(isZh() ? 'zh-CN' : undefined, { hour: 'numeric', minute: '2-digit' })

function fmtWhen(iso) {
  const d = new Date(iso)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const yest = new Date(today.getTime() - 86400000).toDateString() === d.toDateString()

  if (sameDay) return tr('today {0}', fmtTime(iso))
  if (yest) return tr('yesterday {0}', fmtTime(iso))

  return d.toLocaleString(isZh() ? 'zh-CN' : undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function fmtNext(iso) {
  if (!iso) return null
  const d = new Date(iso)
  const tomorrow = new Date(Date.now() + 86400000).toDateString() === d.toDateString()
  const today = new Date().toDateString() === d.toDateString()
  if (today) return tr('today {0}', fmtTime(iso))
  if (tomorrow) return tr('tomorrow {0}', fmtTime(iso))

  return `${d.toLocaleDateString(isZh() ? 'zh-CN' : undefined, { weekday: 'short' })} ${fmtTime(iso)}`
}

const isDone = item => Boolean(item.state?.archived_at || item.state?.sent_at)
const noReplySender = email => /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|alerts?)([._+-]|@)/i.test(email || '')
const initials = name =>
  (name || '?')
    .replace(/["'].*?via\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase()

function hue(str) {
  let x = 0
  for (const c of str || '') x = (x * 31 + c.charCodeAt(0)) >>> 0

  return x % 360
}

function gmailUrl(account, threadId, archived) {
  const u = account ? encodeURIComponent(account) : '0'

  return `https://mail.google.com/mail/u/${u}/#${archived ? 'all' : 'inbox'}/${threadId}`
}

function openExternal(url) {
  window.open(url, '_blank', 'noopener,noreferrer')
}

const URL_RE = /(https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?])/g

function Linkified({ text }) {
  const parts = text.split(URL_RE)

  return parts.map((part, i) => {
    if (i % 2 === 0) return part
    let label = part.replace(/^https?:\/\/(www\.)?/, '')
    if (label.length > 48) label = `${label.slice(0, 46)}…`

    return h('a', { className: 'ib-link', href: part, key: i, rel: 'noopener noreferrer', target: '_blank' }, label)
  })
}

const isTyping = el =>
  el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)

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

// ---------------------------------------------------------------- list

function LaneHeader({ lane, count, collapsed, onToggle }) {
  return h(
    'button',
    {
      className: `ib-lane-head ib-tone-${lane.id}`,
      onClick: onToggle,
      type: 'button',
      'aria-expanded': !collapsed
    },
    h('span', { className: 'ib-dot' }),
    h('span', { className: 'ib-lane-name' }, tr(lane.label)),
    h('span', { className: 'ib-lane-count' }, count),
    h(Codicon, { className: 'ib-lane-caret', name: collapsed ? 'chevron-right' : 'chevron-down', size: '0.8rem' })
  )
}

function Row({ item, selected, onSelect }) {
  const done = isDone(item)
  const ref = useRef(null)

  useEffect(() => {
    if (selected && ref.current) ref.current.scrollIntoView({ block: 'nearest' })
  }, [selected])

  return h(
    'button',
    {
      'aria-selected': selected,
      className: `ib-row ib-tone-${item.label}${selected ? ' is-selected' : ''}${item.unread && !done ? ' is-unread' : ''}${done ? ' is-done' : ''}`,
      onClick: () => onSelect(item.id),
      ref,
      role: 'option',
      type: 'button'
    },
    h(
      'div',
      { className: 'ib-row-top' },
      h('span', { className: 'ib-row-from' }, item.from_name),
      item.message_count > 1
        ? h('span', { className: 'ib-row-n' }, h(Codicon, { name: 'comment-discussion', size: '0.65rem' }), item.message_count)
        : null,
      h('span', { className: 'ib-row-age' }, age(item.received))
    ),
    h('div', { className: 'ib-row-subject' }, tr(item.subject)),
    item.label !== 'low' && item.reason ? h('div', { className: 'ib-row-reason' }, tr(item.reason)) : null,
    h(
      'div',
      { className: 'ib-row-tags' },
      item.state?.sent_at
        ? h('span', { className: 'ib-tag is-ok' }, h(Codicon, { name: 'check', size: '0.7rem' }), tr('Sent'))
        : item.state?.archived_at
          ? h('span', { className: 'ib-tag' }, tr('Archived'))
          : item.draft || item.state?.draft_id
            ? h('span', { className: 'ib-tag is-draft' }, h(Codicon, { name: 'edit', size: '0.7rem' }), tr('Draft ready'))
            : null,
      item.last_from_me && !done ? h('span', { className: 'ib-tag' }, tr('Waiting on them')) : null
    )
  )
}

// ---------------------------------------------------------------- reader

function Message({ msg, collapsed, onExpand }) {
  const color = `hsl(${hue(msg.from_email)} 45% 52%)`

  return h(
    'article',
    { className: `ib-msg${msg.from_me ? ' is-me' : ''}${collapsed ? ' is-collapsed' : ''}`, onClick: collapsed ? onExpand : undefined },
    h(
      'header',
      { className: 'ib-msg-head' },
      h('span', { className: 'ib-avatar', style: { background: msg.from_me ? 'var(--ui-accent)' : color } }, msg.from_me ? tr('Me') : initials(msg.from_name)),
      h(
        'div',
        { className: 'ib-msg-who' },
        h('span', { className: 'ib-msg-name' }, msg.from_me ? tr('You') : msg.from_name),
        msg.from_me ? null : h('span', { className: 'ib-msg-email' }, msg.from_email)
      ),
      h('span', { className: 'ib-msg-date' }, fmtWhen(msg.date))
    ),
    collapsed
      ? h('div', { className: 'ib-msg-peek' }, msg.body.replace(/\s+/g, ' ').slice(0, 160))
      : h(
          Fragment,
          null,
          h('div', { className: 'ib-msg-body' }, h(Linkified, { text: msg.body || tr('(no text)') })),
          msg.attachments?.length
            ? h(
                'div',
                { className: 'ib-msg-att' },
                msg.attachments.map(a => h('span', { className: 'ib-tag', key: a }, h(Codicon, { name: 'file', size: '0.7rem' }), a))
              )
            : null
        )
  )
}

function Thread({ messages }) {
  const [expanded, setExpanded] = useState(() => new Set())
  const [showOlder, setShowOlder] = useState(false)
  const keepOpen = 2
  const older = messages.length > 3 && !showOlder ? messages.length - keepOpen : 0

  return h(
    'div',
    { className: 'ib-thread' },
    older > 0
      ? h(
          'button',
          { className: 'ib-older', onClick: () => setShowOlder(true), type: 'button' },
          h(Codicon, { name: 'unfold', size: '0.8rem' }),
          older > 1 ? tr('{0} earlier messages', older) : tr('{0} earlier message', older)
        )
      : null,
    messages.slice(older).map((m, i, arr) => {
      const isLast = i === arr.length - 1
      const collapsed = !isLast && arr.length > 1 && !expanded.has(m.id)

      return h(Message, {
        collapsed,
        key: m.id,
        msg: m,
        onExpand: () => setExpanded(prev => new Set(prev).add(m.id))
      })
    })
  )
}

function Composer({ item, detail, account, onSent, composerRef }) {
  const qc = useQueryClient()
  const initial = detail?.draft?.body ?? item.draft?.body ?? ''
  const [text, setText] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [open, setOpen] = useState(Boolean(initial))
  const [instruction, setInstruction] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [savedAt, setSavedAt] = useState(item.state?.draft_saved_at || detail?.item?.state?.draft_saved_at || null)
  const textRef = useRef(null)
  const sent = Boolean(item.state?.sent_at)
  const hasGmailDraft = Boolean(detail?.draft)

  useEffect(() => {
    const body = detail?.draft?.body
    if (body != null && text === saved) {
      setText(body)
      setSaved(body)
      setOpen(true)
    }
    // Only react to a freshly loaded draft, never to typing.
  }, [detail?.draft?.body])

  const save = useMutation({
    mutationFn: body => api.saveDraft(item.id, body),
    onSuccess: (res, body) => {
      setSaved(body)
      setSavedAt(res.state?.draft_saved_at || new Date().toISOString())
      void qc.invalidateQueries({ queryKey: DIGEST_KEY })
    },
    onError: err => host.notify({ kind: 'error', title: tr('Draft not saved'), message: errText(err) })
  })

  const regen = useMutation({
    mutationFn: instr => api.regenerate(item.id, instr, text),
    onSuccess: res => {
      setText(res.body)
      setSaved(res.body)
      setOpen(true)
      setInstruction('')
      setSavedAt(res.state?.draft_saved_at || new Date().toISOString())
      void qc.invalidateQueries({ queryKey: DIGEST_KEY })
      void qc.invalidateQueries({ queryKey: itemKey(item.id) })
    },
    onError: err => host.notify({ kind: 'error', title: tr('Could not regenerate'), message: errText(err) })
  })

  const dirty = text.trim() !== saved.trim()

  // Autosave like Gmail: 2.5 s after typing stops, and when the item changes.
  useEffect(() => {
    if (!dirty || !text.trim() || sent) return undefined
    const t = setTimeout(() => save.mutate(text), 2500)

    return () => clearTimeout(t)
  }, [text, dirty, sent])

  const latest = useRef({ text, dirty })
  latest.current = { text, dirty }
  useEffect(
    () => () => {
      if (latest.current.dirty && latest.current.text.trim() && !sent) {
        void api.saveDraft(item.id, latest.current.text).then(() => qc.invalidateQueries({ queryKey: DIGEST_KEY }))
      }
    },
    [item.id]
  )

  const doSend = async () => {
    if (dirty) await save.mutateAsync(text)
    await api.send(item.id)
    host.notify({ kind: 'success', title: tr('Reply sent'), message: tr('To {0}', item.from_name) })
    void qc.invalidateQueries({ queryKey: DIGEST_KEY })
    void qc.invalidateQueries({ queryKey: itemKey(item.id) })
    onSent?.()
  }

  const startWriting = () => {
    setOpen(true)
    requestAnimationFrame(() => textRef.current?.focus())
  }

  composerRef.current = {
    focus: () => (open ? textRef.current?.focus() : startWriting())
  }

  const onKeyDown = e => {
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (text.trim()) save.mutate(text)
    } else if (mod && e.key === 'Enter') {
      e.preventDefault()
      if (text.trim()) setConfirming(true)
    } else if (e.key === 'Escape') {
      e.currentTarget.blur()
    }
  }

  const regenBar = h(
    'form',
    {
      className: 'ib-regen',
      onSubmit: e => {
        e.preventDefault()
        if (!regen.isPending) regen.mutate(instruction)
      }
    },
    h(Codicon, { className: 'ib-regen-icon', name: 'wand', size: '0.85rem' }),
    h('input', {
      'aria-label': tr('Instruction for Hermes'),
      className: 'ib-regen-input',
      disabled: regen.isPending,
      onChange: e => setInstruction(e.target.value),
      placeholder: open ? tr('Ask Hermes to change it: shorter, decline politely, propose Tuesday…') : tr('Tell Hermes what to say (optional)'),
      value: instruction
    }),
    h(
      Button,
      { disabled: regen.isPending, size: 'sm', type: 'submit', variant: 'secondary' },
      regen.isPending ? tr('Writing…') : open ? tr('Regenerate') : tr('Draft with Hermes')
    )
  )

  if (sent) {
    return h(
      'section',
      { className: 'ib-composer is-sent' },
      h(Codicon, { name: 'pass-filled', size: '1rem' }),
      h('div', null, h('strong', null, tr('Reply sent')), h('span', null, ` ${fmtWhen(item.state.sent_at)}`))
    )
  }

  if (!open) {
    const auto = noReplySender(item.from_email)

    return h(
      'section',
      { className: 'ib-composer is-empty' },
      h(
        'div',
        { className: 'ib-composer-empty-text' },
        h('strong', null, tr('No draft')),
        h(
          'span',
          null,
          auto
            ? tr(' This is an automated sender, so Hermes did not draft a reply.')
            : item.label === 'urgent' || item.label === 'needs_reply'
              ? tr(' Hermes did not draft a reply for this one.')
              : tr(' Hermes judged that this does not need a reply.')
        )
      ),
      regenBar,
      h(Button, { onClick: startWriting, size: 'sm', variant: 'text' }, tr('Write my own'))
    )
  }

  const status = save.isPending
    ? tr('Saving…')
    : dirty
      ? tr('Unsaved changes')
      : hasGmailDraft || savedAt
        ? !savedAt
          ? tr('Saved to Gmail drafts')
          : Date.now() - new Date(savedAt).getTime() < 30000
            ? tr('Saved to Gmail drafts · just now')
            : tr('Saved to Gmail drafts · {0} ago', age(savedAt))
        : tr('Not saved yet')

  return h(
    'section',
    { className: 'ib-composer' },
    h(
      'div',
      { className: 'ib-composer-head' },
      h('span', { className: 'ib-composer-title' }, h(Codicon, { name: 'reply', size: '0.85rem' }), tr('Reply')),
      h('span', { className: 'ib-composer-to' }, tr('to {0}', detail?.draft?.to || item.from_name)),
      h('span', { className: `ib-composer-status${dirty ? ' is-dirty' : ''}` }, status)
    ),
    h(Textarea, {
      'aria-label': tr('Reply draft'),
      className: 'ib-textarea',
      disabled: regen.isPending,
      onBlur: () => dirty && text.trim() && save.mutate(text),
      onChange: e => setText(e.target.value),
      onKeyDown,
      ref: textRef,
      spellCheck: true,
      autoCorrect: 'on',
      autoCapitalize: 'sentences',
      value: text
    }),
    regen.isPending ? h('div', { className: 'ib-regen-busy' }, h(Loader, { className: 'ib-loader-sm', type: 'rose-curve' }), tr('Hermes is rewriting the draft…')) : null,
    regenBar,
    h(
      'div',
      { className: 'ib-composer-actions' },
      h(
        Button,
        { disabled: !text.trim() || save.isPending || regen.isPending, onClick: () => setConfirming(true), size: 'sm' },
        h(Codicon, { name: 'send', size: '0.8rem' }),
        tr('Send…')
      ),
      h(
        Button,
        { disabled: !dirty || !text.trim() || save.isPending, onClick: () => save.mutate(text), size: 'sm', variant: 'secondary' },
        tr('Save draft')
      ),
      h('span', { className: 'ib-spacer' }),
      h('span', { className: 'ib-hint' }, h(Kbd, null, '⌘S'), tr(' save  '), h(Kbd, null, '⌘↵'), tr(' send'))
    ),
    h(ConfirmDialog, {
      busyLabel: tr('Sending…'),
      confirmLabel: tr('Send now'),
      description: tr('To {0} · {1}', detail?.draft?.to || `${item.from_name} <${item.from_email}>`, detail?.draft?.subject || `Re: ${item.subject}`),
      doneLabel: tr('Sent'),
      onClose: () => setConfirming(false),
      onConfirm: doSend,
      open: confirming,
      title: tr('Send this reply from your Gmail?'),
      children: h('pre', { className: 'ib-confirm-body' }, text.trim())
    })
  )
}

function Reader({ item, account, onArchive, onBack, composerRef, narrow }) {
  const detailQ = useQuery({
    queryFn: () => api.item(item.id),
    queryKey: itemKey(item.id),
    staleTime: 60_000
  })
  const detail = detailQ.data
  const lane = LANE_BY_ID[item.label] || LANE_BY_ID.fyi
  const archived = Boolean(item.state?.archived_at)

  return h(
    'div',
    { className: 'ib-reader' },
    h(
      'div',
      { className: 'ib-reader-bar' },
      narrow
        ? h(Button, { 'aria-label': tr('Back to list'), onClick: onBack, size: 'icon-sm', variant: 'ghost' }, h(Codicon, { name: 'arrow-left' }))
        : null,
      h('span', { className: `ib-pill ib-tone-${item.label}` }, h('span', { className: 'ib-dot' }), tr(lane.label)),
      h('span', { className: 'ib-spacer' }),
      h(
        Tip,
        { label: archived ? tr('Move back to Inbox') : tr('Archive in Gmail (E)') },
        h(
          Button,
          { onClick: () => onArchive(item, !archived), size: 'sm', variant: 'ghost' },
          h(Codicon, { name: archived ? 'inbox' : 'archive', size: '0.85rem' }),
          archived ? tr('Unarchive') : tr('Archive')
        )
      ),
      h(
        Tip,
        { label: tr('Open the thread in Gmail (O)') },
        h(
          Button,
          { onClick: () => openExternal(gmailUrl(account, item.thread_id, archived)), size: 'sm', variant: 'ghost' },
          h(Codicon, { name: 'link-external', size: '0.85rem' }),
          'Gmail'
        )
      )
    ),
    h(
      'div',
      { className: 'ib-reader-scroll' },
      h('h2', { className: 'ib-subject' }, tr(item.subject)),
      h(
        'div',
        { className: 'ib-from' },
        h('strong', null, item.from_name),
        h('span', null, ` <${item.from_email}>`),
        h('span', { className: 'ib-from-date' }, fmtWhen(item.received))
      ),
      item.reason
        ? h(
            'div',
            { className: `ib-why ib-tone-${item.label}` },
            h('div', { className: 'ib-why-label' }, h(Codicon, { name: 'lightbulb', size: '0.75rem' }), tr('Why it’s here')),
            h('div', { className: 'ib-why-reason' }, tr(item.reason)),
            item.action ? h('div', { className: 'ib-why-action' }, h(Codicon, { name: 'arrow-right', size: '0.75rem' }), item.action) : null
          )
        : null,
      detailQ.isLoading
        ? h('div', { className: 'ib-thread-loading' }, h(Loader, { className: 'ib-loader-sm', type: 'lissajous-drift' }), tr('Opening thread…'))
        : detailQ.error
          ? h(
              ErrorState,
              { className: 'ib-inline-error', description: errText(detailQ.error), title: tr('Could not load this thread') },
              h(Button, { onClick: () => detailQ.refetch(), size: 'sm', variant: 'secondary' }, tr('Try again'))
            )
          : h(Thread, { key: item.id, messages: detail.thread.messages }),
      detailQ.isLoading ? null : h(Composer, { account, composerRef, detail, item, key: item.id })
    )
  )
}

// ---------------------------------------------------------------- page

function RunButton({ job, onStart, running }) {
  return h(
    Button,
    { disabled: running || !job, onClick: onStart, size: 'sm', variant: 'secondary' },
    h(Codicon, { name: 'refresh', size: '0.8rem', spinning: running }),
    running ? tr('Triaging…') : tr('Run triage now')
  )
}

function EmailPage() {
  const qc = useQueryClient()
  const [runStartedAt, setRunStartedAt] = useState(null)
  const running = runStartedAt !== null
  const digestQ = useQuery({
    queryFn: api.digest,
    queryKey: DIGEST_KEY,
    refetchInterval: running ? 5000 : 120_000
  })
  const data = digestQ.data
  const digest = data?.digest
  const job = data?.job
  const jobRunning = Boolean(job?.running)
  const busy = running || jobRunning

  const [filter, setFilter] = useState(null) // null = focus view (all lanes)
  const [collapsed, setCollapsed] = useState({ low: true })
  const [showDone, setShowDone] = useState(false)
  const [selectedId, setSelectedId] = useState(null)
  const [mobileReader, setMobileReader] = useState(false)
  const rootRef = useRef(null)
  const composerRef = useRef(null)
  const narrow = useNarrow(rootRef, 820)

  // Finish a manual run once a new digest lands (or the job reports an error).
  const startedGen = useRef(null)
  useEffect(() => {
    if (!running || !data) return
    if (digest?.generated_at && digest.generated_at !== startedGen.current) {
      setRunStartedAt(null)
      host.notify({ kind: 'success', title: tr('Digest updated'), message: tr('{0} emails triaged', digest.items.length) })
    } else if (job && !job.running && job.last_run_at && new Date(job.last_run_at).getTime() > runStartedAt + 5000) {
      setRunStartedAt(null)
      if (job.last_status && job.last_status !== 'ok') {
        host.notify({ kind: 'error', title: tr('Triage run failed'), message: job.last_error || job.last_status })
      }
    } else if (Date.now() - runStartedAt > 15 * 60_000) {
      setRunStartedAt(null)
    }
  }, [data, running])

  const runMut = useMutation({
    mutationFn: api.run,
    onMutate: () => {
      startedGen.current = digest?.generated_at ?? null
      setRunStartedAt(Date.now())
    },
    onError: err => {
      setRunStartedAt(null)
      host.notify({ kind: 'error', title: tr('Could not start triage'), message: errText(err) })
    }
  })

  const items = digest?.items ?? []
  const active = items.filter(i => !isDone(i))
  const done = items.filter(isDone)
  const counts = useMemo(() => Object.fromEntries(LANES.map(l => [l.id, active.filter(i => i.label === l.id).length])), [items])

  const lanes = LANES.filter(l => !filter || l.id === filter).map(l => ({
    lane: l,
    items: active.filter(i => i.label === l.id),
    collapsed: filter ? false : Boolean(collapsed[l.id])
  }))
  const visible = [
    ...lanes.flatMap(g => (g.collapsed ? [] : g.items)),
    ...(showDone ? done.filter(i => !filter || i.label === filter) : [])
  ]
  const selected = items.find(i => i.id === selectedId) || null

  // Default selection: first urgent/needs-reply item on wide screens.
  useEffect(() => {
    if (!narrow && !selected && visible.length) setSelectedId(visible[0].id)
  }, [narrow, digest?.generated_at, visible.length])

  // Warm the next thread so j feels instant.
  useEffect(() => {
    const i = visible.findIndex(v => v.id === selectedId)
    const next = visible[i + 1]
    if (next) void qc.prefetchQuery({ queryFn: () => api.item(next.id), queryKey: itemKey(next.id), staleTime: 60_000 })
  }, [selectedId])

  const select = useCallback(id => {
    setSelectedId(id)
    setMobileReader(true)
  }, [])

  const move = delta => {
    if (!visible.length) return
    const i = visible.findIndex(v => v.id === selectedId)
    const next = visible[Math.min(visible.length - 1, Math.max(0, i < 0 ? 0 : i + delta))]
    if (next) select(next.id)
  }

  const setItemState = (id, patch) =>
    qc.setQueryData(DIGEST_KEY, prev =>
      prev?.digest
        ? {
            ...prev,
            digest: {
              ...prev.digest,
              items: prev.digest.items.map(it => (it.id === id ? { ...it, state: { ...it.state, ...patch } } : it))
            }
          }
        : prev
    )

  const archive = async (item, toArchive = true) => {
    const i = visible.findIndex(v => v.id === item.id)
    const after = visible[i + 1] || visible[i - 1]
    setItemState(item.id, { archived_at: toArchive ? new Date().toISOString() : null })
    if (toArchive && !showDone && after) setSelectedId(after.id)
    try {
      await (toArchive ? api.archive(item.id) : api.unarchive(item.id))
      if (toArchive) {
        host.notify({
          action: { label: tr('Undo'), onClick: () => void archive(item, false).then(() => setSelectedId(item.id)) },
          kind: 'info',
          message: tr('Archived “{0}”', item.subject.slice(0, 60))
        })
      }
    } catch (err) {
      setItemState(item.id, { archived_at: toArchive ? null : item.state?.archived_at })
      host.notify({ kind: 'error', title: toArchive ? tr('Archive failed') : tr('Unarchive failed'), message: errText(err) })
    } finally {
      void qc.invalidateQueries({ queryKey: DIGEST_KEY })
    }
  }

  // Page-local keys: j/k move, e archive, r reply, o open in Gmail. Never while typing or in a dialog.
  useEffect(() => {
    const onKey = e => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(document.activeElement)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (!rootRef.current?.isConnected) return
      const k = e.key
      if (k === 'j' || k === 'ArrowDown') move(1)
      else if (k === 'k' || k === 'ArrowUp') move(-1)
      else if (k === 'e' && selected) archive(selected, !selected.state?.archived_at)
      else if (k === 'r' && selected) composerRef.current?.focus()
      else if (k === 'o' && selected) openExternal(gmailUrl(digest?.account, selected.thread_id, Boolean(selected.state?.archived_at)))
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  })

  // ------------------------------------------------ states
  let body
  if (digestQ.isLoading) {
    body = h('div', { className: 'ib-center' }, h(Loader, { className: 'ib-loader-lg', type: 'lemniscate-bloom' }), h('span', { className: 'ib-muted' }, tr('Reading today’s digest')))
  } else if (digestQ.error) {
    body = h(
      'div',
      { className: 'ib-center' },
      h(
        ErrorState,
        { description: errText(digestQ.error), title: tr('The Email backend did not answer') },
        h(Button, { onClick: () => digestQ.refetch(), size: 'sm', variant: 'secondary' }, tr('Try again'))
      )
    )
  } else if (!digest) {
    body = h(
      'div',
      { className: 'ib-center ib-welcome' },
      h(Codicon, { className: 'ib-welcome-icon', name: 'mail', size: '2rem' }),
      h('h3', null, busy ? tr('Hermes is reading your inbox') : tr('No digest yet')),
      h(
        'p',
        null,
        busy
          ? tr('The first triage takes a few minutes: it reads today’s mail, labels each thread, and drafts replies into Gmail.')
          : job?.next_run_at
            ? tr('Hermes triages your inbox every morning (next: {0}). Run it now to see today’s mail sorted by what needs you.', fmtNext(job.next_run_at))
            : tr('Hermes triages your inbox every morning. Run it now to see today’s mail sorted by what needs you.')
      ),
      busy ? h(Loader, { className: 'ib-loader-lg', type: 'lemniscate-bloom' }) : h(RunButton, { job, onStart: () => runMut.mutate(), running: busy })
    )
  } else {
    const listEmpty = active.length === 0
    const list = h(
      'div',
      { className: 'ib-list', role: 'listbox', 'aria-label': tr('Triaged emails') },
      listEmpty && !showDone
        ? h(
            'div',
            { className: 'ib-zero' },
            h(Codicon, { name: 'check-all', size: '1.4rem' }),
            h('strong', null, tr('Nothing left in today’s digest')),
            h('span', null, done.length ? tr('{0} handled today.', done.length) : tr('Hermes found nothing that needs you.'))
          )
        : null,
      lanes.map(({ lane, items: laneItems, collapsed: isCollapsed }) =>
        laneItems.length === 0 && !filter
          ? null
          : h(
              'section',
              { className: 'ib-lane', key: lane.id },
              h(LaneHeader, {
                collapsed: isCollapsed,
                count: laneItems.length,
                lane,
                onToggle: () => setCollapsed(c => ({ ...c, [lane.id]: !isCollapsed }))
              }),
              isCollapsed
                ? null
                : laneItems.length
                  ? laneItems.map(it => h(Row, { item: it, key: it.id, onSelect: select, selected: it.id === selectedId }))
                  : h('div', { className: 'ib-lane-empty' }, tr(`No ${lane.label.toLowerCase()} email today.`))
            )
      ),
      done.length
        ? h(
            'section',
            { className: 'ib-lane' },
            h(
              'button',
              { className: 'ib-lane-head ib-tone-done', onClick: () => setShowDone(s => !s), type: 'button' },
              h(Codicon, { name: 'check', size: '0.75rem' }),
              h('span', { className: 'ib-lane-name' }, tr('Handled')),
              h('span', { className: 'ib-lane-count' }, done.length),
              h(Codicon, { className: 'ib-lane-caret', name: showDone ? 'chevron-down' : 'chevron-right', size: '0.8rem' })
            ),
            showDone ? done.map(it => h(Row, { item: it, key: it.id, onSelect: select, selected: it.id === selectedId })) : null
          )
        : null,
      h('div', { className: 'ib-keys' }, h(Kbd, null, 'j'), h(Kbd, null, 'k'), tr(' move '), h(Kbd, null, 'e'), tr(' archive '), h(Kbd, null, 'r'), tr(' reply '), h(Kbd, null, 'o'), ' Gmail')
    )

    const reader = selected
      ? h(Reader, {
          account: digest.account,
          composerRef,
          item: selected,
          key: selected.id,
          narrow,
          onArchive: archive,
          onBack: () => setMobileReader(false)
        })
      : h(
          'div',
          { className: 'ib-reader ib-reader-empty' },
          h(Codicon, { name: 'mail', size: '1.6rem' }),
          h('span', null, tr('Select an email to read it and review the draft.'))
        )

    body = h(
      'div',
      { className: `ib-split${narrow ? ' is-narrow' : ''}${narrow && mobileReader && selected ? ' show-reader' : ''}` },
      list,
      reader
    )
  }

  const generated = digest?.generated_at
  const stale = generated && new Date(generated).toDateString() !== new Date().toDateString()

  const reading = narrow && mobileReader && Boolean(selected)

  return h(
    'div',
    { className: `ib-root${reading ? ' is-reading' : ''}`, ref: rootRef },
    h(
      'header',
      { className: 'ib-head' },
      h(
        'div',
        { className: 'ib-head-row' },
        h(
          'div',
          { className: 'ib-title' },
          h('h1', null, tr('Email')),
          h(
            'span',
            { className: `ib-meta${stale ? ' is-stale' : ''}` },
            generated
              ? tr(
                  `${stale ? 'Last digest {0} · {1} threads' : 'Triaged {0} · {1} threads'}${digest.coverage?.truncated ? ' (more not shown)' : ''}`,
                  fmtWhen(generated),
                  digest.coverage?.scanned ?? items.length
                )
              : null
          )
        ),
        h('span', { className: 'ib-spacer' }),
        job?.next_run_at && !busy ? h('span', { className: 'ib-meta ib-hide-narrow' }, tr('Next run {0}', fmtNext(job.next_run_at))) : null,
        digest || busy ? h(RunButton, { job, onStart: () => runMut.mutate(), running: busy }) : null
      ),
      busy && digest
        ? h('div', { className: 'ib-banner' }, h(Loader, { className: 'ib-loader-sm', type: 'rose-curve' }), tr('Hermes is re-reading your inbox. The digest refreshes when it finishes (usually 2–5 min).'))
        : null,
      digest?.summary ? h('p', { className: 'ib-summary' }, digest.summary) : null,
      digest
        ? h(
            'div',
            { className: 'ib-counts', role: 'tablist' },
            h(
              'button',
              { 'aria-selected': !filter, className: `ib-count is-all${!filter ? ' is-on' : ''}`, onClick: () => setFilter(null), role: 'tab', type: 'button' },
              h('span', { className: 'ib-count-n' }, counts.urgent + counts.needs_reply + counts.fyi),
              h('span', { className: 'ib-count-l' }, tr('Focus'))
            ),
            LANES.map(l =>
              h(
                'button',
                {
                  'aria-selected': filter === l.id,
                  className: `ib-count ib-tone-${l.id}${filter === l.id ? ' is-on' : ''}${counts[l.id] === 0 ? ' is-zero' : ''}`,
                  key: l.id,
                  onClick: () => setFilter(f => (f === l.id ? null : l.id)),
                  role: 'tab',
                  type: 'button'
                },
                h('span', { className: 'ib-count-n' }, counts[l.id]),
                h('span', { className: 'ib-count-l' }, h('span', { className: 'ib-dot' }), tr(l.label))
              )
            )
          )
        : null
    ),
    body
  )
}

// ---------------------------------------------------------------- status bar pill

function UrgentPill() {
  const { data } = useQuery({ queryFn: api.digest, queryKey: DIGEST_KEY, refetchInterval: 300_000 })
  const items = data?.digest?.items ?? []
  const urgent = items.filter(i => i.label === 'urgent' && !isDone(i)).length
  const reply = items.filter(i => i.label === 'needs_reply' && !isDone(i)).length
  if (!urgent && !reply) return null

  return h(
    Tip,
    { label: tr('Email: {0} urgent, {1} need a reply', urgent, reply) },
    h(
      'button',
      { className: 'ib-statuspill', onClick: () => host.navigate(PATH), type: 'button' },
      h(Codicon, { name: 'mail', size: '0.7rem' }),
      h('span', null, urgent || reply)
    )
  )
}

// ---------------------------------------------------------------- styles

const CSS = `
.ib-root{--ib-red:var(--ui-red);--ib-acc:var(--ui-accent);--ib-fyi:var(--ui-cyan);--ib-low:var(--ui-text-quaternary);
  display:flex;flex-direction:column;height:100%;min-height:0;color:var(--ui-text-primary);font-size:.8125rem;container-type:inline-size}
.ib-tone-urgent{--tone:var(--ib-red)}.ib-tone-needs_reply{--tone:var(--ib-acc)}.ib-tone-fyi{--tone:var(--ib-fyi)}.ib-tone-low{--tone:var(--ib-low)}.ib-tone-done{--tone:var(--ui-green)}
.ib-dot{width:.5rem;height:.5rem;border-radius:999px;background:var(--tone);flex:none;display:inline-block}
.ib-spacer{flex:1}
.ib-muted{color:var(--ui-text-tertiary)}
.ib-head{padding:1.1rem 1.5rem .85rem;display:flex;flex-direction:column;gap:.6rem;border-bottom:1px solid var(--ui-stroke-tertiary)}
.ib-head-row{display:flex;align-items:center;gap:.75rem;min-width:0}
.ib-title{display:flex;align-items:baseline;gap:.75rem;min-width:0}
.ib-title h1{font-size:1.25rem;font-weight:600;letter-spacing:-.01em;margin:0}
.ib-meta{color:var(--ui-text-tertiary);font-size:.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ib-meta.is-stale{color:var(--ui-yellow)}
.ib-summary{margin:0;max-width:62rem;color:var(--ui-text-secondary);line-height:1.45;font-size:.8125rem}
.ib-banner{display:flex;align-items:center;gap:.6rem;padding:.5rem .75rem;border-radius:6px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary);font-size:.75rem}
.ib-counts{display:flex;gap:.4rem;flex-wrap:wrap}
@media (max-width:520px){.ib-head{flex-wrap:wrap}.ib-counts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));overflow:visible;width:100%}}
.ib-count{display:flex;align-items:baseline;gap:.45rem;padding:.4rem .7rem .4rem .6rem;border-radius:6px;background:transparent;border:0;cursor:pointer;
  box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);color:var(--ui-text-secondary);transition:background-color .1s}
.ib-count:hover{background:var(--chrome-action-hover);transition:none}
.ib-count.is-on{background:var(--ui-bg-tertiary);box-shadow:inset 0 0 0 1px var(--ui-stroke-secondary);color:var(--ui-text-primary)}
.ib-count-n{font-size:1.05rem;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ui-text-primary)}
.ib-tone-urgent.ib-count:not(.is-zero) .ib-count-n{color:var(--ib-red)}
.ib-count-l{display:inline-flex;align-items:center;gap:.35rem;font-size:.75rem}
.ib-count.is-zero{opacity:.6}
.ib-split{flex:1;min-height:0;display:grid;grid-template-columns:minmax(19rem,25rem) 1fr}
.ib-split.is-narrow{grid-template-columns:1fr}
.ib-split.is-narrow .ib-reader{display:none}
.ib-split.is-narrow.show-reader .ib-list{display:none}
.ib-split.is-narrow.show-reader .ib-reader{display:flex}
.ib-list{overflow-y:auto;min-height:0;border-right:1px solid var(--ui-stroke-tertiary);padding:.35rem 0 1rem}
.ib-split.is-narrow .ib-list{border-right:0}
.ib-lane{padding:0 .5rem}
.ib-lane-head{display:flex;align-items:center;gap:.5rem;width:100%;padding:.7rem .6rem .35rem;background:none;border:0;cursor:pointer;
  color:var(--ui-text-tertiary);font-size:.6875rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;position:sticky;top:0;z-index:1;
  background:var(--ui-chat-surface-background)}
.ib-lane-head:hover{color:var(--ui-text-secondary)}
.ib-lane-name{color:var(--ui-text-secondary)}
.ib-lane-count{font-variant-numeric:tabular-nums;font-weight:500}
.ib-lane-caret{margin-left:auto;opacity:.7}
.ib-lane-empty{padding:.4rem .6rem .8rem;color:var(--ui-text-quaternary);font-size:.75rem}
.ib-row{display:block;width:100%;text-align:left;border:0;background:transparent;cursor:pointer;color:inherit;padding:.55rem .7rem .6rem .85rem;
  border-radius:6px;position:relative;margin:1px 0;transition:background-color .1s}
.ib-row:hover{background:var(--ui-row-hover-background);transition:none}
.ib-row.is-selected{background:var(--ui-row-active-background)}
.ib-row::before{content:"";position:absolute;left:.3rem;top:.65rem;bottom:.65rem;width:2px;border-radius:2px;background:var(--tone);opacity:0}
.ib-tone-urgent.ib-row::before,.ib-tone-needs_reply.ib-row::before{opacity:1}
.ib-row.is-selected::before{opacity:1}
.ib-row:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.ib-row-top{display:flex;align-items:baseline;gap:.4rem;min-width:0}
.ib-row-from{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-text-secondary);font-size:.75rem}
.ib-row.is-unread .ib-row-from{color:var(--ui-text-primary);font-weight:600}
.ib-row-n{display:inline-flex;align-items:center;gap:.2rem;font-size:.6875rem;color:var(--ui-text-tertiary);font-variant-numeric:tabular-nums;padding-right:.15rem}
.ib-row-age{font-size:.6875rem;color:var(--ui-text-tertiary);font-variant-numeric:tabular-nums;flex:none}
.ib-row-subject{margin-top:.1rem;font-weight:500;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-row.is-unread .ib-row-subject{font-weight:600}
.ib-row-reason{margin-top:.2rem;color:var(--ui-text-tertiary);font-size:.75rem;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ib-row-tags{display:flex;gap:.3rem;flex-wrap:wrap}
.ib-row-tags:not(:empty){margin-top:.35rem}
.ib-row.is-done{opacity:.55}
.ib-tag{display:inline-flex;align-items:center;gap:.25rem;font-size:.6875rem;line-height:1;padding:.2rem .4rem;border-radius:4px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.ib-tag.is-draft{background:color-mix(in srgb,var(--ib-acc) 12%,transparent);color:var(--ib-acc)}
.ib-tag.is-ok{background:color-mix(in srgb,var(--ui-green) 14%,transparent);color:var(--ui-green)}
.ib-keys{display:flex;align-items:center;gap:.25rem;flex-wrap:wrap;padding:1rem 1.1rem 0;color:var(--ui-text-quaternary);font-size:.6875rem}
.ib-split.is-narrow .ib-keys{display:none}
.ib-zero{display:flex;flex-direction:column;align-items:center;gap:.35rem;padding:2.5rem 1rem 1.5rem;text-align:center;color:var(--ui-text-tertiary)}
.ib-zero strong{color:var(--ui-text-primary);font-weight:600}
.ib-reader{display:flex;flex-direction:column;min-height:0;min-width:0}
.ib-reader-empty{align-items:center;justify-content:center;gap:.6rem;color:var(--ui-text-quaternary)}
.ib-reader-bar{display:flex;align-items:center;gap:.35rem;padding:.5rem 1rem .5rem 1.25rem;border-bottom:1px solid var(--ui-stroke-quaternary)}
.ib-pill{display:inline-flex;align-items:center;gap:.4rem;font-size:.6875rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-secondary)}
.ib-reader-scroll{flex:1;overflow-y:auto;min-height:0;padding:1.25rem 1.5rem 2.5rem}
.ib-reader-scroll>*{max-width:46rem}
.ib-subject{font-size:1.15rem;font-weight:600;line-height:1.35;margin:0 0 .35rem;letter-spacing:-.005em}
.ib-from{color:var(--ui-text-tertiary);font-size:.75rem;display:flex;flex-wrap:wrap;gap:0 .2rem;align-items:baseline}
.ib-from strong{color:var(--ui-text-primary);font-weight:600;font-size:.8125rem}
.ib-from-date{margin-left:auto;padding-left:1rem}
.ib-why{margin:1rem 0 1.1rem;padding:.7rem .85rem;border-radius:8px;background:color-mix(in srgb,var(--tone) 7%,transparent);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--tone) 18%,transparent)}
.ib-tone-low.ib-why,.ib-tone-fyi.ib-why{background:var(--ui-bg-quinary);box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary)}
.ib-why-label{display:flex;align-items:center;gap:.3rem;font-size:.6875rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-tertiary);margin-bottom:.25rem}
.ib-why-reason{line-height:1.45}
.ib-why-action{display:flex;align-items:baseline;gap:.4rem;margin-top:.35rem;color:var(--ui-text-secondary);font-weight:500;line-height:1.4}
.ib-thread{display:flex;flex-direction:column;gap:.15rem}
.ib-thread-loading{display:flex;align-items:center;gap:.6rem;color:var(--ui-text-tertiary);padding:1.5rem 0}
.ib-older{align-self:flex-start;display:inline-flex;align-items:center;gap:.35rem;border:0;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary);
  font-size:.75rem;padding:.3rem .6rem;border-radius:999px;cursor:pointer;margin-bottom:.4rem}
.ib-msg{padding:.75rem 0 .9rem;border-top:1px solid var(--ui-stroke-quaternary)}
.ib-msg:first-child{border-top:0}
.ib-msg.is-collapsed{cursor:pointer;padding:.55rem 0}
.ib-msg.is-collapsed:hover .ib-msg-peek{color:var(--ui-text-secondary)}
.ib-msg-head{display:flex;align-items:center;gap:.6rem;min-width:0}
.ib-avatar{width:1.75rem;height:1.75rem;border-radius:999px;display:grid;place-items:center;color:#fff;font-size:.625rem;font-weight:700;flex:none;letter-spacing:.02em}
.ib-msg-who{display:flex;align-items:baseline;gap:.4rem;min-width:0;flex:1;overflow:hidden}
.ib-msg-name{font-weight:600;white-space:nowrap}
.ib-msg-email{color:var(--ui-text-tertiary);font-size:.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ib-msg-date{color:var(--ui-text-tertiary);font-size:.75rem;white-space:nowrap}
.ib-msg-peek{margin:.25rem 0 0 2.35rem;color:var(--ui-text-tertiary);font-size:.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ib-msg-body{margin:.55rem 0 0 2.35rem;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;color:var(--ui-text-primary)}
.ib-msg-att{display:flex;gap:.3rem;flex-wrap:wrap;margin:.6rem 0 0 2.35rem}
.ib-link{color:var(--ui-accent);text-decoration:none}
.ib-link:hover{text-decoration:underline}
.ib-composer{margin-top:1rem;padding:.8rem .9rem .85rem;border-radius:10px;background:var(--ui-widget-surface-background);
  box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);display:flex;flex-direction:column;gap:.6rem}
.ib-composer-head{display:flex;align-items:baseline;gap:.6rem;min-width:0}
.ib-composer-title{display:inline-flex;align-items:center;gap:.35rem;font-weight:600}
.ib-composer-to{color:var(--ui-text-tertiary);font-size:.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ib-composer-status{color:var(--ui-text-tertiary);font-size:.6875rem;white-space:nowrap}
.ib-composer-status.is-dirty{color:var(--ui-yellow)}
.ib-textarea{min-height:9rem!important;resize:vertical;font-size:.8125rem!important;line-height:1.55!important;padding:.6rem .7rem!important;font-family:inherit}
.ib-composer-actions{display:flex;align-items:center;gap:.4rem;flex-wrap:wrap}
.ib-hint{display:inline-flex;align-items:center;gap:.2rem;color:var(--ui-text-quaternary);font-size:.6875rem;white-space:pre}
.ib-regen{display:flex;align-items:center;gap:.45rem;padding:.25rem .3rem .25rem .6rem;border-radius:8px;background:var(--ui-bg-quinary);box-shadow:inset 0 0 0 1px var(--ui-stroke-quaternary)}
.ib-regen-icon{color:var(--ui-accent);flex:none}
.ib-regen-input{flex:1;min-width:0;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.75rem;outline:none;padding:.3rem 0}
.ib-regen-input::placeholder{color:var(--ui-text-quaternary)}
.ib-regen-busy{display:flex;align-items:center;gap:.5rem;color:var(--ui-text-tertiary);font-size:.75rem}
.ib-composer.is-empty{gap:.65rem}
.ib-composer-empty-text{color:var(--ui-text-tertiary);line-height:1.45}
.ib-composer-empty-text strong{color:var(--ui-text-primary);font-weight:600}
.ib-composer.is-empty>button{align-self:flex-start}
.ib-composer.is-sent{flex-direction:row;align-items:center;gap:.6rem;color:var(--ui-green)}
.ib-composer.is-sent span{color:var(--ui-text-tertiary)}
.ib-confirm-body{max-height:14rem;overflow:auto;white-space:pre-wrap;font:inherit;font-size:.75rem;line-height:1.5;margin:.25rem 0 0;padding:.6rem .7rem;border-radius:6px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.ib-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.75rem;padding:2rem;text-align:center}
.ib-welcome h3{margin:.25rem 0 0;font-size:1rem;font-weight:600}
.ib-welcome p{margin:0;max-width:28rem;color:var(--ui-text-tertiary);line-height:1.5}
.ib-welcome-icon{color:var(--ui-text-quaternary)}
.ib-loader-lg{width:3rem;height:3rem}
.ib-loader-sm{width:1rem;height:1rem;flex:none}
.ib-inline-error{padding:1.5rem 0}
.ib-statuspill{display:inline-flex;height:100%;align-items:center;gap:.25rem;padding:0 .4rem;border:0;background:transparent;cursor:pointer;
  color:var(--ui-red);font-size:.6875rem;font-variant-numeric:tabular-nums}
.ib-statuspill:hover{background:var(--chrome-action-hover)}
.ib-root.is-reading .ib-summary,.ib-root.is-reading .ib-counts,.ib-root.is-reading .ib-banner{display:none}
@container (max-width: 640px){.ib-counts{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -1rem;padding:0 1rem}.ib-count{flex:none}
.ib-summary{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.ib-head{padding:.9rem 1rem .75rem}.ib-hide-narrow{display:none}.ib-reader-scroll{padding:1rem 1rem 2rem}.ib-from-date{margin-left:0;padding-left:.4rem}.ib-hint{display:none}}
@media (prefers-reduced-motion: reduce){.ib-row,.ib-count{transition:none}}
`

// ---------------------------------------------------------------- plugin

const LocalizedEmailPage = localized(EmailPage)
const LocalizedUrgentPill = localized(UrgentPill)

export default {
  id: 'inbox',
  name: 'Email',
  description: 'Daily email triage: urgent, needs-reply and FYI lanes with auto-drafted Gmail replies you review and send.',
  register(ctx) {
    rest = ctx.rest

    const style = document.createElement('style')
    style.dataset.plugin = 'inbox'
    style.textContent = CSS
    document.head.appendChild(style)
    ctx.onDispose(() => style.remove())

    ctx.i18n.register({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })
    LOCALE = ctx.i18n.t('loc')

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalizedEmailPage) },
      { id: 'count', area: STATUSBAR_AREAS.right, order: 79, render: () => h(LocalizedUrgentPill) }
    ])

    // Plain-string labels are read at registration, so they are re-registered when the app language changes.
    const registerLabels = () => ctx.registerMany([
      { id: 'nav', area: SIDEBAR_NAV_AREA, order: 45, data: { codicon: 'mail', label: tr('Email'), path: PATH } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'inbox.open', label: tr('Open Email'), keywords: ['email', 'mail', 'inbox', 'gmail', 'triage'], run: () => host.navigate(PATH) }
      }
    ])

    let disposeLabels = registerLabels()
    ctx.i18n.onLocaleChange(() => {
      LOCALE = ctx.i18n.t('loc')
      disposeLabels()
      disposeLabels = registerLabels()
    })
  }
}
