// Trigger a file download without a third-party saver library.

export function saveBlob (data, filename, mimeType = 'application/octet-stream') {
  const part = data instanceof ArrayBuffer ? new Uint8Array(data) : data
  const blob = part instanceof Blob ? part : new Blob([part], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  const parent = document.body || document.documentElement
  parent.appendChild(link)
  link.click()
  link.remove()
  const timer = setTimeout(() => {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // The object URL may already have been revoked.
    }
  }, 1500)
  if (timer && typeof timer.unref === 'function') timer.unref()
  return blob
}
