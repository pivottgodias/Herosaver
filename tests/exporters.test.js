import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  EXPORT_ORIENTATION,
  MAX_SUBDIVISION_TRIANGLES,
  MAX_SUBDIVISIONS,
  getCharacter,
  getName,
  resolveSubdivisions,
  subdivide
} from '../src/utils.js'
import '../src/herosaver.js'

const blobs = []
let downloadName = ''

function installDownloadCapture () {
  blobs.length = 0
  downloadName = ''
  if (typeof URL.createObjectURL !== 'function') URL.createObjectURL = () => 'blob:herosaver'
  if (typeof URL.revokeObjectURL !== 'function') URL.revokeObjectURL = () => {}
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob)
    return 'blob:herosaver'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    downloadName = this.download
  })
}

async function lastText () {
  const blob = blobs[blobs.length - 1]
  expect(blob).toBeTruthy()
  return blob.text()
}

async function lastBytes () {
  const blob = blobs[blobs.length - 1]
  expect(blob).toBeTruthy()
  return new Uint8Array(await blob.arrayBuffer())
}

function objVertices (text) {
  return text.split('\n').filter(line => line.startsWith('v ')).map(line => {
    const [, x, y, z] = line.trim().split(/\s+/)
    return [Number(x), Number(y), Number(z)]
  })
}

function objByName (text) {
  const objects = {}
  let current = '_root'
  for (const line of text.split('\n')) {
    if (line.startsWith('o ')) {
      current = line.slice(2).trim()
      objects[current] = []
    } else if (line.startsWith('v ')) {
      const [, x, y, z] = line.trim().split(/\s+/)
      if (!objects[current]) objects[current] = []
      objects[current].push([Number(x), Number(y), Number(z)])
    }
  }
  return objects
}

function expectVec (actual, expected, digits = 4) {
  expect(actual[0]).toBeCloseTo(expected.x, digits)
  expect(actual[1]).toBeCloseTo(expected.y, digits)
  expect(actual[2]).toBeCloseTo(expected.z, digits)
}

function triangleGeometry (positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geometry
}

function triangleMesh (name = 'body') {
  const mesh = new THREE.Mesh(triangleGeometry(), new THREE.MeshBasicMaterial())
  mesh.name = name
  return mesh
}

function makeCharacter (children, { name = 'Tester', mirroredPose = false, json } = {}) {
  const root = new THREE.Group()
  root.name = 'character'
  root.data = {
    mirroredPose,
    meta: { character_name: name }
  }
  for (const child of children) root.add(child)
  root.updateMatrixWorld(true)
  window.CK = {
    character: root,
    data: {
      getJson: () => json || { name, format: 'ck' }
    }
  }
  return root
}

function skinnedTriangle ({ legacy = false } = {}) {
  const geometry = triangleGeometry()
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0
  ], 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
    1, 0, 0, 0,
    1, 0, 0, 0,
    1, 0, 0, 0
  ], 4))
  if (legacy) {
    geometry.skinIndexNames = ['skinIndex']
    geometry.skinWeightNames = ['skinWeight']
  }
  const bone = new THREE.Bone()
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
  mesh.name = legacy ? 'legacySkin' : 'skin'
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  bone.position.set(0, 2, 0)
  mesh.updateMatrixWorld(true)
  return mesh
}

function posedVertices (mesh) {
  mesh.updateMatrixWorld(true)
  const position = mesh.geometry.attributes.position
  const vertices = []
  for (let i = 0; i < position.count; i++) {
    const vertex = new THREE.Vector3().fromBufferAttribute(position, i)
    mesh.applyBoneTransform(i, vertex)
    vertex.applyMatrix4(EXPORT_ORIENTATION)
    vertices.push(vertex)
  }
  return vertices
}

beforeEach(() => {
  delete window.CK
  installDownloadCapture()
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.CK
})

describe('window.CK access', () => {
  it('loads the exporters before window.CK exists', () => {
    expect(window.CK).toBeUndefined()
    expect(window.saveStl).toBeTypeOf('function')
    expect(window.saveObj).toBeTypeOf('function')
    expect(window.saveJson).toBeTypeOf('function')
    expect(window.saveGlb).toBeTypeOf('function')
    expect(window.saveGltf).toBeTypeOf('function')
  })

  it('throws and logs a clear error when window.CK.character is missing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => window.saveStl()).toThrow(/window\.CK\.character/)
    expect(() => window.saveObj()).toThrow(/window\.CK\.character/)
    expect(() => window.saveGlb()).toThrow(/window\.CK\.character/)
    expect(() => window.saveGltf()).toThrow(/window\.CK\.character/)
    expect(() => getCharacter()).toThrow(/window\.CK\.character/)
    expect(error).toHaveBeenCalled()
    expect(error.mock.calls.some(call => String(call[0]).includes('window.CK.character'))).toBe(true)
  })

  it('throws a clear error when the configuration JSON is missing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => window.saveJson()).toThrow(/window\.CK\.data\.getJson/)
    window.CK = {}
    expect(() => window.saveJson()).toThrow(/window\.CK\.data\.getJson/)
    expect(error).toHaveBeenCalled()
  })

  it('uses the character name and falls back to Hero', () => {
    makeCharacter([triangleMesh()], { name: '' })
    expect(getName()).toBe('Hero')
    window.CK.character.data.meta.character_name = 'Ada'
    expect(getName()).toBe('Ada')
    window.CK.character.data = undefined
    expect(getName()).toBe('Hero')
  })
})

describe('mesh baking', () => {
  it('orients a regular mesh and skips geometry that is not a BufferGeometry', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mesh = triangleMesh('body')
    const bad = new THREE.Mesh(new THREE.BufferGeometry())
    bad.geometry = { isBufferGeometry: false }
    bad.name = 'legacyGeometry'
    makeCharacter([bad, mesh], { name: 'Ada', mirroredPose: true })

    expect(() => window.saveStl(99)).not.toThrow()
    expect(downloadName).toBe('Ada.stl')
    expect(warn.mock.calls.some(call => String(call[0]).includes('unsupported geometry'))).toBe(true)
    expect(warn.mock.calls.some(call => String(call[0]).includes('clamped'))).toBe(true)
  })

  it('bakes a rigid mesh through saveObj and saveStl', async () => {
    const parent = new THREE.Group()
    parent.position.set(1, 0, 0)
    const mesh = triangleMesh('body')
    parent.add(mesh)
    makeCharacter([parent])

    window.saveObj()
    const vertices = objVertices(await lastText())
    const expected = [
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(2, 0, 0),
      new THREE.Vector3(1, 1, 0)
    ].map(vertex => vertex.applyMatrix4(EXPORT_ORIENTATION))
    expect(vertices).toHaveLength(3)
    vertices.forEach((vertex, index) => expectVec(vertex, expected[index]))

    window.saveStl()
    const stl = await lastText()
    expect(stl).toContain('solid exported')
    expect(stl).toContain('vertex 10 0 0')
    expect(downloadName).toBe('Tester.stl')
  })

  it('bakes a standard skinned mesh from bone matrices', async () => {
    const mesh = skinnedTriangle()
    const expected = posedVertices(mesh)
    makeCharacter([mesh])
    window.saveObj()
    const vertices = objVertices(await lastText())
    expect(vertices).toHaveLength(expected.length)
    vertices.forEach((vertex, index) => expectVec(vertex, expected[index]))
    expect(vertices[0][2]).toBeCloseTo(20, 4)
  })

  it('bakes a legacy skinIndexNames mesh by attribute name, not by passing an array', async () => {
    const mesh = skinnedTriangle({ legacy: true })
    const spy = vi.spyOn(mesh.geometry, 'getAttribute')
    const expected = posedVertices(mesh)
    makeCharacter([mesh])
    window.saveObj()
    const vertices = objVertices(await lastText())
    vertices.forEach((vertex, index) => expectVec(vertex, expected[index]))
    const names = spy.mock.calls.map(call => call[0])
    expect(names).toContain('skinIndex')
    expect(names).toContain('skinWeight')
    expect(names.some(name => Array.isArray(name))).toBe(false)
  })

  it('does not zero vertices when skinIndexNames is empty or 0', async () => {
    const empty = triangleMesh('emptyNames')
    empty.geometry.skinIndexNames = []
    const numeric = triangleMesh('numericZero')
    numeric.geometry.skinIndexNames = 0
    numeric.position.set(1, 0, 0)
    makeCharacter([empty, numeric])
    window.saveObj()
    const objects = objByName(await lastText())
    expectVec(objects.emptyNames[1], new THREE.Vector3(1, 0, 0).applyMatrix4(EXPORT_ORIENTATION))
    expectVec(objects.numericZero[0], new THREE.Vector3(1, 0, 0).applyMatrix4(EXPORT_ORIENTATION))
    expect(objects.emptyNames[1]).not.toEqual([0, 0, 0])
  })

  it('reads morph target influences from the mesh and skips the hide target', async () => {
    const geometry = triangleGeometry()
    geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, 5, 0, 0, 5, 0, 0, 5, 0], 3),
      new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 1, 0], 3)
    ]
    geometry.morphTargetInfluences = [0, 0]
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.name = 'morphed'
    mesh.morphTargetDictionary = { hide: 0, bulge: 1 }
    mesh.morphTargetInfluences = [1, 1]
    makeCharacter([mesh])

    window.saveObj()
    const vertices = objVertices(await lastText())
    const expected = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 2, 0)
    ].map(vertex => vertex.applyMatrix4(EXPORT_ORIENTATION))
    vertices.forEach((vertex, index) => expectVec(vertex, expected[index]))
  })

  it('applies morph deltas before skinning', async () => {
    const mesh = skinnedTriangle()
    mesh.geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, 1, 0, 0, 0, 0, 0, 0, 0], 3)
    ]
    mesh.morphTargetInfluences = [1]
    mesh.morphTargetDictionary = { lift: 0 }
    makeCharacter([mesh])
    window.saveObj()
    const vertices = objVertices(await lastText())
    const lifted = new THREE.Vector3(0, 1, 0)
    lifted.applyMatrix4(new THREE.Matrix4().makeTranslation(0, 2, 0))
    lifted.applyMatrix4(EXPORT_ORIENTATION)
    expectVec(vertices[0], lifted)
  })

  it('swaps triangle winding when the pose is mirrored', async () => {
    makeCharacter([triangleMesh()], { mirroredPose: true })
    window.saveObj()
    const vertices = objVertices(await lastText())
    const oriented = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 1, 0)
    ].map(vertex => vertex.applyMatrix4(EXPORT_ORIENTATION))
    expectVec(vertices[0], oriented[2])
    expectVec(vertices[1], oriented[1])
    expectVec(vertices[2], oriented[0])
  })

  it('clamps extreme subdivision and leaves base meshes unsmoothed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    body.name = 'body'
    const base = triangleMesh('base')
    makeCharacter([body, base])

    window.saveObj()
    const plain = objByName(await lastText())
    window.saveObj(1)
    const smooth = objByName(await lastText())
    expect(smooth.body.length).toBeGreaterThan(plain.body.length)
    expect(smooth.base).toHaveLength(plain.base.length)

    window.saveObj(1)
    const once = objByName(await lastText())
    window.saveObj(MAX_SUBDIVISIONS)
    const capped = objByName(await lastText())
    window.saveObj(40)
    const extreme = objByName(await lastText())
    expect(extreme.body).toHaveLength(capped.body.length)
    expect(extreme.body.length).toBeGreaterThan(once.body.length)
    expect(warn.mock.calls.some(call => String(call[0]).includes('clamped'))).toBe(true)
    expect(resolveSubdivisions(40)).toBe(MAX_SUBDIVISIONS)
    expect(resolveSubdivisions()).toBe(0)
    expect(resolveSubdivisions(Number.NaN)).toBe(0)
  })

  it('refuses to subdivide a mesh that is already extremely dense', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const geometry = triangleGeometry()
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array((MAX_SUBDIVISION_TRIANGLES + 1) * 3), 1))
    const result = subdivide(geometry, 2)
    expect(result).toBe(geometry)
    expect(warn.mock.calls.some(call => String(call[0]).includes('without subdivision'))).toBe(true)
  })
})

describe('file exporters', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const regular = triangleMesh('body')
    const skinned = skinnedTriangle()
    const geometry = triangleGeometry()
    geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0.5, 0], 3)
    ]
    const morphed = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    morphed.name = 'morphed'
    morphed.morphTargetInfluences = [1]
    const bad = new THREE.Object3D()
    bad.isMesh = true
    bad.geometry = null
    bad.name = 'missing'
    makeCharacter([regular, skinned, morphed, bad], {
      name: 'Mixed',
      mirroredPose: true,
      json: { id: 'mixed', ok: true }
    })
  })

  it('saves STL, OBJ, and JSON from one mixed character', async () => {
    window.saveStl()
    expect(await lastText()).toContain('solid exported')
    expect(downloadName).toBe('Mixed.stl')

    window.saveObj()
    const obj = await lastText()
    expect(obj).toContain('o body')
    expect(obj).toContain('o skin')
    expect(obj).toContain('o morphed')
    expect(obj).not.toContain('o missing')
    expect(downloadName).toBe('Mixed.obj')

    window.saveJson()
    expect(JSON.parse(await lastText())).toEqual({ id: 'mixed', ok: true })
    expect(downloadName).toBe('Mixed.json')
    expect(console.warn.mock.calls.some(call => String(call[0]).includes('unsupported geometry'))).toBe(true)
  })

  it('saves a binary GLB and a JSON GLTF with the same smoothing argument', async () => {
    const glb = await window.saveGlb(1)
    const bytes = await lastBytes()
    expect(glb).toBeInstanceOf(ArrayBuffer)
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('glTF')
    expect(downloadName).toBe('Mixed.glb')

    const gltf = await window.saveGltf(1)
    const parsed = typeof gltf === 'string' ? JSON.parse(gltf) : gltf
    const file = JSON.parse(await lastText())
    expect(parsed.asset.version).toBe('2.0')
    expect(file.meshes.length).toBeGreaterThanOrEqual(3)
    expect(downloadName).toBe('Mixed.gltf')
  })
})
