/**
 * Studio — opens StudyHelper artifacts on the spot, anywhere in the Webapp.
 *
 * Runtime ESM plugin (no build step), loaded from ~/.hermes/desktop-plugins/studio/plugin.js, which
 * links to this directory. Agents publish with ~/.hermes/plugins/studio/bin/studio.py and post the
 * link it prints (…/api/plugins/studio/a/<id>). One capture-phase document click listener catches
 * those links in every surface — Projects chats, core sessions, Chat, the Artifacts page — and opens
 * the artifact in a large dialog instead of a new tab:
 *   page  → the SDK's SandboxedFrame (opaque origin, scripts on; the server adds a CSP sandbox too)
 *   video → a native <video> player
 * X, Esc (also when focus is inside the page: the served page posts an escape message) or a click
 * on the backdrop closes it; "New tab" opens the same link standalone. Cmd/Ctrl/Shift/middle-click
 * keep the browser default, and links to another Hermes host open in a new tab.
 */

import {
  Codicon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  SandboxedFrame,
  STATUSBAR_AREAS,
  useI18n
} from '@hermes/plugin-sdk'
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react'

const ID = 'studio'
const PREFIX = '/api/plugins/studio'
const LINK_RE = /^\/api\/plugins\/studio\/a\/([a-z0-9][a-z0-9-]{2,80})\/?$/
const FRAME_SANDBOX = 'allow-scripts allow-forms allow-downloads allow-pointer-lock'

let rest = null

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  'Could not load this artifact.': '无法加载这个产物。',
  'v{0} of {1}': 'v{0}（共 {1} 版）',
  'Loading…': '加载中…',
  'Narrated video': '讲解视频',
  'Interactive page': '互动页面',
  Reload: '重新加载',
  'Open in a new tab': '在新标签页中打开',
  'New tab': '新标签页'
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

// ---------------------------------------------------------------- open-state store

let current = null
let hosts = 0
const listeners = new Set()
const store = {
  get: () => current,
  set: next => {
    current = next
    listeners.forEach(fn => fn())
  },
  subscribe: fn => {
    listeners.add(fn)

    return () => listeners.delete(fn)
  }
}

function studioTarget(href, base = location.href) {
  if (!href) return null
  let url
  try {
    url = new URL(href, base)
  } catch {
    return null
  }
  const m = url.pathname.match(LINK_RE)
  if (!m) return null
  const v = Number.parseInt(url.searchParams.get('v') || '', 10)

  return { id: m[1], v: Number.isFinite(v) && v > 0 ? v : null, href: url.href, sameOrigin: url.origin === location.origin }
}

function onDocumentClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = event.composedPath().find(n => n instanceof HTMLAnchorElement && n.hasAttribute('href'))
  if (!anchor || anchor.hasAttribute('data-studio-passthrough')) return
  const target = studioTarget(anchor.getAttribute('href'))
  // Another host's artifact needs that host's sign-in: let the browser open it in a tab.
  if (!target || !target.sameOrigin || hosts === 0) return
  event.preventDefault()
  event.stopImmediatePropagation()
  store.set({ ...target, title: (anchor.textContent || '').replace(/^\s*[▶✦]\s*(Watch|Open|观看|打开)[:：]\s*/u, '').trim() })
}

// ---------------------------------------------------------------- overlay

const versionQuery = v => (v ? `?v=${v}` : '')

function Viewer({ target }) {
  const [meta, setMeta] = useState(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const frame = useRef(null)

  useEffect(() => {
    let live = true
    setMeta(null)
    setError('')
    rest(`/meta/${target.id}`)
      .then(m => live && setMeta(m))
      .catch(err => live && setError(String(err?.message || err).replace(/^\d{3}:\s*/, '') || tr('Could not load this artifact.')))

    return () => {
      live = false
    }
  }, [target.id])

  useEffect(() => {
    const onMessage = event => {
      if (event.data?.type === 'hermes-studio-escape' && frame.current && event.source === frame.current.contentWindow) {
        store.set(null)
      }
    }
    window.addEventListener('message', onMessage)

    return () => window.removeEventListener('message', onMessage)
  }, [])

  const title = meta?.title || target.title || 'Studio'
  const link = `${location.origin}${PREFIX}/a/${target.id}${versionQuery(target.v)}`
  const shownVersion = meta ? target.v || meta.version : 0
  const versionLabel = !meta ? '' : meta.version > 1 ? tr('v{0} of {1}', shownVersion, meta.version) : `v${shownVersion}`

  let body
  if (error) {
    body = h('div', { className: 'studio-empty', role: 'alert' }, h(Codicon, { name: 'warning' }), error)
  } else if (!meta) {
    body = h('div', { className: 'studio-empty', role: 'status' }, tr('Loading…'))
  } else if (meta.kind === 'video') {
    body = h('div', { className: 'studio-video' },
      h('video', { key: reload, src: `${PREFIX}/raw/${target.id}${versionQuery(target.v)}`, controls: true, autoPlay: true, playsInline: true, preload: 'auto', 'data-testid': 'studio-video' }))
  } else {
    body = h(SandboxedFrame, { key: reload, ref: frame, src: link, title, sandbox: FRAME_SANDBOX, className: 'studio-frame' })
  }

  return h('div', { className: 'studio-shell', 'data-testid': 'studio-overlay' },
    h('div', { className: 'studio-bar' },
      h(Codicon, { name: meta?.kind === 'video' ? 'play-circle' : 'sparkle', className: 'studio-icon' }),
      h(DialogTitle, { className: 'studio-title' }, title),
      versionLabel ? h('span', { className: 'studio-badge' }, versionLabel) : null,
      h(DialogDescription, { className: 'studio-sr' }, tr(meta?.kind === 'video' ? 'Narrated video' : 'Interactive page')),
      h('span', { className: 'studio-spacer' }),
      h('button', { type: 'button', className: 'studio-btn', onClick: () => setReload(n => n + 1), title: tr('Reload') }, h(Codicon, { name: 'refresh' })),
      h('a', { className: 'studio-btn', href: link, target: '_blank', rel: 'noopener noreferrer', 'data-studio-passthrough': '', title: tr('Open in a new tab') },
        h(Codicon, { name: 'link-external' }), h('span', null, tr('New tab'))),
      h('span', { className: 'studio-close-gap' })),
    h('div', { className: 'studio-body' }, body))
}

function StudioHost() {
  const target = useSyncExternalStore(store.subscribe, store.get)

  useEffect(() => {
    hosts += 1

    return () => {
      hosts -= 1
    }
  }, [])

  return h(Dialog, { open: Boolean(target), onOpenChange: open => !open && store.set(null) },
    target ? h(DialogContent, { className: 'studio-dialog', bodyClassName: 'studio-dialog-body', 'aria-describedby': undefined }, h(Viewer, { target })) : null)
}

// ---------------------------------------------------------------- styles

const CSS = `
a[href*="/api/plugins/studio/a/"]:not([data-studio-passthrough]){display:inline-flex;align-items:center;gap:.45em;padding:.4em .8em;margin:.2em 0;border-radius:10px;border:1px solid var(--ui-stroke-secondary);background:var(--ui-widget-surface-background, var(--ui-bg-quaternary));color:var(--ui-text-primary);text-decoration:none;font-weight:500;line-height:1.3;cursor:pointer;transition:background .12s,border-color .12s}
a[href*="/api/plugins/studio/a/"]:not([data-studio-passthrough]):hover{background:var(--ui-row-hover-background);border-color:var(--ui-accent)}
a[href*="/api/plugins/studio/a/"]:not([data-studio-passthrough]) img{display:none}
.studio-dialog{width:min(1280px,96vw)!important;max-width:none!important;height:min(900px,92vh)!important;max-height:none!important;padding:0!important;overflow:hidden}
.studio-dialog-body{padding:0!important;height:100%;overflow:hidden!important}
.studio-shell{display:flex;flex-direction:column;height:100%;min-height:0}
.studio-bar{display:flex;align-items:center;gap:.5rem;padding:.55rem .75rem;border-bottom:1px solid var(--ui-stroke-tertiary);min-height:2.75rem}
.studio-icon{color:var(--ui-accent);flex:none}
.studio-title{font-size:.9rem;font-weight:600;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.studio-badge{font-size:.68rem;color:var(--ui-text-tertiary);border:1px solid var(--ui-stroke-tertiary);border-radius:999px;padding:.05rem .45rem;flex:none}
.studio-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.studio-spacer{flex:1}
.studio-btn{display:inline-flex;align-items:center;gap:.3rem;height:1.75rem;padding:0 .55rem;border-radius:7px;border:1px solid var(--ui-stroke-tertiary);background:transparent;color:var(--ui-text-secondary);font-size:.75rem;text-decoration:none;cursor:pointer;flex:none}
.studio-btn:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.studio-close-gap{width:1.9rem;flex:none}
.studio-body{flex:1;min-height:0;position:relative;background:#fff}
.studio-frame{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff}
.studio-video{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#08080b}
.studio-video video{max-width:100%;max-height:100%;outline:none}
.studio-empty{display:flex;gap:.5rem;align-items:center;justify-content:center;height:100%;color:var(--ui-text-tertiary);background:var(--ui-bg-primary, transparent)}
@media (max-width:640px){.studio-dialog{width:100vw!important;height:100dvh!important;border-radius:0!important}.studio-btn span{display:none}}
`

// ---------------------------------------------------------------- plugin

export default {
  id: ID,
  name: 'Studio',
  description: 'Opens StudyHelper interactive pages and narrated videos on the spot: click a Studio link anywhere, Esc to close.',
  register(ctx) {
    rest = ctx.rest

    const style = document.createElement('style')
    style.dataset.plugin = ID
    style.textContent = CSS
    document.head.appendChild(style)
    ctx.onDispose(() => {
      style.remove()
      store.set(null)
    })

    ctx.addEventListener(document, 'click', onDocumentClick, true)
    const LocalStudioHost = localized(StudioHost)
    ctx.register({ id: 'host', area: STATUSBAR_AREAS.right, order: 999, render: () => h(LocalStudioHost) })
  }
}
