# Herosaver

Methodology to save a character configuration, STL, OBJ, and glTF/GLB from websites that use THREE.js, for academic and educational purposes.

Please **always** think about the **developers** of such websites and try to **support them whenever possible**. Without them, there would be no such tools.

This is based on some ideas from [TeaWithLucas](https://github.com/TeaWithLucas), with a focus on making the UI lighter and the code simpler. It was updated so the current character format can be baked to a static mesh, including skinning and morph targets.

## Pin the script you run

These snippets download JavaScript and `eval` it. That is remote code execution in your browser.

- Pin `COMMIT` to a full commit SHA or a tag you have reviewed.
- Or change the owner and repository to a fork you control.
- Do not load an unpinned `master` (or `main`) branch from a third-party repository. The file at that URL can change without notice.

```js
const HEROSAVER_URL = 'https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js'
```

Replace `COMMIT` before running anything below.

## Usage

### Bookmarklet

Drag one of these to your bookmark bar after you replace `COMMIT`:

- Hero STL: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveStl()))()`
- Hero OBJ: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveObj()))()`
- Hero GLB: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveGlb()))()`
- Hero GLTF: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveGltf()))()`
- Hero FBX: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveFbx()))()`
- Hero Mixamo: `javascript:(() => fetch('https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js').then(r => r.text()).then(eval).then(() => saveMixamo()))()`

Open the character page, click the bookmark, and the browser downloads the file.

### Browser console

1. Open the character page.
2. Open the JavaScript console (F12), then click Console.
3. Paste the following, with `COMMIT` replaced.

Loading the script adds a floating **Herosaver** button in the bottom-right corner. Click it to export GLB, rigged GLB, Mixamo FBX, FBX, STL, OBJ, glTF, rigged glTF, or JSON. The console commands below still work.

```js
const HEROSAVER_URL = 'https://raw.githubusercontent.com/pivottgodias/Herosaver/COMMIT/dist/herosaver.js'
const g = () => fetch(HEROSAVER_URL).then(r => r.text()).then(eval)

// Load the script and use the floating Herosaver button
g()

// STL, OBJ, binary glTF, and JSON glTF
g().then(() => saveStl())
g().then(() => saveObj())
g().then(() => saveGlb())
g().then(() => saveGltf())
g().then(() => saveFbx())
g().then(() => saveMixamo())

// viewer configuration JSON (not a baked mesh)
g().then(() => saveJson())

// optional Loop subdivision, clamped to 3 so a typo cannot freeze the tab
g().then(() => saveStl(2))
g().then(() => saveGlb(2))
```

`saveStl`, `saveObj`, `saveGlb`, `saveGltf`, and `saveFbx` all take that optional smoothing level. Meshes named `base` are left unsmoothed. Meshes named `baseRim` are omitted from every export. `saveGlb` writes a binary `.glb`. `saveGltf` writes a JSON `.gltf`. `saveFbx` writes a binary FBX 2013 (7.3) `.fbx` with the posed mesh, UVs, materials, and embedded PNG textures. `saveFbx('Hero')` sets the file name. `saveMixamo` writes `${name}-mixamo.fbx`: an unrigged rest-pose FBX with embedded PNG textures, scaled to centimeters, feet on `y = 0`, facing `+Z`, and with no skeleton. `savemixamo` is the same command.

### Development

`npm start` rebuilds the bundle and serves it at <http://127.0.0.1:1234/herosaver.js>. `npm test` runs the exporter tests. `npm run build` writes `dist/herosaver.js` and does not write a source map.

```js
const g = () => fetch('http://127.0.0.1:1234/herosaver.js').then(r => r.text()).then(eval)

g().then(() => saveJson())
g().then(() => saveStl())
g().then(() => saveGltf())
g().then(() => saveFbx())
g().then(() => saveMixamo())
```
