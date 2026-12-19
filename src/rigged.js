import {
  Bone,
  BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute
} from 'three'
import {
  Y_UP_ORIENTATION,
  adoptGeometry,
  adoptMatrix,
  bakeMorphTargets,
  compactGeometry,
  decodeSkinWeight,
  finalizeGeometry,
  hasPositionData,
  packedSkinNames,
  refreshPose,
  weldSmoothNormals
} from './utils.js'

const EXPORT_SCALE = 10

function readNumber (value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function readVec (source, key, size) {
  const value = source && source[key]
  const out = []
  const names = ['x', 'y', 'z', 'w']
  for (let i = 0; i < size; i++) out.push(readNumber(value && (value[names[i]] != null ? value[names[i]] : value[i]), i === 3 ? 1 : 0))
  return out
}

function isBone (object) {
  return !!(object && (object.isBone || object.type === 'Bone'))
}

function scaleTranslation (matrix) {
  const scaled = matrix.clone()
  scaled.elements[12] *= EXPORT_SCALE
  scaled.elements[13] *= EXPORT_SCALE
  scaled.elements[14] *= EXPORT_SCALE
  return scaled
}

function influencesForVertex (geometry, index) {
  const influences = []
  const packed = packedSkinNames(geometry)
  if (packed) {
    for (let a = 0; a < packed.length; a++) {
      const attr = geometry.getAttribute(packed[a])
      if (!attr) continue
      const pairs = Math.floor((attr.itemSize || 0) / 2)
      for (let p = 0; p < pairs; p++) {
        const boneIndex = Math.round(attr.getComponent(index, p * 2))
        const weight = decodeSkinWeight(attr.getComponent(index, p * 2 + 1))
        if (weight > 0) influences.push({ boneIndex, weight })
      }
    }
  }
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  if (!influences.length && skinIndex && skinWeight) {
    const limit = Math.min(4, skinIndex.itemSize || 0, skinWeight.itemSize || 0)
    for (let k = 0; k < limit; k++) {
      const weight = skinWeight.getComponent(index, k)
      if (weight > 0) influences.push({ boneIndex: skinIndex.getComponent(index, k) | 0, weight })
    }
  }
  influences.sort((a, b) => b.weight - a.weight)
  return influences.slice(0, 4)
}

function collectMeshes (character) {
  const meshes = []
  const visit = mesh => {
    if (!mesh || !mesh.isMesh || mesh.visible === false) return
    if (!hasPositionData(mesh.geometry)) return
    meshes.push(mesh)
  }
  if (typeof character.traverseVisible === 'function') character.traverseVisible(visit)
  else if (typeof character.traverse === 'function') character.traverse(visit)
  return meshes
}

function parentBone (mesh, boneSet) {
  let node = mesh && mesh.parent
  while (node) {
    if (boneSet.has(node)) return node
    node = node.parent
  }
  return null
}

function keepBoneChain (bone, kept) {
  let node = bone
  while (node && isBone(node)) {
    kept.add(node)
    node = node.parent
  }
}

function cloneBone (source) {
  const bone = new Bone()
  bone.name = source.name || 'bone'
  const position = readVec(source, 'position', 3)
  const quaternion = readVec(source, 'quaternion', 4)
  const scale = readVec(source, 'scale', 3)
  bone.position.set(position[0] * EXPORT_SCALE, position[1] * EXPORT_SCALE, position[2] * EXPORT_SCALE)
  bone.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3])
  bone.scale.set(scale[0] || 1, scale[1] || 1, scale[2] || 1)
  return bone
}

function writeSkinAttributes (geometry, boneRemap, rootIndex) {
  const vertexCount = geometry.getAttribute('position').count
  const joints = new Uint16Array(vertexCount * 4)
  const weights = new Float32Array(vertexCount * 4)
  for (let i = 0; i < vertexCount; i++) {
    const influences = influencesForVertex(geometry, i)
    let sum = 0
    for (let k = 0; k < influences.length; k++) sum += influences[k].weight
    if (!(sum > 0)) continue
    for (let k = 0; k < influences.length; k++) {
      const remapped = boneRemap ? boneRemap.get(influences[k].boneIndex) : influences[k].boneIndex
      joints[i * 4 + k] = remapped == null ? rootIndex : remapped
      weights[i * 4 + k] = influences[k].weight / sum
    }
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(weights, 4))
}

function prepareSkinnedGeometry (mesh, boneRemap, rootIndex) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)
  writeSkinAttributes(geometry, null, 0)
  const vertexCount = geometry.getAttribute('position').count
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv' && name !== 'uv1' && name !== 'uv2' && name !== 'skinIndex' && name !== 'skinWeight') {
      geometry.deleteAttribute(name)
    }
  }
  geometry.morphAttributes = {}
  const normal = geometry.getAttribute('normal')
  if (!normal || normal.count !== vertexCount) {
    geometry.computeVertexNormals()
    weldSmoothNormals(geometry)
  }
  compactGeometry(geometry)

  const position = geometry.getAttribute('position')
  for (let i = 0; i < position.count; i++) {
    position.setXYZ(i, position.getX(i) * EXPORT_SCALE, position.getY(i) * EXPORT_SCALE, position.getZ(i) * EXPORT_SCALE)
  }
  position.needsUpdate = true

  const joints = geometry.getAttribute('skinIndex')
  const skinWeights = geometry.getAttribute('skinWeight')
  for (let i = 0; i < joints.count; i++) {
    let sum = 0
    for (let k = 0; k < 4; k++) sum += skinWeights.getComponent(i, k)
    if (!(sum > 0)) {
      joints.setXYZW(i, rootIndex, 0, 0, 0)
      skinWeights.setXYZW(i, 1, 0, 0, 0)
      continue
    }
    for (let k = 0; k < 4; k++) {
      const original = joints.getComponent(i, k)
      const remapped = boneRemap.get(original)
      joints.setComponent(i, k, remapped == null ? rootIndex : remapped)
    }
  }
  joints.needsUpdate = true
  skinWeights.needsUpdate = true
  return geometry
}

function prepareBoneRigidGeometry (mesh) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)
  geometry.applyMatrix4(Y_UP_ORIENTATION)
  return finalizeGeometry(geometry)
}

function prepareWorldRigidGeometry (mesh) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)
  geometry.applyMatrix4(adoptMatrix(mesh.matrixWorld))
  geometry.applyMatrix4(Y_UP_ORIENTATION)
  return finalizeGeometry(geometry)
}

export function buildRiggedGroup (character, materialFor) {
  refreshPose(character)
  const meshes = collectMeshes(character)
  const skeletons = []
  const seenSkeletons = new Set()
  for (const mesh of meshes) {
    if (mesh.skeleton && mesh.skeleton.bones && !seenSkeletons.has(mesh.skeleton)) {
      seenSkeletons.add(mesh.skeleton)
      skeletons.push(mesh.skeleton)
    }
  }

  const boneSet = new Set()
  for (const skeleton of skeletons) {
    for (const bone of skeleton.bones) if (bone) boneSet.add(bone)
  }

  const kept = new Set()
  for (const mesh of meshes) {
    if (mesh.skeleton && mesh.skeleton.bones) {
      const geometry = adoptGeometry(mesh.geometry)
      const count = geometry.getAttribute('position').count
      for (let i = 0; i < count; i++) {
        const influences = influencesForVertex(geometry, i)
        for (const influence of influences) {
          const bone = mesh.skeleton.bones[influence.boneIndex]
          if (bone) keepBoneChain(bone, kept)
        }
      }
    }
    const anchor = parentBone(mesh, boneSet)
    if (anchor) keepBoneChain(anchor, kept)
  }

  const clones = new Map()
  for (const bone of kept) clones.set(bone, cloneBone(bone))
  const group = new Group()
  group.name = 'herosaver'
  for (const bone of kept) {
    const clone = clones.get(bone)
    const parent = bone.parent
    if (parent && clones.has(parent)) clones.get(parent).add(clone)
    else group.add(clone)
  }
  group.updateMatrixWorld(true)

  const skeletonCache = new Map()
  function prunedSkeleton (hostSkeleton) {
    if (skeletonCache.has(hostSkeleton)) return skeletonCache.get(hostSkeleton)
    const bones = []
    const inverses = []
    const remap = new Map()
    for (let i = 0; i < hostSkeleton.bones.length; i++) {
      const bone = hostSkeleton.bones[i]
      if (!bone || !clones.has(bone)) continue
      remap.set(i, bones.length)
      bones.push(clones.get(bone))
      const inverse = hostSkeleton.boneInverses && hostSkeleton.boneInverses[i]
      inverses.push(scaleTranslation(adoptMatrix(inverse)))
    }
    const skeleton = new Skeleton(bones, inverses)
    const record = { skeleton, remap, rootIndex: 0 }
    skeletonCache.set(hostSkeleton, record)
    return record
  }

  for (const mesh of meshes) {
    if (mesh.skeleton && mesh.skeleton.bones && mesh.skeleton.bones.length) {
      const pruned = prunedSkeleton(mesh.skeleton)
      if (!pruned.skeleton.bones.length) continue
      const geometry = prepareSkinnedGeometry(mesh, pruned.remap, pruned.rootIndex)
      const material = typeof materialFor === 'function' ? materialFor(mesh, geometry) : mesh.material
      const skinned = new SkinnedMesh(geometry, material)
      skinned.name = mesh.name || 'mesh'
      const bindMatrix = scaleTranslation(adoptMatrix(mesh.bindMatrix))
      group.add(skinned)
      skinned.bind(pruned.skeleton, bindMatrix)
      continue
    }

    const anchor = parentBone(mesh, boneSet)
    if (anchor && clones.has(anchor)) {
      const geometry = prepareBoneRigidGeometry(mesh)
      const material = typeof materialFor === 'function' ? materialFor(mesh, geometry) : mesh.material
      const rigid = new Mesh(geometry, material)
      rigid.name = mesh.name || 'mesh'
      const position = readVec(mesh, 'position', 3)
      const quaternion = readVec(mesh, 'quaternion', 4)
      const scale = readVec(mesh, 'scale', 3)
      rigid.position.set(position[0] * EXPORT_SCALE, position[1] * EXPORT_SCALE, position[2] * EXPORT_SCALE)
      rigid.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3])
      rigid.scale.set(scale[0] || 1, scale[1] || 1, scale[2] || 1)
      clones.get(anchor).add(rigid)
      continue
    }

    const geometry = prepareWorldRigidGeometry(mesh)
    const material = typeof materialFor === 'function' ? materialFor(mesh, geometry) : mesh.material
    const rigid = new Mesh(geometry, material)
    rigid.name = mesh.name || 'mesh'
    group.add(rigid)
  }

  group.updateMatrixWorld(true)
  return group
}
