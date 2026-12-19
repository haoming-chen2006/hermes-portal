// Workshop feature "__TITLE__" (ws-__SLUG__) with a backend (backend.py beside this file).
// Plain ESM, loaded uncompiled by the Webapp: no JSX, only these three imports work.
// Style with var(--ui-*) theme variables, never raw colors. Never call fetch(): use call().
// Bilingual: wrap every user-visible string in tr() and add its Simplified Chinese to ZH (see the i18n block).
import { Codicon, host, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS, PALETTE_AREA, useI18n } from '@hermes/plugin-sdk'
import { createElement as h, useCallback, useEffect, useState } from 'react'

const SLUG = '__SLUG__'
const PATH = '/ws-__SLUG__'

// ---------------------------------------------------------------- i18n (English + Simplified Chinese)
// Every user-visible string goes through tr('English text') AND gets a ZH entry below: page text,
// button labels, sidebar/palette labels, titles, aria-labels, placeholders, empty states, errors and
// host.notify messages. Never concatenate translated pieces: use tr('{0} of {1} done', a, b).
// Text that comes from the backend or the user is shown as-is.
const ZH = {
  '__TITLE__': '', // ← the Chinese title; an empty or missing entry shows the English
  'Turn on the Workshop plugin to use this feature': '请先开启工坊插件再使用此功能',
  'Loading…': '加载中…',
  Refresh: '刷新'
}
let LOCALE = 'en'
const isZh = () => String(LOCALE).toLowerCase().startsWith('zh')
/** Translate an English UI string; `{0}`, `{1}` are filled from args. */
const tr = (s, ...args) => {
  let out = (isZh() && ZH[s]) || s
  args.forEach((a, i) => { out = out.replaceAll(`{${i}}`, String(a)) })
  return out
}
/** Wrap every registered component: tracks the app language and remounts on a switch. */
const localized = Component => props => {
  const { locale } = useI18n()
  LOCALE = locale
  return h(Component, { ...props, key: locale })
}

// Runs ACTIONS[action](args) in backend.py on the Hermes host (out of process, 30 s cap).
const call = (action, args = {}) =>
  window.hermesWorkshop
    ? window.hermesWorkshop.call(SLUG, action, args)
    : Promise.reject(new Error(tr('Turn on the Workshop plugin to use this feature')))

const card = {
  border: '1px solid var(--ui-stroke-secondary)',
  borderRadius: 10,
  padding: '14px 16px',
  background: 'var(--ui-widget-surface-background)'
}
const btn = {
  display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8, cursor: 'pointer',
  border: '1px solid var(--ui-stroke-secondary)', background: 'var(--ui-bg-quaternary)', color: 'var(--ui-text-primary)'
}

function Page() {
  const [state, setState] = useState({ loading: true, data: null, error: null })

  const load = useCallback(() => {
    setState(s => ({ ...s, loading: true, error: null }))
    call('hello', { name: '__OWNER__' })
      .then(data => setState({ loading: false, data, error: null }))
      .catch(err => setState({ loading: false, data: null, error: String(err?.message || err) }))
  }, [])

  useEffect(load, [load])

  return h('div', { style: { padding: 24, maxWidth: 720, color: 'var(--ui-text-primary)' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 } },
      h('h1', { style: { fontSize: 20, fontWeight: 600, flex: 1 } }, tr('__TITLE__')),
      h('button', { type: 'button', style: btn, onClick: load, disabled: state.loading },
        h(Codicon, { name: 'refresh' }), state.loading ? tr('Loading…') : tr('Refresh'))),
    h('div', { style: card },
      state.error
        ? h('div', { style: { color: 'var(--ui-red)' } }, state.error)
        : h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 13 } }, state.data ? JSON.stringify(state.data, null, 2) : '…'))
  )
}

export default {
  id: 'ws-__SLUG__',
  name: '__TITLE__',
  register(ctx) {
    const LocalPage = localized(Page)
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalPage) }
    ])
    // Labels given as plain strings are read once, so they are registered again when the language changes.
    ctx.i18n.register({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })
    const registerLabels = () => {
      LOCALE = ctx.i18n.t('loc')
      return ctx.registerMany([
        { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: tr('__TITLE__'), codicon: 'sparkle' } }
      ])
    }
    let disposeLabels = registerLabels()
    ctx.i18n.onLocaleChange(() => {
      disposeLabels()
      disposeLabels = registerLabels()
    })
  }
}
