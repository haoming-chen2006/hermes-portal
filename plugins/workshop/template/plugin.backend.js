// Workshop feature "__TITLE__" (ws-__SLUG__) with a backend (backend.py beside this file).
// Plain ESM, loaded uncompiled by the Webapp: no JSX, only these three imports work.
// Style with var(--ui-*) theme variables, never raw colors. Never call fetch(): use call().
import { Codicon, host, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS, PALETTE_AREA } from '@hermes/plugin-sdk'
import { createElement as h, useCallback, useEffect, useState } from 'react'

const SLUG = '__SLUG__'
const PATH = '/ws-__SLUG__'

// Runs ACTIONS[action](args) in backend.py on the Hermes host (out of process, 30 s cap).
const call = (action, args = {}) =>
  window.hermesWorkshop
    ? window.hermesWorkshop.call(SLUG, action, args)
    : Promise.reject(new Error('Turn on the Workshop plugin to use this feature'))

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
    call('hello', { name: 'Haoming' })
      .then(data => setState({ loading: false, data, error: null }))
      .catch(err => setState({ loading: false, data: null, error: String(err?.message || err) }))
  }, [])

  useEffect(load, [load])

  return h('div', { style: { padding: 24, maxWidth: 720, color: 'var(--ui-text-primary)' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 } },
      h('h1', { style: { fontSize: 20, fontWeight: 600, flex: 1 } }, '__TITLE__'),
      h('button', { type: 'button', style: btn, onClick: load, disabled: state.loading },
        h(Codicon, { name: 'refresh' }), state.loading ? 'Loading…' : 'Refresh')),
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
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(Page) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: '__TITLE__', codicon: 'sparkle' } }
    ])
  }
}
