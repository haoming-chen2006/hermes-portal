// Workshop feature "__TITLE__" (ws-__SLUG__). Plain ESM, loaded uncompiled by the Webapp:
// no JSX, only these three imports work. Style with var(--ui-*) theme variables, never raw colors.
// Bilingual: wrap every user-visible string in tr() and add its Simplified Chinese to ZH (see the i18n block).
import { Codicon, host, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS, PALETTE_AREA, useI18n } from '@hermes/plugin-sdk'
import { createElement as h, useState } from 'react'

const PATH = '/ws-__SLUG__'

// ---------------------------------------------------------------- i18n (English + Simplified Chinese)
// Every user-visible string goes through tr('English text') AND gets a ZH entry below: page text,
// button labels, sidebar/palette labels, titles, aria-labels, placeholders, empty states, errors and
// host.notify messages. Never concatenate translated pieces: use tr('{0} of {1} done', a, b).
// Text that comes from the backend or the user is shown as-is.
const ZH = {
  '__TITLE__': '', // ← the Chinese title; an empty or missing entry shows the English
  'Clicked {0} times': '已点击 {0} 次'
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
  const [count, setCount] = useState(0)

  return h('div', { style: { padding: 24, maxWidth: 720, color: 'var(--ui-text-primary)' } },
    h('h1', { style: { fontSize: 20, fontWeight: 600, marginBottom: 12 } }, tr('__TITLE__')),
    h('div', { style: card },
      h('button', { type: 'button', style: btn, onClick: () => setCount(c => c + 1) },
        h(Codicon, { name: 'add' }), tr('Clicked {0} times', count)))
  )
}

export default {
  id: 'ws-__SLUG__',
  name: '__TITLE__',
  register(ctx) {
    // A full page + its sidebar row. Delete what you don't need; other placements:
    //  - status bar chip (with the components, wrapped in localized() like the page):
    //      { id: 'chip', area: STATUSBAR_AREAS.right, order: 200, render: () => h(LocalChip) }
    //  - ⌘K command (with the labels, inside registerLabels):
    //      { id: 'cmd', area: PALETTE_AREA, data: { id: 'ws-__SLUG__.open', label: tr('__TITLE__'), run: () => host.navigate(PATH) } }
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
