import './herosaver.js'

export function saveStl (subdivisions) {
  return window.saveStl(subdivisions)
}

export function saveObj (subdivisions) {
  return window.saveObj(subdivisions)
}

export function saveJson () {
  return window.saveJson()
}

export function saveGlb (subdivisions) {
  return window.saveGlb(subdivisions)
}

export function saveGltf (subdivisions) {
  return window.saveGltf(subdivisions)
}

export function saveFbx (name, subdivisions) {
  return window.saveFbx(name, subdivisions)
}
