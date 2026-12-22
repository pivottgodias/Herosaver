import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HEROSAVER_UI_HOST_ID,
  autoMountHerosaverUI,
  mountHerosaverUI,
  unmountHerosaverUI
} from '../src/ui.js'
import '../src/herosaver.js'

function hosts () {
  return document.querySelectorAll(`#${HEROSAVER_UI_HOST_ID}`)
}

function shadow () {
  const host = document.getElementById(HEROSAVER_UI_HOST_ID)
  expect(host).toBeTruthy()
  expect(host.shadowRoot).toBeTruthy()
  return host.shadowRoot
}

function openMenu () {
  const root = shadow()
  const toggle = root.querySelector('[data-herosaver-toggle]')
  toggle.click()
  return root
}

async function flush () {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  delete window.CK
  unmountHerosaverUI()
  mountHerosaverUI()
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.CK
  unmountHerosaverUI()
})

describe('Herosaver floating UI', () => {
  it('mounts one isolated widget with the export menu', () => {
    expect(hosts()).toHaveLength(1)
    const host = document.getElementById(HEROSAVER_UI_HOST_ID)
    expect(host.getAttribute('data-herosaver-ui')).toBe('true')
    expect(host.style.position).toBe('fixed')
    expect(Number(host.style.zIndex)).toBeGreaterThan(1000)

    const root = shadow()
    expect(root.querySelector('[data-herosaver-toggle]').textContent).toBe('Herosaver')
    expect(root.querySelector('[data-herosaver-subdivisions]')).toBeTruthy()
    expect(root.querySelector('[data-herosaver-name]')).toBeTruthy()
    expect(root.querySelector('label[for="herosaver-filename"]').textContent).toMatch(/FBX \/ Mixamo/)

    const labels = Array.from(root.querySelectorAll('[data-herosaver-export]')).map(button => button.textContent)
    expect(labels).toEqual([
      'GLB',
      'Rigged GLB',
      'Mixamo FBX',
      'FBX',
      'STL',
      'OBJ',
      'glTF',
      'Rigged glTF',
      'JSON'
    ])
    expect(window.herosaverUI).toBeTruthy()
    expect(window.saveGlb).toBeTypeOf('function')
    expect(window.saveMixamo).toBeTypeOf('function')
  })

  it('replaces an existing widget instead of creating duplicates', () => {
    const first = document.getElementById(HEROSAVER_UI_HOST_ID)
    mountHerosaverUI()
    autoMountHerosaverUI()
    expect(hosts()).toHaveLength(1)
    expect(document.getElementById(HEROSAVER_UI_HOST_ID)).not.toBe(first)
  })

  it('opens and closes from the floating button', () => {
    const root = shadow()
    const panel = root.querySelector('[data-herosaver-panel]')
    expect(panel.classList.contains('open')).toBe(false)
    root.querySelector('[data-herosaver-toggle]').click()
    expect(panel.classList.contains('open')).toBe(true)
    root.querySelector('[data-herosaver-toggle]').click()
    expect(panel.classList.contains('open')).toBe(false)
  })

  it('shows a friendly error when window.CK is not ready', async () => {
    const saveGlb = vi.spyOn(window, 'saveGlb')
    const root = openMenu()
    root.querySelector('[data-herosaver-export="glb"]').click()
    await flush()
    expect(saveGlb).not.toHaveBeenCalled()
    expect(root.querySelector('[data-herosaver-status]').textContent).toMatch(/not ready/i)
  })

  it('triggers the matching save functions with subdivision and file name', async () => {
    window.CK = {
      character: { data: { meta: { character_name: 'Ada' } } },
      data: { getJson: () => ({ ok: true }) }
    }
    const spies = {
      saveGlb: vi.spyOn(window, 'saveGlb').mockResolvedValue('glb'),
      saveRiggedGlb: vi.spyOn(window, 'saveRiggedGlb').mockResolvedValue('rigged-glb'),
      saveMixamo: vi.spyOn(window, 'saveMixamo').mockReturnValue('mixamo'),
      saveFbx: vi.spyOn(window, 'saveFbx').mockReturnValue('fbx'),
      saveStl: vi.spyOn(window, 'saveStl').mockReturnValue('stl'),
      saveObj: vi.spyOn(window, 'saveObj').mockReturnValue('obj'),
      saveGltf: vi.spyOn(window, 'saveGltf').mockResolvedValue('gltf'),
      saveRiggedGltf: vi.spyOn(window, 'saveRiggedGltf').mockResolvedValue('rigged-gltf'),
      saveJson: vi.spyOn(window, 'saveJson').mockReturnValue('json')
    }

    const root = openMenu()
    root.querySelector('[data-herosaver-subdivisions]').value = '2'
    root.querySelector('[data-herosaver-name]').value = 'CustomHero'

    const clicks = [
      ['glb', 'saveGlb', [2]],
      ['riggedGlb', 'saveRiggedGlb', [2]],
      ['mixamo', 'saveMixamo', ['CustomHero']],
      ['fbx', 'saveFbx', ['CustomHero', 2]],
      ['stl', 'saveStl', [2]],
      ['obj', 'saveObj', [2]],
      ['gltf', 'saveGltf', [2]],
      ['riggedGltf', 'saveRiggedGltf', [2]],
      ['json', 'saveJson', []]
    ]

    for (const [id, method, args] of clicks) {
      root.querySelector(`[data-herosaver-export="${id}"]`).click()
      await flush()
      expect(spies[method]).toHaveBeenCalledWith(...args)
      expect(root.querySelector('[data-herosaver-status]').textContent).toMatch(/download triggered/i)
    }
  })

  it('omits an empty custom name so FBX and Mixamo keep their defaults', async () => {
    window.CK = {
      character: { data: { meta: { character_name: 'Ada' } } },
      data: { getJson: () => ({ ok: true }) }
    }
    const saveFbx = vi.spyOn(window, 'saveFbx').mockReturnValue('fbx')
    const saveMixamo = vi.spyOn(window, 'saveMixamo').mockReturnValue('mixamo')
    const root = openMenu()
    root.querySelector('[data-herosaver-subdivisions]').value = '1'
    root.querySelector('[data-herosaver-name]').value = '   '

    root.querySelector('[data-herosaver-export="fbx"]').click()
    await flush()
    expect(saveFbx).toHaveBeenCalledWith(1)

    root.querySelector('[data-herosaver-export="mixamo"]').click()
    await flush()
    expect(saveMixamo).toHaveBeenCalledWith()
  })

  it('stays safe when document is undefined', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: undefined
      })
      expect(() => mountHerosaverUI()).not.toThrow()
      expect(mountHerosaverUI()).toBeNull()
      expect(() => autoMountHerosaverUI()).not.toThrow()
      expect(() => unmountHerosaverUI()).not.toThrow()
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'document', descriptor)
      else delete globalThis.document
      mountHerosaverUI()
    }
  })

  it('returns null and does not throw when the document body is missing', () => {
    const body = document.body
    body.remove()
    try {
      expect(() => mountHerosaverUI()).not.toThrow()
      expect(mountHerosaverUI()).toBeNull()
      expect(() => autoMountHerosaverUI()).not.toThrow()
    } finally {
      document.documentElement.appendChild(body)
      mountHerosaverUI()
    }
  })
})
