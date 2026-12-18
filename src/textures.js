import {
  CanvasTexture,
  MeshStandardMaterial,
  SRGBColorSpace,
  NoColorSpace
} from 'three'
import { encodePng } from './png.js'

function uniformTexture (material, name) {
  const uniforms = material && material.uniforms
  const entry = uniforms && uniforms[name]
  if (!entry) return null
  const value = entry.value || entry
  if (value && value.isWebGLRenderTarget && value.texture) return value.texture
  if (value && value.texture && !value.isTexture && value.texture.isTexture) return value.texture
  return value
}

function looksLikeRenderer (value) {
  return !!(value && (typeof value.readRenderTargetPixels === 'function' || typeof value.getContext === 'function'))
}

function scanRenderer (root, depth, seen) {
  if (!root || depth < 0 || typeof root !== 'object' || seen.has(root)) return null
  seen.add(root)
  if (looksLikeRenderer(root)) return root
  const keys = Object.keys(root)
  for (let i = 0; i < keys.length && i < 40; i++) {
    let child
    try { child = root[keys[i]] } catch { continue }
    const found = scanRenderer(child, depth - 1, seen)
    if (found) return found
  }
  return null
}

function textureSize (texture) {
  const image = texture && texture.image
  if (image && image.width && image.height) return { width: image.width, height: image.height }
  if (texture && texture.width && texture.height) return { width: texture.width, height: texture.height }
  return null
}

function findRenderer () {
  const ck = typeof window !== 'undefined' ? window.CK : null
  if (ck) {
    const candidates = [ck.renderer, ck.Renderer, ck.webglRenderer, ck.glRenderer, ck.ColorBake && ck.ColorBake.renderer]
    for (const candidate of candidates) {
      if (looksLikeRenderer(candidate)) return candidate
    }
    const scanned = scanRenderer(ck, 2, new Set())
    if (scanned) return scanned
  }
  if (typeof document !== 'undefined') {
    const canvases = document.querySelectorAll ? document.querySelectorAll('canvas') : []
    for (let i = 0; i < canvases.length; i++) {
      const canvas = canvases[i]
      const gl = (canvas.getContext && (canvas.getContext('webgl2') || canvas.getContext('webgl'))) || null
      if (gl) return { getContext: () => gl, __herosaverCanvas: canvas }
    }
  }
  return null
}

function findRenderTarget (texture) {
  if (!texture) return null
  if (texture.renderTarget) return texture.renderTarget
  const ck = typeof window !== 'undefined' ? window.CK : null
  const bake = ck && (ck.ColorBake || ck.colorBake)
  if (!bake) return null
  let targets = bake.targetsRGBA
  if (typeof targets === 'function') {
    try { targets = targets.call(bake) } catch { targets = null }
  }
  if (!targets) return null
  const list = Array.isArray(targets) ? targets : Object.keys(targets).map(key => targets[key])
  for (const target of list) {
    if (!target) continue
    if (target === texture || target.texture === texture) return target
    if (target.texture && texture && target.texture.uuid && target.texture.uuid === texture.uuid) return target
  }
  return null
}

function flipRows (rgba, width, height) {
  const stride = width * 4
  const out = new Uint8Array(rgba.length)
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * stride
    out.set(rgba.subarray(src, src + stride), y * stride)
  }
  return out
}

function pixelsFromCanvasSource (image) {
  if (typeof document === 'undefined' || !image) return null
  const width = image.width || image.videoWidth
  const height = image.height || image.videoHeight
  if (!width || !height) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext && canvas.getContext('2d')
  if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.getImageData !== 'function') return null
  try {
    ctx.drawImage(image, 0, 0)
    const data = ctx.getImageData(0, 0, width, height).data
    return { rgba: new Uint8Array(data), width, height }
  } catch {
    return null
  }
}

function pixelsFromImageData (image) {
  const width = image.width
  const height = image.height
  const data = image.data
  if (!data || !width || !height) return null
  const rgba = new Uint8Array(width * height * 4)
  const channels = data.length >= width * height * 4 ? 4 : (data.length >= width * height * 3 ? 3 : 1)
  for (let i = 0, p = 0; i < width * height; i++) {
    const src = i * channels
    if (channels === 1) {
      const v = data[src] > 1 ? data[src] : Math.round(data[src] * 255)
      rgba[p++] = v
      rgba[p++] = v
      rgba[p++] = v
      rgba[p++] = 255
    } else {
      const scale = data[src] > 1 || data[src + 1] > 1 || data[src + 2] > 1 ? 1 : 255
      rgba[p++] = Math.round(data[src] * scale)
      rgba[p++] = Math.round(data[src + 1] * scale)
      rgba[p++] = Math.round(data[src + 2] * scale)
      rgba[p++] = channels === 4 ? Math.round(data[src + 3] * (scale === 1 && data[src + 3] <= 1 ? 255 : 1)) : 255
    }
  }
  return { rgba, width, height }
}

function readRenderTarget (texture) {
  const renderer = findRenderer()
  const target = findRenderTarget(texture)
  if (!renderer || !target || typeof renderer.readRenderTargetPixels !== 'function') return null
  const width = target.width || (target.texture && target.texture.image && target.texture.image.width) || texture.width
  const height = target.height || (target.texture && target.texture.image && target.texture.image.height) || texture.height
  if (!width || !height) return null
  const buffer = new Uint8Array(width * height * 4)
  try {
    renderer.readRenderTargetPixels(target, 0, 0, width, height, buffer)
  } catch (error) {
    console.warn('Herosaver: could not read a render-target texture.', error)
    return null
  }
  return { rgba: flipRows(buffer, width, height), width, height }
}

function readWebGlTexture (texture) {
  const renderer = findRenderer()
  if (!renderer || typeof renderer.getContext !== 'function') return null
  let gl
  try { gl = renderer.getContext() } catch { return null }
  if (!gl || typeof gl.createFramebuffer !== 'function') return null
  let glTexture = null
  try {
    const props = renderer.properties && typeof renderer.properties.get === 'function' ? renderer.properties.get(texture) : null
    glTexture = props && (props.__webglTexture || props.webglTexture)
  } catch { glTexture = null }
  if (!glTexture) return null
  const size = textureSize(texture) || { width: texture.image && texture.image.width, height: texture.image && texture.image.height }
  const width = size && size.width
  const height = size && size.height
  if (!width || !height) return null

  const framebuffer = gl.createFramebuffer()
  const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING)
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glTexture, 0)
  const buffer = new Uint8Array(width * height * 4)
  let ok = false
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buffer)
    ok = true
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, previous)
  gl.deleteFramebuffer(framebuffer)
  if (!ok) return null
  return { rgba: flipRows(buffer, width, height), width, height }
}

export function texturePixels (texture) {
  if (!texture) return null
  const image = texture.image
  if (image && image.data && image.width && image.height) {
    return pixelsFromImageData(image)
  }
  if (texture.source && texture.source.data && texture.source.data.data && texture.image && texture.image.width) {
    return pixelsFromImageData({ data: texture.source.data.data, width: texture.image.width, height: texture.image.height })
  }
  if (image && (image.width || image.videoWidth)) {
    const drawn = pixelsFromCanvasSource(image)
    if (drawn) return drawn
  }
  return readRenderTarget(texture) || readWebGlTexture(texture)
}

function pixelsToCanvas (pixels) {
  if (!pixels || typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = pixels.width
  canvas.height = pixels.height
  const ctx = canvas.getContext && canvas.getContext('2d')
  if (!ctx || typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') return null
  const image = ctx.createImageData(pixels.width, pixels.height)
  image.data.set(pixels.rgba)
  ctx.putImageData(image, 0, 0)
  return canvas
}

function canvasTexture (pixels, colorSpace) {
  if (!pixels) return null
  const canvas = pixelsToCanvas(pixels)
  if (!canvas) return null
  const texture = new CanvasTexture(canvas)
  texture.flipY = false
  texture.colorSpace = colorSpace
  texture.needsUpdate = true
  texture.herosaverPng = encodePng(pixels.rgba, pixels.width, pixels.height)
  return texture
}

export function materialFromHost (mesh, geometry) {
  const host = mesh && mesh.material
  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.7,
    metalness: 0.05,
    name: (mesh && mesh.name ? mesh.name : 'mesh') + 'Material'
  })
  if (!host) return material

  const colorMap = uniformTexture(host, 'colorAtlasMap') || host.map
  const normalMap = uniformTexture(host, 'normalMap') || host.normalMap
  const physicalMap = uniformTexture(host, 'physicalAtlasMap')
  const emissiveMap = uniformTexture(host, 'emissiveAtlasMap') || host.emissiveMap
  const occlusionMap = uniformTexture(host, 'occlusionMap') || host.aoMap

  const albedoPixels = texturePixels(colorMap)
  const albedo = canvasTexture(albedoPixels, SRGBColorSpace)
  if (albedo) material.map = albedo
  else if (albedoPixels && albedoPixels.width === 1 && albedoPixels.height === 1) {
    material.color.setRGB(albedoPixels.rgba[0] / 255, albedoPixels.rgba[1] / 255, albedoPixels.rgba[2] / 255)
  }
  if (geometry && !geometry.getAttribute('uv') && geometry.getAttribute('uv2')) {
    geometry.setAttribute('uv', geometry.getAttribute('uv2'))
  }
  const normal = canvasTexture(texturePixels(normalMap), NoColorSpace)
  if (normal) material.normalMap = normal
  const physical = canvasTexture(texturePixels(physicalMap), NoColorSpace)
  if (physical) {
    material.roughnessMap = physical
    material.metalnessMap = physical
  }
  const emissive = canvasTexture(texturePixels(emissiveMap), SRGBColorSpace)
  if (emissive) {
    material.emissiveMap = emissive
    material.emissive.set(0xffffff)
  }
  const occlusion = canvasTexture(texturePixels(occlusionMap), NoColorSpace)
  if (occlusion) {
    material.aoMap = occlusion
    if (geometry && !geometry.getAttribute('uv2') && geometry.getAttribute('uv')) {
      geometry.setAttribute('uv2', geometry.getAttribute('uv').clone())
    }
  }

  if (!material.map && host.color && typeof host.color.r === 'number') {
    material.color.setRGB(host.color.r, host.color.g, host.color.b)
  }
  material.vertexColors = false
  return material
}

export function collectEmbeddedTextures (root) {
  const textures = []
  const seen = new Set()
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.material) return
    const material = mesh.material
    const slots = [
      ['map', material.map],
      ['normalMap', material.normalMap],
      ['roughnessMap', material.roughnessMap],
      ['emissiveMap', material.emissiveMap],
      ['aoMap', material.aoMap]
    ]
    for (const [slot, texture] of slots) {
      if (!texture || seen.has(texture)) continue
      seen.add(texture)
      textures.push({ slot, texture, material })
    }
  })
  return textures
}
