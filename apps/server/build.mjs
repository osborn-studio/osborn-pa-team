import { cp, readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import pkg from './package.json' with { type: 'json' }

await build({
  entryPoints: ['src/main.ts', 'src/verify.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  define: { OSPA_GUIDE: JSON.stringify(await readFile('src/guide.md', 'utf8')) },
  external: Object.keys(pkg.dependencies).filter(name => !name.startsWith('@ospa/')),
})
await cp('migrations', 'dist/migrations', { recursive: true })
