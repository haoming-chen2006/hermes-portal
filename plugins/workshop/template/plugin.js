// Workshop feature "__TITLE__" (ws-__SLUG__). Plain ESM, loaded uncompiled by the Webapp:
// no JSX, only these three imports work. Style with var(--ui-*) theme variables, never raw colors.
import { Codicon, host, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS, PALETTE_AREA } from '@hermes/plugin-sdk'
import { createElement as h, useState } from 'react'

const PATH = '/ws-__SLUG__'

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
    h('h1', { style: { fontSize: 20, fontWeight: 600, marginBottom: 12 } }, '__TITLE__'),
    h('div', { style: card },
      h('button', { type: 'button', style: btn, onClick: () => setCount(c => c + 1) },
        h(Codicon, { name: 'add' }), 'Clicked ', String(count), ' times'))
  )
}

export default {
  id: 'ws-__SLUG__',
  name: '__TITLE__',
  register(ctx) {
    ctx.registerMany([
      // A full page + its sidebar row. Delete what you don't need; other placements:
      //  - status bar chip: { id: 'chip', area: STATUSBAR_AREAS.right, order: 200, render: () => h('button', {...}) }
      //  - ⌘K command:      { id: 'cmd', area: PALETTE_AREA, data: { id: 'ws-__SLUG__.open', label: '__TITLE__', run: () => host.navigate(PATH) } }
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(Page) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: '__TITLE__', codicon: 'sparkle' } }
    ])
  }
}
