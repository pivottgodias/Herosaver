import canvas, { createCanvas, ImageData } from 'canvas'

// node-canvas putImageData only accepts its own ImageData class.
globalThis.ImageData = ImageData
globalThis.HTMLCanvasElement = canvas.Canvas
if (typeof window !== 'undefined') {
  window.ImageData = ImageData
  window.HTMLCanvasElement = canvas.Canvas
}

const doc = globalThis.document
if (doc && typeof doc.createElement === 'function') {
  const original = doc.createElement.bind(doc)
  doc.createElement = (tag, options) => {
    if (String(tag).toLowerCase() !== 'canvas') return original(tag, options)
    const element = createCanvas(1, 1)
    element.toBlob = (callback, type) => {
      const mime = type || 'image/png'
      const buffer = element.toBuffer(mime)
      callback(new Blob([buffer], { type: mime }))
    }
    return element
  }
}
