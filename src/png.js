// Minimal PNG writer (stored deflate blocks) so texture export does not need canvas.toDataURL.

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[n] = c >>> 0
}

function crc32 (bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function adler32 (bytes) {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function u32 (value) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
}

function chunk (type, data) {
  const out = new Uint8Array(12 + data.length)
  out.set(u32(data.length), 0)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  const crcBytes = out.subarray(4, 8 + data.length)
  out.set(u32(crc32(crcBytes)), 8 + data.length)
  return out
}

function zlibStore (data) {
  const blocks = []
  let offset = 0
  if (data.length === 0) blocks.push({ last: true, data: new Uint8Array(0) })
  while (offset < data.length) {
    const size = Math.min(65535, data.length - offset)
    blocks.push({ last: offset + size >= data.length, data: data.subarray(offset, offset + size) })
    offset += size
  }
  let length = 2 + 4
  for (const block of blocks) length += 5 + block.data.length
  const out = new Uint8Array(length)
  out[0] = 0x78
  out[1] = 0x01
  let cursor = 2
  for (const block of blocks) {
    out[cursor++] = block.last ? 1 : 0
    out[cursor++] = block.data.length & 255
    out[cursor++] = (block.data.length >> 8) & 255
    const nlen = (~block.data.length) & 0xffff
    out[cursor++] = nlen & 255
    out[cursor++] = (nlen >> 8) & 255
    out.set(block.data, cursor)
    cursor += block.data.length
  }
  out.set(u32(adler32(data)), cursor)
  return out
}

export function encodePng (rgba, width, height) {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    raw.set(rgba.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1)
  }
  const ihdr = new Uint8Array(13)
  ihdr.set(u32(width), 0)
  ihdr.set(u32(height), 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
  const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', zlibStore(raw)), chunk('IEND', new Uint8Array(0))]
  let size = 0
  for (const part of parts) size += part.length
  const png = new Uint8Array(size)
  let cursor = 0
  for (const part of parts) {
    png.set(part, cursor)
    cursor += part.length
  }
  return png
}

export function pngToBase64 (png) {
  let binary = ''
  for (let i = 0; i < png.length; i++) binary += String.fromCharCode(png[i])
  return btoa(binary)
}
