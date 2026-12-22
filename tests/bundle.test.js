import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('browser bundle', () => {
  it('builds dist/herosaver.js without a source map', () => {
    expect(existsSync('dist/herosaver.js')).toBe(true)
    expect(existsSync('dist/herosaver.js.map')).toBe(false)
    const source = readFileSync('dist/herosaver.js', 'utf8')
    expect(source).toContain('saveStl')
    expect(source).toContain('saveObj')
    expect(source).toContain('saveJson')
    expect(source).toContain('saveGlb')
    expect(source).toContain('saveGltf')
    expect(source).toContain('saveRiggedGlb')
    expect(source).toContain('saveRiggedGltf')
    expect(source).toContain('saveFbx')
    expect(source).toContain('saveMixamo')
    expect(source).toContain('savemixamo')
    expect(source).toContain('herosaverUI')
    expect(source).toContain('herosaver-ui-host')
    expect(source).not.toMatch(/sourceMappingURL/)
    expect(source.length).toBeGreaterThan(10000)
  })
})
