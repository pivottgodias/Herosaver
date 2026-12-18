import { pngToBase64 } from './png.js'

function nextId (state) {
  state.id += 1
  return state.id
}

function fmt (value) {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value * 1e6) / 1e6)
}

function geometryArrays (geometry) {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const uv = geometry.getAttribute('uv')
  const index = geometry.getIndex()
  const vertices = []
  for (let i = 0; i < position.count; i++) {
    vertices.push(fmt(position.getX(i)), fmt(position.getY(i)), fmt(position.getZ(i)))
  }
  const polygons = []
  const triCount = index ? index.count / 3 : position.count / 3
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2
    polygons.push(String(a), String(b), String(-c - 1))
  }
  const normals = []
  if (normal) {
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = index ? index.getX(t * 3 + k) : t * 3 + k
        normals.push(fmt(normal.getX(vi)), fmt(normal.getY(vi)), fmt(normal.getZ(vi)))
      }
    }
  }
  const uvs = []
  const uvIndex = []
  if (uv) {
    for (let i = 0; i < uv.count; i++) uvs.push(fmt(uv.getX(i)), fmt(uv.getY(i)))
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) uvIndex.push(String(index ? index.getX(t * 3 + k) : t * 3 + k))
    }
  }
  return { vertices, polygons, normals, uvs, uvIndex }
}

function texturePng (texture) {
  if (texture && texture.herosaverPng) return texture.herosaverPng
  return null
}

export function exportFbx (root, name = 'Hero') {
  const state = { id: 100000 }
  const objects = []
  const connections = []
  const meshes = []
  root.updateMatrixWorld(true)
  root.traverse(node => {
    if (node.isMesh && node.geometry && node.geometry.getAttribute('position')) meshes.push(node)
  })

  meshes.forEach((mesh, meshIndex) => {
    const geometryId = nextId(state)
    const modelId = nextId(state)
    const materialId = nextId(state)
    const arrays = geometryArrays(mesh.geometry)
    const meshName = mesh.name || ('mesh' + meshIndex)

    let geometryBlock = `\tGeometry: ${geometryId}, "Geometry::${meshName}", "Mesh" {\n`
    geometryBlock += `\t\tVertices: *${arrays.vertices.length} {\n\t\t\ta: ${arrays.vertices.join(',')}\n\t\t}\n`
    geometryBlock += `\t\tPolygonVertexIndex: *${arrays.polygons.length} {\n\t\t\ta: ${arrays.polygons.join(',')}\n\t\t}\n`
    geometryBlock += '\t\tGeometryVersion: 124\n'
    if (arrays.normals.length) {
      geometryBlock += '\t\tLayerElementNormal: 0 {\n\t\t\tVersion: 101\n\t\t\tName: ""\n\t\t\tMappingInformationType: "ByPolygonVertex"\n\t\t\tReferenceInformationType: "Direct"\n'
      geometryBlock += `\t\t\tNormals: *${arrays.normals.length} {\n\t\t\t\ta: ${arrays.normals.join(',')}\n\t\t\t}\n\t\t}\n`
    }
    if (arrays.uvs.length) {
      geometryBlock += '\t\tLayerElementUV: 0 {\n\t\t\tVersion: 101\n\t\t\tName: "UVMap"\n\t\t\tMappingInformationType: "ByPolygonVertex"\n\t\t\tReferenceInformationType: "IndexToDirect"\n'
      geometryBlock += `\t\t\tUV: *${arrays.uvs.length} {\n\t\t\t\ta: ${arrays.uvs.join(',')}\n\t\t\t}\n`
      geometryBlock += `\t\t\tUVIndex: *${arrays.uvIndex.length} {\n\t\t\t\ta: ${arrays.uvIndex.join(',')}\n\t\t\t}\n\t\t}\n`
    }
    geometryBlock += '\t\tLayerElementMaterial: 0 {\n\t\t\tVersion: 101\n\t\t\tName: ""\n\t\t\tMappingInformationType: "AllSame"\n\t\t\tReferenceInformationType: "IndexToDirect"\n\t\t\tMaterials: *1 {\n\t\t\t\ta: 0\n\t\t\t}\n\t\t}\n'
    geometryBlock += '\t\tLayer: 0 {\n\t\t\tVersion: 100\n'
    if (arrays.normals.length) geometryBlock += '\t\t\tLayerElement: {\n\t\t\t\tType: "LayerElementNormal"\n\t\t\t\tTypedIndex: 0\n\t\t\t}\n'
    if (arrays.uvs.length) geometryBlock += '\t\t\tLayerElement: {\n\t\t\t\tType: "LayerElementUV"\n\t\t\t\tTypedIndex: 0\n\t\t\t}\n'
    geometryBlock += '\t\t\tLayerElement: {\n\t\t\t\tType: "LayerElementMaterial"\n\t\t\t\tTypedIndex: 0\n\t\t\t}\n\t\t}\n\t}'
    objects.push(geometryBlock)

    objects.push(`\tModel: ${modelId}, "Model::${meshName}", "Mesh" {\n\t\tVersion: 232\n\t\tProperties70: {\n\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A", 0, 0, 0\n\t\t\tP: "Lcl Rotation", "Lcl Rotation", "", "A", 0, 0, 0\n\t\t\tP: "Lcl Scaling", "Lcl Scaling", "", "A", 1, 1, 1\n\t\t}\n\t\tShading: T\n\t\tCulling: "CullingOff"\n\t}`)

    const material = mesh.material || {}
    const color = material.color || { r: 1, g: 1, b: 1 }
    objects.push(`\tMaterial: ${materialId}, "Material::${meshName}", "" {\n\t\tVersion: 102\n\t\tShadingModel: "phong"\n\t\tMultiLayer: 0\n\t\tProperties70: {\n\t\t\tP: "DiffuseColor", "Color", "", "A", ${fmt(color.r)}, ${fmt(color.g)}, ${fmt(color.b)}\n\t\t\tP: "DiffuseFactor", "Number", "", "A", 1\n\t\t}\n\t}`)

    connections.push(`\tC: "OO", ${modelId}, 0`)
    connections.push(`\tC: "OO", ${geometryId}, ${modelId}`)
    connections.push(`\tC: "OO", ${materialId}, ${modelId}`)

    const map = material.map
    const png = texturePng(map)
    if (png) {
      const textureId = nextId(state)
      const videoId = nextId(state)
      const fileName = `${meshName}.png`
      objects.push(`\tTexture: ${textureId}, "Texture::${meshName}", "" {\n\t\tType: "TextureVideoClip"\n\t\tVersion: 202\n\t\tTextureName: "Texture::${meshName}"\n\t\tProperties70: {\n\t\t\tP: "UVSet", "KString", "", "", "UVMap"\n\t\t\tP: "UseMaterial", "bool", "", "", 1\n\t\t}\n\t\tMedia: "Video::${meshName}"\n\t\tFileName: "${fileName}"\n\t\tRelativeFilename: "${fileName}"\n\t\tModelUVTranslation: 0,0\n\t\tModelUVScaling: 1,1\n\t\tTexture_Alpha_Source: "None"\n\t\tCropping: 0,0,0,0\n\t}`)
      objects.push(`\tVideo: ${videoId}, "Video::${meshName}", "Clip" {\n\t\tType: "Clip"\n\t\tProperties70: {\n\t\t\tP: "Path", "KString", "XRefUrl", "", "${fileName}"\n\t\t}\n\t\tUseMipMap: 0\n\t\tFilename: "${fileName}"\n\t\tRelativeFilename: "${fileName}"\n\t\tContent: , "${pngToBase64(png)}"\n\t}`)
      connections.push(`\tC: "OP", ${textureId}, ${materialId}, "DiffuseColor"`)
      connections.push(`\tC: "OO", ${videoId}, ${textureId}`)
    }
  })

  const safeName = String(name || 'Hero').replace(/"/g, '')
  return `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
\tCreator: "Herosaver"
}
GlobalSettings:  {
\tVersion: 1000
\tProperties70:  {
\t\tP: "UpAxis", "int", "Integer", "", 1
\t\tP: "UpAxisSign", "int", "Integer", "", 1
\t\tP: "FrontAxis", "int", "Integer", "", 2
\t\tP: "FrontAxisSign", "int", "Integer", "", 1
\t\tP: "CoordAxis", "int", "Integer", "", 0
\t\tP: "CoordAxisSign", "int", "Integer", "", 1
\t\tP: "UnitScaleFactor", "double", "Number", "", 1
\t}
}
Documents:  {
\tCount: 1
\tDocument: 1, "${safeName}", "Scene" {
\t\tRootNode: 0
\t}
}
Definitions:  {
\tVersion: 100
\tCount: ${meshes.length * 3}
}
Objects:  {
${objects.join('\n')}
}
Connections:  {
${connections.join('\n')}
}
`
}
