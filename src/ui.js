// Floating export menu for Hero Forge. Safe to import when document is missing.

export const HEROSAVER_UI_HOST_ID = 'herosaver-ui-host'

const FORMATS = [
  { id: 'glb', label: 'GLB', method: 'saveGlb', subdivisions: true },
  { id: 'riggedGlb', label: 'Rigged GLB', method: 'saveRiggedGlb', subdivisions: true },
  { id: 'mixamo', label: 'Mixamo FBX', method: 'saveMixamo', named: true },
  { id: 'fbx', label: 'FBX', method: 'saveFbx', subdivisions: true, named: true },
  { id: 'stl', label: 'STL', method: 'saveStl', subdivisions: true },
  { id: 'obj', label: 'OBJ', method: 'saveObj', subdivisions: true },
  { id: 'gltf', label: 'glTF', method: 'saveGltf', subdivisions: true },
  { id: 'riggedGltf', label: 'Rigged glTF', method: 'saveRiggedGltf', subdivisions: true },
  { id: 'json', label: 'JSON', method: 'saveJson' }
]

const STYLES = `
:host {
  all: initial;
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483646;
  pointer-events: none;
  font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
}
.wrap {
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}
.panel, .fab {
  pointer-events: auto;
}
.fab {
  appearance: none;
  border: 0;
  border-radius: 999px;
  padding: 10px 14px;
  background: #1b2430;
  color: #f4f7fb;
  font: 600 13px/1 ui-sans-serif, system-ui, sans-serif;
  letter-spacing: 0.02em;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  cursor: pointer;
}
.fab:hover, .fab:focus-visible {
  background: #243140;
  outline: 2px solid #7eb6ff;
  outline-offset: 2px;
}
.panel {
  width: 248px;
  padding: 12px;
  border-radius: 12px;
  background: #121820;
  color: #e8eef6;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  display: none;
}
.panel.open { display: block; }
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.title {
  font: 650 13px/1.2 ui-sans-serif, system-ui, sans-serif;
}
.close {
  appearance: none;
  border: 0;
  background: transparent;
  color: #9aabbd;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 4px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.field label, .hint {
  font: 500 11px/1.3 ui-sans-serif, system-ui, sans-serif;
  color: #9aabbd;
}
.field select, .field input {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid #314155;
  border-radius: 8px;
  background: #1b2430;
  color: #f4f7fb;
  font: 500 12px/1.2 ui-sans-serif, system-ui, sans-serif;
  padding: 7px 8px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin: 8px 0;
}
.grid button {
  appearance: none;
  border: 0;
  border-radius: 8px;
  padding: 8px 6px;
  background: #243140;
  color: #f4f7fb;
  font: 600 11px/1.2 ui-sans-serif, system-ui, sans-serif;
  cursor: pointer;
}
.grid button:hover, .grid button:focus-visible {
  background: #2e3d50;
  outline: 2px solid #7eb6ff;
  outline-offset: 1px;
}
.grid button:disabled {
  opacity: 0.55;
  cursor: wait;
}
.status {
  min-height: 28px;
  font: 500 11px/1.35 ui-sans-serif, system-ui, sans-serif;
  color: #b7c6d6;
}
.status.error { color: #ffb4b4; }
.status.ok { color: #9ee0b8; }
`

function browserDocument () {
  try {
    if (typeof document === 'undefined' || document == null) return null
    return document
  } catch {
    return null
  }
}

function hostParent (doc) {
  return (doc && doc.body) || null
}

function existingHosts (doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return []
  return Array.from(doc.querySelectorAll(`#${HEROSAVER_UI_HOST_ID}, [data-herosaver-ui="true"]`))
}

function viewerReady (format) {
  const ck = typeof window !== 'undefined' ? window.CK : undefined
  if (!ck) return false
  if (format && format.id === 'json') {
    return !!(ck.data && typeof ck.data.getJson === 'function')
  }
  return !!ck.character
}

function friendlyError (error, format) {
  const message = error && error.message ? String(error.message) : String(error || '')
  if (/window\.CK/i.test(message) || !viewerReady(format)) {
    return 'Hero Forge is not ready yet. Wait until the character loads, then try again.'
  }
  return message || 'Export failed.'
}

function readName (root) {
  const input = root.querySelector('[data-herosaver-name]')
  const value = input && typeof input.value === 'string' ? input.value.trim() : ''
  return value
}

function readSubdivisions (root) {
  const select = root.querySelector('[data-herosaver-subdivisions]')
  const value = select ? Number(select.value) : 0
  return Number.isFinite(value) ? value : 0
}

function setBusy (root, busy) {
  root.querySelectorAll('[data-herosaver-export]').forEach(button => {
    button.disabled = !!busy
  })
}

function setStatus (root, text, kind) {
  const status = root.querySelector('[data-herosaver-status]')
  if (!status) return
  status.textContent = text
  status.classList.remove('error', 'ok')
  if (kind) status.classList.add(kind)
}

function callExport (format, name, subdivisions) {
  const method = typeof window !== 'undefined' ? window[format.method] : undefined
  if (typeof method !== 'function') {
    throw new Error(`Herosaver: ${format.method} is not available.`)
  }
  if (format.named && format.subdivisions) {
    return name ? method(name, subdivisions) : method(subdivisions)
  }
  if (format.named) {
    return name ? method(name) : method()
  }
  if (format.subdivisions) {
    return method(subdivisions)
  }
  return method()
}

async function runExport (root, format) {
  if (!viewerReady(format)) {
    setStatus(root, 'Hero Forge is not ready yet. Wait until the character loads, then try again.', 'error')
    return
  }
  const name = readName(root)
  const subdivisions = readSubdivisions(root)
  setBusy(root, true)
  setStatus(root, `Exporting ${format.label}…`)
  try {
    const result = callExport(format, name, subdivisions)
    if (result && typeof result.then === 'function') await result
    setStatus(root, `${format.label} download triggered.`, 'ok')
  } catch (error) {
    setStatus(root, friendlyError(error, format), 'error')
  } finally {
    setBusy(root, false)
  }
}

function buildWidget (shadow, doc) {
  const style = doc.createElement('style')
  style.textContent = STYLES

  const wrap = doc.createElement('div')
  wrap.className = 'wrap'

  const panel = doc.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('data-herosaver-panel', '')
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', 'Herosaver export options')

  const header = doc.createElement('div')
  header.className = 'header'
  const title = doc.createElement('div')
  title.className = 'title'
  title.textContent = 'Export character'
  const close = doc.createElement('button')
  close.className = 'close'
  close.type = 'button'
  close.setAttribute('aria-label', 'Close Herosaver menu')
  close.textContent = '×'
  header.append(title, close)

  const subdivisionField = doc.createElement('div')
  subdivisionField.className = 'field'
  const subdivisionLabel = doc.createElement('label')
  subdivisionLabel.htmlFor = 'herosaver-subdivisions'
  subdivisionLabel.textContent = 'Subdivision level'
  const subdivisionSelect = doc.createElement('select')
  subdivisionSelect.id = 'herosaver-subdivisions'
  subdivisionSelect.setAttribute('data-herosaver-subdivisions', '')
  for (const level of [0, 1, 2, 3]) {
    const option = doc.createElement('option')
    option.value = String(level)
    option.textContent = String(level)
    subdivisionSelect.appendChild(option)
  }
  const subdivisionHint = doc.createElement('div')
  subdivisionHint.className = 'hint'
  subdivisionHint.textContent = 'Used by GLB, rigged GLB, glTF, rigged glTF, FBX, STL, and OBJ.'
  subdivisionField.append(subdivisionLabel, subdivisionSelect, subdivisionHint)

  const nameField = doc.createElement('div')
  nameField.className = 'field'
  const nameLabel = doc.createElement('label')
  nameLabel.htmlFor = 'herosaver-filename'
  nameLabel.textContent = 'File name (FBX / Mixamo)'
  const nameInput = doc.createElement('input')
  nameInput.id = 'herosaver-filename'
  nameInput.type = 'text'
  nameInput.placeholder = 'Optional custom name'
  nameInput.setAttribute('data-herosaver-name', '')
  nameInput.autocomplete = 'off'
  nameField.append(nameLabel, nameInput)

  const grid = doc.createElement('div')
  grid.className = 'grid'
  for (const format of FORMATS) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.textContent = format.label
    button.setAttribute('data-herosaver-export', format.id)
    grid.appendChild(button)
  }

  const status = doc.createElement('div')
  status.className = 'status'
  status.setAttribute('data-herosaver-status', '')
  status.setAttribute('role', 'status')
  status.textContent = 'Choose a format to download.'

  panel.append(header, subdivisionField, nameField, grid, status)

  const fab = document.createElement('button')
  fab.className = 'fab'
  fab.type = 'button'
  fab.setAttribute('data-herosaver-toggle', '')
  fab.setAttribute('aria-expanded', 'false')
  fab.setAttribute('aria-label', 'Herosaver')
  fab.textContent = 'Herosaver'

  wrap.append(panel, fab)
  shadow.append(style, wrap)

  const stop = event => event.stopPropagation()
  wrap.addEventListener('pointerdown', stop)
  wrap.addEventListener('mousedown', stop)
  wrap.addEventListener('click', stop)
  wrap.addEventListener('keydown', stop)

  const setOpen = open => {
    panel.classList.toggle('open', open)
    fab.setAttribute('aria-expanded', open ? 'true' : 'false')
  }

  fab.addEventListener('click', () => setOpen(!panel.classList.contains('open')))
  close.addEventListener('click', () => setOpen(false))
  grid.addEventListener('click', event => {
    const button = event.target && event.target.closest
      ? event.target.closest('[data-herosaver-export]')
      : null
    if (!button) return
    const format = FORMATS.find(item => item.id === button.getAttribute('data-herosaver-export'))
    if (format) runExport(shadow, format)
  })

  return { panel, fab, setOpen }
}

function removeHosts (doc) {
  for (const host of existingHosts(doc)) {
    if (host && host.parentNode) host.parentNode.removeChild(host)
  }
}

export function unmountHerosaverUI () {
  const doc = browserDocument()
  if (!doc) return false
  const hadHost = existingHosts(doc).length > 0
  removeHosts(doc)
  return hadHost
}

export function mountHerosaverUI () {
  const doc = browserDocument()
  const parent = hostParent(doc)
  if (!doc || !parent || typeof doc.createElement !== 'function') return null

  removeHosts(doc)

  const host = doc.createElement('div')
  host.id = HEROSAVER_UI_HOST_ID
  host.setAttribute('data-herosaver-ui', 'true')
  host.style.setProperty('all', 'initial', 'important')
  host.style.setProperty('position', 'fixed', 'important')
  host.style.setProperty('right', '16px', 'important')
  host.style.setProperty('bottom', '16px', 'important')
  host.style.setProperty('z-index', '2147483646', 'important')
  host.style.setProperty('pointer-events', 'none', 'important')

  const shadow = typeof host.attachShadow === 'function'
    ? host.attachShadow({ mode: 'open' })
    : host
  const widget = buildWidget(shadow, doc)
  parent.appendChild(host)

  const api = {
    host,
    shadow,
    mount: mountHerosaverUI,
    unmount: unmountHerosaverUI,
    open () { widget.setOpen(true) },
    close () { widget.setOpen(false) },
    toggle () { widget.setOpen(!widget.panel.classList.contains('open')) },
    isOpen () { return widget.panel.classList.contains('open') },
    exportFormat (id) {
      const format = FORMATS.find(item => item.id === id)
      if (!format) return Promise.reject(new Error(`Unknown Herosaver format: ${id}`))
      return runExport(shadow, format)
    }
  }

  if (typeof window !== 'undefined') window.herosaverUI = api
  return api
}

function createUiApi () {
  return {
    host: null,
    shadow: null,
    mount: mountHerosaverUI,
    unmount: unmountHerosaverUI,
    open () {
      const api = mountHerosaverUI()
      if (api) api.open()
    },
    close () {
      const doc = browserDocument()
      const host = doc && doc.getElementById(HEROSAVER_UI_HOST_ID)
      if (host && host.shadowRoot) {
        const panel = host.shadowRoot.querySelector('[data-herosaver-panel]')
        if (panel) panel.classList.remove('open')
      }
    },
    toggle () {
      const api = typeof window !== 'undefined' && window.herosaverUI && window.herosaverUI.host
        ? window.herosaverUI
        : mountHerosaverUI()
      if (api && typeof api.toggle === 'function' && api.host) api.toggle()
    },
    isOpen () {
      const doc = browserDocument()
      const host = doc && doc.getElementById(HEROSAVER_UI_HOST_ID)
      const panel = host && host.shadowRoot && host.shadowRoot.querySelector('[data-herosaver-panel]')
      return !!(panel && panel.classList.contains('open'))
    },
    exportFormat (id) {
      const api = mountHerosaverUI()
      if (!api) return Promise.resolve()
      return api.exportFormat(id)
    }
  }
}

export function autoMountHerosaverUI () {
  if (typeof window !== 'undefined' && !window.herosaverUI) {
    window.herosaverUI = createUiApi()
  }
  const doc = browserDocument()
  if (!doc) return null
  if (hostParent(doc)) return mountHerosaverUI()
  if (typeof doc.addEventListener === 'function') {
    const mountWhenReady = () => {
      try {
        mountHerosaverUI()
      } catch (error) {
        console.error('Herosaver: could not mount the export menu.', error)
      }
    }
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', mountWhenReady, { once: true })
    } else {
      mountWhenReady()
    }
  }
  return null
}

try {
  autoMountHerosaverUI()
} catch (error) {
  if (typeof console !== 'undefined' && console.error) {
    console.error('Herosaver: could not mount the export menu.', error)
  }
}
