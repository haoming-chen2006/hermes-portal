// Stand-in for @hermes/plugin-sdk inside the Workshop smoke harness. It is NOT the real SDK:
// it gives every export a harmless working shape (real React, simple hooks, plain-element
// components) so a feature can be imported, registered, rendered and clicked headlessly.
;(() => {
  const R = window.React
  const h = R.createElement
  const log = (window.__WS_LOG__ = { notify: [], navigate: [], clipboard: [], requests: [], storage: {} })

  const mkAtom = initial => {
    let val = initial
    const subs = new Set()
    return {
      get: () => val,
      set: next => {
        val = next
        subs.forEach(f => f(next))
      },
      subscribe: f => {
        subs.add(f)
        f(val)
        return () => subs.delete(f)
      },
      listen: f => {
        subs.add(f)
        return () => subs.delete(f)
      }
    }
  }

  const stateDefaults = { gateway: 'open', profile: 'default', busy: false, awaitingResponse: false, busyBySession: {}, viewport: { width: 1280, height: 860 } }
  const stateAtoms = new Proxy({}, { get: (t, k) => (t[k] ||= mkAtom(k in stateDefaults ? stateDefaults[k] : null)) })

  // A callable, chainable "anything": property access returns another, calls resolve to undefined.
  const anything = name =>
    new Proxy(function () {}, {
      get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => name : anything(`${name}.${String(k)}`)),
      apply: () => Promise.resolve(undefined)
    })

  const host = new Proxy(
    {
      state: stateAtoms,
      notify: x => log.notify.push(x),
      notifyError: (e, title) => log.notify.push({ kind: 'error', message: `${title || ''} ${e?.message || e}` }),
      navigate: p => log.navigate.push(p),
      onEvent: () => () => {},
      request: async method => {
        log.requests.push(method)
        return {}
      },
      logs: async () => [],
      status: async () => ({})
    },
    { get: (t, k) => (k in t ? t[k] : anything(`host.${String(k)}`)) }
  )

  const useValue = atom => {
    const [v, setV] = R.useState(() => (atom && atom.get ? atom.get() : undefined))
    R.useEffect(() => (atom && atom.listen ? atom.listen(setV) : undefined), [atom])
    return v
  }

  const queryCache = new Map()
  const queryClient = {
    invalidateQueries: () => Promise.resolve(),
    refetchQueries: () => Promise.resolve(),
    setQueryData: (k, v) => queryCache.set(JSON.stringify(k), typeof v === 'function' ? v(queryCache.get(JSON.stringify(k))) : v),
    getQueryData: k => queryCache.get(JSON.stringify(k)),
    fetchQuery: o => Promise.resolve(o.queryFn ? o.queryFn({ queryKey: o.queryKey }) : undefined),
    cancelQueries: () => Promise.resolve(),
    removeQueries: () => {}
  }

  const useQuery = (opts = {}) => {
    const [st, setSt] = R.useState({ data: opts.initialData, error: null, status: 'pending' })
    const run = R.useCallback(() => {
      if (opts.enabled === false || !opts.queryFn) return Promise.resolve()
      return Promise.resolve()
        .then(() => opts.queryFn({ queryKey: opts.queryKey, signal: undefined }))
        .then(
          data => setSt({ data: opts.select ? opts.select(data) : data, error: null, status: 'success' }),
          error => setSt(s => ({ ...s, error, status: 'error' }))
        )
    }, [JSON.stringify(opts.queryKey), opts.enabled])
    R.useEffect(() => {
      run()
    }, [run])
    return {
      ...st,
      isLoading: st.status === 'pending',
      isPending: st.status === 'pending',
      isFetching: false,
      isError: st.status === 'error',
      isSuccess: st.status === 'success',
      refetch: run
    }
  }

  const useMutation = (opts = {}) => {
    const [st, setSt] = R.useState({ data: undefined, error: null, isPending: false })
    const mutateAsync = async vars => {
      setSt(s => ({ ...s, isPending: true }))
      try {
        const data = await opts.mutationFn(vars)
        setSt({ data, error: null, isPending: false })
        opts.onSuccess && opts.onSuccess(data, vars)
        return data
      } catch (error) {
        setSt({ data: undefined, error, isPending: false })
        opts.onError && opts.onError(error, vars)
        throw error
      } finally {
        opts.onSettled && opts.onSettled()
      }
    }
    return { ...st, mutateAsync, mutate: v => mutateAsync(v).catch(() => {}), reset: () => {} }
  }

  const passthrough = tag => props => {
    if (props && props.open === false) return null
    const { children, asChild, ...rest } = props || {}
    if (asChild) return children ?? null
    const safe = {}
    for (const [k, v] of Object.entries(rest)) {
      if (k === 'className' || k === 'style' || k === 'title' || k === 'disabled' || k === 'onClick' || k === 'type' || k.startsWith('aria-') || k.startsWith('data-')) safe[k] = v
    }
    return h(tag, safe, children)
  }

  const components = {
    Button: passthrough('button'),
    Input: props => h('input', { value: props.value, defaultValue: props.defaultValue, onChange: props.onChange, placeholder: props.placeholder }),
    Textarea: props => h('textarea', { value: props.value, defaultValue: props.defaultValue, onChange: props.onChange, placeholder: props.placeholder }),
    Switch: props => h('input', { type: 'checkbox', checked: !!props.checked, onChange: e => props.onCheckedChange && props.onCheckedChange(e.target.checked) }),
    Checkbox: props => h('input', { type: 'checkbox', checked: !!props.checked, onChange: e => props.onCheckedChange && props.onCheckedChange(e.target.checked) }),
    Codicon: props => h('span', { className: `codicon codicon-${props.name || props.icon || ''}` }),
    Badge: passthrough('span'),
    Kbd: passthrough('kbd'),
    Separator: () => h('hr'),
    Skeleton: () => h('div', null, '…'),
    GlyphSpinner: () => h('span', null, '…'),
    Loader: () => h('span', null, '…'),
    StatusDot: () => h('span', null, '•'),
    EmptyState: props => h('div', null, props.title || '', props.description || '', props.children),
    ErrorState: props => h('div', null, props.title || 'Error', String(props.error?.message || props.message || ''), props.children),
    CopyButton: props => h('button', { type: 'button', onClick: () => log.clipboard.push(props.text ?? props.value) }, props.children || 'Copy'),
    ConfirmDialog: props => (props.open ? h('div', null, props.title, props.description) : null),
    SandboxedFrame: () => h('div', null, '[frame]'),
    MessageTextContent: props => h('div', null, props.text || props.content || props.children)
  }

  const constants = {
    PANES_AREA: 'panes',
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav',
    SIDEBAR_NAV_PREFS_AREA: 'sidebarNav.prefs',
    PALETTE_AREA: 'palette',
    KEYBINDS_AREA: 'keybinds',
    THEMES_AREA: 'themes',
    WORKSPACE_PAGE_HEADER_AREA: 'workspace.pageHeader',
    SETTINGS_PLUGINS_AREA: 'settings.plugins',
    TRANSCRIPT_DIRECTIVE_AREA: 'transcript.directives',
    CHAT_EMPTY_AREA: 'chat.empty',
    MODEL_MENU_ROW_AREA: 'modelMenu.row',
    STATUSBAR_AREAS: { left: 'statusBar.left', right: 'statusBar.right' },
    TITLEBAR_AREAS: { center: 'titleBar.center', left: 'titleBar.left', right: 'titleBar.right' },
    KANBAN_CARD_AREAS: { badges: 'kanban.card.badges' }
  }

  const helpers = {
    host,
    useValue,
    useQuery,
    useMutation,
    useQueryClient: () => queryClient,
    queryClient,
    atom: mkAtom,
    computed: (atoms, fn) => {
      const list = Array.isArray(atoms) ? atoms : [atoms]
      const a = mkAtom(fn(...list.map(x => x.get())))
      list.forEach(x => x.listen && x.listen(() => a.set(fn(...list.map(y => y.get())))))
      return a
    },
    cn: (...a) => a.flat(Infinity).filter(Boolean).join(' '),
    haptic: () => {},
    writeClipboardText: t => {
      log.clipboard.push(t)
      return Promise.resolve(true)
    },
    relativeTime: v => String(v ?? ''),
    fmtDateTime: v => String(v ?? ''),
    fmtDayTime: v => String(v ?? ''),
    coarseElapsed: v => String(v ?? ''),
    isSubmitEnter: e => e && e.key === 'Enter' && !e.shiftKey,
    useI18n: () => ({ t: k => k, locale: 'en' }),
    usePluginI18n: () => k => k,
    translateNow: k => k,
    useTheme: () => ({ theme: { name: 'default' }, setTheme: () => {} }),
    icons: new Proxy({}, { get: () => () => h('span', null, '◆') }),
    Contribute: props => props.children ?? null,
    Fragment: R.Fragment
  }

  window.__SDK__ = new Proxy(
    { ...constants, ...helpers, ...components },
    {
      get(t, k) {
        if (k in t) return t[k]
        const name = String(k)
        if (/_AREAS$/.test(name)) return new Proxy({}, { get: (_x, s) => `${name.toLowerCase()}.${String(s)}` })
        if (/_AREA$/.test(name)) return name.toLowerCase()
        if (/^use[A-Z]/.test(name)) return () => ({})
        if (/^[A-Z]/.test(name)) return passthrough('div')
        return () => undefined
      }
    }
  )

  window.__WS_MAKE_CTX__ = (pluginId, contributions) => {
    const disposers = []
    // ctx.i18n like the real one, pinned to the smoke locale ('en'): dot-path keys against the
    // plugin's own bundles, falling back to the key.
    const bundles = {}
    const i18n = {
      register: b => {
        for (const [locale, messages] of Object.entries(b || {})) bundles[locale] = { ...bundles[locale], ...messages }
        return () => {}
      },
      t: (key, ...args) => {
        const hit = String(key).split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), bundles.en)
        return typeof hit === 'function' ? String(hit(...args)) : typeof hit === 'string' ? hit : String(key)
      },
      onLocaleChange: () => () => {},
      registerAppLocale: () => () => {}
    }
    const ns = id => `${pluginId}:${id}`
    const register = c => {
      const entry = { ...c, id: ns(c.id) }
      contributions.push(entry)
      return () => {
        const i = contributions.indexOf(entry)
        if (i >= 0) contributions.splice(i, 1)
      }
    }
    return {
      source: `plugin:${pluginId}`,
      register,
      registerMany: cs => {
        const ds = cs.map(register)
        return () => ds.forEach(d => d())
      },
      registerSettingsPage: () => () => {},
      rest: () => Promise.reject(new Error('workshop features have no ctx.rest namespace; use call() (window.hermesWorkshop)')),
      socket: () => () => {},
      onEvent: () => () => {},
      onDispose: fn => disposers.push(fn),
      setTimeout: (fn, ms) => {
        const t = window.setTimeout(fn, ms)
        return () => window.clearTimeout(t)
      },
      setInterval: (fn, ms) => {
        const t = window.setInterval(fn, Math.max(ms, 1000))
        return () => window.clearInterval(t)
      },
      addEventListener: (target, type, fn, o) => {
        target.addEventListener(type, fn, o)
        return () => target.removeEventListener(type, fn, o)
      },
      os: {
        notify: x => log.notify.push(x),
        openExternal: async u => {
          log.navigate.push(`external:${u}`)
          return true
        },
        revealPath: async () => true,
        writeClipboard: async t => {
          log.clipboard.push(t)
          return true
        }
      },
      pet: { say: () => () => {}, clear: () => {}, visible: false },
      preview: { executeJavaScript: async () => undefined },
      storage: {
        get: (k, d) => (k in log.storage ? log.storage[k] : d),
        set: (k, v) => {
          log.storage[k] = v
        },
        remove: k => {
          delete log.storage[k]
        }
      },
      files: new Proxy({}, { get: () => async () => ({ ok: false, error: 'not available in smoke test' }) }),
      runAction: async () => ({ ok: true }),
      listActions: () => [],
      i18n,
      _dispose: () => disposers.forEach(d => d())
    }
  }
})()
