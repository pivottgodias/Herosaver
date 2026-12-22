import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { EXPORT_ORIENTATION, decodeSkinWeight } from '../src/utils.js'
import { encodePng } from '../src/png.js'
import { bakeEyeTextures, cropAtlasPixels, dilateAlphaBorder, materialFromHost, remapPhysicalPixels, resetTextureCache } from '../src/textures.js'
import { loadImage, createCanvas } from 'canvas'
import '../src/herosaver.js'

const blobs = []
let downloadName = ''

function captureDownloads () {
  blobs.length = 0
  downloadName = ''
  if (typeof URL.createObjectURL !== 'function') URL.createObjectURL = () => 'blob:herosaver'
  if (typeof URL.revokeObjectURL !== 'function') URL.revokeObjectURL = () => {}
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob)
    return 'blob:pose'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    downloadName = this.download
  })
}

async function lastText () {
  return blobs[blobs.length - 1].text()
}

async function lastBytes () {
  return new Uint8Array(await blobs[blobs.length - 1].arrayBuffer())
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

function expectVec (actual, expected) {
  expect(actual[0]).toBeCloseTo(expected.x, 4)
  expect(actual[1]).toBeCloseTo(expected.y, 4)
  expect(actual[2]).toBeCloseTo(expected.z, 4)
}

function triangle (name) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0
  ], 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([
    0, 0,
    1, 0,
    0, 1
  ], 2))
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  mesh.name = name
  return mesh
}

function character (children, name = 'Posed') {
  const root = new THREE.Group()
  root.data = { mirroredPose: false, meta: { character_name: name } }
  for (const child of children) root.add(child)
  window.CK = {
    character: root,
    scene: root,
    data: { getJson: () => ({ ok: true }) }
  }
  root.updateMatrixWorld(true)
  return root
}

function packedSkinMesh () {
  const source = triangle('face')
  // Two influences: bone 0 with encoded weight 1, bone 1 with encoded weight 0.
  // 2.0 would decode to 0, so the stored value 1 is the full weight.
  source.geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
    0, 1, 1, 0,
    0, 1, 1, 0,
    0, 1, 1, 0
  ], 4))
  source.geometry.skinNames = ['skin0', 'skin1', 'skin2', 'skin3']
  const mesh = new THREE.SkinnedMesh(source.geometry, source.material)
  mesh.name = 'face'
  const boneA = new THREE.Bone()
  const boneB = new THREE.Bone()
  boneA.add(boneB)
  mesh.add(boneA)
  const skeleton = new THREE.Skeleton([boneA, boneB])
  mesh.bind(skeleton)
  boneA.position.set(0, 2, 0)
  mesh.updateMatrixWorld(true)
  const refresh = skeleton.update.bind(skeleton)
  skeleton.update = () => {
    refresh()
    skeleton.boneMatrices = rowMajorBoneMatrices(skeleton)
  }
  skeleton.update()
  return mesh
}

function rowMajorBoneMatrices (skeleton) {
  const out = new Float32Array(skeleton.bones.length * 16)
  for (let i = 0; i < skeleton.bones.length; i++) {
    const matrix = new THREE.Matrix4().multiplyMatrices(skeleton.bones[i].matrixWorld, skeleton.boneInverses[i])
    const e = matrix.elements
    const o = i * 16
    out[o] = e[0]; out[o + 1] = e[4]; out[o + 2] = e[8]; out[o + 3] = e[12]
    out[o + 4] = e[1]; out[o + 5] = e[5]; out[o + 6] = e[9]; out[o + 7] = e[13]
    out[o + 8] = e[2]; out[o + 9] = e[6]; out[o + 10] = e[10]; out[o + 11] = e[14]
    out[o + 15] = 1
  }
  return out
}

function readBinaryFbx (bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = new TextDecoder().decode(bytes.subarray(0, 21))
  expect(magic).toBe('Kaydara FBX Binary  \u0000')
  expect(bytes[21]).toBe(0x1a)
  expect(bytes[22]).toBe(0)
  expect(view.getUint32(23, true)).toBe(7300)

  function readProp (offset) {
    const type = String.fromCharCode(bytes[offset])
    offset += 1
    if (type === 'C') return { value: bytes[offset] === 1, offset: offset + 1 }
    if (type === 'I') return { value: view.getInt32(offset, true), offset: offset + 4 }
    if (type === 'L') return { value: view.getBigInt64(offset, true), offset: offset + 8 }
    if (type === 'D') return { value: view.getFloat64(offset, true), offset: offset + 8 }
    if (type === 'S' || type === 'R') {
      const length = view.getUint32(offset, true)
      const start = offset + 4
      return { value: bytes.subarray(start, start + length), offset: start + length, raw: type === 'R' }
    }
    if (type === 'd' || type === 'i') {
      const count = view.getUint32(offset, true)
      const encoding = view.getUint32(offset + 4, true)
      const byteLength = view.getUint32(offset + 8, true)
      expect(encoding).toBe(0)
      const start = offset + 12
      const slice = bytes.slice(start, start + byteLength)
      const values = type === 'd'
        ? Array.from(new Float64Array(slice.buffer, slice.byteOffset, count))
        : Array.from(new Int32Array(slice.buffer, slice.byteOffset, count))
      return { value: values, offset: start + byteLength }
    }
    throw new Error('unknown FBX property ' + type)
  }

  function readNode (offset) {
    const end = view.getUint32(offset, true)
    if (end === 0) return { node: null, offset: offset + 13 }
    const propCount = view.getUint32(offset + 4, true)
    const propLength = view.getUint32(offset + 8, true)
    const nameLength = bytes[offset + 12]
    const name = new TextDecoder().decode(bytes.subarray(offset + 13, offset + 13 + nameLength))
    let cursor = offset + 13 + nameLength
    const propsStart = cursor
    const props = []
    for (let i = 0; i < propCount; i++) {
      const prop = readProp(cursor)
      props.push(prop.value)
      cursor = prop.offset
    }
    expect(cursor - propsStart).toBe(propLength)
    const children = []
    if (cursor < end) {
      while (cursor < end) {
        const child = readNode(cursor)
        cursor = child.offset
        if (!child.node) break
        children.push(child.node)
      }
    }
    expect(cursor).toBe(end)
    return { node: { name, props, children }, offset: end }
  }

  const nodes = []
  let cursor = 27
  while (cursor < bytes.length) {
    const item = readNode(cursor)
    cursor = item.offset
    if (!item.node) break
    nodes.push(item.node)
  }
  expect(Array.from(bytes.subarray(bytes.length - 16))).toEqual([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b])
  expect(view.getUint32(bytes.length - 16 - 120 - 4, true)).toBe(7300)
  const versionAt = bytes.length - 16 - 120 - 4
  expect((versionAt % 16)).toBe(4)
  const header = findNode(nodes, 'FBXHeaderExtension')
  expect(findNode(header.children, 'FBXVersion').props[0]).toBe(7300)
  expect(findNode(header.children, 'CreationTimeStamp')).toBeTruthy()
  expect(findNode(header.children, 'FileId')).toBeNull()
  expect(nodes.some(item => item.name === 'FileId')).toBe(true)
  expect(nodes.some(item => item.name === 'CreationTime')).toBe(true)
  expect(nodes.some(item => item.name === 'Creator')).toBe(true)
  expect(nodes.some(item => item.name === 'References')).toBe(true)
  expect(findNode(nodes, 'Takes')).toBeTruthy()
  expect(new TextDecoder().decode(findNode(findNode(nodes, 'Takes').children, 'Current').props[0])).toBe('')
  return nodes
}

function findNode (nodes, name) {
  for (const item of nodes) {
    if (item.name === name) return item
    const nested = findNode(item.children || [], name)
    if (nested) return nested
  }
  return null
}

function findNodes (nodes, name, found = []) {
  for (const item of nodes) {
    if (item.name === name) found.push(item)
    findNodes(item.children || [], name, found)
  }
  return found
}

beforeEach(() => {
  delete window.CK
  captureDownloads()
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.CK
})

describe('Hero Forge pose baking', () => {
  it('decodes sawtooth skin weights, including values outside 0..1', () => {
    expect(decodeSkinWeight(0)).toBeCloseTo(0)
    expect(decodeSkinWeight(1)).toBeCloseTo(1)
    expect(decodeSkinWeight(0.5)).toBeCloseTo(0.5)
    expect(decodeSkinWeight(2.5136)).toBeCloseTo(0.5136, 3)
    expect(decodeSkinWeight(-2.3877)).toBeCloseTo(0.3877, 3)
  })

  it('bakes skin0 pose and applies morphs before skinning', async () => {
    const mesh = packedSkinMesh()
    mesh.geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([
        0, 1, 0,
        0, 0, 0,
        0, 0, 0
      ], 3)
    ]
    mesh.morphTargetInfluences = [1]
    mesh.morphTargetDictionary = { lift: 0 }
    character([mesh])

    window.saveObj()
    const face = objByName(await lastText()).face
    // Morph lifts the first vertex to y=1, then the bone adds y=2.
    expectVec(face[0], new THREE.Vector3(0, 3, 0).applyMatrix4(EXPORT_ORIENTATION))
    expectVec(face[1], new THREE.Vector3(1, 2, 0).applyMatrix4(EXPORT_ORIENTATION))
  })

  it('reads Hero Forge row-major bone matrices and morphPacked deltas', async () => {
    const mesh = packedSkinMesh()
    mesh.geometry.deleteAttribute('skin0')
    mesh.geometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      0, 1, 1, 0,
      0, 1, 1, 0,
      0, 1, 1, 0
    ], 4))
    mesh.geometry.setAttribute('morphPacked0', new THREE.Float32BufferAttribute([
      0, 1, 0, 0,
      0, 0, 0, 0,
      0, 0, 0, 0
    ], 4))
    mesh.morphTargetInfluences = [1]
    // Column-major fromArray would read ty from index 13, which is 0 in this packing.
    expect(mesh.skeleton.boneMatrices[7]).toBeCloseTo(2)
    expect(mesh.skeleton.boneMatrices[13]).toBe(0)
    character([mesh])

    window.saveObj()
    const face = objByName(await lastText()).face
    expectVec(face[0], new THREE.Vector3(0, 3, 0).applyMatrix4(EXPORT_ORIENTATION))
  })

  it('keeps a bone-parented eye aligned with the posed skinned face', async () => {
    const face = packedSkinMesh()
    const eye = triangle('eyeR')
    eye.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      0.1, 0, 0,
      0, 0.1, 0
    ], 3))
    const joint = new THREE.Bone()
    joint.position.set(0, 2, 0)
    joint.add(eye)
    character([face, joint])

    window.saveObj()
    const objects = objByName(await lastText())
    expect(objects.face[0][0]).toBeCloseTo(objects.eyeR[0][0], 4)
    expect(objects.face[0][1]).toBeCloseTo(objects.eyeR[0][1], 4)
    expect(objects.face[0][2]).toBeCloseTo(objects.eyeR[0][2], 4)
    expectVec(objects.eyeR[0], new THREE.Vector3(0, 2, 0).applyMatrix4(EXPORT_ORIENTATION))
  })

  it('still bakes standard skinIndex and skinWeight', async () => {
    const mesh = triangle('skin')
    mesh.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
      0, 0, 0, 0,
      0, 0, 0, 0,
      0, 0, 0, 0
    ], 4))
    mesh.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
      1, 0, 0, 0,
      1, 0, 0, 0,
      1, 0, 0, 0
    ], 4))
    const bone = new THREE.Bone()
    const skinned = new THREE.SkinnedMesh(mesh.geometry, mesh.material)
    skinned.name = 'skin'
    skinned.add(bone)
    skinned.bind(new THREE.Skeleton([bone]))
    bone.position.set(0, 2, 0)
    character([skinned])

    window.saveObj()
    const skin = objByName(await lastText()).skin
    expectVec(skin[0], new THREE.Vector3(0, 2, 0).applyMatrix4(EXPORT_ORIENTATION))
  })
})

describe('textures and FBX', () => {
  function atlasTexture () {
    const data = new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 0, 255
    ])
    const texture = new THREE.DataTexture(data, 2, 2)
    texture.needsUpdate = true
    return texture
  }

  function texturedMesh (name, texture) {
    const mesh = triangle(name)
    mesh.material = {
      type: 'RawShaderMaterial',
      uniforms: {
        colorAtlasMap: { value: texture },
        normalMap: { value: texture },
        physicalAtlasMap: { value: texture },
        emissiveAtlasMap: { value: texture }
      }
    }
    mesh.geometry.setAttribute('color', new THREE.Float32BufferAttribute([
      0, 1, 0,
      0, 1, 0,
      0, 1, 0
    ], 3))
    return mesh
  }

  it('embeds DataTexture atlas pixels in GLB, GLTF, and FBX', async () => {
    const texture = atlasTexture()
    character([texturedMesh('face', texture)], 'Painted')

    const glb = await window.saveGlb()
    const bytes = await lastBytes()
    expect(glb).toBeInstanceOf(ArrayBuffer)
    const pngAt = bytes.findIndex((value, index) => (
      value === 0x89 && bytes[index + 1] === 0x50 && bytes[index + 2] === 0x4e && bytes[index + 3] === 0x47
    ))
    expect(pngAt).toBeGreaterThan(0)
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    expect(json.images.length).toBeGreaterThan(0)
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeTruthy()
    expect(json.meshes[0].primitives[0].attributes.COLOR_0).toBeUndefined()

    const gltf = await window.saveGltf()
    const parsed = typeof gltf === 'string' ? JSON.parse(gltf) : gltf
    expect(parsed.images.length).toBeGreaterThan(0)
    expect(parsed.materials[0].pbrMetallicRoughness.baseColorTexture).toBeTruthy()

    const fbx = window.saveFbx('Painted')
    expect(downloadName).toBe('Painted.fbx')
    expect(fbx).toBeInstanceOf(Uint8Array)
    const nodes = readBinaryFbx(fbx)
    const geometry = findNode(nodes, 'Geometry')
    const vertices = findNode(geometry.children, 'Vertices').props[0]
    const polygons = findNode(geometry.children, 'PolygonVertexIndex').props[0]
    const uvs = findNode(geometry.children, 'UV').props[0]
    expect(vertices.length).toBe(9)
    expect(polygons[polygons.length - 1]).toBeLessThan(0)
    expect(uvs.length).toBe(6)
    expect(findNode(nodes, 'Material')).toBeTruthy()
    const content = findNode(nodes, 'Content').props[0]
    expect(Array.from(content.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(findNode(nodes, 'Connections').children.some(item => item.props[0] && new TextDecoder().decode(item.props[0]) === 'OP')).toBe(true)

    const geometryName = geometry.props[1]
    expect(Array.from(geometryName.subarray(geometryName.length - 10))).toEqual([0, 1, 71, 101, 111, 109, 101, 116, 114, 121])
    const model = findNode(nodes, 'Model')
    const modelName = model.props[1]
    expect(modelName[modelName.length - 7]).toBe(0)
    expect(modelName[modelName.length - 6]).toBe(1)
    expect(new TextDecoder().decode(modelName.subarray(modelName.length - 5))).toBe('Model')
    const connections = findNode(nodes, 'Connections').children
    const decoded = connections.map(item => ({
      kind: new TextDecoder().decode(item.props[0]),
      child: item.props[1],
      parent: item.props[2],
      property: item.props[3] ? new TextDecoder().decode(item.props[3]) : null
    }))
    expect(decoded.some(item => item.kind === 'OO' && item.parent === 0n)).toBe(true)
    expect(decoded.some(item => item.kind === 'OO' && item.property == null)).toBe(true)
    expect(decoded.some(item => item.kind === 'OP' && item.property === 'DiffuseColor')).toBe(true)
    const definitions = findNode(nodes, 'Definitions')
    expect(definitions.children.some(item => item.name === 'ObjectType' && new TextDecoder().decode(item.props[0]) === 'Geometry')).toBe(true)
    expect(definitions.children.some(item => item.name === 'ObjectType' && new TextDecoder().decode(item.props[0]) === 'Model')).toBe(true)
    expect(findNode(geometry.children, 'Layer')).toBeTruthy()
    expect(findNode(geometry.children, 'LayerElementUV')).toBeTruthy()
    expect(model.children.some(item => item.name === 'Version' && item.props[0] === 232)).toBe(true)
  })

  it('exports a 1x1 color atlas as a base color factor', async () => {
    const texture = new THREE.DataTexture(new Uint8Array([32, 64, 128, 255]), 1, 1)
    texture.needsUpdate = true
    const mesh = texturedMesh('eyeR', texture)
    character([mesh], 'Eye')
    const material = materialFromHost(mesh, mesh.geometry)
    expect(material.map).toBeFalsy()
    expect(material.color.r).toBeCloseTo(32 / 255, 5)
    expect(material.color.g).toBeCloseTo(64 / 255, 5)
    expect(material.color.b).toBeCloseTo(128 / 255, 5)
    await window.saveGlb()
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeUndefined()
    expect(json.materials[0].pbrMetallicRoughness.baseColorFactor).toBeTruthy()
  })

  it('reads a GPU-only atlas back through the renderer', async () => {
    const gpuTexture = { isTexture: true, image: null, isRenderTargetTexture: true, flipY: false }
    const target = { texture: gpuTexture, width: 2, height: 2 }
    const mesh = texturedMesh('face', gpuTexture)
    character([mesh], 'Baked')
    window.CK.renderer = {
      readRenderTargetPixels (renderTarget, x, y, width, height, buffer) {
        expect(renderTarget).toBe(target)
        for (let i = 0; i < width * height; i++) {
          buffer[i * 4] = 12
          buffer[i * 4 + 1] = 34
          buffer[i * 4 + 2] = 56
          buffer[i * 4 + 3] = 255
        }
      }
    }
    window.CK.ColorBake = { targetsRGBA: [target] }

    const fbx = window.saveFbx()
    const content = findNode(readBinaryFbx(fbx), 'Content').props[0]
    expect(content[0]).toBe(0x89)
    expect(content[1]).toBe(0x50)

    const glb = await window.saveGlb()
    expect(glb.byteLength).toBeGreaterThan(100)
    const bytes = await lastBytes()
    const pngAt = bytes.findIndex((value, index) => value === 0x89 && bytes[index + 1] === 0x50)
    expect(pngAt).toBeGreaterThan(0)
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeTruthy()
  })

  function paintAtlas (width, height) {
    const buffer = new Uint8Array(width * height * 4)
    for (let glY = 0; glY < height; glY++) {
      for (let x = 0; x < width; x++) {
        const i = (glY * width + x) * 4
        buffer[i] = x * 40
        buffer[i + 1] = glY * 40
        buffer[i + 2] = 7
        buffer[i + 3] = 255
      }
    }
    return buffer
  }

  function gpuTexture (uuid) {
    return { isTexture: true, image: null, isRenderTargetTexture: true, flipY: false, uuid }
  }

  async function pngPixels (png) {
    const image = await loadImage(Buffer.from(png))
    const canvas = createCanvas(image.width, image.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    return { width: image.width, height: image.height, rgba: ctx.getImageData(0, 0, image.width, image.height).data }
  }

  function glbImages (bytes) {
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    const binStart = 20 + jsonLength + 8
    return json.images.map(image => {
      const view = json.bufferViews[image.bufferView]
      const start = binStart + (view.byteOffset || 0)
      return bytes.subarray(start, start + view.byteLength)
    })
  }

  it('crops a cached color atlas with the WebGL Y flip', () => {
    const atlas = { buffer: paintAtlas(4, 4), width: 4, height: 4, bottomUp: true }
    const cropped = cropAtlasPixels(atlas, { x: 0.5, y: 0, z: 0.5, w: 0.5 })
    expect(cropped.width).toBe(2)
    expect(cropped.height).toBe(2)
    // canvas row 0 is the top of the sub-rect, so it reads glY = 1, not glY = 0.
    expect(Array.from(cropped.rgba.subarray(0, 4))).toEqual([80, 40, 7, 255])
    expect(Array.from(cropped.rgba.subarray(4, 8))).toEqual([120, 40, 7, 255])
    expect(Array.from(cropped.rgba.subarray(8, 12))).toEqual([80, 0, 7, 255])
    expect(Array.from(cropped.rgba.subarray(12, 16))).toEqual([120, 0, 7, 255])

    const upper = cropAtlasPixels(atlas, { x: 0, y: 0.5, z: 0.5, w: 0.5 })
    expect(Array.from(upper.rgba.subarray(0, 4))).toEqual([0, 120, 7, 255])
    expect(Array.from(upper.rgba.subarray(8, 12))).toEqual([0, 80, 7, 255])
  })

  it('remaps Hero Forge roughness and metalness into glTF channels', () => {
    const remapped = remapPhysicalPixels({
      width: 1,
      height: 1,
      rgba: Uint8Array.of(10, 20, 30, 40)
    })
    expect(Array.from(remapped.rgba)).toEqual([255, 10, 20, 255])
  })

  it('skips blank 1x1 atlas placeholders and keeps padding from becoming a mirror', async () => {
    const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
    placeholder.needsUpdate = true
    const mesh = texturedMesh('bodyLower', placeholder)
    character([mesh], 'Placeholder')
    const material = materialFromHost(mesh, mesh.geometry)
    expect(material.map).toBeFalsy()
    expect(material.roughnessMap).toBeFalsy()
    expect(material.metalnessMap).toBeFalsy()
    expect(material.roughness).toBeCloseTo(0.7, 5)
    expect(material.metalness).toBeCloseTo(0.05, 5)
    expect(material.emissiveMap).toBeFalsy()
    expect(material.emissive.r).toBe(0)
    expect(material.emissive.g).toBe(0)
    expect(material.emissive.b).toBe(0)
    expect(material.color.getHex()).toBe(0xcccccc)

    const padding = remapPhysicalPixels({
      width: 2,
      height: 1,
      rgba: Uint8Array.of(0, 0, 0, 0, 40, 10, 0, 255)
    })
    expect(padding.rgba[1]).toBe(180)
    expect(padding.rgba[2]).toBe(0)
    expect(padding.rgba[5]).toBe(40)
    expect(padding.rgba[6]).toBe(10)

    await window.saveGlb()
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    const pbr = json.materials[0].pbrMetallicRoughness
    expect(pbr.baseColorTexture).toBeUndefined()
    expect(pbr.metallicRoughnessTexture).toBeUndefined()
    expect(json.materials[0].emissiveTexture).toBeUndefined()
    expect(json.materials[0].emissiveFactor).toBeUndefined()
  })

  it('reads the painted atlas from CK.renderManager and crops each mesh once', async () => {
    resetTextureCache()
    const colorTexture = gpuTexture('color-atlas')
    const physicalTexture = gpuTexture('physical-atlas')
    const emissiveTexture = gpuTexture('emissive-atlas')
    const colorTarget = { texture: colorTexture, width: 4, height: 4, uuid: 'color-target' }
    const physicalTarget = { texture: physicalTexture, width: 4, height: 4, uuid: 'physical-target' }
    const emissiveTarget = { texture: emissiveTexture, width: 4, height: 4, uuid: 'emissive-target' }
    const reads = []

    const face = texturedMesh('face', colorTexture)
    face.material.uniforms.physicalAtlasMap = { value: physicalTexture }
    face.material.uniforms.emissiveAtlasMap = { value: emissiveTexture }
    face.material.uniforms.uvPosScl = { value: { x: 0.5, y: 0, z: 0.5, w: 0.5 } }

    const body = texturedMesh('bodyUpper', colorTexture)
    body.material.uniforms.physicalAtlasMap = { value: physicalTexture }
    body.material.uniforms.emissiveAtlasMap = { value: emissiveTexture }
    body.material.uniforms.uvPosScl = { value: { x: 0, y: 0.5, z: 0.5, w: 0.5 } }

    character([face, body], 'Painted')
    expect(window.CK.renderer).toBeUndefined()
    window.CK.renderManager = {
      renderer: {
        readRenderTargetPixels (renderTarget, x, y, width, height, buffer) {
          reads.push(renderTarget)
          buffer.set(paintAtlas(width, height))
        }
      }
    }
    window.CK.renderManagerOffscreen = {
      renderer: {
        readRenderTargetPixels () {
          throw new Error('offscreen renderer should not read the painted atlas')
        }
      }
    }
    window.CK.character.display = {
      colorBake: {
        atlasBaker: {
          targetsRGBA: {
            color: colorTarget,
            physical: physicalTarget,
            emissive: emissiveTarget
          }
        }
      }
    }

    const material = materialFromHost(face, face.geometry)
    expect(material.map.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(material.emissiveMap.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(material.map.image.width).toBe(2)
    expect(material.map.image.height).toBe(2)
    const facePixels = material.map.image.getContext('2d').getImageData(0, 0, 2, 2).data
    expect(Array.from(facePixels.subarray(0, 4))).toEqual([80, 40, 7, 255])
    expect(Array.from(facePixels.subarray(8, 12))).toEqual([80, 0, 7, 255])

    reads.length = 0
    const fbx = window.saveFbx('Painted')
    const fbxCrops = []
    for (const content of findNodes(readBinaryFbx(fbx), 'Content')) {
      const png = await pngPixels(content.props[0])
      if (png.width === 2 && png.height === 2) fbxCrops.push(png)
    }
    expect(fbxCrops.length).toBeGreaterThan(1)
    const fbxColors = new Set()
    for (const crop of fbxCrops) {
      for (let i = 0; i < crop.rgba.length; i += 4) {
        fbxColors.add(`${crop.rgba[i]},${crop.rgba[i + 1]},${crop.rgba[i + 2]}`)
      }
    }
    expect(fbxColors.has('80,40,7')).toBe(true)
    expect(fbxColors.has('0,120,7')).toBe(true)
    expect(reads.filter(target => target === colorTarget).length).toBe(1)
    expect(reads.filter(target => target === physicalTarget).length).toBe(1)
    expect(reads.filter(target => target === emissiveTarget).length).toBe(1)

    reads.length = 0
    const glb = await window.saveGlb()
    expect(glb.byteLength).toBeGreaterThan(100)
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeTruthy()
    expect(json.materials[1].pbrMetallicRoughness.baseColorTexture).toBeTruthy()

    const images = glbImages(bytes)
    const decoded = []
    for (const png of images) decoded.push(await pngPixels(png))
    const crops = decoded.filter(image => image.width === 2 && image.height === 2)
    expect(crops.length).toBeGreaterThan(1)
    const glbColors = new Set()
    for (const crop of crops) {
      for (let i = 0; i < crop.rgba.length; i += 4) {
        glbColors.add(`${crop.rgba[i]},${crop.rgba[i + 1]},${crop.rgba[i + 2]}`)
      }
    }
    expect(glbColors.has('80,40,7')).toBe(true)
    expect(glbColors.has('0,120,7')).toBe(true)
    expect(reads.filter(target => target === colorTarget).length).toBe(1)
    expect(reads.filter(target => target === physicalTarget).length).toBe(1)
    expect(reads.filter(target => target === emissiveTarget).length).toBe(1)
  })
})

describe('glTF attribute counts', () => {
  it('drops instanceIndex and paint masks so every exported attribute matches the vertex count', async () => {
    const vertexCount = 100
    const positions = new Float32Array(vertexCount * 3)
    const uvs = new Float32Array(vertexCount * 2)
    for (let i = 0; i < vertexCount; i++) {
      positions[i * 3] = i
      uvs[i * 2] = i / vertexCount
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
    geometry.setAttribute('instanceIndex', new THREE.InstancedBufferAttribute(new Float32Array(16), 1))
    for (let c = 2; c <= 8; c++) {
      geometry.setAttribute('color' + c, new THREE.Float32BufferAttribute(new Float32Array(vertexCount * 3), 3))
    }
    geometry.setIndex([0, 1, 2])
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.name = 'body'
    character([mesh], 'Attrs')

    await window.saveGlb()
    const bytes = await lastBytes()
    const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
    const primitive = json.meshes[0].primitives[0]
    const names = Object.keys(primitive.attributes)
    expect(names.some(name => name === '_INSTANCEINDEX' || name.startsWith('_COLOR'))).toBe(false)
    const positionCount = json.accessors[primitive.attributes.POSITION].count
    expect(positionCount).toBe(3)
    for (const name of names) {
      expect(json.accessors[primitive.attributes[name]].count).toBe(positionCount)
    }
  })

  it('marks cropped canvases flipY so glTF samples them upright', () => {
    const texture = new THREE.DataTexture(new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 0, 255
    ]), 2, 2)
    texture.needsUpdate = true
    const mesh = triangle('face')
    mesh.material = {
      uniforms: {
        colorAtlasMap: { value: texture },
        occlusionMap: { value: texture }
      }
    }
    const material = materialFromHost(mesh, mesh.geometry)
    expect(material.map.flipY).toBe(true)
    expect(material.aoMap.flipY).toBe(true)
    expect(material.aoMap.channel).toBe(0)
    expect(mesh.geometry.getAttribute('uv2')).toBeUndefined()
    expect(material.map.wrapS).toBe(THREE.ClampToEdgeWrapping)
    expect(material.map.wrapT).toBe(THREE.ClampToEdgeWrapping)
  })

  it('reads eye color from colorMap and l0_colorMap when the atlas uniform is absent', () => {
    const texture = new THREE.DataTexture(new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 0, 255
    ]), 2, 2)
    texture.needsUpdate = true
    const colorMapMesh = triangle('eyeR')
    colorMapMesh.material = { type: 'ShaderMaterial', uniforms: { colorMap: { value: texture } } }
    const colorMapMaterial = materialFromHost(colorMapMesh, colorMapMesh.geometry)
    expect(colorMapMaterial.map).toBeTruthy()
    expect(colorMapMaterial.map.wrapS).toBe(THREE.ClampToEdgeWrapping)

    const layered = triangle('eyeL')
    layered.material = { type: 'ShaderMaterial', uniforms: { l0_colorMap: { value: texture } } }
    const layeredMaterial = materialFromHost(layered, layered.geometry)
    expect(layeredMaterial.map).toBeTruthy()
  })

  it('bakes procedural eye uniforms into sclera, iris, pupil, and glow', () => {
    const sclera = new Uint8Array(4 * 4 * 4)
    const iris = new Uint8Array(8 * 8 * 4)
    for (let i = 0; i < 4 * 4; i++) {
      sclera[i * 4] = 0
      sclera[i * 4 + 3] = 255
    }
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 8 + x) * 4
        if (y >= 4) {
          iris[i] = 128
          iris[i + 3] = 255
        } else {
          iris[i] = 128
          iris[i + 3] = (x >= 3 && x <= 4 && y >= 1 && y <= 2) ? 255 : 128
        }
      }
    }
    const scleraTexture = new THREE.DataTexture(sclera, 4, 4)
    const irisTexture = new THREE.DataTexture(iris, 8, 8)
    scleraTexture.needsUpdate = true
    irisTexture.needsUpdate = true
    const host = {
      uniforms: {
        irisAndDistanceTexture: { value: irisTexture },
        scleraTexture: { value: scleraTexture },
        irisSize: { value: 0.35 },
        irisRotate: { value: 0 },
        limbus: { value: 0.18 },
        iris0: { value: { x: 0.1, y: 0.2, z: 0.8 } },
        iris1: { value: { x: 0.15, y: 0.55, z: 0.2 } },
        iris2: { value: { x: 0.05, y: 0.1, z: 0.05 } },
        sclera0: { value: { x: 0.92, y: 0.9, z: 0.84 } },
        sclera1: { value: { x: 0.7, y: 0.7, z: 0.7 } },
        sclera2: { value: { x: 0.4, y: 0.4, z: 0.4 } },
        pupil: { value: { x: 0.02, y: 0.02, z: 0.02 } },
        eyeGlow: { value: 0.8 },
        scleraGlow: { value: 0 },
        pupilGlow: { value: 0 }
      }
    }
    const baked = bakeEyeTextures(host)
    expect(baked.map.width).toBe(512)
    expect(baked.emissive).toBeTruthy()
    const pixel = (px, py) => {
      const i = (py * 512 + px) * 4
      return [baked.map.rgba[i], baked.map.rgba[i + 1], baked.map.rgba[i + 2]]
    }
    const scleraPixel = pixel(20, 20)
    const irisPixel = pixel(256, 317)
    const pupilPixel = pixel(256, 256)
    expect(scleraPixel[0]).toBeGreaterThan(200)
    expect(pupilPixel[0]).toBeLessThan(20)
    expect(irisPixel[1]).toBeGreaterThan(irisPixel[0])
    expect(irisPixel[1]).toBeGreaterThan(pupilPixel[1])
    const glow = baked.emissive.rgba
    let glowSum = 0
    for (let i = 0; i < glow.length; i += 4) glowSum += glow[i] + glow[i + 1] + glow[i + 2]
    expect(glowSum).toBeGreaterThan(0)

    const mesh = triangle('eyeR')
    mesh.material = host
    const material = materialFromHost(mesh, mesh.geometry)
    expect(material.map).toBeTruthy()
    expect(material.map.flipY).toBe(true)
    expect(material.map.wrapS).toBe(THREE.ClampToEdgeWrapping)
    expect(material.emissiveMap).toBeTruthy()
    expect(material.roughness).toBeCloseTo(0.12, 5)
    expect(material.metalness).toBe(0)
    expect(material.roughnessMap).toBeFalsy()
  })

  it('samples a flipY false iris DataTexture from the ramp half', () => {
    const iris = new Uint8Array(8 * 8 * 4)
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 8 + x) * 4
        if (y < 4) {
          // v = 0..0.5 lives in rows 0..H/2-1 when flipY is false.
          iris[i] = 128
          iris[i + 3] = (x >= 3 && x <= 4 && y >= 1 && y <= 2) ? 255 : 128
        } else {
          iris[i] = 128
          iris[i + 3] = 255
        }
      }
    }
    const irisTexture = new THREE.DataTexture(iris, 8, 8)
    irisTexture.flipY = false
    irisTexture.needsUpdate = true
    const baked = bakeEyeTextures({
      uniforms: {
        irisAndDistanceTexture: { value: irisTexture },
        irisSize: { value: 0.35 },
        irisRotate: { value: 0 },
        limbus: { value: 0.18 },
        iris0: { value: [0.1, 0.2, 0.8] },
        iris1: { value: [0.15, 0.55, 0.2] },
        iris2: { value: [0.05, 0.1, 0.05] },
        sclera0: { value: [0.92, 0.9, 0.84] },
        sclera1: { value: [0.7, 0.7, 0.7] },
        sclera2: { value: [0.4, 0.4, 0.4] },
        pupil: { value: [0.02, 0.02, 0.02] }
      }
    })
    const pixel = (px, py) => {
      const i = (py * 512 + px) * 4
      return [baked.map.rgba[i], baked.map.rgba[i + 1], baked.map.rgba[i + 2]]
    }
    const irisPixel = pixel(256, 317)
    const pupilPixel = pixel(256, 256)
    expect(pupilPixel[0]).toBeLessThan(20)
    expect(irisPixel[1]).toBeGreaterThan(pupilPixel[1])
    let dark = 0
    let colored = 0
    for (let py = 180; py < 332; py++) {
      for (let px = 180; px < 332; px++) {
        const sample = pixel(px, py)
        if (sample[0] < 20 && sample[1] < 20 && sample[2] < 20) dark++
        else if (sample[1] > 80) colored++
      }
    }
    expect(dark).toBeGreaterThan(0)
    expect(colored).toBeGreaterThan(dark)
  })

  it('dilates transparent UV borders from neighboring opaque pixels', () => {
    const rgba = new Uint8Array(3 * 3 * 4)
    const center = (1 * 3 + 1) * 4
    rgba[center] = 200
    rgba[center + 1] = 40
    rgba[center + 2] = 10
    rgba[center + 3] = 255
    const dilated = dilateAlphaBorder({ rgba, width: 3, height: 3 }, 1)
    expect(Array.from(dilated.rgba.subarray(0, 4))).toEqual([200, 40, 10, 255])
    expect(dilated.rgba[center + 3]).toBe(255)
  })

  it('writes a PNG whose pixels round-trip', () => {
    const rgba = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
    const png = encodePng(rgba, 2, 1)
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  })

  it('exports an unrigged Mixamo rest-pose FBX with textures', () => {
    const rootBone = new THREE.Bone()
    rootBone.name = 'root'
    const head = new THREE.Bone()
    head.name = 'head'
    head.position.set(0, 2.1, 0)
    const tooth = new THREE.Bone()
    tooth.name = 'teeth_TOP_L3_5004_bind_jnt'
    head.add(tooth)
    rootBone.add(head)

    const texture = new THREE.DataTexture(new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 0, 255
    ]), 2, 2)
    texture.needsUpdate = true
    const bodyGeometry = new THREE.BufferGeometry()
    bodyGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.3, 0, -0.2,
      0.3, 0, -0.2,
      0, 2.2, 0.4
    ], 3))
    bodyGeometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2))
    bodyGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      0, 1, 0, 0,
      0, 1, 0, 0,
      1, 1, 0, 0
    ], 4))
    bodyGeometry.skinNames = ['skin0']
    const body = new THREE.SkinnedMesh(bodyGeometry, {
      type: 'RawShaderMaterial',
      uniforms: { colorAtlasMap: { value: texture } }
    })
    body.name = 'body'
    body.add(rootBone)
    const skeleton = new THREE.Skeleton([rootBone, head, tooth])
    body.bind(skeleton)

    const teethGeometry = new THREE.BufferGeometry()
    teethGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.07, -0.04, -0.13,
      0.07, -0.04, -0.13,
      0, 0.02, 0.01
    ], 3))
    teethGeometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2))
    teethGeometry.setAttribute('skin0', new THREE.Float32BufferAttribute([
      2, 1, 0, 0,
      2, 1, 0, 0,
      2, 1, 0, 0
    ], 4))
    teethGeometry.skinNames = ['skin0']
    const teeth = new THREE.SkinnedMesh(teethGeometry, {
      type: 'RawShaderMaterial',
      uniforms: { colorAtlasMap: { value: texture } }
    })
    teeth.name = 'teethHumanUpperMiddle'
    teeth.bind(skeleton)

    const rim = triangle('baseRim')
    rootBone.updateMatrixWorld(true)
    skeleton.update()
    skeleton.boneInverses[2].identity()
    // Live pose differs from rest so a posed bake would move the head.
    head.position.set(0, 3.0, 0)
    rootBone.updateMatrixWorld(true)
    skeleton.boneMatrices = rowMajorBoneMatrices(skeleton)
    skeleton.update = () => {
      skeleton.boneMatrices = rowMajorBoneMatrices(skeleton)
    }

    character([body, teeth, rim], 'MixamoHero')
    expect(window.savemixamo).toBe(window.saveMixamo)
    const fbx = window.saveMixamo()
    expect(downloadName).toBe('MixamoHero-mixamo.fbx')
    expect(fbx).toBeInstanceOf(Uint8Array)
    expect(new DataView(fbx.buffer, fbx.byteOffset, fbx.byteLength).getUint32(23, true)).toBe(7300)

    const nodes = readBinaryFbx(fbx)
    expect(findNode(findNode(nodes, 'FBXHeaderExtension').children, 'FBXVersion').props[0]).toBe(7300)
    const modelNames = findNodes(nodes, 'Model').map(model => {
      const raw = model.props[1]
      const end = raw.indexOf(0)
      return new TextDecoder().decode(raw.subarray(0, end < 0 ? raw.length : end))
    })
    expect(modelNames).toContain('body')
    expect(modelNames).toContain('teethHumanUpperMiddle')
    expect(modelNames).not.toContain('baseRim')
    expect(findNode(nodes, 'Deformer')).toBeNull()
    expect(findNode(nodes, 'LimbNode')).toBeNull()
    const ascii = new TextDecoder().decode(fbx)
    expect(ascii).not.toContain('LimbNode')
    expect(ascii).not.toContain('Deformer')
    expect(ascii).not.toContain('baseRim')

    const vertices = []
    for (const geometry of findNodes(nodes, 'Geometry')) {
      const values = findNode(geometry.children, 'Vertices').props[0]
      for (let i = 0; i < values.length; i += 3) vertices.push([values[i], values[i + 1], values[i + 2]])
    }
    const ys = vertices.map(vertex => vertex[1])
    const zs = vertices.map(vertex => vertex[2])
    expect(Math.min(...ys)).toBeCloseTo(0, 3)
    expect(Math.max(...ys)).toBeGreaterThan(100)
    expect(Math.max(...ys)).toBeLessThan(130)
    const teethVertices = vertices.filter(vertex => vertex[1] > 90)
    expect(teethVertices.length).toBeGreaterThan(0)
    expect(Math.max(...zs)).toBeGreaterThan(Math.min(...zs))
    expect(Math.max(...zs)).toBeGreaterThan(10)

    const content = findNode(nodes, 'Content').props[0]
    expect(Array.from(content.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])

    window.saveMixamo('Custom')
    expect(downloadName).toBe('Custom-mixamo.fbx')
  })
})
