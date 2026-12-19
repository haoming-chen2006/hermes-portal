// Workshop smoke render: import a feature's plugin.js in headless Chromium against a stub SDK,
// run register(ctx), render every contribution, click its buttons, run palette commands, and
// call the feature's REAL backend actions. Prints one JSON line: { errors, warnings, ... }.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const here = dirname(fileURLToPath(import.meta.url))
const argv = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith('--') ? [...acc, [v.slice(2), a[i + 1]]] : acc), [])
)
const { dir, slug, out, python, runner } = argv
const owner = argv.owner || 'the user'
const pluginId = `ws-${slug}`
const errors = []
const warnings = []
const calls = []

let browser
const done = async extra => {
  if (browser) await browser.close().catch(() => {})
  process.stdout.write(`\n${JSON.stringify({ errors, warnings, calls, ...extra })}\n`)
  process.exit(0)
}

// --- the same import rewrite idea as the real loader, but onto harness globals
function rewrite(src) {
  const globals = { '@hermes/plugin-sdk': 'window.__SDK__', react: 'window.React', 'react/jsx-runtime': 'window.__JSX__' }
  return src.replace(/import\s+([\s\S]*?)\s+from\s*(['"])([^'"]+)\2;?/g, (whole, clause, _q, spec) => {
    const g = globals[spec]
    if (!g) return whole
    const parts = []
    let rest = clause.trim()
    const ns = rest.match(/^\*\s+as\s+([\w$]+)$/)
    if (ns) return `const ${ns[1]} = ${g};`
    const braces = rest.match(/\{([\s\S]*)\}/)
    const named = braces ? braces[1] : ''
    rest = rest.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim()
    if (rest) parts.push(`const ${rest} = ${g}.default || ${g};`)
    if (named.trim()) {
      const binds = named
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/^type\s+/, '').replace(/\s+as\s+/, ': '))
      parts.push(`const { ${binds.join(', ')} } = ${g};`)
    }
    return parts.join(' ')
  })
}

function runAction(action, args) {
  return new Promise(resolve => {
    const p = spawn(python, ['-I', runner, join(dir, 'backend.py')], { cwd: dir })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => p.kill('SIGKILL'), 30_000)
    p.stdout.on('data', d => (stdout += d))
    p.stderr.on('data', d => (stderr += d))
    p.on('close', () => {
      clearTimeout(timer)
      const last = stdout.trim().split('\n').pop() || ''
      try {
        resolve(JSON.parse(last))
      } catch {
        resolve({ ok: false, error: stderr.slice(-400) || 'backend produced no JSON (timeout?)' })
      }
    })
    p.stdin.end(JSON.stringify({ action, args }))
  })
}

try {
  const source = readFileSync(join(dir, 'plugin.js'), 'utf8')
  try {
    browser = await chromium.launch({ executablePath: argv.chromium, headless: true })
  } catch (e) {
    // A host without a runnable browser (missing system libraries) still gets the static gate.
    warnings.push(`smoke render skipped: Chromium could not start on this host (${String(e && e.message).match(/error while loading shared libraries: [^\n]*/)?.[0] || String(e && e.message).split('\n')[0]})`)
    await done({ stage: 'launch' })
  }
  const page = await browser.newPage({ viewport: { width: 1180, height: 860 } })
  page.on('pageerror', e => errors.push(`uncaught error: ${e.message}`))
  page.on('console', m => {
    if (m.type() === 'error' && !/favicon|Download the React DevTools|react_stack_bottom_frame|^%o|The above error occurred/.test(m.text())) errors.push(`console error: ${m.text().slice(0, 400)}`)
  })
  await page.exposeFunction('__wsCall', async (s, action, args) => {
    if (s !== slug) return { ok: false, error: `feature called another feature's backend (${s})` }
    const res = await runAction(action, args)
    calls.push({ action, ok: !!res.ok, error: res.ok ? undefined : res.error, sample: res.ok ? JSON.stringify(res.result).slice(0, 300) : undefined })
    if (!res.ok) errors.push(`backend action ${action} failed: ${res.error}`)
    return res
  })
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>
      :root{--ui-text-primary:#e8e8e8;--ui-text-secondary:#bbb;--ui-text-tertiary:#999;--ui-text-quaternary:#777;--ui-accent:#7aa2f7;--ui-red:#f7768e;
      --ui-stroke-secondary:#444;--ui-stroke-tertiary:#333;--ui-bg-quaternary:#2a2a2e;--ui-widget-surface-background:#1f1f23;--ui-bg-elevated:#26262b}
      body{margin:0;background:#18181b;color:var(--ui-text-primary);font:14px system-ui,sans-serif}
      section{border-bottom:1px dashed #333;padding:8px} section>h6{margin:0 0 6px;color:#888;font:11px monospace}
    </style></head><body><div id="root"></div></body></html>`
  )
  await page.addScriptTag({ path: join(here, 'vendor.js') })
  await page.addScriptTag({ path: join(here, 'sdk-shim.js') })
  await page.evaluate(() => {
    window.hermesWorkshop = {
      call: async (s, action, args = {}) => {
        const res = await window.__wsCall(s, action, args)
        if (!res.ok) throw new Error(res.error)
        return res.result
      }
    }
  })

  const loaded = await page.evaluate(
    async ({ code, pluginId }) => {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      let mod
      try {
        mod = await import(url)
      } catch (e) {
        return { error: `module failed to evaluate: ${e && e.message}` }
      }
      const plugin = mod.default
      if (!plugin || typeof plugin !== 'object') return { error: 'no default export object' }
      if (plugin.id !== pluginId) return { error: `default export id is ${JSON.stringify(plugin.id)}, expected ${pluginId}` }
      if (typeof plugin.register !== 'function') return { error: 'default export has no register(ctx) function' }
      const contributions = (window.__WS_CONTRIBS__ = [])
      const ctx = window.__WS_MAKE_CTX__(pluginId, contributions)
      try {
        plugin.register(ctx)
      } catch (e) {
        return { error: `register(ctx) threw: ${e && e.message}` }
      }
      const R = window.React
      class Boundary extends R.Component {
        constructor(p) {
          super(p)
          this.state = { err: null }
        }
        static getDerivedStateFromError(err) {
          return { err }
        }
        componentDidCatch(err) {
          ;(window.__WS_RENDER_ERRORS__ ||= []).push(`${this.props.cid}: ${err && err.message}`)
        }
        render() {
          return this.state.err ? R.createElement('div', null, `render error: ${this.state.err.message}`) : this.props.children
        }
      }
      const root = document.getElementById('root')
      const summary = []
      for (const c of contributions) {
        summary.push({ id: c.id, area: c.area, data: c.data && JSON.parse(JSON.stringify(c.data, (k, v) => (typeof v === 'function' ? '[fn]' : v))) })
        if (typeof c.render !== 'function') continue
        const sec = document.createElement('section')
        sec.dataset.cid = c.id
        sec.innerHTML = `<h6>${c.area} · ${c.id}</h6>`
        const mount = document.createElement('div')
        mount.className = 'mount'
        sec.appendChild(mount)
        root.appendChild(sec)
        try {
          window.ReactDOMClient.createRoot(mount).render(R.createElement(Boundary, { cid: c.id }, R.createElement(() => c.render())))
        } catch (e) {
          ;(window.__WS_RENDER_ERRORS__ ||= []).push(`${c.id}: ${e && e.message}`)
        }
      }
      window.addEventListener('unhandledrejection', ev => (window.__WS_REJECTIONS__ ||= []).push(String(ev.reason && ev.reason.message || ev.reason)))
      return { contributions: summary }
    },
    { code: rewrite(source), pluginId }
  )
  if (loaded.error) {
    errors.push(loaded.error)
    await done({ stage: 'load' })
  }

  const contribs = loaded.contributions
  const visibleAreas = ['routes', 'sidebar.nav', 'statusBar.left', 'statusBar.right', 'palette', 'panes', 'titleBar.left', 'titleBar.center', 'titleBar.right', 'workspace.pageHeader', 'chat.empty']
  if (!contribs.some(c => visibleAreas.includes(c.area))) errors.push(`the feature registers nothing ${owner} can see (no route/sidebar/status bar/palette/pane)`)
  const routes = new Set(contribs.filter(c => c.area === 'routes').map(c => c.data && c.data.path))
  for (const nav of contribs.filter(c => c.area === 'sidebar.nav')) {
    if (!nav.data || !nav.data.path || !nav.data.label) errors.push(`sidebar row ${nav.id} needs data.path and data.label`)
    else if (!routes.has(nav.data.path)) errors.push(`sidebar row ${nav.id} points at ${nav.data.path}, but no route registers that path`)
  }
  for (const r of contribs.filter(c => c.area === 'routes')) {
    const p = r.data && r.data.path
    if (!p || !p.startsWith(`/${pluginId}`)) warnings.push(`route ${p} should live under /${pluginId} to avoid clashing with core pages`)
  }

  await page.waitForTimeout(2500)

  // Click buttons a user would click (bounded), letting effects and backend calls settle.
  const buttons = page.locator('section .mount button:not([disabled])')
  const n = Math.min(await buttons.count(), 6)
  const clicked = []
  for (let i = 0; i < n; i++) {
    const b = buttons.nth(i)
    const label = ((await b.innerText().catch(() => '')) || (await b.getAttribute('aria-label').catch(() => '')) || `button ${i}`).trim().slice(0, 60)
    await b.click({ timeout: 3000 }).catch(e => warnings.push(`could not click "${label}": ${e.message.split('\n')[0]}`))
    clicked.push(label)
    await page.waitForTimeout(1500)
  }
  // Palette commands run their handler directly.
  const ran = await page.evaluate(async () => {
    const out = []
    for (const c of window.__WS_CONTRIBS__.filter(x => x.area === 'palette' && x.data && typeof x.data.run === 'function')) {
      try {
        await c.data.run()
        out.push(c.data.label || c.id)
      } catch (e) {
        ;(window.__WS_RENDER_ERRORS__ ||= []).push(`palette ${c.id}: ${e && e.message}`)
      }
    }
    return out
  })
  await page.waitForTimeout(1500)

  const state = await page.evaluate(() => ({
    renderErrors: window.__WS_RENDER_ERRORS__ || [],
    rejections: window.__WS_REJECTIONS__ || [],
    log: window.__WS_LOG__,
    text: [...document.querySelectorAll('section')].map(s => ({ id: s.dataset.cid, text: s.innerText.replace(/\s+/g, ' ').slice(0, 400) }))
  }))
  for (const e of state.renderErrors) errors.push(`render error in ${e}`)
  for (const r of state.rejections) errors.push(`unhandled promise rejection: ${r}`)
  for (const n of state.log.notify) if (n && n.kind === 'error') warnings.push(`error toast shown: ${String(n.message).slice(0, 200)}`)
  for (const s of state.text) if (/render error:/.test(s.text)) errors.push(`${s.id} rendered an error: ${s.text.slice(0, 200)}`)
  await page.screenshot({ path: join(out, 'smoke.png'), fullPage: true })
  await done({ stage: 'done', contributions: contribs, clicked, palette: ran, rendered: state.text, clipboard: state.log.clipboard, navigate: state.log.navigate, notify: state.log.notify })
} catch (e) {
  errors.push(`harness failure: ${e && e.message}`)
  await done({ stage: 'harness' })
}
