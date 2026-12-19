/**
 * Voice — the Webapp half of the phone plugin.
 *
 * Runtime ESM plugin (no build step): loaded from ~/.hermes/desktop-plugins/phone/plugin.js, which links
 * to this directory. The voice UI itself is the standalone app shell served by Hermes from the plugin's
 * dashboard/app/ folder (/dashboard-plugins/phone/app/index.html) — the same page the iPhone home-screen
 * icon and the Siri shortcut open. Here we only:
 *   - route #/voice → that page in a frame (desktop), or straight to it on a phone-sized screen;
 *   - add a "Voice" sidebar row, a status-bar mic button and palette commands.
 */

import { Codicon, host, PALETTE_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS, Tip, useI18n } from '@hermes/plugin-sdk'
import { createElement as h, useEffect, useRef } from 'react'

const ID = 'phone'
const PATH = '/voice'
const APP = '/dashboard-plugins/phone/app/index.html'

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  'Hermes Voice': 'Hermes 语音',
  'Talk to Hermes (Voice)': '和 Hermes 说话（语音）',
  'Talk to Hermes': '和 Hermes 说话',
  Voice: '语音',
  'Voice: Talk to Hermes': '语音：和 Hermes 说话',
  'Voice: Open in its own window': '语音：在独立窗口中打开'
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
// The voice app is its own page with its own language setting; `lang` hands it the Webapp's locale
// (it ranks below a choice saved in the app itself).
const appLang = () => (isZh() ? 'zh' : 'en')

const isPhone = () => window.matchMedia('(max-width: 700px)').matches || window.matchMedia('(pointer: coarse) and (max-width: 900px)').matches

function VoicePage() {
  const frame = useRef(null)

  useEffect(() => {
    if (isPhone()) window.location.assign(APP)
  }, [])

  if (isPhone()) return h('div', { className: 'pv-root' })

  return h(
    'div',
    { className: 'pv-root' },
    h('iframe', {
      ref: frame,
      allow: 'microphone; autoplay; screen-wake-lock; clipboard-write',
      className: 'pv-frame',
      src: `${APP}?embed=1&lang=${appLang()}`,
      title: tr('Hermes Voice')
    })
  )
}

function StatusMic() {
  return h(
    Tip,
    { label: tr('Talk to Hermes (Voice)') },
    h(
      'button',
      {
        'aria-label': tr('Talk to Hermes'),
        className: 'pv-statusmic',
        onClick: () => (isPhone() ? window.location.assign(`${APP}?talk=1`) : host.navigate(PATH)),
        type: 'button'
      },
      h(Codicon, { name: 'mic', size: '0.75rem' }),
      h('span', null, tr('Voice'))
    )
  )
}

const CSS = `
.pv-root{height:100%;min-height:0;display:flex;background:var(--ui-surface-primary, transparent)}
.pv-frame{flex:1;width:100%;height:100%;border:0;display:block;background:transparent}
.pv-statusmic{display:inline-flex;align-items:center;gap:.3rem;height:100%;padding:0 .45rem;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;border-radius:.25rem}
.pv-statusmic:hover{background:var(--ui-fill-secondary, rgba(127,127,127,.12))}
`

export default {
  id: ID,
  name: 'Voice',
  description: 'Talk to the phone-manager agent and hear it answer (phone + desktop).',
  register(ctx) {
    const style = document.createElement('style')
    style.dataset.plugin = ID
    style.textContent = CSS
    document.head.appendChild(style)
    ctx.onDispose(() => style.remove())

    // A cold load of /#/voice can lose a race: until this route registers, the app reads "/voice"
    // as a session id, fails to resume it and falls back to "/". Put the deep link back once.
    if (window.location.hash === `#${PATH}`) {
      const started = Date.now()
      const watch = setInterval(() => {
        const hash = window.location.hash
        if (hash === '#/' || hash === '') {
          host.navigate(PATH)
          clearInterval(watch)
        } else if (hash !== `#${PATH}` || Date.now() - started > 15_000) {
          clearInterval(watch)
        }
      }, 200)
      ctx.onDispose(() => clearInterval(watch))
    }

    const LocalVoicePage = localized(VoicePage)
    const LocalStatusMic = localized(StatusMic)
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalVoicePage) },
      { id: 'statusmic', area: STATUSBAR_AREAS.left, order: 1, render: () => h(LocalStatusMic) }
    ])

    // Plain-string labels are read at registration, so they are re-registered when the app language changes.
    ctx.i18n.register({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })
    const registerLabels = () => {
      LOCALE = ctx.i18n.t('loc')
      return ctx.registerMany([
        { id: 'nav', area: SIDEBAR_NAV_AREA, order: 1, data: { codicon: 'mic', label: tr('Voice'), path: PATH } },
        {
          id: 'open',
          area: PALETTE_AREA,
          data: { id: 'phone.open', label: tr('Voice: Talk to Hermes'), keywords: ['voice', 'talk', 'speak', 'phone', 'mic', 'siri', '语音', '说话'], run: () => host.navigate(PATH) }
        },
        {
          id: 'window',
          area: PALETTE_AREA,
          data: {
            id: 'phone.window',
            label: tr('Voice: Open in its own window'),
            keywords: ['voice', 'window', 'popup', '语音', '窗口'],
            run: () => window.open(`${APP}?talk=1&lang=${appLang()}`, 'hermes-voice', 'popup,width=440,height=820')
          }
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
