/**
 * scripts/__tests__/verify-deb-selection.test.ts —— verify-deb 缺省产物选择的回归测试。
 *
 * 1.1.12 发版前的手工验证里踩到过：out/ 里同时留着 1.1.11 和 1.1.12 两个 .deb，
 * 脚本按字典序取第一个——`1.1.11` < `1.1.12`，于是校验的是**旧产物**并打印
 * "全部通过"，真正要发的那个版本根本没被验。CI 每次都是干净容器碰不到，只有
 * 本地（也是发版前 e2e 唯一会跑的地方）会中招。
 *
 * 这里把选择规则钉在纯函数上：给定 out/ 文件名列表 + 当前版本 → 该选哪个。
 */
import { describe, expect, it } from 'vitest'
import { selectDeb, selectionMismatches } from '../lib/deb-selection.mjs'

const DEBS = [
  'out/dsh-desktop_1.1.9_amd64.deb',
  'out/dsh-desktop_1.1.11_amd64.deb',
  'out/dsh-desktop_1.1.12_amd64.deb',
]

describe('selectDeb — 缺省产物选择', () => {
  it('选当前版本，而不是字典序第一的旧产物', () => {
    // 回归点：字典序下 1.1.11 排在 1.1.12 前面，旧实现就会选错。
    expect(selectDeb(DEBS, '1.1.12')).toBe('out/dsh-desktop_1.1.12_amd64.deb')
  })

  it('当前版本缺失时退回字典序第一，并报告 mismatch', () => {
    expect(selectDeb(DEBS, '1.1.13')).toBe('out/dsh-desktop_1.1.11_amd64.deb')
    expect(selectionMismatches(DEBS, '1.1.13')).toBe(true)
  })

  it('能选到当前版本时不报 mismatch', () => {
    expect(selectionMismatches(DEBS, '1.1.12')).toBe(false)
  })

  it('显式指定的路径永远优先', () => {
    expect(selectDeb(DEBS, '1.1.12', 'out/dsh-desktop_1.1.9_amd64.deb')).toBe(
      'out/dsh-desktop_1.1.9_amd64.deb',
    )
  })

  it('out/ 为空时返回 undefined', () => {
    expect(selectDeb([], '1.1.12')).toBeUndefined()
  })

  it('版本号按完整片段匹配，1.1.120 不会被当成 1.1.12', () => {
    // `_1.1.12_` 必须带前后分隔符：否则 1.1.120 会命中 1.1.12 的前缀，
    // 于是把一个完全不同的版本当成"当前版本"通过校验。
    const only = ['out/dsh-desktop_1.1.120_amd64.deb']
    expect(selectDeb(only, '1.1.12')).toBe('out/dsh-desktop_1.1.120_amd64.deb') // 回退
    expect(selectionMismatches(only, '1.1.12')).toBe(true)
  })
})
