import { MeshBasicMaterial, Group, Mesh, Matrix3, Matrix4, Vector3, BufferGeometry, BufferAttribute } from 'three'
import { LoopSubdivision } from 'three-subdivide/src/index.js'

// Loop subdivision iterations above this freeze a tab on a real character mesh.
export const MAX_SUBDIVISIONS = 3

// Skip smoothing when the mesh is already this dense. Loop subdivision roughly quadruples the triangle count.
export const MAX_SUBDIVISION_TRIANGLES = 200000

const SKIP_SMOOTH_NAMES = new Set(['base', 'baseRim'])

function materialHidesMesh (material) {
  if (!material) return false
  if (material.visible === false) return true
  if (material.colorWrite === false) return true
  return material.transparent === true && material.opacity === 0
}

// Hero Forge parents unnamed overlay meshes under bodyLower/bodyUpper. Those
// duplicates Z-fight in Blender. Unnamed meshes under a Group or Scene stay.
export function skipExportMesh (mesh) {
  if (!mesh || !mesh.isMesh) return true
  if (mesh.name && mesh.name.toLowerCase() === 'baserim') return true
  if (!mesh.name && mesh.parent && mesh.parent.isMesh) return true
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return materials.some(materialHidesMesh)
}

const _scale = new Matrix4().makeScale(10, 10, 10)
const _rotation = new Matrix4().makeRotationX(Math.PI / 2)

// Historical STL/OBJ orientation: rotate +90° around X into Z-up, then scale by 10.
export const EXPORT_ORIENTATION = new Matrix4().multiplyMatrices(_scale, _rotation)

// glTF and FBX are Y-up. Keep Hero Forge's +Y up and scale by 10.
export const Y_UP_ORIENTATION = new Matrix4().makeScale(10, 10, 10)

const _vertex = new Vector3()
const _base = new Vector3()
const _skinned = new Vector3()
const _temp = new Vector3()
const _boneMatrix = new Matrix4()
const _identity = new Matrix4()
const _normal = new Vector3()
const _skinnedNormal = new Vector3()
const _tempNormal = new Vector3()
const _normalMatrix = new Matrix3()

function missing (detail) {
  const message = `Herosaver: ${detail} Run this on a page where the character viewer has created window.CK.`
  console.error(message)
  throw new Error(message)
}

export function getCK () {
  if (typeof window === 'undefined') return undefined
  return window.CK
}

// Read the live character when an export runs. Do not touch window.CK at import time:
// this file is evaluated as soon as the bookmarklet loads, often before the viewer exists.
export function getCharacter () {
  const ck = getCK()
  if (!ck || !ck.character) {
    missing('window.CK.character is not available.')
  }
  return ck.character
}

export function getName () {
  const ck = getCK()
  const name = ck && ck.character && ck.character.data && ck.character.data.meta
    ? ck.character.data.meta.character_name
    : undefined
  if (name === undefined || name === null || name === '') return 'Hero'
  return String(name)
}

export function resolveSubdivisions (value) {
  if (value === undefined || value === null || value === false || value === '') return 0
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    console.warn(`Herosaver: ignoring subdivision value ${String(value)}. Use a positive number up to ${MAX_SUBDIVISIONS}.`)
    return 0
  }
  const level = Math.floor(numeric)
  if (level > MAX_SUBDIVISIONS) {
    console.warn(`Herosaver: subdivision level ${String(value)} was clamped to ${MAX_SUBDIVISIONS} so the browser tab does not freeze.`)
    return MAX_SUBDIVISIONS
  }
  return level
}

export function triangleCount (geometry) {
  if (!geometry) return 0
  const position = (geometry.attributes && geometry.attributes.position) ||
    (typeof geometry.getAttribute === 'function' ? geometry.getAttribute('position') : null)
  if (!position) return 0
  if (geometry.index && typeof geometry.index.count === 'number') return geometry.index.count / 3
  if (typeof position.count === 'number') return position.count / 3
  if (position.array && position.itemSize) return position.array.length / position.itemSize / 3
  return 0
}

// Hero Forge's renderkit ships its own Three.js. MixerBufferGeometry / MixerMesh /
// MixerSkeleton do not implement applyMatrix4, setAttribute, or getX. Copy the raw
// buffers into objects created by the Three.js bundled with this script.
function typedArrayConstructor (array) {
  if (array && typeof array.constructor === 'function' && array.constructor.BYTES_PER_ELEMENT) {
    return array.constructor
  }
  return Float32Array
}

function adoptAttribute (attr) {
  if (!attr || !attr.itemSize) return null
  const itemSize = attr.itemSize | 0
  const interleaved = !!(attr.data && attr.data.array && attr.data.stride)
  const sourceArray = interleaved ? attr.data.array : attr.array
  if (!sourceArray) return null

  let count = typeof attr.count === 'number' ? attr.count : 0
  if (!count) {
    count = interleaved
      ? Math.floor(sourceArray.length / attr.data.stride)
      : Math.floor(sourceArray.length / itemSize)
  }
  if (!count || itemSize < 1) return null

  const copy = new (typedArrayConstructor(sourceArray))(count * itemSize)
  if (interleaved) {
    const stride = attr.data.stride
    const offset = attr.offset || 0
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < itemSize; k++) {
        copy[i * itemSize + k] = sourceArray[i * stride + offset + k]
      }
    }
  } else if (sourceArray.length === copy.length && typeof copy.set === 'function') {
    copy.set(sourceArray)
  } else {
    const needed = Math.min(copy.length, sourceArray.length)
    for (let i = 0; i < needed; i++) copy[i] = sourceArray[i]
  }
  return new BufferAttribute(copy, itemSize, !!attr.normalized)
}

function matrixElements (matrix) {
  if (!matrix) return null
  if (matrix.elements && matrix.elements.length >= 16) return matrix.elements
  if (typeof matrix.length === 'number' && matrix.length >= 16) return matrix
  return null
}

export function adoptMatrix (matrix) {
  const out = new Matrix4()
  const elements = matrixElements(matrix)
  if (elements) out.fromArray(elements)
  return out
}

function stringList (value) {
  if (!value || typeof value === 'string' || typeof value === 'number' || typeof value.length !== 'number') return null
  const out = []
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] === 'string') out.push(value[i])
  }
  return out.length ? out : null
}

function bakeAttributeName (name, foreign) {
  if (name === 'position' || name === 'normal' || name === 'uv' || name === 'uv1' || name === 'uv2') return true
  if (name === 'skinIndex' || name === 'skinWeight') return true
  if (/^skin\d+$/.test(name) || /^morphTarget\d+$/.test(name) || /^morphPacked\d+$/.test(name)) return true
  const lists = [foreign.skinNames, foreign.skinIndexNames, foreign.skinWeightNames]
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i]
    if (list && typeof list.length === 'number') {
      for (let j = 0; j < list.length; j++) if (list[j] === name) return true
    }
  }
  return false
}

export function adoptGeometry (foreign) {
  const geometry = new BufferGeometry()
  const attributes = foreign.attributes || {}
  const names = Object.keys(attributes)
  const position = attributes.position
  const vertexCount = position && (position.count || (position.array && position.itemSize ? position.array.length / position.itemSize : 0))
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const source = attributes[name]
    if (!bakeAttributeName(name, foreign)) continue
    if (source && source.isInstancedBufferAttribute) continue
    if (name !== 'position' && vertexCount && source && source.count && source.count !== vertexCount) continue
    const adopted = adoptAttribute(source)
    if (adopted) geometry.setAttribute(name, adopted)
  }

  const index = foreign.index
  if (index && index.array) {
    const adoptedIndex = adoptAttribute(index.itemSize ? index : {
      array: index.array,
      itemSize: 1,
      count: index.count || index.array.length,
      normalized: false
    })
    if (adoptedIndex) geometry.setIndex(adoptedIndex)
  }

  const morphAttributes = foreign.morphAttributes || {}
  const morphNames = Object.keys(morphAttributes)
  for (let i = 0; i < morphNames.length; i++) {
    const list = morphAttributes[morphNames[i]]
    if (!list || !list.length) continue
    const adopted = []
    for (let j = 0; j < list.length; j++) {
      const attr = adoptAttribute(list[j])
      if (attr) adopted.push(attr)
    }
    if (adopted.length) geometry.morphAttributes[morphNames[i]] = adopted
  }

  if (foreign.morphTargetDictionary && typeof foreign.morphTargetDictionary === 'object') {
    geometry.morphTargetDictionary = { ...foreign.morphTargetDictionary }
  }
  const skinIndexNames = stringList(foreign.skinIndexNames)
  const skinWeightNames = stringList(foreign.skinWeightNames)
  const skinNames = stringList(foreign.skinNames)
  if (skinIndexNames) geometry.skinIndexNames = skinIndexNames
  if (skinWeightNames) geometry.skinWeightNames = skinWeightNames
  if (skinNames) geometry.skinNames = skinNames
  return geometry
}

export function hasPositionData (geometry) {
  if (!geometry || geometry.isBufferGeometry === false) return false
  const position = geometry.attributes && geometry.attributes.position
  if (!position) return false
  if (position.array && position.array.length) return true
  return !!(position.data && position.data.array && position.data.array.length)
}

export function subdivide (geometry, subdivisions) {
  const level = resolveSubdivisions(subdivisions)
  if (level === 0) return geometry
  if (triangleCount(geometry) > MAX_SUBDIVISION_TRIANGLES) {
    console.warn(`Herosaver: mesh has more than ${MAX_SUBDIVISION_TRIANGLES} triangles; exporting it without subdivision.`)
    return geometry
  }
  try {
    geometry.deleteAttribute('normal')
    return LoopSubdivision.modify(geometry, level, {
      maxTriangles: MAX_SUBDIVISION_TRIANGLES
    })
  } catch (error) {
    console.warn('Herosaver: subdivision failed; exporting the unsmoothed mesh.', error)
    return geometry
  }
}

// Reverse the winding of each triangle. The character viewer's mirrored pose
// flips faces, and this matches the previous exporter's correction.
function mirror (geometry) {
  const source = geometry.index ? geometry.toNonIndexed() : geometry
  const position = source.attributes.position
  const triangles = Math.floor(position.count / 3) * 3
  const names = Object.keys(source.attributes)
  for (let i = 0; i < triangles; i += 3) {
    for (let n = 0; n < names.length; n++) {
      const attr = source.attributes[names[n]]
      const size = attr.itemSize
      for (let k = 0; k < size; k++) {
        const tmp = attr.array[i * size + k]
        attr.array[i * size + k] = attr.array[(i + 2) * size + k]
        attr.array[(i + 2) * size + k] = tmp
      }
      attr.needsUpdate = true
    }
  }
  source.deleteAttribute('normal')
  return source
}

function transformNormal (normal, matrix) {
  _normalMatrix.getNormalMatrix(matrix)
  normal.applyMatrix3(_normalMatrix)
  if (normal.lengthSq() > 0) normal.normalize()
  return normal
}

// Viewer morphs are offsets added on top of the base vertex (what this tool has
// always done). Influences live on the mesh; a geometry-level copy is ignored.
function morphPositionList (geometry) {
  const packed = geometry.morphAttributes && geometry.morphAttributes.position
  if (packed && packed.length) return packed
  const listed = []
  for (let i = 0; geometry.getAttribute('morphTarget' + i); i++) {
    listed.push(geometry.getAttribute('morphTarget' + i))
  }
  if (listed.length) return listed
  // The live vertex shader adds morphPackedN.xyz * morphTargetInfluences[N].
  for (let i = 0; geometry.getAttribute('morphPacked' + i); i++) {
    listed.push(geometry.getAttribute('morphPacked' + i))
  }
  return listed
}

export function bakeMorphTargets (mesh, geometry) {
  const influences = mesh.morphTargetInfluences
  const morphPositions = morphPositionList(geometry)
  if (!influences || !morphPositions || morphPositions.length === 0) return

  const dictionary = mesh.morphTargetDictionary || geometry.morphTargetDictionary || {}
  const position = geometry.attributes.position

  for (let i = 0; i < position.count; i++) {
    let x = position.getX(i)
    let y = position.getY(i)
    let z = position.getZ(i)
    for (let mt = 0; mt < morphPositions.length; mt++) {
      if (dictionary.hide === mt) continue
      const influence = Number(influences[mt]) || 0
      if (influence === 0) continue
      const morph = morphPositions[mt]
      x += morph.getX(i) * influence
      y += morph.getY(i) * influence
      z += morph.getZ(i) * influence
    }
    position.setXYZ(i, x, y, z)
  }
  position.needsUpdate = true
}

// Custom viewer meshes name their skinning attributes. A missing list, an empty
// list, or a numeric 0 means "not this path" — the old `=== 0` check never
// matched an array and an empty array zeroed every vertex.
function legacySkinSets (geometry) {
  const names = stringList(geometry.skinIndexNames)
  if (!names) return null
  const weightNames = stringList(geometry.skinWeightNames)
  if (!weightNames || weightNames.length < names.length) {
    console.warn('Herosaver: geometry.skinIndexNames is set without matching skinWeightNames; skipping custom skinning.')
    return null
  }
  return names.map((indexName, i) => ({ index: indexName, weight: weightNames[i] }))
}

function bakeWeightedSkin (mesh, geometry, sets, useBindMatrix) {
  const skeleton = mesh.skeleton
  const bones = skeleton && skeleton.bones
  const inverses = skeleton && skeleton.boneInverses
  if (!bones || !bones.length || !inverses) {
    console.warn('Herosaver: skinned mesh is missing a skeleton; using its world matrix.', mesh.name || mesh)
    geometry.applyMatrix4(adoptMatrix(mesh.matrixWorld))
    return
  }

  const boneMatrices = new Array(bones.length)
  const inverseMatrices = new Array(inverses.length)
  for (let b = 0; b < bones.length; b++) {
    boneMatrices[b] = bones[b] && matrixElements(bones[b].matrixWorld) ? adoptMatrix(bones[b].matrixWorld) : null
  }
  for (let b = 0; b < inverses.length; b++) {
    inverseMatrices[b] = matrixElements(inverses[b]) ? adoptMatrix(inverses[b]) : null
  }

  const bindMatrix = useBindMatrix ? adoptMatrix(mesh.bindMatrix) : _identity
  const bindInverse = useBindMatrix ? adoptMatrix(mesh.bindMatrixInverse) : _identity
  const worldMatrix = adoptMatrix(mesh.matrixWorld)
  const position = geometry.attributes.position

  for (let i = 0; i < position.count; i++) {
    _base.fromBufferAttribute(position, i).applyMatrix4(bindMatrix)
    _skinned.set(0, 0, 0)
    let totalWeight = 0

    for (let s = 0; s < sets.length; s++) {
      const set = sets[s]
      if (typeof set.index !== 'string' || typeof set.weight !== 'string') {
        console.warn('Herosaver: skinning attribute name is not a string; skipping that set.', set.index)
        continue
      }
      const indices = geometry.getAttribute(set.index)
      const weights = geometry.getAttribute(set.weight)
      if (!indices || !weights) {
        console.warn(`Herosaver: missing skinning attribute "${set.index}" or "${set.weight}".`)
        continue
      }
      const limit = Math.min(4, indices.itemSize || 0, weights.itemSize || 0)
      for (let k = 0; k < limit; k++) {
        const weight = weights.getComponent(i, k)
        if (!weight) continue
        const boneIndex = indices.getComponent(i, k) | 0
        const boneMatrix = boneMatrices[boneIndex]
        const inverseMatrix = inverseMatrices[boneIndex]
        if (!boneMatrix || !inverseMatrix) continue
        _boneMatrix.multiplyMatrices(boneMatrix, inverseMatrix)
        _temp.copy(_base).applyMatrix4(_boneMatrix)
        _skinned.addScaledVector(_temp, weight)
        totalWeight += weight
      }
    }

    if (totalWeight === 0) {
      _vertex.fromBufferAttribute(position, i).applyMatrix4(worldMatrix)
    } else {
      _vertex.copy(_skinned).applyMatrix4(bindInverse)
    }
    position.setXYZ(i, _vertex.x, _vertex.y, _vertex.z)

    const normals = geometry.getAttribute('normal')
    if (normals) {
      if (totalWeight === 0) {
        _normal.fromBufferAttribute(normals, i)
        transformNormal(_normal, worldMatrix)
      } else {
        _normal.fromBufferAttribute(normals, i)
        transformNormal(_normal, bindMatrix)
        _skinnedNormal.set(0, 0, 0)
        for (let s = 0; s < sets.length; s++) {
          const set = sets[s]
          const indices = geometry.getAttribute(set.index)
          const weights = geometry.getAttribute(set.weight)
          if (!indices || !weights) continue
          const limit = Math.min(4, indices.itemSize || 0, weights.itemSize || 0)
          for (let k = 0; k < limit; k++) {
            const weight = weights.getComponent(i, k)
            if (!weight) continue
            const boneIndex = indices.getComponent(i, k) | 0
            const boneMatrix = boneMatrices[boneIndex]
            const inverseMatrix = inverseMatrices[boneIndex]
            if (!boneMatrix || !inverseMatrix) continue
            _boneMatrix.multiplyMatrices(boneMatrix, inverseMatrix)
            _tempNormal.copy(_normal)
            transformNormal(_tempNormal, _boneMatrix)
            _skinnedNormal.addScaledVector(_tempNormal, weight)
          }
        }
        _skinnedNormal.multiplyScalar(1 / totalWeight)
        transformNormal(_skinnedNormal, bindInverse)
        _normal.copy(_skinnedNormal)
      }
      normals.setXYZ(i, _normal.x, _normal.y, _normal.z)
      normals.needsUpdate = true
    }
  }
  position.needsUpdate = true
}

// Hero Forge stores each influence as [boneIndex, encodedWeight]. The vertex
// shader turns the stored value into a 0..1 weight with a triangle wave:
// abs(mod(value + 1, 2) - 1). Values already in 0..1 are unchanged.
export function decodeSkinWeight (value) {
  let wrapped = (Number(value) + 1) % 2
  if (wrapped < 0) wrapped += 2
  return Math.abs(wrapped - 1)
}

export function packedSkinNames (geometry) {
  const names = []
  const listed = stringList(geometry.skinNames) || ['skin0', 'skin1', 'skin2', 'skin3']
  for (let i = 0; i < listed.length; i++) {
    if (geometry.getAttribute(listed[i]) && !names.includes(listed[i])) names.push(listed[i])
  }
  for (let i = 0; i < 8; i++) {
    const name = 'skin' + i
    if (geometry.getAttribute(name) && !names.includes(name)) names.push(name)
  }
  return names.length ? names : null
}

function copyFloatArray (source) {
  if (!source || typeof source.length !== 'number' || source.length < 16) return null
  const copy = new Float32Array(source.length)
  for (let i = 0; i < source.length; i++) copy[i] = source[i]
  return copy
}

export function copyBoneMatrices (skeleton) {
  const fromMatrices = copyFloatArray(skeleton && skeleton.boneMatrices)
  if (fromMatrices) return fromMatrices
  const image = skeleton && skeleton.boneTexture && skeleton.boneTexture.image
  return copyFloatArray(image && image.data)
}

// Hero Forge packs each bone as three rows in boneMatrices / boneTexture:
// [r0, r1, r2, tx,  r3, r4, r5, ty,  r6, r7, r8, tz,  padding].
// The vertex shader rebuilds columns from those rows. Matrix4.fromArray would
// read the same floats as column-major and collapse the pose.
export function matrixFromHeroForgeBone (data, offset) {
  return new Matrix4().set(
    data[offset], data[offset + 1], data[offset + 2], data[offset + 3],
    data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7],
    data[offset + 8], data[offset + 9], data[offset + 10], data[offset + 11],
    0, 0, 0, 1
  )
}

function boneMatrixAt (skeleton, boneIndex, boneMatrices, cache) {
  if (cache[boneIndex]) return cache[boneIndex]
  let matrix = null
  if (boneMatrices && boneMatrices.length >= (boneIndex + 1) * 16) {
    matrix = matrixFromHeroForgeBone(boneMatrices, boneIndex * 16)
  } else if (skeleton && skeleton.bones && skeleton.boneInverses) {
    const bone = skeleton.bones[boneIndex]
    const inverse = skeleton.boneInverses[boneIndex]
    if (bone && inverse && matrixElements(bone.matrixWorld) && matrixElements(inverse)) {
      // bones[i].matrixWorld * boneInverses[i] is already a column-major Matrix4.
      matrix = new Matrix4().multiplyMatrices(adoptMatrix(bone.matrixWorld), adoptMatrix(inverse))
    }
  }
  cache[boneIndex] = matrix
  return matrix
}

function skinBind (mesh) {
  const bindMatrix = adoptMatrix(mesh.bindMatrix)
  const worldMatrix = adoptMatrix(mesh.matrixWorld)
  let bindInverse
  if (mesh.bindMode === 'detached') {
    bindInverse = matrixElements(mesh.bindMatrixInverse)
      ? adoptMatrix(mesh.bindMatrixInverse)
      : bindMatrix.clone().invert()
  } else {
    // Attached mode, which Hero Forge uses: bindMatrixInverse tracks matrixWorld.
    bindInverse = worldMatrix.clone().invert()
  }
  return { bindMatrix, bindInverse, worldMatrix }
}

function bakePackedSkin (mesh, geometry, names) {
  const skeleton = mesh.skeleton
  if (!skeleton || !skeleton.bones || !skeleton.bones.length) {
    console.warn('Herosaver: skinned mesh is missing a skeleton; using its world matrix.', mesh.name || mesh)
    geometry.applyMatrix4(adoptMatrix(mesh.matrixWorld))
    return
  }

  const boneMatrices = copyBoneMatrices(skeleton)
  const cache = []
  const bind = skinBind(mesh)
  const position = geometry.attributes.position
  const attrs = names.map(name => geometry.getAttribute(name)).filter(Boolean)

  for (let i = 0; i < position.count; i++) {
    _base.fromBufferAttribute(position, i).applyMatrix4(bind.bindMatrix)
    _skinned.set(0, 0, 0)
    let skinSum = 0

    for (let a = 0; a < attrs.length; a++) {
      const attr = attrs[a]
      const pairs = Math.floor((attr.itemSize || 0) / 2)
      for (let p = 0; p < pairs; p++) {
        const boneIndex = Math.round(attr.getComponent(i, p * 2))
        const weight = decodeSkinWeight(attr.getComponent(i, p * 2 + 1))
        if (!weight) continue
        const boneMatrix = boneMatrixAt(skeleton, boneIndex, boneMatrices, cache)
        if (!boneMatrix) continue
        _temp.copy(_base).applyMatrix4(boneMatrix)
        _skinned.addScaledVector(_temp, weight)
        skinSum += weight
      }
    }

    if (skinSum === 0) {
      _vertex.fromBufferAttribute(position, i).applyMatrix4(bind.worldMatrix)
    } else {
      _skinned.multiplyScalar(1 / skinSum)
      _vertex.copy(_skinned).applyMatrix4(bind.bindInverse).applyMatrix4(bind.worldMatrix)
    }
    position.setXYZ(i, _vertex.x, _vertex.y, _vertex.z)

    const normals = geometry.getAttribute('normal')
    if (normals) {
      if (skinSum === 0) {
        _normal.fromBufferAttribute(normals, i)
        transformNormal(_normal, bind.worldMatrix)
      } else {
        _normal.fromBufferAttribute(normals, i)
        transformNormal(_normal, bind.bindMatrix)
        _skinnedNormal.set(0, 0, 0)
        for (let a = 0; a < attrs.length; a++) {
          const attr = attrs[a]
          const pairs = Math.floor((attr.itemSize || 0) / 2)
          for (let p = 0; p < pairs; p++) {
            const boneIndex = Math.round(attr.getComponent(i, p * 2))
            const weight = decodeSkinWeight(attr.getComponent(i, p * 2 + 1))
            if (!weight) continue
            const boneMatrix = boneMatrixAt(skeleton, boneIndex, boneMatrices, cache)
            if (!boneMatrix) continue
            _tempNormal.copy(_normal)
            transformNormal(_tempNormal, boneMatrix)
            _skinnedNormal.addScaledVector(_tempNormal, weight)
          }
        }
        _skinnedNormal.multiplyScalar(1 / skinSum)
        transformNormal(_skinnedNormal, bind.bindInverse)
        transformNormal(_skinnedNormal, bind.worldMatrix)
        _normal.copy(_skinnedNormal)
      }
      normals.setXYZ(i, _normal.x, _normal.y, _normal.z)
      normals.needsUpdate = true
    }
  }
  position.needsUpdate = true
}

function bakeMesh (mesh, orientation) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)

  const legacy = legacySkinSets(geometry)
  const packed = packedSkinNames(geometry)
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  if (legacy) {
    bakeWeightedSkin(mesh, geometry, legacy, false)
  } else if (mesh.skeleton && packed) {
    bakePackedSkin(mesh, geometry, packed)
  } else if (mesh.skeleton && skinIndex && skinWeight) {
    bakeWeightedSkin(mesh, geometry, [{ index: 'skinIndex', weight: 'skinWeight' }], true)
  } else {
    geometry.applyMatrix4(adoptMatrix(mesh.matrixWorld))
  }

  geometry.applyMatrix4(orientation || EXPORT_ORIENTATION)
  return geometry
}

function median (values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (!sorted.length) return 0
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function percentile (sorted, fraction) {
  if (!sorted.length) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}

// Hero Forge appends frustum-culling corners far outside the character.
// A vertex is an outlier when it sits more than 50× the 95th-percentile
// distance from the median and more than 500 units away.
function outlierVertices (position) {
  const count = position.count
  const xs = new Array(count)
  const ys = new Array(count)
  const zs = new Array(count)
  for (let i = 0; i < count; i++) {
    xs[i] = position.getX(i)
    ys[i] = position.getY(i)
    zs[i] = position.getZ(i)
  }
  const cx = median(xs)
  const cy = median(ys)
  const cz = median(zs)
  const distances = new Array(count)
  for (let i = 0; i < count; i++) {
    distances[i] = Math.hypot(xs[i] - cx, ys[i] - cy, zs[i] - cz)
  }
  const extent = percentile(distances.slice().sort((a, b) => a - b), 0.95)
  const outliers = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    if (distances[i] > extent * 50 && distances[i] > 500) outliers[i] = 1
  }
  return outliers
}

export function compactGeometry (geometry) {
  const position = geometry.getAttribute('position')
  if (!position || !position.count) return geometry
  const outliers = outlierVertices(position)
  const index = geometry.getIndex()
  const triangleCount = Math.floor((index ? index.count : position.count) / 3)
  const kept = []
  for (let t = 0; t < triangleCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2
    if (a >= position.count || b >= position.count || c >= position.count) continue
    if (outliers[a] || outliers[b] || outliers[c]) continue
    kept.push(a, b, c)
  }
  if (!kept.length) {
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return geometry
  }

  const remap = new Map()
  const order = []
  for (let i = 0; i < kept.length; i++) {
    const oldIndex = kept[i]
    if (remap.has(oldIndex)) continue
    remap.set(oldIndex, order.length)
    order.push(oldIndex)
  }

  const unchanged = order.length === position.count && kept.length === (index ? index.count : position.count)
  if (!unchanged) {
    for (const name of Object.keys(geometry.attributes)) {
      const attr = geometry.attributes[name]
      const itemSize = attr.itemSize
      const next = new attr.array.constructor(order.length * itemSize)
      for (let i = 0; i < order.length; i++) {
        const src = order[i] * itemSize
        const dst = i * itemSize
        for (let k = 0; k < itemSize; k++) next[dst + k] = attr.array[src + k]
      }
      geometry.setAttribute(name, new BufferAttribute(next, itemSize, attr.normalized))
    }
    const IndexArray = order.length > 65535 ? Uint32Array : Uint16Array
    const nextIndex = new IndexArray(kept.length)
    for (let i = 0; i < kept.length; i++) nextIndex[i] = remap.get(kept[i])
    geometry.setIndex(new BufferAttribute(nextIndex, 1))
  }

  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

// UV seams duplicate vertices at the same position. Averaging nearby normals
// across those duplicates removes the hard shading crease without flattening
// sharp edges such as the base rim.
export function weldSmoothNormals (geometry) {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  if (!position || !normal || normal.count !== position.count) return geometry
  const groups = new Map()
  for (let i = 0; i < position.count; i++) {
    const key = Math.round(position.getX(i) * 1e4) + ',' + Math.round(position.getY(i) * 1e4) + ',' + Math.round(position.getZ(i) * 1e4)
    let group = groups.get(key)
    if (!group) {
      group = []
      groups.set(key, group)
    }
    group.push(i)
  }
  const welded = new Float32Array(normal.count * 3)
  for (const group of groups.values()) {
    for (let g = 0; g < group.length; g++) {
      const i = group[g]
      const ix = normal.getX(i)
      const iy = normal.getY(i)
      const iz = normal.getZ(i)
      let ax = 0
      let ay = 0
      let az = 0
      for (let h = 0; h < group.length; h++) {
        const j = group[h]
        const jx = normal.getX(j)
        const jy = normal.getY(j)
        const jz = normal.getZ(j)
        if (ix * jx + iy * jy + iz * jz > 0.35) {
          ax += jx
          ay += jy
          az += jz
        }
      }
      const length = Math.hypot(ax, ay, az) || 1
      welded[i * 3] = ax / length
      welded[i * 3 + 1] = ay / length
      welded[i * 3 + 2] = az / length
    }
  }
  normal.array.set(welded)
  normal.needsUpdate = true
  return geometry
}

export function finalizeGeometry (geometry) {
  const position = geometry.getAttribute('position')
  const vertexCount = position ? position.count : 0
  const keep = new Set(['position', 'normal', 'uv', 'uv1', 'uv2'])
  for (const name of Object.keys(geometry.attributes)) {
    const attr = geometry.attributes[name]
    if (!keep.has(name) || attr.isInstancedBufferAttribute || (vertexCount && attr.count !== vertexCount)) {
      geometry.deleteAttribute(name)
    }
  }
  geometry.morphAttributes = {}
  geometry.morphTargetsRelative = false
  const normal = geometry.getAttribute('normal')
  if (!normal || (vertexCount && normal.count !== vertexCount)) {
    geometry.computeVertexNormals()
    weldSmoothNormals(geometry)
  }
  return compactGeometry(geometry)
}

export function refreshPose (object3d) {
  const ck = getCK()
  const scene = ck && ck.scene
  const roots = []
  if (scene && typeof scene.updateMatrixWorld === 'function') roots.push(scene)
  if (object3d && roots.indexOf(object3d) === -1) roots.push(object3d)
  for (let i = 0; i < roots.length; i++) {
    if (typeof roots[i].updateMatrixWorld !== 'function') continue
    try {
      roots[i].updateMatrixWorld(true)
    } catch (error) {
      console.warn('Herosaver: could not refresh world matrices on the host character.', error)
    }
  }

  const visit = mesh => {
    const skeleton = mesh && mesh.skeleton
    if (!skeleton || typeof skeleton.update !== 'function') return
    try {
      skeleton.update()
    } catch (error) {
      console.warn('Herosaver: could not refresh a skeleton before baking the pose.', error)
    }
  }
  if (typeof object3d.traverse === 'function') object3d.traverse(visit)
  else if (typeof object3d.traverseVisible === 'function') object3d.traverseVisible(visit)
}

export function process (object3d, smooth, mirroredPose, options) {
  if (!object3d || typeof object3d.traverseVisible !== 'function') {
    throw new Error('Herosaver: the character object is not a THREE.Object3D.')
  }

  refreshPose(object3d)
  const level = resolveSubdivisions(smooth)
  const material = new MeshBasicMaterial()
  const group = new Group()
  group.name = 'herosaver'
  const withMaterials = !!(options && options.materials)
  const materialFor = options && options.materialFor
  const orientation = (options && options.orientation) || EXPORT_ORIENTATION

  object3d.traverseVisible(mesh => {
    if (!mesh || !mesh.isMesh) return
    if (skipExportMesh(mesh)) return
    if (!hasPositionData(mesh.geometry)) {
      console.warn('Herosaver: skipping unsupported geometry on mesh', mesh.name || mesh.type || mesh)
      return
    }

    let geometry = bakeMesh(mesh, orientation)
    if (mirroredPose === true) geometry = mirror(geometry)
    if (level > 0 && !SKIP_SMOOTH_NAMES.has(mesh.name)) {
      geometry = subdivide(geometry, level)
    }
    finalizeGeometry(geometry)

    const bakedMaterial = withMaterials && typeof materialFor === 'function'
      ? materialFor(mesh, geometry)
      : material
    const baked = new Mesh(geometry, bakedMaterial || material)
    baked.name = mesh.name || 'mesh'
    group.add(baked)
  })

  group.updateMatrixWorld(true)
  smoothJunctionNormals(group)
  return group
}

// Separate parts can meet at the same world position with slightly different
// normals. Average those contacts when the normals already agree.
export function smoothJunctionNormals (group) {
  const buckets = new Map()
  group.updateMatrixWorld(true)
  group.traverse(mesh => {
    if (!mesh || !mesh.isMesh || !mesh.geometry) return
    const position = mesh.geometry.getAttribute('position')
    const normal = mesh.geometry.getAttribute('normal')
    if (!position || !normal || normal.count !== position.count) return
    const normalMatrix = new Matrix3().getNormalMatrix(mesh.matrixWorld)
    for (let i = 0; i < position.count; i++) {
      _vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
      const key = Math.round(_vertex.x * 1e3) + ',' + Math.round(_vertex.y * 1e3) + ',' + Math.round(_vertex.z * 1e3)
      _normal.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix)
      if (_normal.lengthSq() > 0) _normal.normalize()
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = []
        buckets.set(key, bucket)
      }
      bucket.push({ normal, index: i, x: _normal.x, y: _normal.y, z: _normal.z, matrixWorld: mesh.matrixWorld.clone() })
    }
  })

  const inverseNormal = new Matrix3()
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    for (let i = 0; i < bucket.length; i++) {
      const current = bucket[i]
      let ax = 0
      let ay = 0
      let az = 0
      let count = 0
      for (let j = 0; j < bucket.length; j++) {
        const other = bucket[j]
        if (current.x * other.x + current.y * other.y + current.z * other.z > 0.5) {
          ax += other.x
          ay += other.y
          az += other.z
          count++
        }
      }
      if (count < 2) continue
      const length = Math.hypot(ax, ay, az) || 1
      _normal.set(ax / length, ay / length, az / length)
      inverseNormal.copy(new Matrix3().getNormalMatrix(current.matrixWorld)).invert()
      _normal.applyMatrix3(inverseNormal)
      if (_normal.lengthSq() > 0) _normal.normalize()
      current.normal.setXYZ(current.index, _normal.x, _normal.y, _normal.z)
      current.normal.needsUpdate = true
    }
  }
  return group
}
