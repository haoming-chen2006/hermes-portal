/**
 * Chat — a plain ChatGPT-style chat page for the Hermes Webapp.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/chat/plugin.js, which links
 * to this file. Everything goes through the plugin's own REST router (dashboard/plugin_api.py) via
 * ctx.rest; the backend talks to the local LiteLLM router and keeps the key server-side. Replies stream
 * by long-polling /runs/<id>, so a reply keeps going (and can be picked up again) across reloads.
 *
 * The plugin also owns the sidebar layout: Chat first, then Projects / Email / Reminders / Artifacts,
 * with New session, Messaging and Scheduled jobs hidden (sidebarNav.prefs — disabling Chat restores them).
 */

import {
  ConfirmDialog,
  Codicon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  host,
  isSubmitEnter,
  MessageTextContent,
  PALETTE_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  SIDEBAR_NAV_PREFS_AREA,
  Tip,
  useI18n,
  useQuery,
  useQueryClient,
  writeClipboardText
} from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const ID = 'chat'
const PATH = '/chat'
const LIST_KEY = ['chat', 'list']
const MODELS_KEY = ['chat', 'models']

let rest = null
let storage = null

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  'Chat': '对话',
  'Open Chat': '打开对话',
  'Chat: New chat': '对话：新建对话',
  'Chat: Toggle opening on launch': '对话：切换启动时是否打开',
  'The Webapp now opens on Chat.': 'Webapp 启动时将打开对话页。',
  'The Webapp no longer opens on Chat.': 'Webapp 启动时不再打开对话页。',
  'Explain a concept': '讲解一个概念',
  'Write some code': '写段代码',
  'Help me write': '帮我写作',
  'Make a plan': '制定计划',
  'Explain how transformers use attention, with a small worked example.': '用一个简单的例子讲解 Transformer 是如何使用注意力机制的。',
  'Write a Python function that deduplicates a list while preserving order, with tests.': '写一个 Python 函数，在保持顺序的前提下对列表去重，并附上测试。',
  'Help me write a short, friendly email asking a professor for a meeting next week.': '帮我写一封简短友好的邮件，约教授下周见面。',
  'Make me a focused 3-day study plan for a linear algebra midterm.': '帮我制定一份为期 3 天的线性代数期中复习计划。',
  'Hermes is restarting. Try again in a few seconds.': 'Hermes 正在重启，请几秒后再试。',
  'Up late': '夜深了',
  'Good morning': '早上好',
  'Good afternoon': '下午好',
  'Good evening': '晚上好',
  'Up late, {0}': '夜深了，{0}',
  'Good morning, {0}': '早上好，{0}',
  'Good afternoon, {0}': '下午好，{0}',
  'Good evening, {0}': '晚上好，{0}',
  'Older': '更早',
  'Today': '今天',
  'Yesterday': '昨天',
  'Previous 7 days': '过去 7 天',
  'Previous 30 days': '过去 30 天',
  'Copy': '复制',
  'Copied': '已复制',
  'Choose model': '选择模型',
  'Default': '默认',
  'Auto': '自动',
  'Hermes agent with all tools; picks a model by how hard the question is': '带全部工具的 Hermes 智能体，按问题难度自动选择模型',
  'Fast Anthropic model': 'Anthropic 的快速模型',
  'Balanced Anthropic model': 'Anthropic 的均衡模型',
  'Most capable Anthropic model': 'Anthropic 的最强模型',
  'Fast OpenAI model': 'OpenAI 的快速模型',
  'Balanced OpenAI model': 'OpenAI 的均衡模型',
  'Most capable OpenAI model': 'OpenAI 的最强模型',
  'Chat title': '对话标题',
  'Options for {0}': '“{0}”的选项',
  'Rename': '重命名',
  'Delete': '删除',
  'Results': '搜索结果',
  'Rename failed': '重命名失败',
  'Chats': '对话列表',
  'New chat': '新对话',
  'Hide chats': '隐藏对话列表',
  'Show chats': '显示对话列表',
  'Search chats': '搜索对话',
  'Loading…': '加载中…',
  'No chats match “{0}”.': '没有与“{0}”匹配的对话。',
  'Your chats will show up here.': '你的对话会显示在这里。',
  'Deleting…': '正在删除…',
  '“{0}” will be permanently deleted.': '“{0}”将被永久删除。',
  'Delete failed': '删除失败',
  'Delete chat?': '删除这个对话？',
  'Thinking': '思考中',
  'Thought for {0}s': '思考了 {0} 秒',
  'Thoughts': '思考过程',
  'Edit message': '编辑消息',
  'Cancel': '取消',
  'Send': '发送',
  'Assistant is typing': '助手正在输入',
  'Something went wrong.': '出了点问题。',
  'Retry': '重试',
  'Stopped': '已停止',
  'Interrupted — the reply was cut off.': '已中断，回复未完成。',
  'Regenerate': '重新生成',
  '{0} routed this to {1}': '{0} 将本次请求交给了 {1}',
  'The Workshop plugin is off. Turn it on in Capabilities → Plugins.': '工坊插件未启用，请在“能力 → 插件”中开启。',
  'Sent to the builder agent. Follow the build on the Workshop page.': '已交给构建智能体，可在工坊页查看进度。',
  'Message': '消息',
  'Ask anything': '有什么想问的',
  'Build this into the Webapp (Workshop agent)': '把它做进 Webapp（工坊智能体）',
  'Build this into the Webapp': '把它做进 Webapp',
  'Build': '构建',
  'Stop': '停止',
  'Stop generating': '停止生成',
  'Send (Enter)': '发送 (Enter)',
  'Send message': '发送消息',
  'Message not sent': '消息未发送',
  'Could not stop': '无法停止',
  'What can I help with?': '有什么可以帮你的？',
  'Scroll to bottom': '滚动到底部',
  'Answers can be wrong. Check anything important.': '回答可能有误，重要内容请自行核实。',
  'No such conversation.': '找不到这个对话。',
  'A reply is still streaming. Stop it first.': '回复仍在生成中，请先停止。',
  'Title is empty.': '标题不能为空。',
  'Message is empty.': '消息不能为空。',
  'That message is gone.': '这条消息已不存在。',
  'Nothing to regenerate.': '没有可重新生成的内容。',
  'That reply is no longer streaming.': '这条回复已不在生成中。',
  'The turn took longer than 30 minutes and was stopped.': '本轮回复超过 30 分钟，已被停止。'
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
  models: () => rest('/models'),
  list: q => rest(`/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  get: id => rest(`/conversations/${id}`),
  rename: (id, title) => rest(`/conversations/${id}`, { method: 'PATCH', body: { title } }),
  remove: id => rest(`/conversations/${id}`, { method: 'DELETE' }),
  send: (conversationId, content, model) =>
    rest('/send', { method: 'POST', body: { conversation_id: conversationId, content, model } }),
  edit: (id, messageId, content, model) =>
    rest(`/conversations/${id}/edit`, { method: 'POST', body: { message_id: messageId, content, model } }),
  regenerate: (id, model) => rest(`/conversations/${id}/regenerate`, { method: 'POST', body: { model } }),
  poll: (runId, c, r) => rest(`/runs/${runId}?c=${c}&r=${r}`, { timeoutMs: 40_000 }),
  stop: runId => rest(`/runs/${runId}/stop`, { method: 'POST' })
}

const SUGGESTIONS = [
  { icon: 'lightbulb', label: 'Explain a concept', prompt: 'Explain how transformers use attention, with a small worked example.' },
  { icon: 'code', label: 'Write some code', prompt: 'Write a Python function that deduplicates a list while preserving order, with tests.' },
  { icon: 'edit', label: 'Help me write', prompt: 'Help me write a short, friendly email asking a professor for a meeting next week.' },
  { icon: 'checklist', label: 'Make a plan', prompt: 'Make me a focused 3-day study plan for a linear algebra midterm.' }
]

// ---------------------------------------------------------------- helpers

const errText = err => {
  const raw = err instanceof Error ? err.message : String(err)
  if (/gateway_not_ready|draining/.test(raw)) return tr('Hermes is restarting. Try again in a few seconds.')
  const m = raw.match(/"detail"\s*:\s*"((?:[^"\\]|\\.)+)"/)

  return tr(m ? m[1].replace(/\\"/g, '"') : raw.replace(/^\d{3}:\s*/, ''))
}

const is404 = err => /^404\b/.test(err instanceof Error ? err.message : String(err))

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// The owner's name comes with /models (owner_name in ~/.hermes/portal.yaml); the last value is kept
// on this device so the greeting is complete on the first paint.
const NAME_KEY = 'hermes-chat.ownerName'
let ownerName = ''
try { ownerName = localStorage.getItem(NAME_KEY) || '' } catch { /* storage unavailable */ }
function rememberOwnerName(name) {
  if (typeof name !== 'string' || name === ownerName) return
  ownerName = name
  try { localStorage.setItem(NAME_KEY, name) } catch { /* storage unavailable */ }
}

function greeting() {
  const hr = new Date().getHours()
  const hello = hr < 5 ? 'Up late' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'
  return ownerName ? tr(`${hello}, {0}`, ownerName) : tr(hello)
}

function dayBucket(iso) {
  if (!iso) return tr('Older')
  const d = new Date(iso)
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const days = Math.floor((start.getTime() - d.getTime()) / 86_400_000) + 1

  if (d >= start) return tr('Today')
  if (days <= 1) return tr('Yesterday')
  if (days <= 7) return tr('Previous 7 days')
  if (days <= 30) return tr('Previous 30 days')

  return d.toLocaleDateString(isZh() ? 'zh-CN' : undefined, { month: 'long', year: d.getFullYear() === start.getFullYear() ? undefined : 'numeric' })
}

function useWidth(ref) {
  const [width, setWidth] = useState(1200)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    setWidth(el.getBoundingClientRect().width)
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    ro.observe(el)

    return () => ro.disconnect()
  }, [ref])

  return width
}

function useStored(key, initial) {
  const [value, setValue] = useState(() => {
    const v = storage?.get(key, initial)

    return v === undefined || v === null ? initial : v
  })

  const set = useCallback(
    next => {
      setValue(prev => {
        const v = typeof next === 'function' ? next(prev) : next
        storage?.set(key, v)

        return v
      })
    },
    [key]
  )

  return [value, set]
}

function modelLabel(models, id) {
  return tr(models.find(m => m.id === id)?.label || id)
}

function IconButton({ icon, label, onClick, className = '', disabled, active, size = '0.95rem' }) {
  return h(
    Tip,
    { label },
    h(
      'button',
      {
        'aria-label': label,
        className: `ch-icon-btn${active ? ' is-active' : ''} ${className}`,
        disabled,
        onClick,
        type: 'button'
      },
      h(Codicon, { name: icon, size })
    )
  )
}

function CopyAction({ text, label = tr('Copy') }) {
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!done) return undefined
    const t = setTimeout(() => setDone(false), 1500)

    return () => clearTimeout(t)
  }, [done])

  return h(IconButton, {
    icon: done ? 'check' : 'copy',
    label: done ? tr('Copied') : label,
    onClick: async () => {
      await writeClipboardText(text)
      setDone(true)
    }
  })
}

// ---------------------------------------------------------------- model picker

function ModelPicker({ models, value, onChange }) {
  const current = models.find(m => m.id === value)

  return h(
    DropdownMenu,
    null,
    h(
      DropdownMenuTrigger,
      { asChild: true },
      h(
        'button',
        { className: 'ch-model-btn', type: 'button', 'aria-label': tr('Choose model') },
        h('span', { className: 'ch-model-name' }, tr(current?.label || value)),
        h(Codicon, { name: 'chevron-down', size: '0.8rem' })
      )
    ),
    h(
      DropdownMenuContent,
      { align: 'start', className: 'ch-model-menu' },
      models.map((m, i) =>
        h(
          Fragment,
          { key: m.id },
          i === 1 ? h(DropdownMenuSeparator) : null,
          i > 1 && m.vendor !== models[i - 1].vendor ? h(DropdownMenuSeparator) : null,
          h(
            DropdownMenuItem,
            { className: 'ch-model-item', onSelect: () => onChange(m.id) },
            h(
              'div',
              { className: 'ch-model-item-text' },
              h('span', { className: 'ch-model-item-label' }, tr(m.label), m.id === 'auto' ? h('span', { className: 'ch-badge' }, tr('Default')) : null),
              m.description ? h('span', { className: 'ch-model-item-desc' }, tr(m.description)) : null
            ),
            m.id === value ? h(Codicon, { name: 'check', size: '0.85rem', className: 'ch-model-check' }) : null
          )
        )
      )
    )
  )
}

// ---------------------------------------------------------------- conversation rail

function RailRow({ conv, active, onOpen, onRename, onDelete }) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(conv.title)
  const inputRef = useRef(null)

  useEffect(() => {
    if (editing) {
      setTitle(conv.title)
      requestAnimationFrame(() => inputRef.current?.select())
    }
  }, [editing, conv.title])

  const commit = () => {
    setEditing(false)
    const next = title.trim()
    if (next && next !== conv.title) onRename(conv.id, next)
  }

  if (editing) {
    return h(
      'div',
      { className: 'ch-row is-editing' },
      h('input', {
        'aria-label': tr('Chat title'),
        className: 'ch-row-input',
        onBlur: commit,
        onChange: e => setTitle(e.target.value),
        onKeyDown: e => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') setEditing(false)
        },
        ref: inputRef,
        value: title
      })
    )
  }

  return h(
    'div',
    { className: `ch-row${active ? ' is-active' : ''}` },
    h(
      'button',
      { className: 'ch-row-main', onClick: () => onOpen(conv.id), title: tr(conv.title), type: 'button' },
      h('span', { className: 'ch-row-title' }, tr(conv.title)),
      conv.snippet ? h('span', { className: 'ch-row-snippet' }, conv.snippet) : null
    ),
    h(
      DropdownMenu,
      null,
      h(
        DropdownMenuTrigger,
        { asChild: true },
        h('button', { 'aria-label': tr('Options for {0}', tr(conv.title)), className: 'ch-row-more', type: 'button' }, h(Codicon, { name: 'ellipsis', size: '0.9rem' }))
      ),
      h(
        DropdownMenuContent,
        { align: 'start' },
        h(DropdownMenuItem, { onSelect: () => setEditing(true) }, h(Codicon, { name: 'edit', size: '0.85rem' }), tr('Rename')),
        h(DropdownMenuItem, { onSelect: () => onDelete(conv), variant: 'destructive' }, h(Codicon, { name: 'trash', size: '0.85rem' }), tr('Delete'))
      )
    )
  )
}

function Rail({ activeId, onOpen, onNew, onClose, onDeleted, overlay }) {
  const qc = useQueryClient()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [pendingDelete, setPendingDelete] = useState(null)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 200)

    return () => clearTimeout(t)
  }, [query])

  const { data, isLoading, error } = useQuery({ queryFn: () => api.list(debounced), queryKey: [...LIST_KEY, debounced] })
  const conversations = data?.conversations ?? []

  const groups = useMemo(() => {
    if (debounced) return [[tr('Results'), conversations]]
    const out = []
    for (const c of conversations) {
      const b = dayBucket(c.updated_at)
      const last = out[out.length - 1]
      if (last && last[0] === b) last[1].push(c)
      else out.push([b, [c]])
    }

    return out
  }, [conversations, debounced])

  const rename = async (id, title) => {
    try {
      await api.rename(id, title)
      qc.invalidateQueries({ queryKey: LIST_KEY })
    } catch (err) {
      host.notify({ kind: 'error', title: tr('Rename failed'), message: errText(err) })
    }
  }

  return h(
    'aside',
    { className: `ch-rail${overlay ? ' is-overlay' : ''}`, 'aria-label': tr('Chats') },
    h(
      'div',
      { className: 'ch-rail-head' },
      h(
        'button',
        { className: 'ch-new-btn', onClick: onNew, type: 'button' },
        h(Codicon, { name: 'edit', size: '0.95rem' }),
        h('span', null, tr('New chat'))
      ),
      h(IconButton, { icon: 'layout-sidebar-left', label: tr('Hide chats'), onClick: onClose })
    ),
    h(
      'label',
      { className: 'ch-search' },
      h(Codicon, { name: 'search', size: '0.85rem' }),
      h('input', {
        'aria-label': tr('Search chats'),
        onChange: e => setQuery(e.target.value),
        onKeyDown: e => e.key === 'Escape' && setQuery(''),
        placeholder: tr('Search chats'),
        type: 'search',
        value: query
      })
    ),
    h(
      'nav',
      { className: 'ch-rail-list' },
      error
        ? h('div', { className: 'ch-rail-empty' }, errText(error))
        : isLoading
          ? h('div', { className: 'ch-rail-empty' }, tr('Loading…'))
          : conversations.length === 0
            ? h('div', { className: 'ch-rail-empty' }, debounced ? tr('No chats match “{0}”.', debounced) : tr('Your chats will show up here.'))
            : groups.map(([label, items]) =>
                h(
                  'section',
                  { className: 'ch-rail-group', key: label },
                  h('h3', { className: 'ch-rail-label' }, label),
                  items.map(c =>
                    h(RailRow, {
                      active: c.id === activeId,
                      conv: c,
                      key: c.id,
                      onDelete: setPendingDelete,
                      onOpen,
                      onRename: rename
                    })
                  )
                )
              )
    ),
    h(ConfirmDialog, {
      confirmLabel: tr('Delete'),
      busyLabel: tr('Deleting…'),
      description: pendingDelete ? tr('“{0}” will be permanently deleted.', tr(pendingDelete.title)) : '',
      destructive: true,
      onClose: () => setPendingDelete(null),
      onConfirm: async () => {
        const target = pendingDelete
        try {
          await api.remove(target.id)
        } catch (err) {
          if (!is404(err)) {
            host.notify({ kind: 'error', title: tr('Delete failed'), message: errText(err) })

            return
          }
        }
        qc.invalidateQueries({ queryKey: LIST_KEY })
        onDeleted(target.id)
      },
      open: Boolean(pendingDelete),
      title: tr('Delete chat?')
    })
  )
}

// ---------------------------------------------------------------- messages

function Reasoning({ text, seconds, live }) {
  const [open, setOpen] = useState(false)

  return h(
    'div',
    { className: `ch-reasoning${open ? ' is-open' : ''}` },
    h(
      'button',
      { 'aria-expanded': open, className: 'ch-reasoning-head', onClick: () => setOpen(o => !o), type: 'button' },
      h(Codicon, { name: 'sparkle', size: '0.8rem' }),
      h('span', { className: live ? 'ch-shimmer' : '' }, live ? tr('Thinking') : seconds ? tr('Thought for {0}s', Math.max(1, Math.round(seconds))) : tr('Thoughts')),
      h(Codicon, { className: 'ch-caret', name: 'chevron-right', size: '0.75rem' })
    ),
    open ? h('div', { className: 'ch-reasoning-body' }, text) : null
  )
}

function UserMessage({ msg, editable, busy, onEdit }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(msg.content)
  const ref = useRef(null)

  useEffect(() => {
    if (!editing) return
    setDraft(msg.content)
    requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 320)}px`
    })
  }, [editing, msg.content])

  const submit = () => {
    const text = draft.trim()
    if (!text) return
    setEditing(false)
    if (text !== msg.content) onEdit(msg, text)
  }

  if (editing) {
    return h(
      'div',
      { className: 'ch-msg ch-user is-editing' },
      h(
        'div',
        { className: 'ch-edit' },
        h('textarea', {
          'aria-label': tr('Edit message'),
          className: 'ch-edit-input',
          onChange: e => {
            setDraft(e.target.value)
            e.target.style.height = 'auto'
            e.target.style.height = `${Math.min(e.target.scrollHeight, 320)}px`
          },
          onKeyDown: e => {
            if (isSubmitEnter(e) && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
            if (e.key === 'Escape') setEditing(false)
          },
          ref,
          value: draft
        }),
        h(
          'div',
          { className: 'ch-edit-actions' },
          h('button', { className: 'ch-btn', onClick: () => setEditing(false), type: 'button' }, tr('Cancel')),
          h('button', { className: 'ch-btn is-primary', disabled: !draft.trim(), onClick: submit, type: 'button' }, tr('Send'))
        )
      )
    )
  }

  return h(
    'div',
    { className: 'ch-msg ch-user' },
    h('div', { className: 'ch-bubble' }, msg.content),
    h(
      'div',
      { className: 'ch-actions ch-actions-user' },
      h(CopyAction, { text: msg.content }),
      editable ? h(IconButton, { disabled: busy, icon: 'edit', label: tr('Edit message'), onClick: () => setEditing(true) }) : null
    )
  )
}

function AssistantMessage({ msg, models, isLast, busy, onRegenerate }) {
  const live = msg.status === 'streaming'
  const waiting = live && !msg.content
  const served = msg.served_model && msg.served_model !== msg.model ? msg.served_model : null
  const label = modelLabel(models, msg.model || 'auto')

  return h(
    'div',
    { className: `ch-msg ch-assistant${isLast ? ' is-last' : ''}` },
    msg.reasoning ? h(Reasoning, { live: live && !msg.content, seconds: msg.reasoning_s, text: msg.reasoning }) : null,
    waiting && !msg.reasoning ? h('div', { className: 'ch-typing', 'aria-label': tr('Assistant is typing') }, h('span'), h('span'), h('span')) : null,
    msg.content ? h('div', { className: `ch-md${live ? ' is-live' : ''}` }, h(MessageTextContent, { media: false, text: msg.content })) : null,
    msg.status === 'error'
      ? h(
          'div',
          { className: 'ch-error', role: 'alert' },
          h(Codicon, { name: 'error', size: '0.9rem' }),
          h('span', null, msg.error ? tr(msg.error) : tr('Something went wrong.')),
          isLast ? h('button', { className: 'ch-btn', disabled: busy, onClick: onRegenerate, type: 'button' }, tr('Retry')) : null
        )
      : null,
    msg.status === 'stopped' || msg.status === 'interrupted'
      ? h('div', { className: 'ch-note' }, msg.status === 'stopped' ? tr('Stopped') : tr('Interrupted — the reply was cut off.'))
      : null,
    !live
      ? h(
          'div',
          { className: 'ch-actions' },
          msg.content ? h(CopyAction, { text: msg.content }) : null,
          isLast ? h(IconButton, { disabled: busy, icon: 'refresh', label: tr('Regenerate'), onClick: onRegenerate }) : null,
          h(
            Tip,
            { label: served ? tr('{0} routed this to {1}', label, served) : label },
            h('span', { className: 'ch-model-tag' }, served ? `${label} · ${served}` : label)
          )
        )
      : null
  )
}

// ---------------------------------------------------------------- composer

// Chat has no tools; "build" requests go to the Workshop's builder agent (workshop plugin).
const BUILD_RE = /^\/build\s+/i

async function handToWorkshop(text) {
  const ws = window.hermesWorkshop
  if (!ws) {
    host.notify({ kind: 'error', message: tr('The Workshop plugin is off. Turn it on in Capabilities → Plugins.') })
    return false
  }
  try {
    await ws.build(text, 'chat')
    host.notify({ kind: 'success', message: tr('Sent to the builder agent. Follow the build on the Workshop page.') })
    host.navigate('/workshop')
    return true
  } catch (err) {
    host.notify({ kind: 'error', message: errText(err) })
    return false
  }
}

function Composer({ onSend, onStop, streaming, disabled, autoFocus, models, model, onModel, focusKey }) {
  const [text, setText] = useState('')
  const ref = useRef(null)

  const fit = useCallback(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`
  }, [])

  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true })
  }, [autoFocus, focusKey])

  useEffect(() => {
    const onPrefill = e => {
      setText(e.detail)
      requestAnimationFrame(() => {
        fit()
        ref.current?.focus()
      })
    }
    window.addEventListener('hermes-chat:prefill', onPrefill)

    return () => window.removeEventListener('hermes-chat:prefill', onPrefill)
  }, [fit])

  const build = async raw => {
    const value = raw.replace(BUILD_RE, '').trim()
    if (!value) return
    if (await handToWorkshop(value)) {
      setText('')
      requestAnimationFrame(fit)
    }
  }

  const send = () => {
    const value = text.trim()
    if (!value || streaming || disabled) return
    if (BUILD_RE.test(value)) return void build(value)
    onSend(value)
    setText('')
    requestAnimationFrame(fit)
  }

  return h(
    'div',
    { className: 'ch-composer', onClick: e => e.target === e.currentTarget && ref.current?.focus() },
    h('textarea', {
      'aria-label': tr('Message'),
      className: 'ch-input',
      onChange: e => {
        setText(e.target.value)
        fit()
      },
      onKeyDown: e => {
        if (isSubmitEnter(e) && !e.shiftKey) {
          e.preventDefault()
          send()
        }
      },
      placeholder: tr('Ask anything'),
      ref,
      rows: 1,
      value: text
    }),
    h(
      'div',
      { className: 'ch-composer-bar' },
      models.length ? h(ModelPicker, { models, onChange: onModel, value: model }) : h('span'),
      h('span', { className: 'ch-bar-spacer' }),
      h(
        Tip,
        { label: tr('Build this into the Webapp (Workshop agent)') },
        h(
          'button',
          { 'aria-label': tr('Build this into the Webapp'), className: 'ch-build', disabled: !text.trim(), onClick: () => build(text), type: 'button' },
          h(Codicon, { name: 'tools', size: '0.95rem' }),
          h('span', null, tr('Build'))
        )
      ),
      streaming
        ? h(
            Tip,
            { label: tr('Stop') },
            h('button', { 'aria-label': tr('Stop generating'), className: 'ch-send is-stop', onClick: onStop, type: 'button' }, h('span', { className: 'ch-stop-square' }))
          )
        : h(
            Tip,
            { label: tr('Send (Enter)') },
            h(
              'button',
              { 'aria-label': tr('Send message'), className: 'ch-send', disabled: !text.trim() || disabled, onClick: send, type: 'button' },
              h(Codicon, { name: 'arrow-up', size: '1.05rem' })
            )
          )
    )
  )
}

// ---------------------------------------------------------------- page

function ChatPage() {
  const qc = useQueryClient()
  const rootRef = useRef(null)
  const width = useWidth(rootRef)
  const narrow = width < 760
  const [railOpen, setRailOpen] = useStored('railOpen', true)
  const [drawer, setDrawer] = useState(false)
  const [convId, setConvId] = useStored('conversation', null)

  // Other pages (Artifacts) ask Chat to open a specific conversation.
  useEffect(() => {
    try {
      const want = window.sessionStorage.getItem('hermes-chat-open')

      if (want) {
        window.sessionStorage.removeItem('hermes-chat-open')
        setConvId(want)
      }
    } catch {
      // storage blocked: stay on the last conversation
    }
  }, [])
  const [conv, setConv] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [newModel, setNewModel] = useStored('model', 'auto')
  const [convModel, setConvModel] = useState(null)
  const [sending, setSending] = useState(false)
  const [focusKey, setFocusKey] = useState(0)
  const followRef = useRef(0)
  const scrollRef = useRef(null)
  const stickRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const { data: modelData } = useQuery({ queryFn: api.models, queryKey: MODELS_KEY, staleTime: 300_000 })
  rememberOwnerName(modelData?.owner_name)
  const models = modelData?.models ?? []
  const model = conv ? convModel || conv.model || 'auto' : newModel
  const activeRun = conv?.active_run
  const streaming = Boolean(activeRun) || sending

  const refreshList = useCallback(() => qc.invalidateQueries({ queryKey: LIST_KEY }), [qc])

  const patchMessage = useCallback((msgId, fn) => {
    setConv(prev => (prev ? { ...prev, messages: prev.messages.map(m => (m.id === msgId ? fn(m) : m)) } : prev))
  }, [])

  const follow = useCallback(
    async run => {
      const token = ++followRef.current
      let c = 0
      let r = 0
      let first = true
      let failures = 0

      while (token === followRef.current) {
        let s

        try {
          s = await api.poll(run.id, c, r)
          failures = 0
        } catch (err) {
          if (token !== followRef.current) return
          if (is404(err) || ++failures > 5) break
          await sleep(800 * failures)
          continue
        }

        if (token !== followRef.current) return
        const replace = first
        first = false
        c = s.c
        r = s.r
        patchMessage(s.message_id, m => ({
          ...m,
          content: replace ? s.content : m.content + s.content,
          reasoning: replace ? s.reasoning : (m.reasoning || '') + s.reasoning,
          reasoning_s: s.reasoning_s ?? m.reasoning_s,
          served_model: s.served_model || m.served_model,
          status: s.status,
          error: s.error
        }))
        if (s.status !== 'streaming') break
      }

      if (token !== followRef.current) return
      try {
        const { conversation } = await api.get(run.convId)
        if (token === followRef.current) setConv(conversation)
      } catch {
        setConv(prev => (prev ? { ...prev, active_run: null } : prev))
      }
      refreshList()
      // The title is written a moment after the reply finishes.
      setTimeout(refreshList, 2500)
    },
    [patchMessage, refreshList]
  )

  const adopt = useCallback(
    conversation => {
      setConv(conversation)
      setConvId(conversation.id)
      if (conversation.active_run) follow({ ...conversation.active_run, convId: conversation.id })
    },
    [follow, setConvId]
  )

  // Load the selected conversation (and resume a reply that is still streaming).
  const convRef = useRef(conv)
  convRef.current = conv

  useEffect(() => {
    setLoadError(null)
    if (!convId) {
      followRef.current += 1
      setConv(null)

      return
    }
    // Just adopted (a send created it): its reply is already being followed.
    if (convRef.current?.id === convId) return
    followRef.current += 1
    setConvModel(null)
    let cancelled = false
    api
      .get(convId)
      .then(({ conversation }) => {
        if (!cancelled) adopt(conversation)
      })
      .catch(err => {
        if (cancelled) return
        if (is404(err)) setConvId(null)
        else setLoadError(errText(err))
      })

    return () => {
      cancelled = true
    }
  }, [convId, adopt, setConvId])

  useEffect(() => () => void (followRef.current += 1), [])

  // Stick to the bottom while the reply grows, unless the user scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (stickRef.current) el.scrollTop = el.scrollHeight
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 48)
  }, [conv])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    stickRef.current = bottom
    setAtBottom(bottom)
  }

  const scrollToBottom = () => {
    const el = scrollRef.current
    if (!el) return
    stickRef.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  const newChat = useCallback(() => {
    followRef.current += 1
    setConvId(null)
    setConv(null)
    setDrawer(false)
    setFocusKey(k => k + 1)
  }, [setConvId])

  useEffect(() => {
    const onNew = () => newChat()
    window.addEventListener('hermes-chat:new', onNew)

    return () => window.removeEventListener('hermes-chat:new', onNew)
  }, [newChat])

  const openConv = id => {
    setDrawer(false)
    if (id === convId) return
    stickRef.current = true
    setConvId(id)
  }

  const run = async (optimistic, call) => {
    setSending(true)
    stickRef.current = true
    if (optimistic) setConv(optimistic)
    try {
      const { conversation } = await call()
      adopt(conversation)
      refreshList()
    } catch (err) {
      host.notify({ kind: 'error', title: tr('Message not sent'), message: errText(err) })
      if (conv) {
        api.get(conv.id).then(({ conversation }) => setConv(conversation)).catch(() => setConv(conv))
      } else {
        setConv(null)
      }
    } finally {
      setSending(false)
    }
  }

  const pendingAssistant = () => ({ id: `pending-${Date.now()}`, role: 'assistant', content: '', model, status: 'streaming' })

  const send = text => {
    const user = { id: `local-${Date.now()}`, role: 'user', content: text }
    const base = conv || { id: null, title: text.slice(0, 60), messages: [], model }
    if (!conv) setNewModel(model)
    run({ ...base, active_run: null, messages: [...base.messages, user, pendingAssistant()] }, () => api.send(conv?.id ?? null, text, model))
  }

  const regenerate = () => {
    if (!conv || streaming) return
    const msgs = [...conv.messages]
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
    run({ ...conv, messages: [...msgs, pendingAssistant()] }, () => api.regenerate(conv.id, model))
  }

  const edit = (msg, text) => {
    if (!conv || streaming) return
    const idx = conv.messages.findIndex(m => m.id === msg.id)
    const msgs = [...conv.messages.slice(0, idx), { ...msg, content: text }, pendingAssistant()]
    run({ ...conv, messages: msgs }, () => api.edit(conv.id, msg.id, text, model))
  }

  const stop = async () => {
    if (!activeRun) return
    try {
      await api.stop(activeRun.id)
    } catch (err) {
      if (!is404(err)) host.notify({ kind: 'error', title: tr('Could not stop'), message: errText(err) })
    }
  }

  const onModel = id => {
    if (conv) setConvModel(id)
    else setNewModel(id)
  }

  const messages = conv?.messages ?? []
  const empty = messages.length === 0
  const lastUserIdx = messages.map(m => m.role).lastIndexOf('user')
  const showRail = narrow ? drawer : railOpen

  const composer = h(Composer, {
    autoFocus: !narrow,
    disabled: false,
    focusKey: `${focusKey}:${convId}`,
    model,
    models,
    onModel,
    onSend: send,
    onStop: stop,
    streaming
  })

  return h(
    'div',
    { className: `ch-root${narrow ? ' is-narrow' : ''}`, ref: rootRef },
    showRail
      ? h(Rail, {
          activeId: convId,
          onClose: () => (narrow ? setDrawer(false) : setRailOpen(false)),
          onDeleted: id => id === convId && newChat(),
          onNew: newChat,
          onOpen: openConv,
          overlay: narrow
        })
      : null,
    narrow && drawer ? h('div', { className: 'ch-scrim', onClick: () => setDrawer(false) }) : null,
    h(
      'main',
      { className: 'ch-main' },
      h(
        'header',
        { className: 'ch-top' },
        !showRail || narrow
          ? h(
              Fragment,
              null,
              h(IconButton, { icon: 'layout-sidebar-left', label: tr('Show chats'), onClick: () => (narrow ? setDrawer(true) : setRailOpen(true)) }),
              h(IconButton, { icon: 'edit', label: tr('New chat'), onClick: newChat })
            )
          : null,
        h('div', { className: 'ch-top-title' }, conv && !empty ? tr(conv.title) : '')
      ),
      loadError
        ? h('div', { className: 'ch-center' }, h('div', { className: 'ch-error' }, h(Codicon, { name: 'error', size: '0.9rem' }), loadError))
        : empty
          ? h(
              'div',
              { className: 'ch-welcome' },
              h('h1', { className: 'ch-hello' }, greeting()),
              h('p', { className: 'ch-hello-sub' }, tr('What can I help with?')),
              h('div', { className: 'ch-welcome-composer' }, composer),
              h(
                'div',
                { className: 'ch-suggestions' },
                SUGGESTIONS.map(s =>
                  h(
                    'button',
                    {
                      className: 'ch-suggestion',
                      key: s.label,
                      onClick: () => window.dispatchEvent(new CustomEvent('hermes-chat:prefill', { detail: tr(s.prompt) })),
                      type: 'button'
                    },
                    h(Codicon, { name: s.icon, size: '0.9rem' }),
                    h('span', null, tr(s.label))
                  )
                )
              )
            )
          : h(
              Fragment,
              null,
              h(
                'div',
                { className: 'ch-scroll', onScroll, ref: scrollRef },
                h(
                  'div',
                  { className: 'ch-thread' },
                  messages.map((m, i) =>
                    m.role === 'user'
                      ? h(UserMessage, { busy: streaming, editable: i === lastUserIdx || !streaming, key: m.id, msg: m, onEdit: edit })
                      : h(AssistantMessage, {
                          busy: streaming,
                          isLast: i === messages.length - 1,
                          key: m.id,
                          models,
                          msg: m,
                          onRegenerate: regenerate
                        })
                  )
                )
              ),
              h(
                'div',
                { className: 'ch-dock' },
                !atBottom
                  ? h('button', { 'aria-label': tr('Scroll to bottom'), className: 'ch-jump', onClick: scrollToBottom, type: 'button' }, h(Codicon, { name: 'arrow-down', size: '0.9rem' }))
                  : null,
                composer,
                h('p', { className: 'ch-fineprint' }, tr('Answers can be wrong. Check anything important.'))
              )
            )
    )
  )
}

// ---------------------------------------------------------------- styles

const CSS = `
.ch-root{display:flex;height:100%;min-height:0;position:relative;color:var(--ui-text-primary);background:var(--ui-chat-surface-background);font-size:.875rem;overflow:hidden}
.ch-rail{width:16.5rem;flex:none;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--ui-stroke-tertiary);background:var(--ui-sidebar-surface-background)}
.ch-rail.is-overlay{position:absolute;inset:0 auto 0 0;z-index:30;width:min(18rem,86%);box-shadow:0 10px 40px rgba(0,0,0,.25)}
.ch-scrim{position:absolute;inset:0;z-index:20;background:rgba(0,0,0,.28)}
.ch-rail-head{display:flex;align-items:center;gap:.25rem;padding:.6rem .6rem .35rem}
.ch-new-btn{flex:1;display:flex;align-items:center;gap:.55rem;height:2.25rem;padding:0 .7rem;border-radius:10px;border:1px solid var(--ui-stroke-tertiary);background:var(--ui-widget-surface-background);color:var(--ui-text-primary);font:inherit;font-weight:500;cursor:pointer}
.ch-new-btn:hover{background:var(--ui-control-hover-background)}
.ch-search{display:flex;align-items:center;gap:.45rem;margin:.25rem .6rem .5rem;padding:0 .6rem;height:2rem;border-radius:8px;background:var(--ui-bg-quaternary);color:var(--ui-text-tertiary)}
.ch-search:focus-within{box-shadow:inset 0 0 0 1px var(--ui-stroke-secondary)}
.ch-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.8125rem;outline:none}
.ch-search input::-webkit-search-cancel-button{display:none}
.ch-rail-list{flex:1;min-height:0;overflow-y:auto;padding:0 .4rem 1rem}
.ch-rail-group{margin-bottom:.6rem}
.ch-rail-label{margin:0;padding:.55rem .55rem .3rem;font-size:.6875rem;font-weight:600;color:var(--ui-text-tertiary);position:sticky;top:0;background:var(--ui-sidebar-surface-background);z-index:1}
.ch-rail-empty{padding:1rem .6rem;color:var(--ui-text-tertiary);font-size:.8125rem;line-height:1.45}
.ch-row{position:relative;display:flex;align-items:center;border-radius:8px}
.ch-row:hover,.ch-row:focus-within{background:var(--ui-row-hover-background)}
.ch-row.is-active{background:var(--ui-row-active-background)}
.ch-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:.1rem;padding:.42rem .55rem;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.8125rem;text-align:left;cursor:pointer}
.ch-row-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-row-snippet{font-size:.72rem;color:var(--ui-text-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-row-more{display:grid;place-items:center;width:1.75rem;height:1.75rem;margin-right:.2rem;border:0;border-radius:6px;background:transparent;color:var(--ui-text-secondary);cursor:pointer;opacity:0}
.ch-row:hover .ch-row-more,.ch-row.is-active .ch-row-more,.ch-row-more[data-state=open],.ch-row-more:focus-visible{opacity:1}
.ch-row-more:hover{background:var(--ui-control-hover-background)}
.ch-row.is-editing{padding:.2rem}
.ch-row-input{flex:1;min-width:0;height:1.9rem;padding:0 .45rem;border-radius:6px;border:1px solid var(--ui-accent);background:var(--ui-bg-input,var(--ui-widget-surface-background));color:var(--ui-text-primary);font:inherit;font-size:.8125rem;outline:none}
.ch-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;position:relative}
.ch-top{display:flex;align-items:center;gap:.25rem;height:2.75rem;padding:0 .6rem;flex:none}
.ch-top-title{flex:1;min-width:0;padding:0 .4rem;font-weight:500;font-size:.875rem;color:var(--ui-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-icon-btn{display:inline-grid;place-items:center;width:2rem;height:2rem;flex:none;border:0;border-radius:8px;background:transparent;color:var(--ui-text-secondary);cursor:pointer}
.ch-icon-btn:hover:not(:disabled){background:var(--ui-control-hover-background);color:var(--ui-text-primary)}
.ch-icon-btn:disabled{opacity:.4;cursor:default}
.ch-scroll{flex:1;min-height:0;overflow-y:auto;overflow-anchor:none}
.ch-thread{max-width:48rem;margin:0 auto;padding:1rem 1.5rem 2rem;display:flex;flex-direction:column;gap:1.1rem}
.ch-msg{display:flex;flex-direction:column;min-width:0}
.ch-user{align-items:flex-end}
.ch-bubble{max-width:min(85%,36rem);padding:.65rem 1rem;border-radius:1.25rem;background:var(--ui-chat-bubble-background,var(--ui-bg-tertiary));white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;font-size:.9375rem}
.ch-user.is-editing{align-items:stretch}
.ch-edit{display:flex;flex-direction:column;gap:.6rem;padding:.75rem;border-radius:1.25rem;background:var(--ui-chat-bubble-background,var(--ui-bg-tertiary))}
.ch-edit-input{width:100%;min-height:3rem;resize:none;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.9375rem;line-height:1.55;outline:none}
.ch-edit-actions{display:flex;justify-content:flex-end;gap:.4rem}
.ch-btn{height:2rem;padding:0 .9rem;border-radius:999px;border:1px solid var(--ui-stroke-secondary);background:var(--ui-widget-surface-background);color:var(--ui-text-primary);font:inherit;font-size:.8125rem;font-weight:500;cursor:pointer}
.ch-btn:hover:not(:disabled){background:var(--ui-control-hover-background)}
.ch-btn.is-primary{background:var(--ui-text-primary);color:var(--ui-chat-surface-background);border-color:transparent}
.ch-btn.is-primary:hover:not(:disabled){opacity:.85;background:var(--ui-text-primary)}
.ch-btn:disabled{opacity:.45;cursor:default}
.ch-actions{display:flex;align-items:center;gap:.05rem;margin-top:.3rem;min-height:2rem;opacity:0;transition:opacity .12s}
.ch-actions .ch-icon-btn{width:1.85rem;height:1.85rem}
.ch-actions-user{margin-top:.15rem;min-height:1.85rem}
.ch-msg:hover .ch-actions,.ch-assistant.is-last .ch-actions,.ch-actions:focus-within{opacity:1}
.ch-model-tag{margin-left:.4rem;font-size:.72rem;color:var(--ui-text-quaternary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:16rem}
.ch-md{font-size:.9375rem;line-height:1.65;overflow-wrap:anywhere;min-width:0}
.ch-md > *:first-child{margin-top:0}
.ch-typing{display:flex;gap:.3rem;padding:.6rem 0}
.ch-typing span{width:.45rem;height:.45rem;border-radius:999px;background:var(--ui-text-tertiary);animation:ch-bounce 1.2s infinite ease-in-out}
.ch-typing span:nth-child(2){animation-delay:.15s}.ch-typing span:nth-child(3){animation-delay:.3s}
@keyframes ch-bounce{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
.ch-reasoning{margin-bottom:.6rem}
.ch-reasoning-head{display:inline-flex;align-items:center;gap:.35rem;padding:.2rem .1rem;border:0;background:transparent;color:var(--ui-text-tertiary);font:inherit;font-size:.8125rem;cursor:pointer}
.ch-reasoning-head:hover{color:var(--ui-text-secondary)}
.ch-caret{transition:transform .15s}.ch-reasoning.is-open .ch-caret{transform:rotate(90deg)}
.ch-reasoning-body{margin:.35rem 0 .2rem .35rem;padding:.1rem 0 .1rem .85rem;border-left:2px solid var(--ui-stroke-tertiary);color:var(--ui-text-tertiary);font-size:.8125rem;line-height:1.55;white-space:pre-wrap;max-height:22rem;overflow-y:auto}
.ch-shimmer{background:linear-gradient(90deg,var(--ui-text-tertiary) 0%,var(--ui-text-primary) 50%,var(--ui-text-tertiary) 100%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:ch-shimmer 1.6s linear infinite}
@keyframes ch-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}
.ch-error{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem;margin-top:.5rem;padding:.6rem .8rem;border-radius:10px;background:color-mix(in srgb,var(--ui-red) 9%,transparent);color:var(--ui-red);font-size:.8125rem;line-height:1.45}
.ch-error span{flex:1;min-width:10rem;color:var(--ui-text-primary)}
.ch-note{margin-top:.35rem;font-size:.75rem;color:var(--ui-text-tertiary)}
.ch-dock{flex:none;position:relative;max-width:48rem;width:100%;margin:0 auto;padding:0 1.5rem .5rem}
.ch-jump{position:absolute;left:50%;top:-2.75rem;transform:translateX(-50%);display:grid;place-items:center;width:2.1rem;height:2.1rem;border-radius:999px;border:1px solid var(--ui-stroke-secondary);background:var(--ui-widget-surface-background);color:var(--ui-text-secondary);cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.1)}
.ch-jump:hover{color:var(--ui-text-primary)}
.ch-composer{display:flex;flex-direction:column;gap:.25rem;padding:.7rem .7rem .55rem 1rem;border-radius:1.6rem;border:1px solid var(--ui-stroke-tertiary);background:var(--ui-widget-surface-background);box-shadow:0 4px 20px rgba(0,0,0,.05),0 1px 2px rgba(0,0,0,.04);cursor:text}
.ch-composer:focus-within{border-color:var(--ui-stroke-secondary)}
.ch-input{width:100%;min-height:1.6rem;max-height:15rem;padding:.2rem .1rem;resize:none;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:.9375rem;line-height:1.55;outline:none}
.ch-input::placeholder{color:var(--ui-text-quaternary)}
.ch-composer-bar{display:flex;align-items:center;justify-content:space-between;gap:.5rem}
.ch-bar-spacer{flex:1}
.ch-build{display:inline-flex;align-items:center;gap:.3rem;height:2rem;padding:0 .7rem;border-radius:999px;border:1px solid var(--ui-stroke-secondary);background:transparent;color:var(--ui-text-secondary);font:inherit;font-size:.8rem;cursor:pointer}
.ch-build:hover:not(:disabled){background:var(--ui-control-hover-background);color:var(--ui-text-primary)}
.ch-build:disabled{opacity:.45;cursor:default}
.ch-model-btn{display:inline-flex;align-items:center;gap:.3rem;height:2rem;margin-left:-.45rem;padding:0 .6rem;border:0;border-radius:999px;background:transparent;color:var(--ui-text-secondary);font:inherit;font-size:.8125rem;font-weight:500;cursor:pointer;max-width:60%}
.ch-model-btn:hover,.ch-model-btn[data-state=open]{background:var(--ui-control-hover-background);color:var(--ui-text-primary)}
.ch-model-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-model-menu{min-width:16rem}
.ch-model-item{display:flex;align-items:center;gap:.75rem;padding-top:.4rem;padding-bottom:.4rem}
.ch-model-item-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:.1rem}
.ch-model-item-label{display:flex;align-items:center;gap:.4rem;font-weight:500}
.ch-model-item-desc{font-size:.72rem;color:var(--ui-text-tertiary)}
.ch-badge{font-size:.625rem;font-weight:600;padding:.05rem .35rem;border-radius:999px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.ch-model-check{color:var(--ui-text-primary)}
.ch-send{display:grid;place-items:center;width:2.15rem;height:2.15rem;flex:none;border:0;border-radius:999px;background:var(--ui-text-primary);color:var(--ui-chat-surface-background);cursor:pointer;transition:opacity .1s}
.ch-send:hover:not(:disabled){opacity:.82}
.ch-send:disabled{opacity:.22;cursor:default}
.ch-stop-square{width:.7rem;height:.7rem;border-radius:2px;background:currentColor}
.ch-fineprint{margin:.45rem 0 0;text-align:center;font-size:.6875rem;color:var(--ui-text-quaternary)}
.ch-welcome{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:1rem 1.5rem 12vh}
.ch-hello{margin:0;font-size:2rem;font-weight:600;letter-spacing:-.02em;text-align:center}
.ch-hello-sub{margin:.4rem 0 1.6rem;color:var(--ui-text-tertiary);font-size:1rem;text-align:center}
.ch-welcome-composer{width:100%;max-width:45rem}
.ch-welcome-composer .ch-input{min-height:3.2rem}
.ch-suggestions{display:flex;flex-wrap:wrap;justify-content:center;gap:.5rem;margin-top:1rem;max-width:45rem}
.ch-suggestion{display:inline-flex;align-items:center;gap:.45rem;height:2.25rem;padding:0 .9rem;border-radius:999px;border:1px solid var(--ui-stroke-tertiary);background:transparent;color:var(--ui-text-secondary);font:inherit;font-size:.8125rem;cursor:pointer}
.ch-suggestion:hover{background:var(--ui-control-hover-background);color:var(--ui-text-primary)}
.ch-center{flex:1;display:grid;place-items:center;padding:2rem}
.ch-root.is-narrow .ch-thread{padding:.75rem 1rem 1.5rem;gap:1.3rem}
.ch-root.is-narrow .ch-dock{padding:0 .75rem .4rem}
.ch-root.is-narrow .ch-welcome{padding:1rem 1rem 8vh}
.ch-root.is-narrow .ch-hello{font-size:1.6rem}
.ch-root.is-narrow .ch-bubble{max-width:88%}
.ch-root.is-narrow .ch-actions{opacity:1}
.ch-root.is-narrow .ch-row-more{opacity:1}
@media (hover:none){.ch-actions,.ch-row-more{opacity:1}.ch-md .group\\/code button{opacity:1}}
@media (prefers-reduced-motion: reduce){.ch-typing span,.ch-shimmer{animation:none}.ch-actions{transition:none}}
`

// ---------------------------------------------------------------- landing

function maybeLand() {
  // Open on Chat when the app boots into an empty new chat; never yank someone already elsewhere.
  if (storage?.get('landing', true) === false) return
  const hash = window.location.hash.replace(/^#/, '')

  if ((!hash || hash === '/') && performance.now() < 20_000 && !host.state.activeSessionId.get()) {
    host.navigate(PATH)
  }
}

// ---------------------------------------------------------------- plugin

const LocalizedChatPage = localized(ChatPage)

export default {
  id: ID,
  name: 'Chat',
  description: 'A plain ChatGPT-style chat through the local LiteLLM router, with saved conversations.',
  register(ctx) {
    const DEEP_PATHS = [PATH]
    // A cold load of a deep link can lose a race: until this route registers, the app reads the
    // path as a session id and falls back to "/". Put the deep link back once.
    for (const deep of DEEP_PATHS) {
      if (window.location.hash !== `#${deep}`) {
        continue
      }

      const started = Date.now()
      const watch = setInterval(() => {
        const hash = window.location.hash

        if (hash === '#/' || hash === '') {
          host.navigate(deep)
          clearInterval(watch)
        } else if (hash !== `#${deep}` || Date.now() - started > 15_000) {
          clearInterval(watch)
        }
      }, 200)

      ctx.onDispose(() => clearInterval(watch))
    }

    rest = ctx.rest
    storage = ctx.storage

    const style = document.createElement('style')
    style.dataset.plugin = ID
    style.textContent = CSS
    document.head.appendChild(style)
    ctx.onDispose(() => {
      style.remove()
      rest = null
      storage = null
    })

    ctx.i18n.register({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })
    LOCALE = ctx.i18n.t('loc')

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalizedChatPage) },
      {
        // The sidebar the owner wants: the core destinations first, setup/dev rows out of the way.
        // Lower `order` than other plugins' prefs, so this order wins; hidden rows come back if Chat is disabled.
        id: 'nav-layout',
        area: SIDEBAR_NAV_PREFS_AREA,
        order: 5,
        data: {
          order: [`${ID}:nav`, 'mission-control:nav', 'inbox:nav', 'reminders:nav', 'mission-control:artifacts', 'workshop:nav'],
          hide: ['new-session', 'messaging', 'cron', 'inbox', 'artifacts']
        }
      }
    ])

    // Plain-string labels are read at registration, so they are re-registered when the app language changes.
    const registerLabels = () => ctx.registerMany([
      { id: 'nav', area: SIDEBAR_NAV_AREA, order: 0, data: { codicon: 'comment-discussion', label: tr('Chat'), path: PATH } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'chat.open', label: tr('Open Chat'), keywords: ['chat', 'ask', 'gpt', 'claude', 'question'], run: () => host.navigate(PATH) }
      },
      {
        id: 'new',
        area: PALETTE_AREA,
        data: {
          id: 'chat.new',
          label: tr('Chat: New chat'),
          keywords: ['chat', 'new', 'conversation'],
          run: () => {
            storage?.set('conversation', null)
            host.navigate(PATH)
            setTimeout(() => window.dispatchEvent(new CustomEvent('hermes-chat:new')), 50)
          }
        }
      },
      {
        id: 'landing',
        area: PALETTE_AREA,
        data: {
          id: 'chat.toggleLanding',
          label: tr('Chat: Toggle opening on launch'),
          keywords: ['chat', 'landing', 'home', 'startup'],
          run: () => {
            const next = ctx.storage.get('landing', true) === false
            ctx.storage.set('landing', next)
            host.notify({ kind: 'info', message: next ? tr('The Webapp now opens on Chat.') : tr('The Webapp no longer opens on Chat.') })
          }
        }
      }
    ])

    let disposeLabels = registerLabels()
    ctx.i18n.onLocaleChange(() => {
      LOCALE = ctx.i18n.t('loc')
      disposeLabels()
      disposeLabels = registerLabels()
    })

    maybeLand()
  }
}
