import * as esbuild from 'esbuild'

const watch = process.argv.includes('--watch')

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ['src/herosaver.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2019',
  outfile: 'dist/herosaver.js',
  sourcemap: false,
  legalComments: 'eof',
  minify: true,
  banner: {
    js: '/* Herosaver — browser bundle. Includes three.js (MIT) and three-subdivide (MIT). */'
  },
  logLevel: 'info'
}

if (watch) {
  const ctx = await esbuild.context(options)
  await ctx.watch()
  const server = await ctx.serve({
    servedir: 'dist',
    host: '127.0.0.1',
    port: 1234
  })
  console.log(`herosaver watching at http://${server.host}:${server.port}/herosaver.js`)
} else {
  await esbuild.build(options)
}
