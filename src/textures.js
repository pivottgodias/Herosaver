import {
  CanvasTexture,
  ClampToEdgeWrapping,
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
    const candidates = [
      ck.renderManager && ck.renderManager.renderer,
      ck.renderer,
      ck.Renderer,
      ck.webglRenderer,
      ck.glRenderer
    ]
    for (const candidate of candidates) {
      if (looksLikeRenderer(candidate)) return candidate
    }
    const scanned = scanRenderer(ck.renderManager || ck, 2, new Set())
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

const atlasCache = new Map()

export function resetTextureCache () {
  atlasCache.clear()
  exportedMeshes = 0
  exportedColorMaps = 0
}

function targetsFromBake (bake) {
  if (!bake) return null
  if (bake.atlasBaker && bake.atlasBaker.targetsRGBA) return bake.atlasBaker.targetsRGBA
  let targets = bake.targetsRGBA
  if (typeof targets === 'function') {
    try { targets = targets.call(bake) } catch { targets = null }
  }
  return targets || null
}

function collectTargets (targets, list) {
  if (!targets) return
  if (typeof targets.values === 'function' && typeof targets.get === 'function') {
    for (const value of targets.values()) collectTargets(value, list)
    return
  }
  const values = Array.isArray(targets) ? targets : Object.keys(targets).map(key => targets[key])
  for (const target of values) {
    if (!target) continue
    if (Array.isArray(target)) collectTargets(target, list)
    else list.push(target)
  }
}

function looksLikeRenderTarget (value) {
  return !!(value && (value.isWebGLRenderTarget || (value.texture && value.width && value.height)))
}

function scanRenderTargets (root, depth, seen, list) {
  if (!root || depth < 0 || typeof root !== 'object' || seen.has(root)) return
  seen.add(root)
  if (looksLikeRenderTarget(root)) {
    list.push(root)
    return
  }
  if (typeof root.values === 'function' && typeof root.get === 'function') {
    for (const value of root.values()) scanRenderTargets(value, depth - 1, seen, list)
    return
  }
  const keys = Object.keys(root)
  for (let i = 0; i < keys.length && i < 40; i++) {
    let child
    try { child = root[keys[i]] } catch { continue }
    scanRenderTargets(child, depth - 1, seen, list)
  }
}

function findRenderTarget (texture) {
  if (!texture) return null
  if (texture.isWebGLRenderTarget) return texture
  if (texture.renderTarget) return texture.renderTarget
  const ck = typeof window !== 'undefined' ? window.CK : null
  const list = []
  collectTargets(targetsFromBake(ck && ck.character && ck.character.display && ck.character.display.colorBake), list)
  collectTargets(targetsFromBake(ck && (ck.ColorBake || ck.colorBake)), list)
  const display = ck && ck.character && ck.character.display
  const faceTargets = display && display.customFaceRenderTargets
  if (faceTargets) collectTargets(faceTargets, list)
  const blended = display && display._blendedNormalMaps
  if (blended && typeof blended.values === 'function') {
    for (const value of blended.values()) {
      if (value && value.normalMapBlendedTarget) list.push(value.normalMapBlendedTarget)
    }
  }
  if (display) scanRenderTargets(display, 3, new Set(), list)
  for (const target of list) {
    if (!target) continue
    if (target === texture || target.texture === texture) return target
    if (target.texture && texture.uuid && target.texture.uuid === texture.uuid) return target
  }
  return null
}

function cacheKey (target, texture) {
  return (target && (target.uuid || (target.texture && target.texture.uuid))) || (texture && texture.uuid) || target || texture
}

function readTargetCached (texture) {
  const target = findRenderTarget(texture)
  const renderer = findRenderer()
  if (!target || !renderer || typeof renderer.readRenderTargetPixels !== 'function') return null
  const key = cacheKey(target, texture)
  if (atlasCache.has(key)) return atlasCache.get(key)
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
  const cached = { buffer, width, height, bottomUp: true }
  atlasCache.set(key, cached)
  return cached
}

function uniformVector (material, name) {
  const uniforms = material && material.uniforms
  const entry = uniforms && uniforms[name]
  if (!entry) return null
  const value = entry.value || entry
  if (!value) return null
  const x = value.x != null ? value.x : value[0]
  const y = value.y != null ? value.y : value[1]
  const z = value.z != null ? value.z : value[2]
  const w = value.w != null ? value.w : value[3]
  if (![x, y, z, w].every(Number.isFinite)) return null
  return { x, y, z, w }
}

function needsCrop (rect) {
  if (!rect || !(rect.z > 0) || !(rect.w > 0)) return false
  return !(rect.x === 0 && rect.y === 0 && rect.z === 1 && rect.w === 1)
}

// readRenderTargetPixels is bottom-up. Canvas row 0 is the top of the sub-rect.
export function cropAtlasPixels (atlas, rect) {
  const width = atlas.width
  const height = atlas.height
  const srcX = Math.round(rect.x * width)
  const srcW = Math.max(1, Math.round(rect.z * width))
  const srcGlY0 = Math.round(rect.y * height)
  const srcH = Math.max(1, Math.round(rect.w * height))
  const rgba = new Uint8Array(srcW * srcH * 4)
  for (let cy = 0; cy < srcH; cy++) {
    const glY = atlas.bottomUp ? (srcGlY0 + (srcH - 1 - cy)) : (height - 1 - (srcGlY0 + (srcH - 1 - cy)))
    for (let cx = 0; cx < srcW; cx++) {
      const sx = srcX + cx
      if (sx < 0 || sx >= width || glY < 0 || glY >= height) continue
      const src = ((glY * width) + sx) * 4
      const dst = ((cy * srcW) + cx) * 4
      rgba[dst] = atlas.buffer[src]
      rgba[dst + 1] = atlas.buffer[src + 1]
      rgba[dst + 2] = atlas.buffer[src + 2]
      rgba[dst + 3] = atlas.buffer[src + 3]
    }
  }
  return { rgba, width: srcW, height: srcH }
}

function atlasToTopDown (atlas) {
  if (!atlas.bottomUp) return { rgba: atlas.buffer, width: atlas.width, height: atlas.height }
  return { rgba: flipRows(atlas.buffer, atlas.width, atlas.height), width: atlas.width, height: atlas.height }
}

// Hero Forge packs roughness in R and metalness in G. glTF expects G roughness and B metalness.
// Alpha 0 is unused atlas padding; roughness 0 there would shade as a mirror.
export function remapPhysicalPixels (pixels) {
  const rgba = new Uint8Array(pixels.rgba.length)
  for (let i = 0; i < pixels.rgba.length; i += 4) {
    rgba[i] = 255
    if (pixels.rgba[i + 3] === 0) {
      rgba[i + 1] = 180
      rgba[i + 2] = 0
    } else {
      rgba[i + 1] = pixels.rgba[i]
      rgba[i + 2] = pixels.rgba[i + 1]
    }
    rgba[i + 3] = 255
  }
  return { rgba, width: pixels.width, height: pixels.height }
}

export function isBlankPixels (pixels) {
  if (!pixels || !pixels.rgba || !pixels.width || !pixels.height) return true
  const rgba = pixels.rgba
  if (pixels.width === 1 && pixels.height === 1 && rgba[0] === 0 && rgba[1] === 0 && rgba[2] === 0 && rgba[3] === 0) {
    return true
  }
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) return false
  }
  return rgba.length > 0
}

function isAllZeroPixels (pixels) {
  if (!pixels || !pixels.rgba) return true
  for (let i = 0; i < pixels.rgba.length; i++) {
    if (pixels.rgba[i] !== 0) return false
  }
  return true
}

function hasEmissivePixels (pixels) {
  if (!pixels || !pixels.rgba) return false
  for (let i = 0; i < pixels.rgba.length; i += 4) {
    if (pixels.rgba[i] > 0 || pixels.rgba[i + 1] > 0 || pixels.rgba[i + 2] > 0) return true
  }
  return false
}

let exportedMeshes = 0
let exportedColorMaps = 0

export function logTextureCapture () {
  console.log(`Herosaver: exported ${exportedMeshes} meshes (${exportedColorMaps} with color maps)`)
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

function readRenderTarget (texture, rect) {
  const atlas = readTargetCached(texture)
  if (!atlas) return null
  if (needsCrop(rect)) return cropAtlasPixels(atlas, rect)
  return atlasToTopDown(atlas)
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

function atlasPixels (texture, rect) {
  if (!texture) return null
  const image = texture.image
  if (image && image.data && image.width && image.height) {
    const pixels = pixelsFromImageData(image)
    if (pixels && needsCrop(rect)) {
      return cropAtlasPixels({ buffer: pixels.rgba, width: pixels.width, height: pixels.height, bottomUp: false }, rect)
    }
    return pixels
  }
  const rendered = readRenderTarget(texture, rect)
  if (rendered) return rendered
  const fallback = texturePixels(texture)
  if (fallback && needsCrop(rect)) {
    return cropAtlasPixels({ buffer: fallback.rgba, width: fallback.width, height: fallback.height, bottomUp: false }, rect)
  }
  return fallback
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

function clamp01 (value) {
  return Math.min(1, Math.max(0, value))
}

function smoothstep (edge0, edge1, value) {
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function uniformValue (material, name) {
  const uniforms = material && material.uniforms
  const entry = uniforms && uniforms[name]
  if (!entry) return undefined
  return entry.value !== undefined ? entry.value : entry
}

function uniformFloat (material, name, fallback) {
  const value = Number(uniformValue(material, name))
  return Number.isFinite(value) ? value : fallback
}

function uniformVec3 (material, name, fallback) {
  const value = uniformValue(material, name)
  if (!value) return fallback.slice()
  const r = value.x != null ? value.x : value[0]
  const g = value.y != null ? value.y : value[1]
  const b = value.z != null ? value.z : value[2]
  if (![r, g, b].every(Number.isFinite)) return fallback.slice()
  return [r, g, b]
}

// flipY true: row 0 is v = 1. flipY false, as on DataTexture: row 0 is v = 0.
export function sampleBilinear (pixels, u, v, flipY = true) {
  const width = pixels.width
  const height = pixels.height
  const fx = clamp01(u) * (width - 1)
  const fy = (flipY ? (1 - clamp01(v)) : clamp01(v)) * (height - 1)
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const x1 = Math.min(width - 1, x0 + 1)
  const y1 = Math.min(height - 1, y0 + 1)
  const tx = fx - x0
  const ty = fy - y0
  const out = [0, 0, 0, 0]
  for (let c = 0; c < 4; c++) {
    const p00 = pixels.rgba[(y0 * width + x0) * 4 + c]
    const p10 = pixels.rgba[(y0 * width + x1) * 4 + c]
    const p01 = pixels.rgba[(y1 * width + x0) * 4 + c]
    const p11 = pixels.rgba[(y1 * width + x1) * 4 + c]
    const top = p00 + (p10 - p00) * tx
    const bottom = p01 + (p11 - p01) * tx
    out[c] = (top + (bottom - top) * ty) / 255
  }
  return out
}

function mix3 (a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ]
}

function scale3 (color, scale) {
  return [color[0] * scale, color[1] * scale, color[2] * scale]
}

function addScaled3 (target, color, scale) {
  target[0] += color[0] * scale
  target[1] += color[1] * scale
  target[2] += color[2] * scale
}

export function isProceduralEye (host) {
  const uniforms = host && host.uniforms
  return !!(uniforms && uniforms.irisAndDistanceTexture && (uniforms.iris0 || uniforms.sclera0))
}

// Bake Hero Forge's procedural eye shader into a 512×512 sRGB texture.
export function bakeEyeTextures (host) {
  if (!isProceduralEye(host)) return null
  const scleraTex = uniformTexture(host, 'scleraTexture')
  const irisTex = uniformTexture(host, 'irisAndDistanceTexture')
  const scleraPixels = texturePixels(scleraTex)
  const irisPixels = texturePixels(irisTex)
  const scleraFlipY = !!(scleraTex && scleraTex.flipY !== false)
  const irisFlipY = !!(irisTex && irisTex.flipY !== false)
  const irisSize = Math.max(uniformFloat(host, 'irisSize', 0.35), 1e-3)
  const irisRotate = uniformFloat(host, 'irisRotate', 0)
  const limbus = uniformFloat(host, 'limbus', 0.18)
  const iris0 = uniformVec3(host, 'iris0', [0, 0, 0])
  const iris1 = uniformVec3(host, 'iris1', [0, 0, 0])
  const iris2 = uniformVec3(host, 'iris2', [0, 0, 0])
  const sclera0 = uniformVec3(host, 'sclera0', [1, 1, 1])
  const sclera1 = uniformVec3(host, 'sclera1', [1, 1, 1])
  const sclera2 = uniformVec3(host, 'sclera2', [1, 1, 1])
  const pupil = uniformVec3(host, 'pupil', [0, 0, 0])
  const eyeGlow = uniformFloat(host, 'eyeGlow', 0)
  const scleraGlow = uniformFloat(host, 'scleraGlow', 0)
  const pupilGlow = uniformFloat(host, 'pupilGlow', 0)
  const glow = eyeGlow > 0 || scleraGlow > 0 || pupilGlow > 0
  const size = 512
  const map = new Uint8Array(size * size * 4)
  const emissive = glow ? new Uint8Array(size * size * 4) : null
  const sinR = Math.sin(irisRotate)
  const cosR = Math.cos(irisRotate)
  const limbusClamp = Math.max(limbus, 1e-3)

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size
      const v = 1 - (py + 0.5) / size
      const tS = scleraPixels ? sampleBilinear(scleraPixels, u, v, scleraFlipY)[0] : 1
      const sw0 = clamp01(1 - 2 * tS)
      const sw1 = clamp01(1 - Math.abs(-2 * tS + 1))
      const sw2 = clamp01(2 * tS - 1)
      const eyeColor = [0, 0, 0]
      addScaled3(eyeColor, sclera0, sw0)
      addScaled3(eyeColor, sclera1, sw1)
      addScaled3(eyeColor, sclera2, sw2)

      let irisMask = 0
      let pupilMask = 0
      const dx = u - 0.5
      const dy = v - 0.5
      const iu = (cosR * dx + sinR * dy) / irisSize + 0.5
      const iv = (-sinR * dx + cosR * dy) / irisSize + 0.5
      if (irisPixels && iu > 0 && iu < 1 && iv > 0 && iv < 1) {
        const irisRamp = sampleBilinear(irisPixels, iu, iv * 0.5, irisFlipY)
        const irisDist = sampleBilinear(irisPixels, iu, iv * 0.5 + 0.5, irisFlipY)
        const radius = 1 - irisDist[0] * 2
        let irisA = irisRamp[3]
        if (irisA > 0.55) {
          eyeColor[0] = pupil[0]
          eyeColor[1] = pupil[1]
          eyeColor[2] = pupil[2]
        }
        irisMask = Math.min(irisA * 2, 1)
        irisA = clamp01(1 - Math.abs(1 - 2 * irisA))
        const limbusBlend = clamp01(1 + (radius - 1) / limbusClamp)
        const limbusShadow = clamp01(1 + (radius - 1) / (2 * limbusClamp))
        irisA *= 1 - limbusBlend
        irisMask *= 1 - limbusBlend
        pupilMask = smoothstep(0.55, 0.6, irisRamp[3]) * (1 - limbusBlend)
        const tI = irisRamp[0]
        const iw0 = clamp01(1 - 2 * tI)
        const iw1 = clamp01(1 - Math.abs(-2 * tI + 1))
        const iw2 = clamp01(2 * tI - 1)
        const irisColor = [0, 0, 0]
        addScaled3(irisColor, iris0, iw0)
        addScaled3(irisColor, iris1, iw1)
        addScaled3(irisColor, iris2, iw2)
        const shadedIris = scale3(irisColor, 1 - limbusShadow)
        const mixed = mix3(eyeColor, shadedIris, irisA)
        eyeColor[0] = mixed[0]
        eyeColor[1] = mixed[1]
        eyeColor[2] = mixed[2]
      }

      const offset = (py * size + px) * 4
      map[offset] = Math.round(clamp01(eyeColor[0]) * 255)
      map[offset + 1] = Math.round(clamp01(eyeColor[1]) * 255)
      map[offset + 2] = Math.round(clamp01(eyeColor[2]) * 255)
      map[offset + 3] = 255
      if (emissive) {
        const glowMix = scleraGlow + (eyeGlow - scleraGlow) * irisMask
        const glowAmount = glowMix + (pupilGlow - glowMix) * pupilMask
        emissive[offset] = Math.round(clamp01(eyeColor[0] * glowAmount) * 255)
        emissive[offset + 1] = Math.round(clamp01(eyeColor[1] * glowAmount) * 255)
        emissive[offset + 2] = Math.round(clamp01(eyeColor[2] * glowAmount) * 255)
        emissive[offset + 3] = 255
      }
    }
  }

  return {
    map: { rgba: map, width: size, height: size },
    emissive: emissive ? { rgba: emissive, width: size, height: size } : null
  }
}

// Fill transparent padding from nearby opaque pixels so bilinear filtering
// cannot pull black into a UV seam.
export function dilateAlphaBorder (pixels, passes = 6) {
  if (!pixels || !pixels.rgba || !pixels.width || !pixels.height) return pixels
  const width = pixels.width
  const height = pixels.height
  let src = pixels.rgba
  let opaque = false
  for (let i = 3; i < src.length; i += 4) {
    if (src[i] > 0) {
      opaque = true
      break
    }
  }
  if (!opaque) return pixels

  for (let pass = 0; pass < passes; pass++) {
    const next = new Uint8Array(src)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4
        if (src[index + 3] !== 0) continue
        let r = 0
        let g = 0
        let b = 0
        let count = 0
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue
            const nx = x + ox
            const ny = y + oy
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
            const neighbor = (ny * width + nx) * 4
            if (src[neighbor + 3] <= 0) continue
            r += src[neighbor]
            g += src[neighbor + 1]
            b += src[neighbor + 2]
            count++
          }
        }
        if (!count) continue
        next[index] = Math.round(r / count)
        next[index + 1] = Math.round(g / count)
        next[index + 2] = Math.round(b / count)
        next[index + 3] = 255
      }
    }
    src = next
  }
  for (let i = 3; i < src.length; i += 4) src[i] = 255
  return { rgba: src, width, height }
}

function canvasTexture (pixels, colorSpace) {
  if (!pixels) return null
  const canvas = pixelsToCanvas(pixels)
  if (!canvas) return null
  const texture = new CanvasTexture(canvas)
  // Canvases are top-down. GLTFExporter flips the image only when flipY is true,
  // which matches glTF's v = 0 at the top. FBX keeps the top-down PNG separately.
  texture.flipY = true
  texture.wrapS = ClampToEdgeWrapping
  texture.wrapT = ClampToEdgeWrapping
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
  exportedMeshes++
  if (!host) return material

  const eyeBake = bakeEyeTextures(host)
  const colorMap = uniformTexture(host, 'colorAtlasMap') || uniformTexture(host, 'colorMap') || uniformTexture(host, 'l0_colorMap') || uniformTexture(host, 'map') || host.map
  const normalMap = uniformTexture(host, 'normalMap') || host.normalMap
  const physicalMap = uniformTexture(host, 'physicalAtlasMap')
  const emissiveMap = uniformTexture(host, 'emissiveAtlasMap') || uniformTexture(host, 'emissiveMap') || host.emissiveMap
  const occlusionMap = uniformTexture(host, 'occlusionMap') || host.aoMap
  const rect = uniformVector(host, 'uvPosScl')

  const albedoPixels = eyeBake ? null : atlasPixels(colorMap, rect)
  const oneByOne = albedoPixels && albedoPixels.width === 1 && albedoPixels.height === 1
  if (eyeBake) {
    const eyeMap = canvasTexture(eyeBake.map, SRGBColorSpace)
    if (eyeMap) {
      material.map = eyeMap
      exportedColorMaps++
    }
    material.roughness = 0.12
    material.metalness = 0
  } else if (oneByOne && albedoPixels.rgba[3] > 0) {
    material.color.setRGB(albedoPixels.rgba[0] / 255, albedoPixels.rgba[1] / 255, albedoPixels.rgba[2] / 255)
  } else if (albedoPixels && !isBlankPixels(albedoPixels) && !(albedoPixels.width === 1 && albedoPixels.height === 1)) {
    const albedo = canvasTexture(dilateAlphaBorder(albedoPixels), SRGBColorSpace)
    if (albedo) {
      material.map = albedo
      exportedColorMaps++
    }
  } else if (host.color && typeof host.color.r === 'number') {
    material.color.setRGB(host.color.r, host.color.g, host.color.b)
  } else {
    material.color.set(0xcccccc)
  }
  if (geometry && !geometry.getAttribute('uv') && geometry.getAttribute('uv2')) {
    geometry.setAttribute('uv', geometry.getAttribute('uv2'))
  }
  const normal = canvasTexture(texturePixels(normalMap), NoColorSpace)
  if (normal) material.normalMap = normal
  const physicalPixels = eyeBake ? null : atlasPixels(physicalMap, rect)
  const physicalPlaceholder = !physicalPixels || (physicalPixels.width === 1 && physicalPixels.height === 1) || isAllZeroPixels(physicalPixels)
  const physical = physicalPlaceholder ? null : canvasTexture(remapPhysicalPixels(physicalPixels), NoColorSpace)
  if (physical) {
    material.roughnessMap = physical
    material.metalnessMap = physical
    material.roughness = 1
    material.metalness = 1
  }
  const emissivePixels = eyeBake ? (eyeBake.emissive) : atlasPixels(emissiveMap, rect)
  const emissive = eyeBake
    ? (eyeBake.emissive ? canvasTexture(eyeBake.emissive, SRGBColorSpace) : null)
    : (hasEmissivePixels(emissivePixels) ? canvasTexture(emissivePixels, SRGBColorSpace) : null)
  if (emissive) {
    material.emissiveMap = emissive
    material.emissive.set(0xffffff)
  }
  const occlusionPixels = atlasPixels(occlusionMap, rect)
  const occlusion = canvasTexture(occlusionPixels && !isBlankPixels(occlusionPixels) ? dilateAlphaBorder(occlusionPixels) : null, NoColorSpace)
  if (occlusion) {
    occlusion.channel = 0
    material.aoMap = occlusion
  }

  if (mesh && /eye/i.test(mesh.name || '') && !material.map) {
    const uniforms = host.uniforms || {}
    const keys = Object.keys(uniforms)
    const colors = {}
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      if (!/color|iris|sclera|pupil/i.test(key)) continue
      const value = uniforms[key] && (uniforms[key].value !== undefined ? uniforms[key].value : uniforms[key])
      colors[key] = value && value.isTexture ? (value.name || value.uuid || 'texture') : value
    }
    console.log('Herosaver: eye mesh has no color map.', mesh.name, host.type || host.constructor && host.constructor.name, keys.join(','), colors)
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
