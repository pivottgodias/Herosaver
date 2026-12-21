import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  EXPORT_ORIENTATION,
  MAX_SUBDIVISION_TRIANGLES,
  MAX_SUBDIVISIONS,
  getCharacter,
  getName,
  resolveSubdivisions,
  subdivide,
  weldSmoothNormals,
  smoothJunctionNormals
} from '../src/utils.js'
import { buildRiggedGroup } from '../src/rigged.js'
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
    expect(window.saveFbx).toBeTypeOf('function')
    expect(window.saveMixamo).toBeTypeOf('function')
    expect(window.savemixamo).toBe(window.saveMixamo)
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
    expect(spy.mock.calls.some(call => Array.isArray(call[0]))).toBe(false)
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

  it('strips frustum-culling corners so exported bounds stay on the character', async () => {
    const positions = []
    const indices = []
    for (let i = 0; i < 200; i++) {
      positions.push((i % 20) * 0.05, Math.floor(i / 20) * 0.05, 0)
    }
    for (let i = 0; i < 197; i++) indices.push(i, i + 1, i + 2)
    const cornerStart = 200
    const corners = [
      -29951, -30814, -29354,
      29951, -30814, -29354,
      -29951, 30814, -29354,
      29951, 30814, -29354,
      -29951, -30814, 29352,
      29951, -30814, 29352,
      -29951, 30814, 29352,
      29951, 30814, 29352
    ]
    for (let i = 0; i < corners.length; i += 3) positions.push(corners[i], corners[i + 1], corners[i + 2])
    indices.push(0, 1, cornerStart)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setIndex(indices)
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.name = 'bodyUpper'
    makeCharacter([mesh], { name: 'Bounds' })

    await window.saveGlb()
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    const accessor = json.accessors[json.meshes[0].primitives[0].attributes.POSITION]
    expect(accessor.count).toBe(199)
    for (const value of accessor.min.concat(accessor.max)) {
      expect(Math.abs(value)).toBeLessThan(50)
    }

    window.saveObj()
    const vertices = objVertices(await lastText())
    expect(vertices.length).toBe(199)
    for (const vertex of vertices) {
      expect(Math.max(Math.abs(vertex[0]), Math.abs(vertex[1]), Math.abs(vertex[2]))).toBeLessThan(50)
    }

    window.saveStl()
    const stl = await lastText()
    expect(stl).not.toMatch(/299510|308140|293540/)
  })

  it('keeps authored smooth normals through the export orientation', async () => {
    const mesh = triangleMesh('body')
    mesh.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
      0, 1, 0,
      0, 1, 0,
      0, 1, 0
    ], 3))
    makeCharacter([mesh], { name: 'Normals' })
    await window.saveGlb()
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    const accessor = json.accessors[json.meshes[0].primitives[0].attributes.NORMAL]
    const view = json.bufferViews[accessor.bufferView]
    const binStart = 20 + jsonLength + 8
    const normals = new Float32Array(bytes.buffer, bytes.byteOffset + binStart + (view.byteOffset || 0) + (accessor.byteOffset || 0), accessor.count * 3)
    // GLB is Y-up, so the authored (0, 1, 0) normal stays +Y.
    // A recomputed face normal for this triangle would be (0, 0, 1).
    expect(normals[0]).toBeCloseTo(0, 4)
    expect(normals[1]).toBeCloseTo(1, 4)
    expect(normals[2]).toBeCloseTo(0, 4)
  })

  it('exports GLB and GLTF upright and keeps STL and OBJ Z-up', async () => {
    const mesh = triangleMesh('body')
    mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 1, 0,
      1, 1, 0,
      0, 2, 0
    ], 3))
    makeCharacter([mesh], { name: 'Upright' })

    await window.saveGlb()
    const glb = await lastBytes()
    const glbJsonLength = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true)
    const glbJson = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + glbJsonLength)))
    const glbAccessor = glbJson.accessors[glbJson.meshes[0].primitives[0].attributes.POSITION]
    const glbView = glbJson.bufferViews[glbAccessor.bufferView]
    const glbStart = 20 + glbJsonLength + 8 + (glbView.byteOffset || 0) + (glbAccessor.byteOffset || 0)
    const glbPositions = new Float32Array(glb.buffer, glb.byteOffset + glbStart, glbAccessor.count * 3)
    expect(glbPositions[1]).toBeCloseTo(10, 4)
    expect(glbPositions[2]).toBeCloseTo(0, 4)

    const gltf = await window.saveGltf()
    const parsed = typeof gltf === 'string' ? JSON.parse(gltf) : gltf
    const uri = parsed.buffers[0].uri
    const binary = Uint8Array.from(atob(uri.slice(uri.indexOf(',') + 1)), char => char.charCodeAt(0))
    const gltfAccessor = parsed.accessors[parsed.meshes[0].primitives[0].attributes.POSITION]
    const gltfView = parsed.bufferViews[gltfAccessor.bufferView]
    const gltfPositions = new Float32Array(binary.buffer, (gltfView.byteOffset || 0) + (gltfAccessor.byteOffset || 0), gltfAccessor.count * 3)
    expect(gltfPositions[1]).toBeCloseTo(10, 4)
    expect(gltfPositions[2]).toBeCloseTo(0, 4)

    window.saveObj()
    const obj = objVertices(await lastText())
    expect(obj[0][1]).toBeCloseTo(0, 4)
    expect(obj[0][2]).toBeCloseTo(10, 4)

    window.saveStl()
    const stl = await lastText()
    const stlVertex = stl.split('\n').map(line => line.trim()).find(line => line.startsWith('vertex '))
    const [, sx, sy, sz] = stlVertex.split(/\s+/)
    expect(Number(sx)).toBeCloseTo(0, 4)
    expect(Number(sy)).toBeCloseTo(0, 4)
    expect(Number(sz)).toBeCloseTo(10, 4)
  })

  it('weld-smooths normals across coincident UV seam vertices', () => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      0, 0, 0,
      0, 0, 0
    ], 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
      1, 0, 0,
      0.8, 0.2, 0,
      -1, 0, 0
    ], 3))
    weldSmoothNormals(geometry)
    const normal = geometry.getAttribute('normal')
    expect(normal.getX(0)).toBeCloseTo(normal.getX(1), 5)
    expect(normal.getY(0)).toBeCloseTo(normal.getY(1), 5)
    expect(normal.getX(2)).toBeCloseTo(-1, 5)
    expect(normal.getY(2)).toBeCloseTo(0, 5)
  })

  it('smooths normals where separate parts meet', () => {
    const group = new THREE.Group()
    const makePart = (name, normal) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0, 1, 1, 0, 0, 2, 0], 3))
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
        normal[0], normal[1], normal[2],
        0, 0, 1,
        0, 0, 1
      ], 3))
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
      mesh.name = name
      group.add(mesh)
    }
    makePart('face', [0, 0.2, 0.98])
    makePart('bodyUpper', [0, -0.2, 0.98])
    smoothJunctionNormals(group)
    const face = group.getObjectByName('face').geometry.getAttribute('normal')
    const body = group.getObjectByName('bodyUpper').geometry.getAttribute('normal')
    expect(face.getY(0)).toBeCloseTo(body.getY(0), 4)
    expect(face.getZ(0)).toBeCloseTo(body.getZ(0), 4)
  })

  it('exports a pruned rig whose skinning matches the baked pose', async () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const spine = new THREE.Bone()
    spine.name = 'spine'
    const unused = new THREE.Bone()
    unused.name = 'unused'
    rootBone.add(spine)
    rootBone.add(unused)

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      1, 0, 0,
      0, 1, 0
    ], 3))
    geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0,
      1, 1, 0, 0,
      1, 1, 0, 0
    ], 4))
    geometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, spine, unused])
    body.bind(skeleton)
    spine.position.set(0, 1, 0)
    const refresh = skeleton.update.bind(skeleton)
    skeleton.update = () => {
      refresh()
      const packed = new Float32Array(skeleton.bones.length * 16)
      for (let i = 0; i < skeleton.bones.length; i++) {
        const matrix = new THREE.Matrix4().multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
        const e = matrix.elements
        const o = i * 16
        packed[o] = e[0]; packed[o + 1] = e[4]; packed[o + 2] = e[8]; packed[o + 3] = e[12]
        packed[o + 4] = e[1]; packed[o + 5] = e[5]; packed[o + 6] = e[9]; packed[o + 7] = e[13]
        packed[o + 8] = e[2]; packed[o + 9] = e[6]; packed[o + 10] = e[10]; packed[o + 11] = e[14]
      }
      skeleton.boneMatrices = packed
    }

    const eye = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      0.1, 0, 0,
      0, 0.1, 0
    ], 3)), new THREE.MeshBasicMaterial())
    eye.name = 'eyeR'
    eye.position.set(0, 0.2, 0)
    spine.add(eye)

    const root = new THREE.Group()
    root.data = { mirroredPose: false, meta: { character_name: 'Rig' } }
    root.add(body)
    root.updateMatrixWorld(true)
    skeleton.update()
    window.CK = { character: root, data: { getJson: () => ({ ok: true }) } }

    await window.saveGlb()
    const bakedBytes = await lastBytes()
    const bakedJsonLength = new DataView(bakedBytes.buffer, bakedBytes.byteOffset, bakedBytes.byteLength).getUint32(12, true)
    const bakedJson = JSON.parse(new TextDecoder().decode(bakedBytes.subarray(20, 20 + bakedJsonLength)))
    const bakedMesh = bakedJson.meshes.find(mesh => {
      const accessor = bakedJson.accessors[mesh.primitives[0].attributes.POSITION]
      return accessor.max && accessor.max[1] > 5
    })
    const bakedAccessor = bakedJson.accessors[bakedMesh.primitives[0].attributes.POSITION]
    const bakedView = bakedJson.bufferViews[bakedAccessor.bufferView]
    const bakedStart = 20 + bakedJsonLength + 8 + (bakedView.byteOffset || 0) + (bakedAccessor.byteOffset || 0)
    const bakedPositions = new Float32Array(bakedBytes.buffer, bakedBytes.byteOffset + bakedStart, bakedAccessor.count * 3)

    const rigged = buildRiggedGroup(root)
    const skinned = rigged.getObjectByName('body')
    expect(skinned.isSkinnedMesh).toBe(true)
    expect(skinned.skeleton.bones.map(bone => bone.name)).toEqual(['root', 'spine'])
    expect(skinned.skeleton.bones.some(bone => bone.name === 'unused')).toBe(false)
    const weights = skinned.geometry.getAttribute('skinWeight')
    for (let i = 0; i < weights.count; i++) {
      const sum = weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i)
      expect(sum).toBeCloseTo(1, 5)
    }

    skinned.skeleton.update()
    const bind = skinned.geometry.getAttribute('position')
    const joints = skinned.geometry.getAttribute('skinIndex')
    const posed = new THREE.Vector3()
    const temp = new THREE.Vector3()
    const skinMatrix = new THREE.Matrix4()
    for (let i = 0; i < bind.count; i++) {
      posed.set(0, 0, 0)
      for (let k = 0; k < 4; k++) {
        const weight = weights.getComponent(i, k)
        if (!weight) continue
        const boneIndex = joints.getComponent(i, k)
        skinMatrix.multiplyMatrices(skinned.skeleton.bones[boneIndex].matrixWorld, skinned.skeleton.boneInverses[boneIndex])
        temp.fromBufferAttribute(bind, i).applyMatrix4(skinned.bindMatrix).applyMatrix4(skinMatrix)
        posed.addScaledVector(temp, weight)
      }
      posed.applyMatrix4(skinned.bindMatrixInverse)
      expect(posed.x).toBeCloseTo(bakedPositions[i * 3] * 0.05, 3)
      expect(posed.y).toBeCloseTo(bakedPositions[i * 3 + 1] * 0.05, 3)
      expect(posed.z).toBeCloseTo(bakedPositions[i * 3 + 2] * 0.05, 3)
    }

    const hostBones = [rootBone, spine]
    for (let i = 0; i < skinned.skeleton.bones.length; i++) {
      const recovered = new THREE.Matrix4().multiplyMatrices(skinned.skeleton.bones[i].matrixWorld, skinned.skeleton.boneInverses[i])
      const source = new THREE.Matrix4().multiplyMatrices(hostBones[i].matrixWorld, skeleton.boneInverses[i])
      expect(recovered.elements[12]).toBeCloseTo(source.elements[12] * 0.5, 4)
      expect(recovered.elements[13]).toBeCloseTo(source.elements[13] * 0.5, 4)
      expect(recovered.elements[14]).toBeCloseTo(source.elements[14] * 0.5, 4)
    }

    const eyeNode = rigged.getObjectByName('eyeR')
    expect(eyeNode.isSkinnedMesh).toBe(true)
    expect(rigged.name).not.toBe('herosaver')
    expect(rigged.getObjectByName('herosaver')).toBeUndefined()
    const eyeJoints = eyeNode.geometry.getAttribute('skinIndex')
    const eyeWeights = eyeNode.geometry.getAttribute('skinWeight')
    expect(eyeWeights.getX(0)).toBeCloseTo(1, 5)
    const eyeBind = eyeNode.geometry.getAttribute('position')
    const rest = new THREE.Vector3().fromBufferAttribute(eyeBind, 1)
    expect(rest.length()).toBeGreaterThan(0.01)

    eyeNode.skeleton.update()
    const posedEye = new THREE.Vector3()
    const eyeSkin = new THREE.Matrix4().multiplyMatrices(
      eyeNode.skeleton.bones[eyeJoints.getX(0)].matrixWorld,
      eyeNode.skeleton.boneInverses[eyeJoints.getX(0)]
    )
    posedEye.fromBufferAttribute(eyeBind, 1).applyMatrix4(eyeSkin)
    const expectedEye = new THREE.Vector3(0.1, 0, 0).applyMatrix4(eye.matrixWorld)
    expect(posedEye.x).toBeCloseTo(expectedEye.x * 0.5, 3)
    expect(posedEye.y).toBeCloseTo(expectedEye.y * 0.5, 3)
    expect(posedEye.z).toBeCloseTo(expectedEye.z * 0.5, 3)

    const anchorIndex = eyeJoints.getX(0)
    const restWorld = eyeNode.skeleton.boneInverses[anchorIndex].clone().invert()
    const anchorWorld = new THREE.Matrix4().copy(spine.matrixWorld)
    anchorWorld.elements[12] *= 0.5
    anchorWorld.elements[13] *= 0.5
    anchorWorld.elements[14] *= 0.5
    const meshWorld = new THREE.Matrix4().copy(eye.matrixWorld)
    meshWorld.elements[12] *= 0.5
    meshWorld.elements[13] *= 0.5
    meshWorld.elements[14] *= 0.5
    const localToAnchor = anchorWorld.clone().invert().multiply(meshWorld)
    const expectedRest = new THREE.Vector3(0.1, 0, 0).multiplyScalar(0.5).applyMatrix4(restWorld.clone().multiply(localToAnchor))
    expect(rest.x).toBeCloseTo(expectedRest.x, 3)
    expect(rest.y).toBeCloseTo(expectedRest.y, 3)
    expect(rest.z).toBeCloseTo(expectedRest.z, 3)

    const glb = await window.saveRiggedGlb()
    expect(glb.byteLength).toBeGreaterThan(100)
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    expect(json.skins.length).toBeGreaterThan(0)
    expect(json.skins[0].joints.length).toBe(2)
    const bodyMesh = json.meshes.find(mesh => mesh.primitives[0].attributes.JOINTS_0 != null)
    expect(bodyMesh.primitives[0].attributes.WEIGHTS_0).toBeTruthy()
    const jointNames = json.skins[0].joints.map(index => json.nodes[index].name)
    expect(jointNames).toContain('spine')
    expect(jointNames).not.toContain('unused')
    expect(json.nodes.some(node => node.name === 'herosaver')).toBe(false)
    const eyeNodeJson = json.nodes.find(node => node.name === 'eyeR')
    expect(eyeNodeJson.skin).toBeGreaterThanOrEqual(0)
  })

  it('falls back when an anchor bone has a degenerate skin matrix', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const jaw = new THREE.Bone()
    jaw.name = 'jaw'
    jaw.position.set(0, 1.5, 0)
    rootBone.add(jaw)

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      0, 1, 0, 0,
      0, 1, 0, 0,
      0, 1, 0, 0
    ], 4))
    geometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, jaw])
    body.bind(skeleton)
    rootBone.updateMatrixWorld(true)
    skeleton.update()
    skeleton.boneMatrices = new Float32Array(32)
    const rootSkin = new THREE.Matrix4().multiplyMatrices(rootBone.matrixWorld, skeleton.boneInverses[0])
    const e = rootSkin.elements
    skeleton.boneMatrices[0] = e[0]; skeleton.boneMatrices[1] = e[4]; skeleton.boneMatrices[2] = e[8]; skeleton.boneMatrices[3] = e[12]
    skeleton.boneMatrices[4] = e[1]; skeleton.boneMatrices[5] = e[5]; skeleton.boneMatrices[6] = e[9]; skeleton.boneMatrices[7] = e[13]
    skeleton.boneMatrices[8] = e[2]; skeleton.boneMatrices[9] = e[6]; skeleton.boneMatrices[10] = e[10]; skeleton.boneMatrices[11] = e[14]

    const teeth = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 0.1, 0, 0, 0, 0.1, 0
    ], 3)), new THREE.MeshBasicMaterial())
    teeth.name = 'teeth'
    teeth.position.set(0, 0.1, 0.2)
    jaw.add(teeth)

    const root = new THREE.Group()
    root.add(body)
    root.updateMatrixWorld(true)
    const rigged = buildRiggedGroup(root)
    const teethNode = rigged.getObjectByName('teeth')
    expect(teethNode.isSkinnedMesh).toBe(true)
    const jawClone = rigged.getObjectByName('jaw')
    const jawWorld = new THREE.Vector3()
    jawClone.getWorldPosition(jawWorld)
    expect(jawWorld.y).toBeCloseTo(1.5 * 0.5, 4)
    const inverse = teethNode.skeleton.boneInverses[teethNode.geometry.getAttribute('skinIndex').getX(0)]
    expect(Math.abs(inverse.determinant())).toBeGreaterThan(1e-6)
    const rest = new THREE.Vector3().fromBufferAttribute(teethNode.geometry.getAttribute('position'), 1)
    expect(rest.length()).toBeGreaterThan(0.01)
  })

  it('keeps child bone world positions across a non-bone parent', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const holder = new THREE.Object3D()
    holder.name = 'holder'
    holder.position.set(0, 2, 0)
    const spine = new THREE.Bone()
    spine.name = 'spine'
    rootBone.add(holder)
    holder.add(spine)

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0,
      1, 1, 0, 0,
      1, 1, 0, 0
    ], 4))
    geometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, spine])
    body.bind(skeleton)
    rootBone.updateMatrixWorld(true)
    skeleton.update()

    const root = new THREE.Group()
    root.add(body)
    root.updateMatrixWorld(true)
    const rigged = buildRiggedGroup(root)
    const clonedSpine = rigged.getObjectByName('spine')
    const world = new THREE.Vector3()
    clonedSpine.getWorldPosition(world)
    expect(clonedSpine.parent.name).toBe('root')
    expect(world.y).toBeCloseTo(1, 4)
  })

  it('lifts local-space teeth onto the head in rest pose without changing the posed vertices', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const head = new THREE.Bone()
    head.name = 'head'
    head.position.set(0, 2.1, 0)
    const tooth = new THREE.Bone()
    tooth.name = 'teeth_TOP_L3_5004_bind_jnt'
    head.add(tooth)
    rootBone.add(head)

    const headGeometry = new THREE.BufferGeometry()
    headGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.2, 2.0, 0,
      0.2, 2.0, 0,
      0, 2.3, 0
    ], 3))
    headGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0,
      1, 1, 0, 0,
      1, 1, 0, 0
    ], 4))
    headGeometry.skinNames = ['skin0']
    const headMesh = new THREE.SkinnedMesh(headGeometry, new THREE.MeshBasicMaterial())
    headMesh.name = 'head'
    headMesh.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, head, tooth])
    headMesh.bind(skeleton)

    const teethGeometry = new THREE.BufferGeometry()
    teethGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.07, -0.04, -0.13,
      0.07, -0.04, -0.13,
      0, 0.02, 0.01
    ], 3))
    teethGeometry.setAttribute('normal', new THREE.Float32BufferAttribute([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1
    ], 3))
    teethGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      2, 1, 0, 0,
      2, 1, 0, 0,
      2, 1, 0, 0
    ], 4))
    teethGeometry.skinNames = ['skin0']
    const teeth = new THREE.SkinnedMesh(teethGeometry, new THREE.MeshBasicMaterial())
    teeth.name = 'teethHumanUpperMiddle'
    teeth.bind(skeleton)

    rootBone.updateMatrixWorld(true)
    skeleton.update()
    // Tooth vertices are authored around the origin. The inverse bind stays near
    // identity, and the skin matrix lifts those vertices up to the head.
    skeleton.boneInverses[2].identity()
    const packed = new Float32Array(skeleton.bones.length * 16)
    for (let i = 0; i < skeleton.bones.length; i++) {
      const matrix = new THREE.Matrix4().multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
      const e = matrix.elements
      const o = i * 16
      packed[o] = e[0]; packed[o + 1] = e[4]; packed[o + 2] = e[8]; packed[o + 3] = e[12]
      packed[o + 4] = e[1]; packed[o + 5] = e[5]; packed[o + 6] = e[9]; packed[o + 7] = e[13]
      packed[o + 8] = e[2]; packed[o + 9] = e[6]; packed[o + 10] = e[10]; packed[o + 11] = e[14]
    }
    skeleton.boneMatrices = packed
    skeleton.update = () => {
      skeleton.boneMatrices = packed
    }

    const root = new THREE.Group()
    root.add(headMesh)
    root.add(teeth)
    root.updateMatrixWorld(true)

    const rigged = buildRiggedGroup(root)
    const teethNode = rigged.getObjectByName('teethHumanUpperMiddle')
    const toothBone = rigged.getObjectByName('teeth_TOP_L3_5004_bind_jnt')
    const toothIndex = teethNode.skeleton.bones.indexOf(toothBone)
    const restBone = teethNode.skeleton.boneInverses[toothIndex].clone().invert()
    expect(restBone.elements[13]).toBeGreaterThan(0.8)
    const restVertex = new THREE.Vector3().fromBufferAttribute(teethNode.geometry.getAttribute('position'), 2)
    expect(restVertex.y).toBeGreaterThan(0.8)

    const raw = new THREE.Vector3(0, 0.02, 0.01).multiplyScalar(0.5)
    const skin = new THREE.Matrix4().makeTranslation(0, 2.1 * 0.5, 0)
    const expected = raw.clone().applyMatrix4(skin)
    const posed = new THREE.Vector3().fromBufferAttribute(teethNode.geometry.getAttribute('position'), 2)
    const posedSkin = new THREE.Matrix4().multiplyMatrices(toothBone.matrixWorld, teethNode.skeleton.boneInverses[toothIndex])
    posed.applyMatrix4(posedSkin)
    expect(posed.x).toBeCloseTo(expected.x, 4)
    expect(posed.y).toBeCloseTo(expected.y, 4)
    expect(posed.z).toBeCloseTo(expected.z, 4)
  })

  it('omits baseRim from static and rigged exports', async () => {
    const body = triangleMesh('body')
    const rim = triangleMesh('baseRim')
    makeCharacter([body, rim], { name: 'Rim' })

    window.saveObj()
    const obj = await lastText()
    expect(obj).toContain('o body')
    expect(obj).not.toContain('o baseRim')

    const rigged = buildRiggedGroup(window.CK.character)
    expect(rigged.getObjectByName('body')).toBeTruthy()
    expect(rigged.getObjectByName('baseRim')).toBeUndefined()
  })

  it('lifts a long local-space tail chain and its mesh together', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const tailOffset = new THREE.Bone()
    tailOffset.name = 'tail_offset_5002'
    tailOffset.position.set(0, 1.2, -0.2)
    const tailHold = new THREE.Bone()
    tailHold.name = 'tail_yhold_5003'
    const bones = [rootBone, tailOffset, tailHold]
    rootBone.add(tailOffset)
    tailOffset.add(tailHold)
    let parent = tailOffset
    for (let i = 1; i <= 6; i++) {
      const bone = new THREE.Bone()
      bone.name = 'tail_z_500' + (3 + i)
      bone.position.set(0, i === 1 ? -0.05 : 0, -0.12)
      parent.add(bone)
      bones.push(bone)
      parent = bone
    }

    const bodyGeometry = new THREE.BufferGeometry()
    bodyGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0, 0.2, 1, 0, 0, 1.2, 0], 3))
    bodyGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0
    ], 4))
    bodyGeometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(bodyGeometry, new THREE.MeshBasicMaterial())
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton(bones)
    body.bind(skeleton)

    const tailGeometry = new THREE.BufferGeometry()
    const tailPositions = [0, 0, 0, 0.02, 0, 0, 0, 0.02, 0]
    const tailSkin = [2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0]
    for (let i = 0; i < 6; i++) {
      tailPositions.push(0, 0, -0.12 * (i + 1), 0.02, 0, -0.12 * (i + 1), 0, 0.02, -0.12 * (i + 1))
      const boneIndex = 3 + i
      for (let v = 0; v < 3; v++) tailSkin.push(boneIndex, 1, 0, 0)
    }
    tailGeometry.setAttribute('position', new THREE.Float32BufferAttribute(tailPositions, 3))
    tailGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute(tailSkin, 4))
    tailGeometry.skinNames = ['skin0']
    const tail = new THREE.SkinnedMesh(tailGeometry, new THREE.MeshBasicMaterial())
    tail.name = 'horseTail'
    tail.bind(skeleton)

    rootBone.updateMatrixWorld(true)
    skeleton.update()
    // Rest pose is local: the tail starts at the origin and runs to z = -0.72.
    skeleton.boneInverses[2].identity()
    for (let i = 3; i < bones.length; i++) {
      skeleton.boneInverses[i].makeTranslation(0, 0, 0.12 * (i - 2))
    }
    const packed = new Float32Array(bones.length * 16)
    for (let i = 0; i < bones.length; i++) {
      const matrix = new THREE.Matrix4().multiplyMatrices(bones[i].matrixWorld, skeleton.boneInverses[i])
      const e = matrix.elements
      const o = i * 16
      packed[o] = e[0]; packed[o + 1] = e[4]; packed[o + 2] = e[8]; packed[o + 3] = e[12]
      packed[o + 4] = e[1]; packed[o + 5] = e[5]; packed[o + 6] = e[9]; packed[o + 7] = e[13]
      packed[o + 8] = e[2]; packed[o + 9] = e[6]; packed[o + 10] = e[10]; packed[o + 11] = e[14]
    }
    skeleton.boneMatrices = packed
    skeleton.update = () => { skeleton.boneMatrices = packed }

    const root = new THREE.Group()
    root.add(body)
    root.add(tail)
    root.updateMatrixWorld(true)

    const rigged = buildRiggedGroup(root)
    const tailNode = rigged.getObjectByName('horseTail')
    for (let i = 1; i <= 6; i++) {
      const bone = rigged.getObjectByName('tail_z_500' + (3 + i))
      const index = tailNode.skeleton.bones.indexOf(bone)
      const rest = tailNode.skeleton.boneInverses[index].clone().invert()
      expect(Math.hypot(rest.elements[12], rest.elements[13], rest.elements[14])).toBeGreaterThan(0.3)
    }
    const hold = rigged.getObjectByName('tail_yhold_5003')
    const holdIndex = tailNode.skeleton.bones.indexOf(hold)
    const holdRest = tailNode.skeleton.boneInverses[holdIndex].clone().invert()
    expect(holdRest.elements[13]).toBeGreaterThan(0.4)

    const positions = tailNode.geometry.getAttribute('position')
    let minY = Infinity
    for (let i = 0; i < positions.count; i++) minY = Math.min(minY, positions.getY(i))
    expect(minY).toBeGreaterThan(0.3)
  })

  it('exports unit-scale bones when the skin matrix is unit scale', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const teethBone = new THREE.Bone()
    teethBone.name = 'teethB_snap_bind_jnt'
    teethBone.position.set(0, 1.4, 0.2)
    teethBone.scale.set(0.4, 0.4, 0.4)
    rootBone.add(teethBone)

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 1.3, 0.2, 0.1, 1.3, 0.2, 0, 1.4, 0.2], 3))
    geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0
    ], 4))
    geometry.skinNames = ['skin0']
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
    mesh.name = 'horseTeethUpper'
    mesh.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, teethBone])
    mesh.bind(skeleton)
    rootBone.updateMatrixWorld(true)
    skeleton.update()
    const packed = new Float32Array(skeleton.bones.length * 16)
    for (let i = 0; i < skeleton.bones.length; i++) {
      const matrix = new THREE.Matrix4().multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
      const e = matrix.elements
      const o = i * 16
      packed[o] = e[0]; packed[o + 1] = e[4]; packed[o + 2] = e[8]; packed[o + 3] = e[12]
      packed[o + 4] = e[1]; packed[o + 5] = e[5]; packed[o + 6] = e[9]; packed[o + 7] = e[13]
      packed[o + 8] = e[2]; packed[o + 9] = e[6]; packed[o + 10] = e[10]; packed[o + 11] = e[14]
    }
    skeleton.boneMatrices = packed
    skeleton.update = () => { skeleton.boneMatrices = packed }

    const root = new THREE.Group()
    root.add(mesh)
    root.updateMatrixWorld(true)
    const rigged = buildRiggedGroup(root)
    const bone = rigged.getObjectByName('teethB_snap_bind_jnt')
    expect(bone.scale.x).toBeCloseTo(1, 4)
    expect(bone.scale.y).toBeCloseTo(1, 4)
    expect(bone.scale.z).toBeCloseTo(1, 4)

    const skinned = rigged.getObjectByName('horseTeethUpper')
    const index = skinned.skeleton.bones.indexOf(bone)
    const ibm = skinned.skeleton.boneInverses[index]
    const columnScale = Math.hypot(ibm.elements[0], ibm.elements[1], ibm.elements[2])
    expect(columnScale).toBeCloseTo(1, 3)
    const recovered = new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, ibm)
    const skin = new THREE.Matrix4().multiplyMatrices(teethBone.matrixWorld, skeleton.boneInverses[1])
    expect(recovered.elements[12]).toBeCloseTo(skin.elements[12] * 0.5, 3)
    expect(recovered.elements[13]).toBeCloseTo(skin.elements[13] * 0.5, 3)
    expect(recovered.elements[0]).toBeCloseTo(skin.elements[0], 3)
  })

  it('skips unnamed child meshes and hidden materials', async () => {
    const body = triangleMesh('body')
    const overlay = triangleMesh('')
    overlay.name = ''
    body.add(overlay)
    const hidden = triangleMesh('hidden')
    hidden.material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 })
    const loose = triangleMesh('')
    loose.name = ''
    const group = new THREE.Group()
    group.add(loose)
    makeCharacter([body, hidden, group], { name: 'Filter' })

    window.saveObj()
    const obj = await lastText()
    expect(obj).toContain('o body')
    expect(obj).toContain('o mesh')
    expect(obj).not.toContain('o hidden')

    const rigged = buildRiggedGroup(window.CK.character)
    const names = []
    rigged.traverse(item => { if (item.isMesh) names.push(item.name) })
    expect(names).toContain('body')
    expect(names).toContain('mesh')
    expect(names).not.toContain('hidden')
    expect(names.filter(name => name === 'mesh')).toHaveLength(1)
  })

  it('lifts a local-space bird wing onto the body in rest pose', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const chest = new THREE.Bone()
    chest.name = 'chest'
    chest.position.set(0, 1.4, 0)
    const wing = new THREE.Bone()
    wing.name = 'wing'
    chest.add(wing)
    rootBone.add(chest)

    const bodyGeometry = new THREE.BufferGeometry()
    bodyGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.2, 1.2, 0,
      0.2, 1.2, 0,
      0, 1.6, 0
    ], 3))
    bodyGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      1, 1, 0, 0,
      1, 1, 0, 0,
      1, 1, 0, 0
    ], 4))
    bodyGeometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(bodyGeometry, new THREE.MeshBasicMaterial())
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, chest, wing])
    body.bind(skeleton)

    const wingGeometry = new THREE.BufferGeometry()
    wingGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      0.4, 0, 0,
      0, 0.1, 0
    ], 3))
    wingGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      2, 1, 0, 0,
      2, 1, 0, 0,
      2, 1, 0, 0
    ], 4))
    wingGeometry.skinNames = ['skin0']
    const wingMesh = new THREE.SkinnedMesh(wingGeometry, new THREE.MeshBasicMaterial())
    wingMesh.name = 'birdWing'
    wingMesh.bind(skeleton)

    rootBone.updateMatrixWorld(true)
    skeleton.update()
    skeleton.boneInverses[2].identity()
    const packed = new Float32Array(skeleton.bones.length * 16)
    for (let i = 0; i < skeleton.bones.length; i++) {
      const matrix = new THREE.Matrix4().multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
      const e = matrix.elements
      const o = i * 16
      packed[o] = e[0]; packed[o + 1] = e[4]; packed[o + 2] = e[8]; packed[o + 3] = e[12]
      packed[o + 4] = e[1]; packed[o + 5] = e[5]; packed[o + 6] = e[9]; packed[o + 7] = e[13]
      packed[o + 8] = e[2]; packed[o + 9] = e[6]; packed[o + 10] = e[10]; packed[o + 11] = e[14]
    }
    skeleton.boneMatrices = packed
    skeleton.update = () => { skeleton.boneMatrices = packed }

    const root = new THREE.Group()
    root.add(body)
    root.add(wingMesh)
    root.updateMatrixWorld(true)
    const rigged = buildRiggedGroup(root)
    const wingNode = rigged.getObjectByName('birdWing')
    const restVertex = new THREE.Vector3().fromBufferAttribute(wingNode.geometry.getAttribute('position'), 1)
    expect(restVertex.y).toBeGreaterThan(0.5)
    expect(restVertex.x).toBeGreaterThan(0.1)

    const wingBone = rigged.getObjectByName('wing')
    const wingIndex = wingNode.skeleton.bones.indexOf(wingBone)
    const posed = restVertex.clone()
    posed.applyMatrix4(new THREE.Matrix4().multiplyMatrices(wingBone.matrixWorld, wingNode.skeleton.boneInverses[wingIndex]))
    const expected = new THREE.Vector3(0.4, 0, 0).multiplyScalar(0.5).applyMatrix4(
      new THREE.Matrix4().makeTranslation(0, 1.4 * 0.5, 0)
    )
    expect(posed.x).toBeCloseTo(expected.x, 3)
    expect(posed.y).toBeCloseTo(expected.y, 3)
    expect(posed.z).toBeCloseTo(expected.z, 3)
  })
})

describe('Hero Forge renderkit geometries', () => {
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const TRANSLATE_X = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1]
  const TRANSLATE_Y2 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]

  function forbid (label) {
    return () => {
      throw new Error(`host ${label} should not be called`)
    }
  }

  function hostAttribute (array, itemSize) {
    return {
      array,
      itemSize,
      normalized: false,
      count: array.length / itemSize,
      getX: forbid('attribute.getX'),
      getY: forbid('attribute.getY'),
      getZ: forbid('attribute.getZ'),
      getW: forbid('attribute.getW'),
      getComponent: forbid('attribute.getComponent'),
      setXYZ: forbid('attribute.setXYZ'),
      applyMatrix4: forbid('attribute.applyMatrix4')
    }
  }

  function hostMatrix (elements) {
    return {
      elements: Float32Array.from(elements),
      applyMatrix4: forbid('matrix.applyMatrix4'),
      multiply: forbid('matrix.multiply'),
      multiplyMatrices: forbid('matrix.multiplyMatrices'),
      clone: forbid('matrix.clone'),
      invert: forbid('matrix.invert')
    }
  }

  function hostGeometry (attributes, extras = {}) {
    return {
      type: 'MixerBufferGeometry',
      isBufferGeometry: true,
      attributes,
      morphAttributes: extras.morphAttributes || {},
      morphTargetDictionary: extras.morphTargetDictionary,
      index: extras.index || null,
      skinIndexNames: extras.skinIndexNames,
      skinWeightNames: extras.skinWeightNames,
      applyMatrix4: forbid('geometry.applyMatrix4'),
      applyMatrix: forbid('geometry.applyMatrix'),
      clone: forbid('geometry.clone'),
      setAttribute: forbid('geometry.setAttribute'),
      addAttribute: forbid('geometry.addAttribute'),
      getAttribute: forbid('geometry.getAttribute'),
      deleteAttribute: forbid('geometry.deleteAttribute'),
      computeVertexNormals: forbid('geometry.computeVertexNormals'),
      toNonIndexed: forbid('geometry.toNonIndexed')
    }
  }

  function hostNode (props = {}) {
    const node = {
      visible: true,
      children: [],
      name: '',
      type: 'Object3D',
      isMesh: false,
      matrixWorld: hostMatrix(IDENTITY),
      ...props
    }
    node.traverseVisible = function (callback) {
      if (this.visible === false) return
      callback(this)
      for (let i = 0; i < this.children.length; i++) this.children[i].traverseVisible(callback)
    }
    return node
  }

  function snapshot (array) {
    return Array.from(array)
  }

  it('exports every format from MixerBufferGeometry without calling host Three.js methods', async () => {
    const bodyPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const body = hostNode({
      name: 'body',
      type: 'MixerMesh',
      isMesh: true,
      matrixWorld: hostMatrix(TRANSLATE_X),
      geometry: hostGeometry({
        position: hostAttribute(bodyPositions, 3)
      }, {
        index: hostAttribute(new Uint16Array([0, 1, 2]), 1)
      })
    })

    const skinPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const skin = hostNode({
      name: 'skin',
      type: 'MixerMesh',
      isMesh: true,
      isSkinnedMesh: false,
      matrixWorld: hostMatrix(IDENTITY),
      bindMatrix: hostMatrix(IDENTITY),
      bindMatrixInverse: hostMatrix(IDENTITY),
      skeleton: {
        type: 'MixerSkeleton',
        bones: [{ name: 'root', matrixWorld: hostMatrix(TRANSLATE_Y2) }],
        boneInverses: [hostMatrix(IDENTITY)]
      },
      geometry: hostGeometry({
        position: hostAttribute(skinPositions, 3),
        skinIndex: hostAttribute(new Uint16Array([
          0, 0, 0, 0,
          0, 0, 0, 0,
          0, 0, 0, 0
        ]), 4),
        skinWeight: hostAttribute(new Float32Array([
          1, 0, 0, 0,
          1, 0, 0, 0,
          1, 0, 0, 0
        ]), 4)
      }, {
        skinIndexNames: ['skinIndex'],
        skinWeightNames: ['skinWeight']
      })
    })

    const morphPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const hideDeltas = new Float32Array([0, 5, 0, 0, 5, 0, 0, 5, 0])
    const bulgeDeltas = new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 0])
    const morphed = hostNode({
      name: 'morphed',
      type: 'MixerMesh',
      isMesh: true,
      matrixWorld: hostMatrix(IDENTITY),
      morphTargetInfluences: [1, 1],
      morphTargetDictionary: { hide: 0, bulge: 1 },
      geometry: hostGeometry({
        position: hostAttribute(morphPositions, 3)
      }, {
        morphAttributes: {
          position: [
            hostAttribute(hideDeltas, 3),
            hostAttribute(bulgeDeltas, 3)
          ]
        }
      })
    })

    const broken = hostNode({
      name: 'legacyGeometry',
      type: 'MixerMesh',
      isMesh: true,
      geometry: {
        type: 'Geometry',
        isBufferGeometry: false,
        applyMatrix4: forbid('legacy.applyMatrix4')
      }
    })

    const character = hostNode({
      name: 'character',
      data: { mirroredPose: false, meta: { character_name: 'Forge' } }
    })
    character.children.push(body, skin, morphed, broken)
    window.CK = {
      character,
      MixerMesh: function MixerMesh () {},
      MixerBufferGeometry: function MixerBufferGeometry () {},
      MixerSkeleton: function MixerSkeleton () {},
      data: { getJson: () => ({ source: 'renderkit' }) }
    }

    const untouched = [
      snapshot(bodyPositions),
      snapshot(skinPositions),
      snapshot(morphPositions),
      snapshot(body.matrixWorld.elements),
      snapshot(skin.skeleton.bones[0].matrixWorld.elements),
      snapshot(skin.skeleton.boneInverses[0].elements)
    ]

    window.saveObj()
    const objects = objByName(await lastText())
    const moved = [
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(2, 0, 0),
      new THREE.Vector3(1, 1, 0)
    ].map(vertex => vertex.applyMatrix4(EXPORT_ORIENTATION))
    objects.body.forEach((vertex, index) => expectVec(vertex, moved[index]))
    expectVec(objects.skin[0], new THREE.Vector3(0, 2, 0).applyMatrix4(EXPORT_ORIENTATION))
    const morphedExpected = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 2, 0)
    ].map(vertex => vertex.applyMatrix4(EXPORT_ORIENTATION))
    objects.morphed.forEach((vertex, index) => expectVec(vertex, morphedExpected[index]))
    expect(objects.legacyGeometry).toBeUndefined()

    window.saveStl(1)
    expect(await lastText()).toContain('solid exported')
    expect(downloadName).toBe('Forge.stl')

    character.data.mirroredPose = true
    window.saveObj()
    const mirrored = objByName(await lastText())
    expectVec(mirrored.body[0], moved[2])
    expectVec(mirrored.body[1], moved[1])
    expectVec(mirrored.body[2], moved[0])
    character.data.mirroredPose = false

    window.saveJson()
    expect(JSON.parse(await lastText())).toEqual({ source: 'renderkit' })

    const glb = await window.saveGlb()
    const bytes = await lastBytes()
    expect(glb).toBeInstanceOf(ArrayBuffer)
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe('glTF')
    expect(downloadName).toBe('Forge.glb')

    const gltf = await window.saveGltf(1)
    const parsed = typeof gltf === 'string' ? JSON.parse(gltf) : gltf
    expect(parsed.asset.version).toBe('2.0')
    expect(parsed.meshes.length).toBeGreaterThanOrEqual(3)
    expect(downloadName).toBe('Forge.gltf')

    expect(snapshot(bodyPositions)).toEqual(untouched[0])
    expect(snapshot(skinPositions)).toEqual(untouched[1])
    expect(snapshot(morphPositions)).toEqual(untouched[2])
    expect(snapshot(body.matrixWorld.elements)).toEqual(untouched[3])
    expect(snapshot(skin.skeleton.bones[0].matrixWorld.elements)).toEqual(untouched[4])
    expect(snapshot(skin.skeleton.boneInverses[0].elements)).toEqual(untouched[5])
  })
})
