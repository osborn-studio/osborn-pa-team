import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'

for (const root of process.argv.slice(2)) {
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !/\.(js|css|html|svg|mjs)$/i.test(file.name)) continue
    const path = join(file.parentPath, file.name)
    const content = readFileSync(path)
    if (content.length <= 1024) continue
    writeFileSync(path + '.br', brotliCompressSync(content))
    writeFileSync(path + '.gz', gzipSync(content, { level: 9 }))
  }
}
