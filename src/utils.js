import { MeshBasicMaterial, Group, Mesh, Matrix4, Vector3 } from 'three'
import { LoopSubdivision } from 'three-subdivide/src/index.js'

// Loop subdivision iterations above this freeze a tab on a real character mesh.
export const MAX_SUBDIVISIONS = 3

// Skip smoothing when the mesh is already this dense. Loop subdivision roughly quadruples the triangle count.
export const MAX_SUBDIVISION_TRIANGLES = 200000

const SKIP_SMOOTH_NAMES = new Set(['base', 'baseRim'])

const _scale = new Matrix4().makeScale(10, 10, 10)
const _rotation = new Matrix4().makeRotationX(Math.PI / 2)

// Historical export orientation: rotate +90° around X, then scale by 10.
export const EXPORT_ORIENTATION = new Matrix4().multiplyMatrices(_scale, _rotation)

const _vertex = new Vector3()
const _base = new Vector3()
const _skinned = new Vector3()
const _temp = new Vector3()
const _boneMatrix = new Matrix4()
const _identity = new Matrix4()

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
  const position = geometry.getAttribute && geometry.getAttribute('position')
  if (!position) return 0
  if (geometry.index) return geometry.index.count / 3
  return position.count / 3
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
  for (let i = 0; i < triangles; i += 3) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    position.setXYZ(i, position.getX(i + 2), position.getY(i + 2), position.getZ(i + 2))
    position.setXYZ(i + 2, x, y, z)
  }
  position.needsUpdate = true
  return source
}

// Viewer morphs are offsets added on top of the base vertex (what this tool has
// always done). Influences live on the mesh; a geometry-level copy is ignored.
function bakeMorphTargets (mesh, geometry) {
  const influences = mesh.morphTargetInfluences
  const source = mesh.geometry
  const morphPositions = source.morphAttributes && source.morphAttributes.position
  if (!influences || !morphPositions || morphPositions.length === 0) return

  const dictionary = mesh.morphTargetDictionary || source.morphTargetDictionary || {}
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
  const names = geometry.skinIndexNames
  if (!Array.isArray(names) || names.length === 0) return null
  const weightNames = geometry.skinWeightNames
  if (!Array.isArray(weightNames) || weightNames.length < names.length) {
    console.warn('Herosaver: geometry.skinIndexNames is set without matching skinWeightNames; skipping custom skinning.')
    return null
  }
  return names.map((indexName, i) => ({ index: indexName, weight: weightNames[i] }))
}

function bakeWeightedSkin (mesh, geometry, sets, useBindMatrix) {
  const skeleton = mesh.skeleton
  if (!skeleton || !skeleton.bones || !skeleton.boneInverses) {
    console.warn('Herosaver: skinned mesh is missing a skeleton; using its world matrix.', mesh.name || mesh)
    geometry.applyMatrix4(mesh.matrixWorld)
    return
  }

  const bindMatrix = useBindMatrix && mesh.bindMatrix ? mesh.bindMatrix : _identity
  const bindInverse = useBindMatrix && mesh.bindMatrixInverse ? mesh.bindMatrixInverse : _identity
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
      const indices = mesh.geometry.getAttribute(set.index)
      const weights = mesh.geometry.getAttribute(set.weight)
      if (!indices || !weights) {
        console.warn(`Herosaver: missing skinning attribute "${set.index}" or "${set.weight}".`)
        continue
      }
      const limit = Math.min(4, indices.itemSize || 0, weights.itemSize || 0)
      for (let k = 0; k < limit; k++) {
        const weight = weights.getComponent(i, k)
        if (!weight) continue
        const boneIndex = indices.getComponent(i, k)
        const bone = skeleton.bones[boneIndex]
        const inverse = skeleton.boneInverses[boneIndex]
        if (!bone || !inverse) continue
        _boneMatrix.multiplyMatrices(bone.matrixWorld, inverse)
        _temp.copy(_base).applyMatrix4(_boneMatrix)
        _skinned.addScaledVector(_temp, weight)
        totalWeight += weight
      }
    }

    if (totalWeight === 0) {
      _vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
    } else {
      _vertex.copy(_skinned).applyMatrix4(bindInverse)
    }
    position.setXYZ(i, _vertex.x, _vertex.y, _vertex.z)
  }
  position.needsUpdate = true
}

function bakeMesh (mesh) {
  const geometry = mesh.geometry.clone()
  bakeMorphTargets(mesh, geometry)

  const legacy = legacySkinSets(mesh.geometry)
  if (legacy) {
    bakeWeightedSkin(mesh, geometry, legacy, false)
  } else if (
    mesh.isSkinnedMesh &&
    mesh.skeleton &&
    mesh.geometry.getAttribute('skinIndex') &&
    mesh.geometry.getAttribute('skinWeight')
  ) {
    bakeWeightedSkin(mesh, geometry, [{ index: 'skinIndex', weight: 'skinWeight' }], true)
  } else {
    geometry.applyMatrix4(mesh.matrixWorld)
  }

  geometry.applyMatrix4(EXPORT_ORIENTATION)
  return geometry
}

function finalizeGeometry (geometry) {
  const names = []
  if (Array.isArray(geometry.skinIndexNames)) names.push(...geometry.skinIndexNames)
  if (Array.isArray(geometry.skinWeightNames)) names.push(...geometry.skinWeightNames)
  names.push('skinIndex', 'skinWeight')
  for (let i = 0; i < names.length; i++) {
    if (typeof names[i] === 'string') geometry.deleteAttribute(names[i])
  }
  geometry.morphAttributes = {}
  geometry.morphTargetsRelative = false
  geometry.computeVertexNormals()
  return geometry
}

export function process (object3d, smooth, mirroredPose) {
  if (!object3d || typeof object3d.traverseVisible !== 'function') {
    throw new Error('Herosaver: the character object is not a THREE.Object3D.')
  }

  object3d.updateMatrixWorld(true)
  const level = resolveSubdivisions(smooth)
  const material = new MeshBasicMaterial()
  const group = new Group()
  group.name = 'herosaver'

  object3d.traverseVisible(mesh => {
    if (!mesh.isMesh) return
    if (!mesh.geometry || mesh.geometry.isBufferGeometry !== true) {
      console.warn('Herosaver: skipping unsupported geometry on mesh', mesh.name || mesh.type || mesh)
      return
    }
    if (typeof mesh.geometry.getAttribute !== 'function' || !mesh.geometry.getAttribute('position')) {
      console.warn('Herosaver: skipping mesh without positions', mesh.name || mesh.type || mesh)
      return
    }

    let geometry = bakeMesh(mesh)
    if (mirroredPose === true) geometry = mirror(geometry)
    if (level > 0 && !SKIP_SMOOTH_NAMES.has(mesh.name)) {
      geometry = subdivide(geometry, level)
    }
    finalizeGeometry(geometry)

    const baked = new Mesh(geometry, material)
    baked.name = mesh.name || 'mesh'
    group.add(baked)
  })

  group.updateMatrixWorld(true)
  return group
}
