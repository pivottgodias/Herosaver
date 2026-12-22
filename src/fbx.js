// Binary FBX 2013 (7.3 / 7300) writer. Mixamo rejects FBX 2014 and later.
// Node records use the 32-bit layout shared by versions 7100 through 7400.
// Array properties stay uncompressed so the bundle needs no zlib.

const VERSION = 7300
const HEAD_MAGIC = Uint8Array.of(
  0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20,
  0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x20, 0x00, 0x1a, 0x00
)
const FOOT_ID = Uint8Array.of(0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e)
const FOOT_MAGIC = Uint8Array.of(0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b)
const FILE_ID = Uint8Array.of(0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1)

function encoder () {
  return new TextEncoder()
}

function node (name, props = [], children = []) {
  return { name, props, children }
}

function pInt (value) { return { type: 'I', value } }
function pBool (value) { return { type: 'C', value: !!value } }
function pLong (value) { return { type: 'L', value: BigInt(value) } }
function pDouble (value) { return { type: 'D', value } }
function pString (value) { return { type: 'S', value: String(value) } }
function pRaw (value) { return { type: 'R', value } }
function pDoubles (value) { return { type: 'd', value } }
function pInts (value) { return { type: 'i', value } }

function objectName (name, cls) {
  return `${name}\u0000\u0001${cls}`
}

function prop70 (name, type, label, values, flags = '') {
  const props = [pString(name), pString(type), pString(label), pString(flags)]
  for (const value of values) {
    if (typeof value === 'string') props.push(pString(value))
    else props.push(typeof value === 'number' && (type === 'int' || type === 'enum' || type === 'bool') ? pInt(value) : pDouble(value))
  }
  return node('P', props)
}

function prop70Text (name, type, label, value, flags = '') {
  return node('P', [pString(name), pString(type), pString(label), pString(flags), pString(value)])
}

function encodeProp (prop) {
  const text = encoder()
  if (prop.type === 'C') {
    const out = new Uint8Array(2)
    out[0] = 0x43
    out[1] = prop.value ? 1 : 0
    return out
  }
  if (prop.type === 'I') {
    const out = new Uint8Array(5)
    out[0] = 0x49
    new DataView(out.buffer).setInt32(1, prop.value | 0, true)
    return out
  }
  if (prop.type === 'L') {
    const out = new Uint8Array(9)
    out[0] = 0x4c
    new DataView(out.buffer).setBigInt64(1, BigInt(prop.value), true)
    return out
  }
  if (prop.type === 'D') {
    const out = new Uint8Array(9)
    out[0] = 0x44
    new DataView(out.buffer).setFloat64(1, Number(prop.value) || 0, true)
    return out
  }
  if (prop.type === 'S' || prop.type === 'R') {
    const payload = prop.type === 'S' ? text.encode(prop.value) : prop.value
    const out = new Uint8Array(5 + payload.length)
    out[0] = prop.type === 'S' ? 0x53 : 0x52
    new DataView(out.buffer).setUint32(1, payload.length, true)
    out.set(payload, 5)
    return out
  }
  if (prop.type === 'd' || prop.type === 'i') {
    const typed = prop.type === 'd' ? Float64Array.from(prop.value) : Int32Array.from(prop.value)
    const raw = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength)
    const out = new Uint8Array(13 + raw.length)
    out[0] = prop.type === 'd' ? 0x64 : 0x69
    const view = new DataView(out.buffer)
    view.setUint32(1, typed.length, true)
    view.setUint32(5, 0, true)
    view.setUint32(9, raw.length, true)
    out.set(raw, 13)
    return out
  }
  throw new Error('Herosaver: unsupported FBX property ' + prop.type)
}

function nodeSize (item, isLast) {
  const nameBytes = encoder().encode(item.name)
  let propsLength = 0
  const encoded = item.props.map(encodeProp)
  for (const prop of encoded) propsLength += prop.length
  let size = 12 + 1 + nameBytes.length + propsLength
  if (item.children.length) {
    for (let i = 0; i < item.children.length; i++) {
      size += nodeSize(item.children[i], i === item.children.length - 1)
    }
    size += 13
  } else if (!item.props.length) {
    size += 13
  }
  item._encoded = encoded
  item._nameBytes = nameBytes
  item._propsLength = propsLength
  item._size = size
  return size
}

function writeNode (item, target, offset, isLast) {
  const end = offset + item._size
  const view = new DataView(target.buffer, target.byteOffset, target.byteLength)
  view.setUint32(offset, end, true)
  view.setUint32(offset + 4, item.props.length, true)
  view.setUint32(offset + 8, item._propsLength, true)
  target[offset + 12] = item._nameBytes.length
  target.set(item._nameBytes, offset + 13)
  let cursor = offset + 13 + item._nameBytes.length
  for (const prop of item._encoded) {
    target.set(prop, cursor)
    cursor += prop.length
  }
  if (item.children.length) {
    for (let i = 0; i < item.children.length; i++) {
      cursor = writeNode(item.children[i], target, cursor, i === item.children.length - 1)
    }
    cursor += 13
  } else if (!item.props.length) {
    cursor += 13
  }
  if (cursor !== end) throw new Error('Herosaver: FBX node size mismatch for ' + item.name)
  return end
}

function templateNode (type, templateName, properties) {
  return node('ObjectType', [pString(type)], [
    node('Count', [pInt(1)]),
    node('PropertyTemplate', [pString(templateName)], [
      node('Properties70', [], properties)
    ])
  ])
}

function definitionNodes (objects) {
  const counts = { GlobalSettings: 1 }
  for (const object of objects) counts[object.name] = (counts[object.name] || 0) + 1
  let total = 0
  for (const type of Object.keys(counts)) total += counts[type]
  const children = [
    node('Version', [pInt(100)]),
    node('Count', [pInt(total)]),
    node('ObjectType', [pString('GlobalSettings')], [node('Count', [pInt(1)])])
  ]
  const templates = {
    Model: ['FbxNode', [
      prop70('Lcl Translation', 'Lcl Translation', '', [0, 0, 0], 'A'),
      prop70('Lcl Rotation', 'Lcl Rotation', '', [0, 0, 0], 'A'),
      prop70('Lcl Scaling', 'Lcl Scaling', '', [1, 1, 1], 'A'),
      prop70('DefaultAttributeIndex', 'int', 'Integer', [0])
    ]],
    Geometry: ['FbxMesh', [
      prop70('Color', 'ColorRGB', 'Color', [0.8, 0.8, 0.8])
    ]],
    Material: ['FbxSurfacePhong', [
      prop70('DiffuseColor', 'Color', '', [0.8, 0.8, 0.8], 'A'),
      prop70('DiffuseFactor', 'Number', '', [1], 'A'),
      prop70('SpecularColor', 'Color', '', [0.2, 0.2, 0.2], 'A'),
      prop70('Shininess', 'Number', '', [20], 'A'),
      prop70('Opacity', 'Number', '', [1], 'A')
    ]],
    Texture: ['FbxFileTexture', [
      prop70Text('UVSet', 'KString', '', 'UVMap'),
      prop70('UseMaterial', 'bool', '', [1])
    ]],
    Video: ['FbxVideo', [
      prop70Text('Path', 'KString', 'XRefUrl', '')
    ]]
  }
  for (const type of Object.keys(counts)) {
    if (type === 'GlobalSettings') continue
    const template = templates[type]
    if (template) {
      const objectType = templateNode(type, template[0], template[1])
      objectType.children[0].props[0] = pInt(counts[type])
      children.push(objectType)
    } else {
      children.push(node('ObjectType', [pString(type)], [node('Count', [pInt(counts[type])])]))
    }
  }
  return children
}

function geometryArrays (geometry) {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const uv = geometry.getAttribute('uv')
  const index = geometry.getIndex()
  const vertices = []
  for (let i = 0; i < position.count; i++) {
    vertices.push(position.getX(i), position.getY(i), position.getZ(i))
  }
  const polygons = []
  const triCount = index ? index.count / 3 : position.count / 3
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2
    polygons.push(a, b, ~c)
  }
  const normals = []
  if (normal) {
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = index ? index.getX(t * 3 + k) : t * 3 + k
        normals.push(normal.getX(vi), normal.getY(vi), normal.getZ(vi))
      }
    }
  }
  const uvs = []
  const uvIndex = []
  if (uv) {
    for (let i = 0; i < uv.count; i++) uvs.push(uv.getX(i), uv.getY(i))
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) uvIndex.push(index ? index.getX(t * 3 + k) : t * 3 + k)
    }
  }
  return { vertices, polygons, normals, uvs, uvIndex }
}

function texturePng (texture) {
  return texture && texture.herosaverPng ? texture.herosaverPng : null
}

function geometryNode (id, name, arrays) {
  const children = [
    node('Vertices', [pDoubles(arrays.vertices)]),
    node('PolygonVertexIndex', [pInts(arrays.polygons)]),
    node('GeometryVersion', [pInt(124)])
  ]
  if (arrays.normals.length) {
    children.push(node('LayerElementNormal', [pInt(0)], [
      node('Version', [pInt(101)]),
      node('Name', [pString('')]),
      node('MappingInformationType', [pString('ByPolygonVertex')]),
      node('ReferenceInformationType', [pString('Direct')]),
      node('Normals', [pDoubles(arrays.normals)])
    ]))
  }
  if (arrays.uvs.length) {
    children.push(node('LayerElementUV', [pInt(0)], [
      node('Version', [pInt(101)]),
      node('Name', [pString('UVMap')]),
      node('MappingInformationType', [pString('ByPolygonVertex')]),
      node('ReferenceInformationType', [pString('IndexToDirect')]),
      node('UV', [pDoubles(arrays.uvs)]),
      node('UVIndex', [pInts(arrays.uvIndex)])
    ]))
  }
  children.push(node('LayerElementMaterial', [pInt(0)], [
    node('Version', [pInt(101)]),
    node('Name', [pString('')]),
    node('MappingInformationType', [pString('AllSame')]),
    node('ReferenceInformationType', [pString('IndexToDirect')]),
    node('Materials', [pInts([0])])
  ]))
  const layer = [
    node('Version', [pInt(100)])
  ]
  if (arrays.normals.length) layer.push(node('LayerElement', [], [node('Type', [pString('LayerElementNormal')]), node('TypedIndex', [pInt(0)])]))
  if (arrays.uvs.length) layer.push(node('LayerElement', [], [node('Type', [pString('LayerElementUV')]), node('TypedIndex', [pInt(0)])]))
  layer.push(node('LayerElement', [], [node('Type', [pString('LayerElementMaterial')]), node('TypedIndex', [pInt(0)])]))
  children.push(node('Layer', [pInt(0)], layer))
  return node('Geometry', [pLong(id), pString(objectName(name, 'Geometry')), pString('Mesh')], children)
}

function modelNode (id, name) {
  return node('Model', [pLong(id), pString(objectName(name, 'Model')), pString('Mesh')], [
    node('Version', [pInt(232)]),
    node('Properties70', [], [
      prop70('Lcl Translation', 'Lcl Translation', '', [0, 0, 0], 'A'),
      prop70('Lcl Rotation', 'Lcl Rotation', '', [0, 0, 0], 'A'),
      prop70('Lcl Scaling', 'Lcl Scaling', '', [1, 1, 1], 'A'),
      prop70('DefaultAttributeIndex', 'int', 'Integer', [0])
    ]),
    node('Shading', [pBool(true)]),
    node('Culling', [pString('CullingOff')])
  ])
}

function materialNode (id, name, color) {
  return node('Material', [pLong(id), pString(objectName(name, 'Material')), pString('')], [
    node('Version', [pInt(102)]),
    node('ShadingModel', [pString('phong')]),
    node('MultiLayer', [pInt(0)]),
    node('Properties70', [], [
      prop70('DiffuseColor', 'Color', '', [color.r, color.g, color.b], 'A'),
      prop70('DiffuseFactor', 'Number', '', [1], 'A'),
      prop70('Diffuse', 'Number', '', [1], 'A'),
      prop70('SpecularColor', 'Color', '', [0.2, 0.2, 0.2], 'A'),
      prop70('Shininess', 'Number', '', [20], 'A'),
      prop70('Opacity', 'Number', '', [1], 'A')
    ])
  ])
}

function textureNode (id, name, fileName) {
  return node('Texture', [pLong(id), pString(objectName(name, 'Texture')), pString('')], [
    node('Type', [pString('TextureVideoClip')]),
    node('Version', [pInt(202)]),
    node('TextureName', [pString(objectName(name, 'Texture'))]),
    node('Properties70', [], [
      node('P', [pString('UVSet'), pString('KString'), pString(''), pString(''), pString('UVMap')]),
      node('P', [pString('UseMaterial'), pString('bool'), pString(''), pString(''), pInt(1)])
    ]),
    node('Media', [pString(objectName(name, 'Video'))]),
    node('FileName', [pString(fileName)]),
    node('RelativeFilename', [pString(fileName)]),
    node('ModelUVTranslation', [pDouble(0), pDouble(0)]),
    node('ModelUVScaling', [pDouble(1), pDouble(1)]),
    node('Texture_Alpha_Source', [pString('None')]),
    node('Cropping', [pInt(0), pInt(0), pInt(0), pInt(0)])
  ])
}

function videoNode (id, name, fileName, png) {
  return node('Video', [pLong(id), pString(objectName(name, 'Video')), pString('Clip')], [
    node('Type', [pString('Clip')]),
    node('Properties70', [], [
      node('P', [pString('Path'), pString('KString'), pString('XRefUrl'), pString(''), pString(fileName)])
    ]),
    node('UseMipMap', [pInt(0)]),
    node('Filename', [pString(fileName)]),
    node('RelativeFilename', [pString(fileName)]),
    node('Content', [pRaw(png)])
  ])
}

function connect (kind, child, parent, property) {
  const props = [pString(kind), pLong(child), pLong(parent)]
  if (property) props.push(pString(property))
  return node('C', props)
}

export function exportFbx (root, name = 'Hero') {
  let next = 100000
  const id = () => { next += 1; return next }
  const objects = []
  const connections = []
  const meshes = []
  root.updateMatrixWorld(true)
  root.traverse(item => {
    if (item.isMesh && item.geometry && item.geometry.getAttribute('position')) meshes.push(item)
  })

  meshes.forEach((mesh, meshIndex) => {
    const meshName = mesh.name || ('mesh' + meshIndex)
    const geometryId = id()
    const modelId = id()
    const materialId = id()
    const arrays = geometryArrays(mesh.geometry)
    const material = mesh.material || {}
    const color = material.color || { r: 1, g: 1, b: 1 }
    objects.push(geometryNode(geometryId, meshName, arrays))
    objects.push(modelNode(modelId, meshName))
    objects.push(materialNode(materialId, meshName, color))
    connections.push(connect('OO', modelId, 0))
    connections.push(connect('OO', geometryId, modelId))
    connections.push(connect('OO', materialId, modelId))

    const slots = [
      [material.map, 'DiffuseColor'],
      [material.normalMap, 'NormalMap'],
      [material.emissiveMap, 'EmissiveColor']
    ]
    slots.forEach(([texture, property], slot) => {
      const png = texturePng(texture)
      if (!png) return
      const textureId = id()
      const videoId = id()
      const label = meshName + (slot ? property : '')
      const fileName = label + '.png'
      objects.push(textureNode(textureId, label, fileName))
      objects.push(videoNode(videoId, label, fileName, png))
      connections.push(connect('OP', textureId, materialId, property))
      connections.push(connect('OO', videoId, textureId))
    })
  })

  const safeName = String(name || 'Hero')
  const top = [
    node('FBXHeaderExtension', [], [
      node('FBXHeaderVersion', [pInt(1003)]),
      node('FBXVersion', [pInt(VERSION)]),
      node('EncryptionType', [pInt(0)]),
      node('CreationTimeStamp', [], [
        node('Version', [pInt(1000)]),
        node('Year', [pInt(1970)]),
        node('Month', [pInt(1)]),
        node('Day', [pInt(1)]),
        node('Hour', [pInt(10)]),
        node('Minute', [pInt(0)]),
        node('Second', [pInt(0)]),
        node('Millisecond', [pInt(0)])
      ]),
      node('Creator', [pString('Herosaver')]),
      node('SceneInfo', [pString(objectName('SceneInfo', 'SceneInfo')), pString('UserData')], [
        node('Type', [pString('UserData')]),
        node('Version', [pInt(100)]),
        node('MetaData', [], [
          node('Version', [pInt(100)]),
          node('Title', [pString('')]),
          node('Subject', [pString('')]),
          node('Author', [pString('')]),
          node('Keywords', [pString('')]),
          node('Revision', [pString('')]),
          node('Comment', [pString('')])
        ])
      ])
    ]),
    node('FileId', [pRaw(FILE_ID)]),
    node('CreationTime', [pString('1970-01-01 10:00:00:000')]),
    node('Creator', [pString('Herosaver')]),
    node('GlobalSettings', [], [
      node('Version', [pInt(1000)]),
      node('Properties70', [], [
        prop70('OriginalUpAxis', 'int', 'Integer', [1]),
        prop70('OriginalUpAxisSign', 'int', 'Integer', [1]),
        prop70('OriginalUnitScaleFactor', 'double', 'Number', [1]),
        prop70('CoordAxis', 'int', 'Integer', [0]),
        prop70('CoordAxisSign', 'int', 'Integer', [1]),
        prop70('UpAxis', 'int', 'Integer', [1]),
        prop70('UpAxisSign', 'int', 'Integer', [1]),
        prop70('FrontAxis', 'int', 'Integer', [2]),
        prop70('FrontAxisSign', 'int', 'Integer', [1]),
        prop70('UnitScaleFactor', 'double', 'Number', [1])
      ])
    ]),
    node('Documents', [], [
      node('Count', [pInt(1)]),
      node('Document', [pLong(1), pString(objectName(safeName, 'Document')), pString('Scene')], [
        node('Properties70', [], [
          node('P', [pString('SourceObject'), pString('object'), pString(''), pString('')]),
          prop70Text('ActiveAnimStackName', 'KString', '', '')
        ]),
        node('RootNode', [pLong(0)])
      ])
    ]),
    node('References', []),
    node('Definitions', [], definitionNodes(objects)),
    node('Objects', [], objects),
    node('Connections', [], connections),
    node('Takes', [], [
      node('Current', [pString('')])
    ])
  ]

  let body = 0
  for (let i = 0; i < top.length; i++) body += nodeSize(top[i], i === top.length - 1)
  body += 13

  const header = 27
  const footerStart = header + body
  const afterId = footerStart + 16
  const pad = (16 - (afterId % 16)) % 16
  const total = afterId + pad + 4 + 4 + 120 + 16
  const out = new Uint8Array(total)
  out.set(HEAD_MAGIC, 0)
  new DataView(out.buffer).setUint32(23, VERSION, true)

  let cursor = header
  for (let i = 0; i < top.length; i++) cursor = writeNode(top[i], out, cursor, i === top.length - 1)
  cursor += 13
  out.set(FOOT_ID, cursor)
  cursor += 16 + pad + 4
  new DataView(out.buffer).setUint32(cursor, VERSION, true)
  cursor += 4 + 120
  out.set(FOOT_MAGIC, cursor)
  return out
}
