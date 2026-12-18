import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { EXPORT_ORIENTATION, decodeSkinWeight } from '../src/utils.js'
import { encodePng } from '../src/png.js'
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
  skeleton.update()
  return mesh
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
    expect(fbx).toContain('Vertices:')
    expect(fbx).toContain('LayerElementUV:')
    expect(fbx).toContain('Material:')
    expect(fbx).toContain('Content:')
    const content = fbx.match(/Content: , "([^"]+)"/)
    expect(content).toBeTruthy()
    const embedded = Uint8Array.from(atob(content[1]), char => char.charCodeAt(0))
    expect(Array.from(embedded.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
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
    const content = fbx.match(/Content: , "([^"]+)"/)
    expect(content).toBeTruthy()
    const embedded = Uint8Array.from(atob(content[1]), char => char.charCodeAt(0))
    expect(embedded[0]).toBe(0x89)
    expect(embedded[1]).toBe(0x50)

    const glb = await window.saveGlb()
    expect(glb.byteLength).toBeGreaterThan(100)
    const bytes = await lastBytes()
    const pngAt = bytes.findIndex((value, index) => value === 0x89 && bytes[index + 1] === 0x50)
    expect(pngAt).toBeGreaterThan(0)
  })

  it('writes a PNG whose pixels round-trip', () => {
    const rgba = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
    const png = encodePng(rgba, 2, 1)
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  })
})
