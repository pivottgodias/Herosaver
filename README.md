# Herosaver

Methodology to save a character configuration, STL, OBJ, and glTF/GLB from websites that use THREE.js, for academic and educational purposes.

Please **always** think about the **developers** of such websites and try to **support them whenever possible**. Without them, there would be no such tools.

This is based on some ideas from [TeaWithLucas](https://github.com/TeaWithLucas), with a focus on making the UI lighter and the code simpler. Loading `dist/herosaver.js` adds a small floating **Herosaver** button on the character page. The console commands still work as before.

## Usage

Learn more about how to use this [here](docs/index.md).

After the script loads, click **Herosaver** in the bottom-right corner to open the export menu. Pick a format, an optional subdivision level (`0`–`3`), and an optional file name for FBX and Mixamo.

`saveStl`, `saveObj`, `saveGlb`, `saveGltf`, and `saveFbx` bake the current `window.CK.character` mesh (pose, skinning, and morph targets) and download a file. Pass an optional Loop subdivision level, from 1 to 3, when you want extra smoothing. `saveGlb`, `saveGltf`, and `saveFbx` also embed the character textures. `saveFbx` takes an optional file name. `saveMixamo` (alias `savemixamo`) writes an unrigged rest-pose FBX in centimeters for Mixamo Auto-Rigger. `saveJson` downloads the viewer's own configuration JSON.

```js
saveStl()
saveObj(2)
saveGlb()
saveGltf(2)
saveFbx()
saveFbx('Hero')
saveMixamo()
saveMixamo('Hero')
saveJson()
```

## Pin the script you run

The bookmarklet loads JavaScript and evaluates it. Pin a commit or tag you have reviewed, or point it at your own fork. Do not `eval` an unpinned `master` branch from a third-party repository: that file can change without notice.

## Development

```sh
npm install
npm test
npm run build   # writes dist/herosaver.js and does not emit a source map
npm start       # rebuilds and serves http://127.0.0.1:1234/herosaver.js
```

`dist/herosaver.js` is the self-contained browser bundle. Source maps are not committed.
