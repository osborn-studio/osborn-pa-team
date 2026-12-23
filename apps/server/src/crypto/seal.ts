import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const version = 1

export function seal(key: Buffer, userId: string, token: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(userId))
  return Buffer.concat([
    Buffer.of(version), nonce, cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag(),
  ])
}

export function unseal(key: Buffer, userId: string, value: Uint8Array) {
  if (value[0] !== version || value.length < 29) throw new Error('Invalid encrypted token')
  const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(1, 13))
  decipher.setAAD(Buffer.from(userId))
  decipher.setAuthTag(value.subarray(-16))
  return Buffer.concat([decipher.update(value.subarray(13, -16)), decipher.final()]).toString()
}
