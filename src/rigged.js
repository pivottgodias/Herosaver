import {
  Bone,
  BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  Scene,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3
} from 'three'
import {
  adoptGeometry,
  adoptMatrix,
  bakeMorphTargets,
  compactGeometry,
  copyBoneMatrices,
  decodeSkinWeight,
  finalizeGeometry,
  hasPositionData,
  matrixFromHeroForgeBone,
  packedSkinNames,
  refreshPose,
  skipExportMesh,
  weldSmoothNormals
} from './utils.js'

// Rigged glTF is authored in meters. A Hero Forge human is about 3.3 units tall.
export const RIG_EXPORT_SCALE = 0.5
// Mixamo Auto-Rigger expects centimeters. A 1.65 m rest-pose human becomes 165 cm.
export const MIXAMO_EXPORT_SCALE = 100

function isBone (object) {
  return !!(object && (object.isBone || object.type === 'Bone'))
}

function scaleTranslation (matrix, scale = RIG_EXPORT_SCALE) {
  const scaled = matrix.clone()
  scaled.elements[12] *= scale
  scaled.elements[13] *= scale
  scaled.elements[14] *= scale
  return scaled
}

function orthonormalWorld (matrix) {
  const scaled = scaleTranslation(adoptMatrix(matrix))
  const position = new Vector3()
  const quaternion = new Quaternion()
  const scale = new Vector3()
  scaled.decompose(position, quaternion, scale)
  return new Matrix4().compose(position, quaternion, new Vector3(1, 1, 1))
}

function isSingular (matrix) {
  return !matrix || Math.abs(matrix.determinant()) < 1e-8
}

function skinMatrixFor (skeleton, boneIndex, boneMatrices) {
  if (boneMatrices && boneMatrices.length >= (boneIndex + 1) * 16) {
    return matrixFromHeroForgeBone(boneMatrices, boneIndex * 16)
  }
  const bone = skeleton.bones[boneIndex]
  const inverse = skeleton.boneInverses && skeleton.boneInverses[boneIndex]
  if (bone && inverse) {
    return new Matrix4().multiplyMatrices(adoptMatrix(bone.matrixWorld), adoptMatrix(inverse))
  }
  return new Matrix4()
}

function keptParentBone (bone, kept) {
  let node = bone && bone.parent
  while (node) {
    if (kept.has(node)) return node
    node = node.parent
  }
  return null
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
        if (weight > 1e-3) influences.push({ boneIndex, weight })
      }
    }
  }
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  if (!influences.length && skinIndex && skinWeight) {
    const limit = Math.min(4, skinIndex.itemSize || 0, skinWeight.itemSize || 0)
    for (let k = 0; k < limit; k++) {
      const weight = skinWeight.getComponent(index, k)
      if (weight > 1e-3) influences.push({ boneIndex: skinIndex.getComponent(index, k) | 0, weight })
    }
  }
  influences.sort((a, b) => b.weight - a.weight)
  return influences.slice(0, 4)
}

function collectMeshes (character) {
  const meshes = []
  const visit = mesh => {
    if (!mesh || !mesh.isMesh || mesh.visible === false) return
    if (skipExportMesh(mesh)) return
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

function keepBoneChain (bone, kept, boneSet) {
  let node = bone
  while (node) {
    if (boneSet.has(node) || isBone(node)) kept.add(node)
    node = node.parent
  }
}

function cloneBone (source) {
  const bone = new Bone()
  bone.name = source.name || 'bone'
  return bone
}

function applyLocalMatrix (object, localMatrix) {
  localMatrix.decompose(object.position, object.quaternion, object.scale)
  object.updateMatrix()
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
    position.setXYZ(i, position.getX(i) * RIG_EXPORT_SCALE, position.getY(i) * RIG_EXPORT_SCALE, position.getZ(i) * RIG_EXPORT_SCALE)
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

function prepareBoneRigidGeometry (mesh, bindTransform) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)
  geometry.scale(RIG_EXPORT_SCALE, RIG_EXPORT_SCALE, RIG_EXPORT_SCALE)
  geometry.applyMatrix4(bindTransform)
  const prepared = finalizeGeometry(geometry)
  const count = prepared.getAttribute('position').count
  const joints = new Uint16Array(count * 4)
  const weights = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) weights[i * 4] = 1
  prepared.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4))
  prepared.setAttribute('skinWeight', new BufferAttribute(weights, 4))
  return prepared
}

function bindRigidSkin (geometry, anchorIndex) {
  const joints = geometry.getAttribute('skinIndex')
  for (let i = 0; i < joints.count; i++) joints.setXYZW(i, anchorIndex, 0, 0, 0)
  joints.needsUpdate = true
}

function prepareWorldRigidGeometry (mesh) {
  const geometry = adoptGeometry(mesh.geometry)
  bakeMorphTargets(mesh, geometry)
  geometry.applyMatrix4(adoptMatrix(mesh.matrixWorld))
  geometry.scale(RIG_EXPORT_SCALE, RIG_EXPORT_SCALE, RIG_EXPORT_SCALE)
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
          if (bone) keepBoneChain(bone, kept, boneSet)
        }
      }
    }
    const anchor = parentBone(mesh, boneSet)
    if (anchor) keepBoneChain(anchor, kept, boneSet)
  }

  const clones = new Map()
  const worldScaled = new Map()
  for (const bone of kept) {
    clones.set(bone, cloneBone(bone))
    worldScaled.set(bone, orthonormalWorld(bone.matrixWorld))
  }
  const scene = new Scene()
  const rootBones = []
  for (const bone of kept) {
    const clone = clones.get(bone)
    const parent = keptParentBone(bone, kept)
    if (parent && clones.has(parent)) clones.get(parent).add(clone)
    else rootBones.push(clone)
  }
  if (rootBones.length === 1) {
    scene.add(rootBones[0])
  } else if (rootBones.length > 1) {
    const root = new Bone()
    root.name = 'Root'
    for (const bone of rootBones) root.add(bone)
    scene.add(root)
  }
  for (const bone of kept) {
    const clone = clones.get(bone)
    const parent = keptParentBone(bone, kept)
    const world = worldScaled.get(bone)
    const local = parent && worldScaled.has(parent)
      ? worldScaled.get(parent).clone().invert().multiply(world)
      : world.clone()
    applyLocalMatrix(clone, local)
  }
  scene.updateMatrixWorld(true)

  const skeletonCache = new Map()
  function prunedSkeleton (hostSkeleton) {
    if (skeletonCache.has(hostSkeleton)) return skeletonCache.get(hostSkeleton)
    const bones = []
    const inverses = []
    const remap = new Map()
    const boneMatrices = copyBoneMatrices(hostSkeleton)
    for (let i = 0; i < hostSkeleton.bones.length; i++) {
      const bone = hostSkeleton.bones[i]
      if (!bone || !clones.has(bone)) continue
      remap.set(i, bones.length)
      bones.push(clones.get(bone))
      const boneWorld = worldScaled.get(bone) || orthonormalWorld(bone.matrixWorld)
      const skin = skinMatrixFor(hostSkeleton, i, boneMatrices)
      if (!isSingular(skin)) {
        inverses.push(boneWorld.clone().invert().multiply(scaleTranslation(skin)))
        continue
      }
      const hostInverse = hostSkeleton.boneInverses && hostSkeleton.boneInverses[i]
        ? scaleTranslation(adoptMatrix(hostSkeleton.boneInverses[i]))
        : null
      inverses.push(hostInverse && !isSingular(hostInverse) ? hostInverse : boneWorld.clone().invert())
    }
    const skeleton = new Skeleton(bones, inverses)
    const record = { skeleton, remap, rootIndex: 0, host: hostSkeleton, hostBones: bones.map((_, index) => {
      for (let i = 0; i < hostSkeleton.bones.length; i++) {
        if (remap.get(i) === index) return hostSkeleton.bones[i]
      }
      return null
    }), liftByBone: new Map(), liftedBones: new Set() }
    skeletonCache.set(hostSkeleton, record)
    return record
  }

  function matrixPosition (matrix) {
    return new Vector3(matrix.elements[12], matrix.elements[13], matrix.elements[14])
  }

  function boundsCenter (points) {
    if (!points.length) return new Vector3()
    const min = points[0].clone()
    const max = points[0].clone()
    for (let i = 1; i < points.length; i++) {
      min.min(points[i])
      max.max(points[i])
    }
    return min.add(max).multiplyScalar(0.5)
  }

  function sampleIndices (count) {
    if (count <= 128) return Array.from({ length: count }, (_, index) => index)
    const indices = []
    const step = Math.ceil(count / 128)
    for (let index = 0; index < count; index += step) indices.push(index)
    if (indices[indices.length - 1] !== count - 1) indices.push(count - 1)
    return indices
  }

  function rawPoints (geometry) {
    const position = geometry.getAttribute('position')
    return sampleIndices(position.count).map(index => new Vector3().fromBufferAttribute(position, index))
  }

  function rawCenter (geometry) {
    return boundsCenter(rawPoints(geometry))
  }

  function boundsContain (points, point, margin) {
    if (!points.length) return false
    const min = points[0].clone()
    const max = points[0].clone()
    for (let i = 1; i < points.length; i++) {
      min.min(points[i])
      max.max(points[i])
    }
    return point.x >= min.x - margin && point.x <= max.x + margin &&
      point.y >= min.y - margin && point.y <= max.y + margin &&
      point.z >= min.z - margin && point.z <= max.z + margin
  }

  function hostBoneIndex (record, prunedIndex) {
    const hostBone = record.hostBones[prunedIndex]
    return hostBone ? record.host.bones.indexOf(hostBone) : -1
  }

  function scaledSkin (record, prunedIndex, boneMatrices) {
    const hostIndex = hostBoneIndex(record, prunedIndex)
    if (hostIndex < 0) return new Matrix4()
    return scaleTranslation(skinMatrixFor(record.host, hostIndex, boneMatrices))
  }

  function posedCenter (geometry, record) {
    const position = geometry.getAttribute('position')
    const joints = geometry.getAttribute('skinIndex')
    const weights = geometry.getAttribute('skinWeight')
    const boneMatrices = copyBoneMatrices(record.host)
    const points = []
    const vertex = new Vector3()
    const posed = new Vector3()
    const temp = new Vector3()
    for (const index of sampleIndices(position.count)) {
      vertex.fromBufferAttribute(position, index)
      posed.set(0, 0, 0)
      let total = 0
      for (let k = 0; k < 4; k++) {
        const weight = weights.getComponent(index, k)
        if (!(weight > 0)) continue
        temp.copy(vertex).applyMatrix4(scaledSkin(record, joints.getComponent(index, k), boneMatrices))
        posed.addScaledVector(temp, weight)
        total += weight
      }
      points.push(total > 0 ? posed.clone() : vertex.clone())
    }
    return boundsCenter(points)
  }

  function usedBones (geometry) {
    const joints = geometry.getAttribute('skinIndex')
    const weights = geometry.getAttribute('skinWeight')
    const used = new Set()
    for (let i = 0; i < joints.count; i++) {
      for (let k = 0; k < 4; k++) {
        if (weights.getComponent(i, k) > 0) used.add(joints.getComponent(i, k))
      }
    }
    return used
  }

  function rootMostBones (record, bones) {
    const roots = []
    for (const index of bones) {
      const parentHost = keptParentBone(record.hostBones[index], kept)
      const parentIndex = parentHost && clones.has(parentHost) ? record.skeleton.bones.indexOf(clones.get(parentHost)) : -1
      if (parentIndex < 0 || !bones.has(parentIndex)) roots.push(index)
    }
    roots.sort((a, b) => a - b)
    return roots
  }

  function anchorForBone (record, boneIndex, bodyBones) {
    let host = keptParentBone(record.hostBones[boneIndex], kept)
    let fallback = -1
    while (host) {
      const index = record.skeleton.bones.indexOf(clones.get(host))
      if (index >= 0) {
        if (fallback < 0) fallback = index
        if (bodyBones.has(record.skeleton.uuid + ':' + index)) return index
      }
      host = keptParentBone(host, kept)
    }
    return fallback
  }

  function restMatrix (record, index) {
    return record.skeleton.boneInverses[index].clone().invert()
  }

  function poseMatrix (record, index) {
    const hostBone = record.hostBones[index]
    return worldScaled.get(hostBone) || orthonormalWorld(hostBone.matrixWorld)
  }

  // Local-space attachments keep raw vertices off the body. Mapping the posed
  // center back through the body anchor lands on the character rest pose, while
  // the raw center stays near the attachment's own origin.
  function liftLocalSpaceMeshes (prepared) {
    const infos = prepared.map(item => {
      const bones = usedBones(item.geometry)
      const points = rawPoints(item.geometry)
      return {
        item,
        record: item.record,
        bones,
        points,
        roots: rootMostBones(item.record, bones),
        raw: boundsCenter(points),
        pose: posedCenter(item.geometry, item.record)
      }
    })

    const bodyBones = new Set()
    const boneKey = (record, index) => record.skeleton.uuid + ':' + index
    // Body meshes already sit on the character rest skeleton. Attachment meshes
    // sit in their own local space, away from the anchor bone's rest position.
    for (const info of infos) {
      for (const index of info.bones) {
        const rest = matrixPosition(restMatrix(info.record, index))
        if (boundsContain(info.points, rest, 0.25)) bodyBones.add(boneKey(info.record, index))
      }
    }

    const groups = new Map()
    for (const info of infos) {
      if (!info.roots.length) continue
      let anchorIndex = -1
      for (const root of info.roots) {
        anchorIndex = anchorForBone(info.record, root, bodyBones)
        if (anchorIndex >= 0) break
      }
      if (anchorIndex < 0) continue
      const anchorRest = restMatrix(info.record, anchorIndex)
      const anchorPose = poseMatrix(info.record, anchorIndex)
      const expected = info.pose.clone().applyMatrix4(anchorRest.clone().multiply(anchorPose.clone().invert()))
      const anchorRestPosition = matrixPosition(anchorRest)
      if (info.raw.distanceTo(expected) <= 0.25 || boundsContain(info.points, anchorRestPosition, 0.25)) {
        for (const index of info.bones) bodyBones.add(boneKey(info.record, index))
        continue
      }
      const key = boneKey(info.record, anchorIndex)
      if (!groups.has(key)) groups.set(key, { record: info.record, anchorIndex, members: [] })
      groups.get(key).members.push(info)
    }

    const liftedItems = new Set()
    for (const group of groups.values()) {
      for (const info of group.members) liftedItems.add(info)
    }
    bodyBones.clear()
    for (const info of infos) {
      if (liftedItems.has(info)) continue
      for (const index of info.bones) bodyBones.add(boneKey(info.record, index))
    }

    const claimed = new Set()
    for (const group of groups.values()) {
      const record = group.record
      const primary = group.members[0].roots[0]
      const anchorRest = restMatrix(record, group.anchorIndex)
      const anchorPose = poseMatrix(record, group.anchorIndex)
      const skin = scaledSkin(record, primary, copyBoneMatrices(record.host))
      const lift = anchorRest.clone().multiply(anchorPose.clone().invert()).multiply(skin)
      if (isSingular(lift)) continue
      const inverseLift = lift.clone().invert()
      const localBones = new Set()
      for (const info of group.members) {
        info.item.lift = lift
        for (const index of info.bones) localBones.add(index)
      }
      for (const index of localBones) {
        let host = record.hostBones[index]
        while (host) {
          const current = record.skeleton.bones.indexOf(clones.get(host))
          if (current < 0 || bodyBones.has(boneKey(record, current))) break
          localBones.add(current)
          host = keptParentBone(host, kept)
        }
      }
      for (let index = 0; index < record.skeleton.bones.length; index++) {
        let host = keptParentBone(record.hostBones[index], kept)
        while (host) {
          const parentIndex = record.skeleton.bones.indexOf(clones.get(host))
          if (parentIndex >= 0 && localBones.has(parentIndex)) {
            if (!bodyBones.has(boneKey(record, index))) localBones.add(index)
            break
          }
          host = keptParentBone(host, kept)
        }
      }
      for (const index of localBones) {
        const key = boneKey(record, index)
        if (bodyBones.has(key) || claimed.has(key)) continue
        record.skeleton.boneInverses[index].multiply(inverseLift)
        record.liftByBone.set(index, lift)
        record.liftedBones.add(index)
        claimed.add(key)
      }
    }
  }

  function applyLift (geometry, lift) {
    // applyMatrix4 transforms positions and normals together.
    geometry.applyMatrix4(lift)
  }

  function skeletonForBone (bone) {
    for (const hostSkeleton of skeletons) {
      if (hostSkeleton.bones && hostSkeleton.bones.includes(bone)) return prunedSkeleton(hostSkeleton)
    }
    return null
  }

  const prepared = []
  for (const mesh of meshes) {
    if (mesh.skeleton && mesh.skeleton.bones && mesh.skeleton.bones.length) {
      const pruned = prunedSkeleton(mesh.skeleton)
      if (!pruned.skeleton.bones.length) continue
      prepared.push({
        mesh,
        record: pruned,
        geometry: prepareSkinnedGeometry(mesh, pruned.remap, pruned.rootIndex)
      })
    }
  }
  liftLocalSpaceMeshes(prepared)
  for (const item of prepared) {
    if (item.lift) applyLift(item.geometry, item.lift)
    const material = typeof materialFor === 'function' ? materialFor(item.mesh, item.geometry) : item.mesh.material
    const skinned = new SkinnedMesh(item.geometry, material)
    skinned.name = item.mesh.name || 'mesh'
    scene.add(skinned)
    skinned.bind(item.record.skeleton, new Matrix4())
  }

  for (const mesh of meshes) {
    if (mesh.skeleton && mesh.skeleton.bones && mesh.skeleton.bones.length) continue


    const anchor = parentBone(mesh, boneSet)
    if (anchor && clones.has(anchor)) {
      const pruned = skeletonForBone(anchor)
      const anchorIndex = pruned && pruned.host.bones.indexOf(anchor)
      const prunedIndex = pruned && anchorIndex >= 0 ? pruned.remap.get(anchorIndex) : null
      if (pruned && prunedIndex != null) {
        const anchorWorld = worldScaled.get(anchor) || orthonormalWorld(anchor.matrixWorld)
        const meshWorld = scaleTranslation(adoptMatrix(mesh.matrixWorld))
        const localToAnchor = anchorWorld.clone().invert().multiply(meshWorld)
        const anchorInverseBind = pruned.skeleton.boneInverses[prunedIndex]
        const anchorRestWorld = anchorInverseBind.clone().invert()
        const bindTransform = anchorRestWorld.multiply(localToAnchor)
        const geometry = prepareBoneRigidGeometry(mesh, bindTransform)
        bindRigidSkin(geometry, prunedIndex)
        const material = typeof materialFor === 'function' ? materialFor(mesh, geometry) : mesh.material
        const rigid = new SkinnedMesh(geometry, material)
        rigid.name = mesh.name || 'mesh'
        scene.add(rigid)
        rigid.bind(pruned.skeleton, new Matrix4())
        continue
      }
    }

    const geometry = prepareWorldRigidGeometry(mesh)
    const material = typeof materialFor === 'function' ? materialFor(mesh, geometry) : mesh.material
    const rigid = new Mesh(geometry, material)
    rigid.name = mesh.name || 'mesh'
    scene.add(rigid)
  }

  scene.updateMatrixWorld(true)
  return scene
}

function meshBounds (meshes) {
  const bounds = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity
  }
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position')
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i)
      const y = position.getY(i)
      const z = position.getZ(i)
      if (x < bounds.minX) bounds.minX = x
      if (y < bounds.minY) bounds.minY = y
      if (z < bounds.minZ) bounds.minZ = z
      if (x > bounds.maxX) bounds.maxX = x
      if (y > bounds.maxY) bounds.maxY = y
      if (z > bounds.maxZ) bounds.maxZ = z
    }
  }
  return bounds
}

// Unskinned rest-pose meshes for Mixamo. Hero Forge rest pose is already +Y up
// and +Z forward, which matches Mixamo's camera, so the meshes stay upright.
export function buildMixamoGroup (character, materialFor) {
  const rigged = buildRiggedGroup(character, materialFor)
  const group = new Group()
  const meshes = []
  rigged.traverse(item => {
    if (!item.isMesh || !item.geometry || !item.geometry.getAttribute('position')) return
    const geometry = item.geometry.clone()
    geometry.deleteAttribute('skinIndex')
    geometry.deleteAttribute('skinWeight')
    const mesh = new Mesh(geometry, item.material)
    mesh.name = item.name || 'mesh'
    meshes.push(mesh)
    group.add(mesh)
  })
  if (!meshes.length) return group

  const bounds = meshBounds(meshes)
  const centerX = (bounds.minX + bounds.maxX) / 2
  const centerZ = (bounds.minZ + bounds.maxZ) / 2
  for (const mesh of meshes) {
    mesh.geometry.translate(-centerX, -bounds.minY, -centerZ)
    mesh.geometry.scale(MIXAMO_EXPORT_SCALE, MIXAMO_EXPORT_SCALE, MIXAMO_EXPORT_SCALE)
    finalizeGeometry(mesh.geometry)
  }
  return group
}
