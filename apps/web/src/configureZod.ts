import { z } from 'zod'

// Run before @ospa/contract creates schemas so Zod skips its CSP-blocked eval probe.
z.config({ jitless: true })
