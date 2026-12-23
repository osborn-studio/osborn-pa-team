import { cp } from 'node:fs/promises'
import { build } from 'esbuild'
import pkg from './package.json' with { type: 'json' }

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: Object.keys(pkg.dependencies).filter(name => !name.startsWith('@ospa/')),
})
await cp('migrations', 'dist/migrations', { recursive: true })
