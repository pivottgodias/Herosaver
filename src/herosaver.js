import { STLExporter } from 'three/addons/exporters/STLExporter.js'
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { EXPORT_ORIENTATION, Y_UP_ORIENTATION, getCharacter, getName, process } from './utils.js'
import { logTextureCapture, materialFromHost, resetTextureCache } from './textures.js'
import { exportFbx } from './fbx.js'
import { saveBlob } from './download.js'

function characterGroup (subdivisions, materials, yUp) {
  const character = getCharacter()
  const mirrored = !!(character.data && character.data.mirroredPose)
  if (materials) resetTextureCache()
  const options = {
    orientation: yUp ? Y_UP_ORIENTATION : EXPORT_ORIENTATION
  }
  if (materials) {
    options.materials = true
    options.materialFor = materialFromHost
  }
  const group = process(character, subdivisions, mirrored, options)
  if (materials) logTextureCapture()
  return group
}

function readCharacterJson () {
  const ck = typeof window !== 'undefined' ? window.CK : undefined
  if (!ck || !ck.data || typeof ck.data.getJson !== 'function') {
    const message = 'Herosaver: window.CK.data.getJson() is not available. Run this on a page where the character viewer has created window.CK.'
    console.error(message)
    throw new Error(message)
  }
  let payload
  try {
    payload = ck.data.getJson()
  } catch (error) {
    console.error('Herosaver: window.CK.data.getJson() threw.', error)
    throw error
  }
  const json = JSON.stringify(payload)
  if (typeof json !== 'string') {
    const message = 'Herosaver: window.CK.data.getJson() did not return JSON-serializable data.'
    console.error(message)
    throw new Error(message)
  }
  return json
}

function exportGltf (subdivisions, binary) {
  const exporter = new GLTFExporter()
  const group = characterGroup(subdivisions, true, true)
  const extension = binary ? 'glb' : 'gltf'
  const mime = binary ? 'model/gltf-binary' : 'model/gltf+json'
  return exporter.parseAsync(group, { binary }).then(result => {
    const data = binary || typeof result === 'string' ? result : JSON.stringify(result, null, 2)
    saveBlob(data, `${getName()}.${extension}`, mime)
    return result
  }).catch(error => {
    console.error(`Herosaver: ${extension.toUpperCase()} export failed.`, error)
    throw error
  })
}

function fbxArgs (name, subdivisions) {
  if (typeof name === 'number' && subdivisions === undefined) {
    return { name: getName(), subdivisions: name }
  }
  return {
    name: (typeof name === 'string' && name) ? name : getName(),
    subdivisions
  }
}

// Raw viewer configuration, not a baked mesh.
window.saveJson = () => {
  saveBlob(readCharacterJson(), `${getName()}.json`, 'application/json;charset=utf-8')
}

// Optional first argument is a Loop subdivision level (clamped, see utils.js).
window.saveStl = subdivisions => {
  const exporter = new STLExporter()
  saveBlob(exporter.parse(characterGroup(subdivisions, false)), `${getName()}.stl`, 'application/sla;charset=utf-8')
}

window.saveObj = subdivisions => {
  const exporter = new OBJExporter()
  saveBlob(exporter.parse(characterGroup(subdivisions, false)), `${getName()}.obj`, 'text/plain;charset=utf-8')
}

window.saveGlb = subdivisions => exportGltf(subdivisions, true)

window.saveGltf = subdivisions => exportGltf(subdivisions, false)

// Posed mesh with embedded PNG textures. A string names the file; a number is a subdivision level.
window.saveFbx = (name, subdivisions) => {
  const args = fbxArgs(name, subdivisions)
  const group = characterGroup(args.subdivisions, true, true)
  const fbx = exportFbx(group, args.name)
  saveBlob(fbx, `${args.name}.fbx`, 'application/octet-stream')
  return fbx
}
