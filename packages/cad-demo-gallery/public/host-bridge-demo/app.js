;(() => {
  const CHANNEL = 'mlightcad-html-viewer'
  const VERSION = 1
  const LOG_LIMIT = 200

  const iframe = document.getElementById('viewer')
  const missingEl = document.getElementById('missing')
  const rail = document.getElementById('rail')
  const layersEl = document.getElementById('layers')
  const featuresEl = document.getElementById('features')
  const layoutSelect = document.getElementById('layout-select')
  const localeSelect = document.getElementById('locale-select')
  const lifecycleEl = document.getElementById('lifecycle')
  const lifecycleLabel = document.getElementById('lifecycle-label')
  const stripMsg = document.getElementById('strip-msg')
  const logBody = document.getElementById('log-body')
  const logDock = document.getElementById('log-dock')
  const logStreams = document.getElementById('log-streams')
  const cameraStateEl = document.getElementById('camera-state')
  const cameraReportEl = document.getElementById('camera-report')
  const cursorReportEl = document.getElementById('cursor-report')
  const chromeEffectiveEl = document.getElementById('chrome-effective')
  const bgReadout = document.getElementById('bg-readout')
  const bgColor = document.getElementById('bg-color')
  const polarReadout = document.getElementById('polar-readout')
  const polarAngle = document.getElementById('polar-angle')
  const orbitHint = document.getElementById('orbit-hint')
  const touchNavReadout = document.getElementById('touch-nav-readout')
  const touchNavHint = document.getElementById('touch-nav-hint')
  const touchOneSeg = document.getElementById('touch-one-finger')
  const touchTwoSeg = document.getElementById('touch-two-finger')
  const touchPresetDefault = document.getElementById('touch-preset-default')
  const touchPresetMobile = document.getElementById('touch-preset-mobile')
  const zoomStep = document.getElementById('zoom-step')

  const DEFAULT_VIEWER = '../self-contained-html/canteen-bridge.html'
  const viewerSourceSelect = document.getElementById('viewer-source')
  const viewerUrlForm = document.getElementById('form-viewer-url')
  const viewerUrlInput = document.getElementById('viewer-url')
  const viewerFileInput = document.getElementById('viewer-file')
  const viewerFileHint = document.getElementById('viewer-file-hint')
  const viewerCurrentRow = document.getElementById('viewer-current-row')
  const viewerSourceReadout = document.getElementById('viewer-source-readout')
  const viewerDocTitle = document.getElementById('viewer-doc-title')
  const viewerReload = document.getElementById('viewer-reload')
  const viewerChooseFile = document.getElementById('viewer-choose-file')
  const viewerParentOriginEl = document.getElementById('viewer-parent-origin')
  let viewerSourceMode = 'default'

  let bridgeUrl = new URL(DEFAULT_VIEWER, location.href)
  let viewerOrigin = bridgeUrl.origin
  let serial = 0
  let ready = false
  let state = null
  let syncing = false
  let streamLogCount = 0
  /** One-shot: hello replays lifecycle, so do not re-hello on that echo. */
  let helloRetriedForCommands = false
  /** HEAD probe: pending | ok | missing — iframe load alone is not enough. */
  let bridgeProbe = 'pending'
  let iframeLoaded = false
  /** Last loaded viewer href (with host query), for Reload. */
  let currentViewerHref = ''
  /** Original local HTML text (srcdoc; not blob). Patched on each load. */
  let localViewerHtml = null
  let localViewerLabel = ''
  /** True when the iframe is loaded via srcdoc (same-origin as this page). */
  let usingSrcdoc = false
  /** Hide in-iframe chrome once after a srcdoc connect (no ?toolbar=host). */
  let pendingHideChrome = false
  /** Bumps on each loadViewer so stale about:blank loads are ignored. */
  let loadGeneration = 0

  document.body.classList.add('bridge-pending')
  if (viewerParentOriginEl) viewerParentOriginEl.textContent = location.origin

  if (window.matchMedia('(max-width: 720px)').matches) {
    logDock.classList.add('collapsed')
  }

  function setStrip(message, isError) {
    stripMsg.textContent = message
    stripMsg.classList.toggle('is-error', Boolean(isError))
  }

  function postTargetOrigin() {
    return viewerOrigin
  }

  function acceptViewerMessageOrigin(origin) {
    return origin === viewerOrigin
  }

  function withHostQuery(href) {
    const url = new URL(href, location.href)
    if (!url.searchParams.has('toolbar')) {
      url.searchParams.set('toolbar', 'host')
    }
    if (!url.searchParams.has('demo')) {
      url.searchParams.set('demo', '1')
    }
    return url.href
  }

  function displayViewerLabel(href) {
    if (usingSrcdoc && localViewerLabel) {
      return { short: localViewerLabel, full: localViewerLabel }
    }
    try {
      const url = new URL(href, location.href)
      if (url.origin === location.origin) {
        const parts = url.pathname.split('/').filter(Boolean)
        const short = parts[parts.length - 1] || url.pathname
        return { short, full: `${url.pathname}${url.search}` }
      }
      return { short: url.href, full: url.href }
    } catch {
      return { short: href, full: href }
    }
  }

  function setViewerDocTitle(label, full) {
    const text = label && label !== '—' ? label : '—'
    const tip = full && full !== '—' ? full : text
    viewerDocTitle.textContent = text
    viewerDocTitle.title = tip
    if (viewerSourceReadout) {
      viewerSourceReadout.textContent = text
      viewerSourceReadout.title = tip
    }
    document.title =
      text === '—'
        ? 'HTML viewer host bridge'
        : `HTML viewer host bridge — ${text}`
  }

  function syncViewerOriginFromHref(href) {
    bridgeUrl = new URL(href, location.href)
    viewerOrigin = bridgeUrl.origin
  }

  function resetBridgeSession() {
    ready = false
    state = null
    syncing = false
    streamLogCount = 0
    helloRetriedForCommands = false
    bridgeProbe = 'pending'
    iframeLoaded = false
    document.body.classList.add('bridge-pending')
    document.body.classList.remove('bridge-ready')
    missingEl.classList.remove('visible')
    setLifecycle({ stage: 'waiting', gate: null, failure: null })
    setStrip('Loading viewer…', false)
  }

  function clearLocalViewer() {
    localViewerHtml = null
    localViewerLabel = ''
    usingSrcdoc = false
    pendingHideChrome = false
  }

  /**
   * Host bridge rejects opaque (blob:) iframes. srcdoc inherits this page's
   * origin. Inject / rewrite #mlcad-host-bridge so parentOrigin matches.
   */
  function ensureHostBridgeConfig(html) {
    const config = JSON.stringify({ parentOrigin: location.origin })
    const tag = `<script type="application/json" id="mlcad-host-bridge">${config}</script>`
    const re =
      /<script\b[^>]*\bid\s*=\s*["']mlcad-host-bridge["'][^>]*>[\s\S]*?<\/script>/i
    if (re.test(html)) return html.replace(re, tag)
    if (/<\/head>/i.test(html)) {
      return html.replace(/<\/head>/i, `${tag}</head>`)
    }
    if (/<body\b[^>]*>/i.test(html)) {
      return html.replace(/<body\b[^>]*>/i, match => `${match}\n${tag}`)
    }
    return `${tag}\n${html}`
  }

  function htmlHasHostBridgeRuntime(html) {
    return (
      html.includes('mlightcad-html-viewer') ||
      html.includes('mlcad-host-bridge')
    )
  }

  function hideViewerChromeForHost() {
    sendCommand({
      type: 'set-chrome',
      target: 'main-toolbar',
      visible: false
    })
    sendCommand({
      type: 'set-chrome',
      target: 'shortcut-toolbar',
      visible: false
    })
  }

  function loadViewerFromHtmlText(html, label) {
    if (!htmlHasHostBridgeRuntime(html)) {
      setStrip(
        'This HTML has no host-bridge runtime (export with hostBridge)',
        true
      )
      missingEl.classList.add('visible')
      viewerSourceSelect.value = resolveSourceAfterFileCancel()
      syncViewerSourceUi()
      return
    }
    const patched = ensureHostBridgeConfig(html)
    const generation = ++loadGeneration
    clearLocalViewer()
    resetBridgeSession()
    // Keep the original bytes so Reload re-injects a fresh parentOrigin.
    localViewerHtml = html
    localViewerLabel = label
    usingSrcdoc = true
    pendingHideChrome = true
    // srcdoc documents share this page's origin (not opaque like blob:).
    bridgeUrl = new URL(location.href)
    viewerOrigin = location.origin
    currentViewerHref = ''
    viewerSourceSelect.value = 'file'
    setViewerDocTitle(label)
    syncViewerSourceUi()
    iframe.removeAttribute('src')
    iframe.src = 'about:blank'
    requestAnimationFrame(() => {
      if (generation !== loadGeneration) return
      iframe.removeAttribute('src')
      iframe.srcdoc = patched
      bridgeProbe = 'ok'
      setStrip(`Loaded ${label} via srcdoc — sending hello…`, false)
    })
  }

  function loadViewer(href) {
    clearLocalViewer()
    const nextHref = withHostQuery(href)
    const generation = ++loadGeneration
    resetBridgeSession()
    syncViewerOriginFromHref(nextHref)
    currentViewerHref = nextHref
    const label = displayViewerLabel(nextHref)
    setViewerDocTitle(label.short, label.full)
    // Keep the source select aligned with what we actually loaded.
    try {
      const loadedPath = new URL(nextHref, location.href).pathname
      const defaultPath = new URL(DEFAULT_VIEWER, location.href).pathname
      viewerSourceSelect.value =
        loadedPath === defaultPath ? 'default' : 'url'
    } catch {
      /* keep current selection */
    }
    syncViewerSourceUi()
    iframe.removeAttribute('srcdoc')
    // Force a load even when navigating to the same URL.
    iframe.src = 'about:blank'
    requestAnimationFrame(() => {
      if (generation !== loadGeneration) return
      iframe.src = nextHref
      probeViewer(nextHref)
    })
  }

  function probeViewer(href) {
    const url = new URL(href, location.href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      bridgeProbe = 'ok'
      syncViewerSourceUi()
      tryStartBridge()
      return
    }
    const headUrl = new URL(url.href)
    headUrl.hash = ''
    fetch(headUrl.href, { method: 'HEAD', redirect: 'manual' })
      .then(response => {
        const ok =
          response.ok ||
          response.status === 301 ||
          response.status === 302 ||
          response.status === 308
        if (!ok) {
          bridgeProbe = 'missing'
          missingEl.classList.add('visible')
          syncViewerSourceUi()
          setStrip(`Missing viewer HTML (${response.status})`, true)
          return
        }
        bridgeProbe = 'ok'
        syncViewerSourceUi()
        tryStartBridge()
      })
      .catch(() => {
        bridgeProbe = 'missing'
        missingEl.classList.add('visible')
        syncViewerSourceUi()
        setStrip('Could not reach viewer HTML', true)
      })
  }

  function post(message) {
    if (!iframe.contentWindow) return
    iframe.contentWindow.postMessage(message, postTargetOrigin())
  }

  function sendCommand(command) {
    if (!ready) return
    const requestId = `gallery-${++serial}`
    post({
      channel: CHANNEL,
      version: VERSION,
      type: 'command',
      requestId,
      command
    })
  }

  function fmt(n, digits = 3) {
    if (n == null || Number.isNaN(n)) return '—'
    return Number(n).toFixed(digits)
  }

  function timeStamp() {
    const d = new Date()
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map(n => String(n).padStart(2, '0'))
      .join(':')
  }

  function pushLog(type, payload, kind) {
    const entry = document.createElement('div')
    entry.className = 'log-entry'
    if (kind === 'error') entry.classList.add('is-error')
    if (kind === 'ok') entry.classList.add('is-ok')
    const t = document.createElement('span')
    t.className = 't'
    t.textContent = timeStamp()
    const k = document.createElement('span')
    k.className = 'k'
    k.textContent = type
    const p = document.createElement('span')
    p.className = 'p'
    p.textContent =
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    entry.append(t, k, p)
    logBody.prepend(entry)
    while (logBody.childElementCount > LOG_LIMIT) {
      logBody.lastElementChild.remove()
    }
  }

  function setLifecycle(lifecycle) {
    if (!lifecycle) return
    const stage = lifecycle.stage || 'waiting'
    lifecycleEl.dataset.stage = stage
    let label = stage
    if (lifecycle.gate) label += ` (${lifecycle.gate})`
    if (lifecycle.failure) label += ` (${lifecycle.failure})`
    lifecycleLabel.textContent = label
  }

  function syncActiveButtons() {
    document.querySelectorAll('[data-active-when]').forEach(btn => {
      const key = btn.getAttribute('data-active-when')
      const [kind, value] = key.split(':')
      let on = false
      if (!state) {
        btn.classList.toggle('active', false)
        return
      }
      if (kind === 'nav') on = state.navigation === value
      else if (kind === 'measure') on = state.measurement?.mode === value
      else if (kind === 'markup') on = state.markup?.mode === value
      else if (kind === 'theme') on = state.settings?.theme === value
      btn.classList.toggle('active', on)
    })
  }

  function renderLayers() {
    layersEl.replaceChildren()
    for (const layer of state?.layers ?? []) {
      const row = document.createElement('div')
      row.className = 'layer'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = layer.visible
      input.addEventListener('change', () => {
        sendCommand({
          type: 'set-layer',
          name: layer.name,
          visible: input.checked
        })
      })
      const name = document.createElement('span')
      name.textContent = layer.name
      name.title = layer.name
      const zoomBtn = document.createElement('button')
      zoomBtn.type = 'button'
      zoomBtn.textContent = 'Zoom'
      zoomBtn.addEventListener('click', () => {
        sendCommand({ type: 'zoom-layer', name: layer.name })
      })
      row.append(input, name, zoomBtn)
      layersEl.append(row)
    }
  }

  function renderLayouts() {
    const layouts = state?.layouts ?? []
    const current = layoutSelect.value
    layoutSelect.replaceChildren()
    for (const layout of layouts) {
      const opt = document.createElement('option')
      opt.value = layout.id
      opt.textContent = layout.isModelSpace
        ? `${layout.name} (model)`
        : layout.name
      layoutSelect.append(opt)
    }
    const active = state?.activeLayoutId
    if (active && [...layoutSelect.options].some(o => o.value === active)) {
      layoutSelect.value = active
    } else if (
      current &&
      [...layoutSelect.options].some(o => o.value === current)
    ) {
      layoutSelect.value = current
    }
  }

  function renderFeatures() {
    featuresEl.replaceChildren()
    const features = state?.features ?? []
    if (!features.length) {
      const empty = document.createElement('span')
      empty.className = 'chip empty'
      empty.textContent = 'none yet'
      featuresEl.append(empty)
      return
    }
    for (const f of features) {
      const chip = document.createElement('span')
      chip.className = 'chip'
      chip.textContent = f
      featuresEl.append(chip)
    }
  }

  function fillCameraForm() {
    const form = document.getElementById('form-set-camera')
    if (!form || !state?.camera) return
    if (document.activeElement && form.contains(document.activeElement)) return
    form.centerX.value = state.camera.centerX
    form.centerY.value = state.camera.centerY
    form.zoom.value = state.camera.zoom
  }

  function seedFitBounds() {
    const form = document.getElementById('form-fit-bounds')
    if (!form || !state?.camera) return
    if (form.dataset.seeded === '1') return
    const z = state.camera.zoom || 1
    const cx = state.camera.centerX
    const cy = state.camera.centerY
    const half = 50 / z
    form.minX.value = (cx - half).toFixed(3)
    form.minY.value = (cy - half).toFixed(3)
    form.maxX.value = (cx + half).toFixed(3)
    form.maxY.value = (cy + half).toFixed(3)
    form.dataset.seeded = '1'
  }

  function applyState(next) {
    state = next
    ready = true
    document.body.classList.remove('bridge-pending')
    syncing = true

    const cam = next.camera
    cameraStateEl.textContent = cam
      ? `center ${fmt(cam.centerX)}, ${fmt(cam.centerY)} · zoom ${fmt(cam.zoom)}`
      : 'center — · zoom —'

    document.getElementById('strip-layout').textContent =
      `layout ${next.layouts?.find(l => l.id === next.activeLayoutId)?.name ?? next.activeLayoutId ?? '—'}`
    document.getElementById('strip-nav').textContent =
      `nav ${next.navigation ?? '—'}`
    document.getElementById('strip-zoom').textContent = cam
      ? `zoom ${fmt(cam.zoom)}`
      : 'zoom —'
    document.getElementById('strip-ready').textContent =
      `geometry ${next.readiness?.geometry ? 'ready' : '…'} · osnap ${next.readiness?.osnap ? 'ready' : '…'}`

    const orbit = next.orbit
    const orbitOn = document.getElementById('orbit-on')
    const orbitOff = document.getElementById('orbit-off')
    const orbitOk = Boolean(orbit?.available)
    orbitOn.disabled = !orbitOk
    orbitOff.disabled = !orbitOk
    orbitHint.hidden = orbitOk
    orbitHint.textContent = orbitOk
      ? ''
      : 'Orbit unavailable in this export (2D / no 3D layout)'
    orbitOn.classList.toggle('active', Boolean(orbit?.active))
    orbitOff.classList.toggle('active', orbitOk && !orbit?.active)

    const touch = next.settings?.touchNavigation3d
    const touchOk = orbitOk
    touchOneSeg
      .querySelectorAll('button')
      .forEach(btn => (btn.disabled = !touchOk))
    touchTwoSeg
      .querySelectorAll('button')
      .forEach(btn => (btn.disabled = !touchOk))
    touchPresetDefault.disabled = !touchOk
    touchPresetMobile.disabled = !touchOk
    if (!touchOk) {
      touchNavHint.textContent =
        '3D touch mapping needs an orbit-capable export (same as Orbit above).'
      touchNavReadout.textContent = '—'
    } else if (touch?.oneFinger && touch?.twoFinger) {
      touchNavHint.textContent =
        'Enable orbit, then try one-finger drag. Mobile-like = pan + dolly-rotate (closer to AutoCAD Mobile editing).'
      touchNavReadout.textContent = `oneFinger=${touch.oneFinger} · twoFinger=${touch.twoFinger}`
    } else {
      touchNavHint.textContent =
        'Enable orbit, then try one-finger drag. Mobile-like = pan + dolly-rotate (closer to AutoCAD Mobile editing).'
      touchNavReadout.textContent = '—'
    }
    touchOneSeg.querySelectorAll('[data-touch-one]').forEach(btn => {
      btn.classList.toggle(
        'active',
        touchOk && btn.getAttribute('data-touch-one') === touch?.oneFinger
      )
    })
    touchTwoSeg.querySelectorAll('[data-touch-two]').forEach(btn => {
      btn.classList.toggle(
        'active',
        touchOk && btn.getAttribute('data-touch-two') === touch?.twoFinger
      )
    })

    document.querySelectorAll('[data-chrome]').forEach(input => {
      const target = input.getAttribute('data-chrome')
      let checked = false
      if (target === 'main-toolbar') checked = Boolean(next.chrome?.mainToolbar)
      else if (target === 'shortcut-toolbar')
        checked = Boolean(next.chrome?.shortcutToolbar)
      else if (target === 'viewcube')
        checked = Boolean(next.chrome?.viewCube?.requested)
      input.checked = checked
    })
    const toolbarsOn = Boolean(
      next.chrome?.mainToolbar || next.chrome?.shortcutToolbar
    )
    const toolbarToggle = document.getElementById('toolbar-toggle')
    toolbarToggle.textContent = toolbarsOn ? 'Hide toolbar' : 'Show toolbar'
    toolbarToggle.classList.toggle('active', toolbarsOn)
    const vc = next.chrome?.viewCube
    chromeEffectiveEl.textContent = vc
      ? `viewCube requested ${vc.requested} · effective ${vc.effective}`
      : 'viewCube —'

    document.getElementById('undo-btn').disabled = !next.history?.canUndo
    document.getElementById('redo-btn').disabled = !next.history?.canRedo
    document.getElementById('erase-btn').disabled = !next.history?.canErase

    const theme = next.settings?.theme === 'light' ? 'light' : 'dark'
    document.getElementById('theme-dark').classList.toggle('active', theme === 'dark')
    document.getElementById('theme-light').classList.toggle(
      'active',
      theme === 'light'
    )

    if (next.settings?.locale) localeSelect.value = next.settings.locale

    const bg = next.settings?.backgroundColor || '#000000'
    bgReadout.textContent = `${bg}${next.settings?.backgroundOverride ? ' (override)' : ''}${next.settings?.backgroundSwapped ? ' · swapped' : ''}`
    if (document.activeElement !== bgColor) bgColor.value = bg

    document.getElementById('ortho-toggle').checked = Boolean(
      next.settings?.ortho
    )
    document.getElementById('sim-mouse-toggle').checked = Boolean(
      next.settings?.simulatedMouse
    )

    const mouse = next.settings?.mouseBindings
    const mouseReadout = document.getElementById('mouse-bindings-readout')
    if (mouse?.['2d'] && mouse?.['3d']) {
      const d2 = mouse['2d']
      const d3 = mouse['3d']
      const zoom2 = d2.zoom == null ? 'none' : d2.zoom
      const zoom3 = d3.zoom == null ? 'none' : d3.zoom
      mouseReadout.textContent = `2d select=${d2.select} pan=${d2.pan} zoom=${zoom2} confirm=${d2.confirm} · 3d select=${d3.select} pan=${d3.pan} zoom=${zoom3} confirm=${d3.confirm} orbit=${d3.orbit}`
    } else {
      mouseReadout.textContent = '—'
    }

    const polarOn = Boolean(next.settings?.polar)
    const ang = next.settings?.polarAngle
    polarReadout.textContent = polarOn
      ? `polar on · angle ${ang == null ? '—' : ang} · panel ${next.settings?.polarPanelOpen ? 'open' : 'closed'}`
      : `polar off · panel ${next.settings?.polarPanelOpen ? 'open' : 'closed'}`

    renderLayers()
    renderLayouts()
    renderFeatures()
    syncActiveButtons()
    fillCameraForm()
    seedFitBounds()

    syncing = false
    setStrip('Bridge ready', false)
  }

  function hello() {
    post({ channel: CHANNEL, version: VERSION, type: 'hello' })
  }

  function tryStartBridge() {
    if (bridgeProbe === 'missing') {
      setStrip('Viewer document missing or failed to load', true)
      return
    }
    if (bridgeProbe !== 'ok' || !iframeLoaded) return
    missingEl.classList.remove('visible')
    setStrip('Loaded — sending hello…')
    hello()
  }

  window.addEventListener('message', event => {
    if (event.source !== iframe.contentWindow) return
    if (!acceptViewerMessageOrigin(event.origin)) return
    const data = event.data
    if (!data || data.channel !== CHANNEL) return

    switch (data.type) {
      case 'lifecycle': {
        // Protocol field is `state` (AcExHtmlHostLifecycleState), not `lifecycle`.
        const lifecycle = data.state
        setLifecycle(lifecycle)
        pushLog('lifecycle', lifecycle)
        // Hello may have been sent before the bridge listener was up; retry
        // once the viewer reports it can accept commands. Guard against the
        // lifecycle replay that hello itself triggers.
        if (
          !helloRetriedForCommands &&
          (lifecycle?.stage === 'command-ready' ||
            lifecycle?.stage === 'initial-scene-ready')
        ) {
          helloRetriedForCommands = true
          hello()
        }
        break
      }
      case 'ready':
        setLifecycle({ stage: 'command-ready', gate: null, failure: null })
        pushLog('ready', {
          layout: data.state?.activeLayoutId,
          features: data.state?.features
        })
        applyState(data.state)
        if (pendingHideChrome) {
          pendingHideChrome = false
          hideViewerChromeForHost()
        }
        break
      case 'state-changed':
        pushLog('state-changed', {
          nav: data.state?.navigation,
          layout: data.state?.activeLayoutId
        })
        applyState(data.state)
        break
      case 'result':
        if (data.ok) {
          const outcome = data.outcome || 'done'
          pushLog(
            'result',
            { requestId: data.requestId, outcome },
            'ok'
          )
          applyState(data.state)
          if (outcome === 'awaiting-user') {
            setStrip('Awaiting user action inside the iframe…', false)
          }
        } else {
          pushLog(
            'result',
            {
              requestId: data.requestId,
              code: data.error?.code,
              message: data.error?.message
            },
            'error'
          )
          setStrip(
            `${data.error?.code ?? 'error'}: ${data.error?.message ?? 'failed'}`,
            true
          )
        }
        break
      case 'cursor': {
        const c = data.cursor
        cursorReportEl.textContent = c
          ? `cursor ${fmt(c.x)} , ${fmt(c.y)} , z ${c.z == null ? 'null' : fmt(c.z)}`
          : 'cursor null'
        if (logStreams.checked) {
          streamLogCount += 1
          if (streamLogCount % 8 === 1) pushLog('cursor', c)
        }
        break
      }
      case 'camera': {
        const r = data.camera
        cameraReportEl.textContent = r
          ? `${r.mode} · ${fmt(r.centerX)}, ${fmt(r.centerY)} · z ${fmt(r.zoom)} · frame ${r.frame}`
          : 'camera —'
        if (logStreams.checked) {
          streamLogCount += 1
          if (streamLogCount % 8 === 1) {
            pushLog('camera', {
              mode: r.mode,
              centerX: r.centerX,
              centerY: r.centerY,
              zoom: r.zoom,
              frame: r.frame
            })
          }
        }
        break
      }
      case 'error':
        pushLog(
          'error',
          {
            code: data.error?.code,
            message: data.error?.message
          },
          'error'
        )
        setStrip(
          `${data.error?.code ?? 'error'}: ${data.error?.message ?? 'failed'}`,
          true
        )
        break
      default:
        pushLog(data.type || 'unknown', data)
    }
  })

  iframe.addEventListener('load', () => {
    const src = iframe.getAttribute('src')
    if (src === 'about:blank' && !iframe.srcdoc) return
    iframeLoaded = true
    tryStartBridge()
  })

  iframe.addEventListener('error', () => {
    bridgeProbe = 'missing'
    missingEl.classList.add('visible')
    setStrip('Viewer failed to load', true)
  })

  function syncViewerSourceUi() {
    const mode = viewerSourceSelect.value
    viewerSourceMode = mode
    viewerUrlForm.hidden = mode !== 'url'
    viewerFileHint.hidden = mode !== 'file'
    viewerChooseFile.hidden = mode !== 'file'
    const hasCurrent = Boolean(
      (usingSrcdoc && localViewerHtml) || currentViewerHref
    )
    // Default: only the select. URL: form (+ readout when loaded).
    // File: choose button + short hint (+ readout when loaded).
    if (mode === 'default') {
      viewerCurrentRow.hidden = true
      return
    }
    viewerCurrentRow.hidden = mode === 'url' ? !hasCurrent : false
    viewerSourceReadout.hidden = !hasCurrent
    viewerReload.hidden = !hasCurrent
    viewerReload.disabled = !hasCurrent
  }

  function openLocalViewerPicker() {
    // Allow picking the same file again.
    viewerFileInput.value = ''
    viewerFileInput.click()
  }

  function resolveSourceAfterFileCancel() {
    if (usingSrcdoc) return 'file'
    if (!currentViewerHref) return 'default'
    try {
      const path = new URL(currentViewerHref, location.href).pathname
      if (path.endsWith('/canteen-bridge.html')) return 'default'
    } catch {
      /* ignore */
    }
    return 'url'
  }

  viewerSourceSelect.addEventListener('change', () => {
    const mode = viewerSourceSelect.value
    if (mode === 'default') {
      syncViewerSourceUi()
      loadViewer(DEFAULT_VIEWER)
      return
    }
    if (mode === 'url') {
      syncViewerSourceUi()
      viewerUrlInput.focus()
      return
    }
    if (mode === 'file') {
      syncViewerSourceUi()
      openLocalViewerPicker()
    }
  })

  viewerChooseFile.addEventListener('click', () => {
    viewerSourceSelect.value = 'file'
    syncViewerSourceUi()
    openLocalViewerPicker()
  })

  viewerUrlForm.addEventListener('submit', event => {
    event.preventDefault()
    const raw = viewerUrlInput.value.trim()
    if (!raw) {
      setStrip('Enter a viewer HTML URL', true)
      return
    }
    try {
      const url = new URL(raw, location.href)
      if (url.origin !== location.origin) {
        setStrip('Custom URL must be same-origin for the host bridge', true)
        return
      }
      viewerSourceSelect.value = 'url'
      loadViewer(url.href)
    } catch {
      setStrip('Invalid viewer URL', true)
    }
  })

  viewerFileInput.addEventListener('change', () => {
    const file = viewerFileInput.files?.[0]
    if (!file) {
      viewerSourceSelect.value = resolveSourceAfterFileCancel()
      syncViewerSourceUi()
      return
    }
    viewerSourceSelect.value = 'file'
    setStrip(`Reading ${file.name}…`, false)
    const reader = new FileReader()
    reader.onerror = () => {
      setStrip(`Could not read ${file.name}`, true)
    }
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      if (!text) {
        setStrip(`Empty file: ${file.name}`, true)
        return
      }
      loadViewerFromHtmlText(text, file.name)
    }
    reader.readAsText(file)
  })

  // Chromium: user dismissed the picker without choosing a file.
  viewerFileInput.addEventListener('cancel', () => {
    viewerSourceSelect.value = resolveSourceAfterFileCancel()
    syncViewerSourceUi()
  })

  viewerReload.addEventListener('click', () => {
    if (usingSrcdoc && localViewerHtml) {
      loadViewerFromHtmlText(
        localViewerHtml,
        localViewerLabel || 'Local HTML'
      )
      return
    }
    if (!currentViewerHref) return
    loadViewer(currentViewerHref)
  })

  rail.addEventListener('click', event => {
    const button = event.target.closest('button[data-cmd]')
    if (!button || !rail.contains(button)) return
    if (!ready) return
    sendCommand(JSON.parse(button.getAttribute('data-cmd')))
  })

  document.getElementById('zoom-in').addEventListener('click', () => {
    const step = Number(zoomStep.value) || 1.2
    sendCommand({ type: 'zoom', mode: 'in', step })
  })
  document.getElementById('zoom-out').addEventListener('click', () => {
    const step = Number(zoomStep.value) || 1.2
    sendCommand({ type: 'zoom', mode: 'out', step })
  })

  document.getElementById('orbit-on').addEventListener('click', () => {
    sendCommand({ type: 'set-orbit', enabled: true })
  })
  document.getElementById('orbit-off').addEventListener('click', () => {
    sendCommand({ type: 'set-orbit', enabled: false })
  })

  function currentTouchNavigation3d() {
    const touch = state?.settings?.touchNavigation3d
    return {
      oneFinger: touch?.oneFinger === 'pan' ? 'pan' : 'rotate',
      twoFinger:
        touch?.twoFinger === 'dolly-rotate' ? 'dolly-rotate' : 'dolly-pan'
    }
  }

  function setTouchNavigation3d(partial) {
    const next = { ...currentTouchNavigation3d(), ...partial }
    sendCommand({
      type: 'set-touch-navigation-3d',
      oneFinger: next.oneFinger,
      twoFinger: next.twoFinger
    })
  }

  touchOneSeg.addEventListener('click', e => {
    const btn = e.target.closest('[data-touch-one]')
    if (!btn || btn.disabled) return
    setTouchNavigation3d({ oneFinger: btn.getAttribute('data-touch-one') })
  })
  touchTwoSeg.addEventListener('click', e => {
    const btn = e.target.closest('[data-touch-two]')
    if (!btn || btn.disabled) return
    setTouchNavigation3d({ twoFinger: btn.getAttribute('data-touch-two') })
  })
  touchPresetDefault.addEventListener('click', () => {
    setTouchNavigation3d({ oneFinger: 'rotate', twoFinger: 'dolly-pan' })
  })
  touchPresetMobile.addEventListener('click', () => {
    setTouchNavigation3d({ oneFinger: 'pan', twoFinger: 'dolly-rotate' })
  })

  document.getElementById('toolbar-toggle').addEventListener('click', () => {
    const visible = !(
      state?.chrome?.mainToolbar || state?.chrome?.shortcutToolbar
    )
    sendCommand({
      type: 'set-chrome',
      target: 'main-toolbar',
      visible
    })
    sendCommand({
      type: 'set-chrome',
      target: 'shortcut-toolbar',
      visible
    })
  })

  document.getElementById('form-set-camera').addEventListener('submit', e => {
    e.preventDefault()
    const fd = new FormData(e.target)
    sendCommand({
      type: 'set-camera',
      centerX: Number(fd.get('centerX')),
      centerY: Number(fd.get('centerY')),
      zoom: Number(fd.get('zoom'))
    })
  })

  document.getElementById('form-pan').addEventListener('submit', e => {
    e.preventDefault()
    const fd = new FormData(e.target)
    sendCommand({
      type: 'pan',
      dx: Number(fd.get('dx')),
      dy: Number(fd.get('dy'))
    })
  })

  document.getElementById('form-fit-bounds').addEventListener('submit', e => {
    e.preventDefault()
    const fd = new FormData(e.target)
    const margin = Number(fd.get('margin'))
    const cmd = {
      type: 'fit-bounds',
      minX: Number(fd.get('minX')),
      minY: Number(fd.get('minY')),
      maxX: Number(fd.get('maxX')),
      maxY: Number(fd.get('maxY'))
    }
    if (Number.isFinite(margin)) cmd.margin = margin
    sendCommand(cmd)
  })

  document.getElementById('form-zoom-at').addEventListener('submit', e => {
    e.preventDefault()
    const fd = new FormData(e.target)
    sendCommand({
      type: 'zoom-at',
      factor: Number(fd.get('factor')),
      cssX: Number(fd.get('cssX')),
      cssY: Number(fd.get('cssY'))
    })
  })

  document.getElementById('cam-report-on').addEventListener('click', () => {
    sendCommand({ type: 'set-camera-reporting', enabled: true })
  })
  document.getElementById('cam-report-off').addEventListener('click', () => {
    sendCommand({ type: 'set-camera-reporting', enabled: false })
    cameraReportEl.textContent = 'camera —'
  })
  document.getElementById('cur-report-on').addEventListener('click', () => {
    sendCommand({ type: 'set-cursor-reporting', enabled: true })
  })
  document.getElementById('cur-report-off').addEventListener('click', () => {
    sendCommand({ type: 'set-cursor-reporting', enabled: false })
    cursorReportEl.textContent = 'cursor —'
  })

  document.querySelectorAll('[data-chrome]').forEach(input => {
    input.addEventListener('change', () => {
      if (syncing) return
      sendCommand({
        type: 'set-chrome',
        target: input.getAttribute('data-chrome'),
        visible: input.checked
      })
    })
  })

  layoutSelect.addEventListener('change', () => {
    if (syncing || !layoutSelect.value) return
    sendCommand({ type: 'set-layout', id: layoutSelect.value })
  })

  document.getElementById('layer-panel-open').addEventListener('click', () => {
    sendCommand({ type: 'layer-panel', open: true })
  })
  document.getElementById('layer-panel-close').addEventListener('click', () => {
    sendCommand({ type: 'layer-panel', open: false })
  })

  ;[
    ['measure-panel-open', { type: 'measure-panel', open: true }],
    ['measure-panel-close', { type: 'measure-panel', open: false }],
    ['measure-show', { type: 'measure-visible', visible: true }],
    ['measure-hide', { type: 'measure-visible', visible: false }],
    ['markup-panel-open', { type: 'markup-panel', open: true }],
    ['markup-panel-close', { type: 'markup-panel', open: false }],
    ['markup-show', { type: 'markup-visible', visible: true }],
    ['markup-hide', { type: 'markup-visible', visible: false }]
  ].forEach(([id, cmd]) => {
    document.getElementById(id).addEventListener('click', () => sendCommand(cmd))
  })

  document.getElementById('undo-btn').addEventListener('click', () => {
    sendCommand({ type: 'undo' })
  })
  document.getElementById('redo-btn').addEventListener('click', () => {
    sendCommand({ type: 'redo' })
  })
  document.getElementById('erase-btn').addEventListener('click', () => {
    sendCommand({ type: 'erase' })
  })

  document.getElementById('theme-dark').addEventListener('click', () => {
    sendCommand({ type: 'set-theme', theme: 'dark' })
  })
  document.getElementById('theme-light').addEventListener('click', () => {
    sendCommand({ type: 'set-theme', theme: 'light' })
  })

  localeSelect.addEventListener('change', () => {
    if (syncing) return
    sendCommand({ type: 'set-locale', locale: localeSelect.value })
  })

  document.getElementById('bg-apply').addEventListener('click', () => {
    sendCommand({ type: 'set-background', color: bgColor.value })
  })
  document.getElementById('bg-clear').addEventListener('click', () => {
    sendCommand({ type: 'set-background', color: null })
  })

  document.getElementById('ortho-toggle').addEventListener('change', e => {
    if (syncing) return
    sendCommand({ type: 'set-ortho', enabled: e.target.checked })
  })
  document.getElementById('sim-mouse-toggle').addEventListener('change', e => {
    if (syncing) return
    sendCommand({ type: 'set-simulated-mouse', enabled: e.target.checked })
  })

  document.getElementById('mouse-settings-open').addEventListener('click', () => {
    sendCommand({ type: 'mouse-settings' })
  })
  document
    .getElementById('mouse-bindings-left-pan')
    .addEventListener('click', () => {
      const persist = document.getElementById('mouse-bindings-persist').checked
      sendCommand({
        type: 'set-mouse-bindings',
        bindings: {
          '2d': { select: 'right', pan: 'left', confirm: 'middle' }
        },
        persist
      })
    })
  document
    .getElementById('mouse-bindings-drag-zoom')
    .addEventListener('click', () => {
      const persist = document.getElementById('mouse-bindings-persist').checked
      sendCommand({
        type: 'set-mouse-bindings',
        bindings: {
          '2d': { zoom: 'middle' },
          '3d': { zoom: 'middle' }
        },
        persist
      })
    })
  document
    .getElementById('mouse-bindings-clear-zoom')
    .addEventListener('click', () => {
      const persist = document.getElementById('mouse-bindings-persist').checked
      sendCommand({
        type: 'set-mouse-bindings',
        bindings: {
          '2d': { zoom: null },
          '3d': { zoom: null }
        },
        persist
      })
    })

  document.getElementById('polar-panel-open').addEventListener('click', () => {
    sendCommand({ type: 'polar-panel', open: true })
  })
  document.getElementById('polar-panel-close').addEventListener('click', () => {
    sendCommand({ type: 'polar-panel', open: false })
  })
  document.getElementById('polar-clear').addEventListener('click', () => {
    sendCommand({ type: 'set-polar', angle: null })
  })
  document.getElementById('polar-apply').addEventListener('click', () => {
    const angle = Number(polarAngle.value)
    if (!Number.isFinite(angle)) {
      setStrip('Enter a numeric polar angle', true)
      return
    }
    sendCommand({ type: 'set-polar', angle })
  })

  document.getElementById('log-clear').addEventListener('click', () => {
    logBody.replaceChildren()
  })

  document.getElementById('log-toggle').addEventListener('click', () => {
    const collapsed = logDock.classList.toggle('collapsed')
    logDock.classList.toggle('expanded', !collapsed)
    document
      .getElementById('log-toggle')
      .setAttribute('aria-expanded', String(!collapsed))
  })

  function initialViewerHref() {
    const fromQuery = new URLSearchParams(location.search).get('viewer')
    if (fromQuery) {
      try {
        const url = new URL(fromQuery, location.href)
        if (url.origin === location.origin) {
          viewerSourceSelect.value = 'url'
          viewerUrlInput.value = fromQuery
          syncViewerSourceUi()
          return url.href
        }
        setStrip('?viewer= must be a same-origin URL; using default', true)
      } catch {
        setStrip('Invalid ?viewer= URL; using default', true)
      }
    }
    viewerSourceSelect.value = 'default'
    syncViewerSourceUi()
    return new URL(DEFAULT_VIEWER, location.href).href
  }

  syncViewerSourceUi()
  loadViewer(initialViewerHref())
})()
