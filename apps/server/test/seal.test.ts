import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { seal, unseal } from '../src/crypto/seal.js'

const key = randomBytes(32)

it('round trips with a fresh nonce and authenticates both ciphertext and user', () => {
  const value = seal(key, 'one', 'sensitive')
  expect(value).toHaveLength(1 + 12 + 9 + 16)
  expect(value).not.toEqual(seal(key, 'one', 'sensitive'))
  expect(unseal(key, 'one', value)).toBe('sensitive')
  expect(() => unseal(key, 'two', value)).toThrow()
  for (const offset of [0, 1, 13, value.length - 1]) {
    const damaged = Buffer.from(value)
    damaged[offset] = damaged.readUInt8(offset) ^ 1
    expect(() => unseal(key, 'one', damaged)).toThrow()
  }
})
