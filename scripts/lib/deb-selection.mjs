/**
 * scripts/lib/deb-selection.mjs —— verify-deb 的缺省产物选择（纯函数，可单测）。
 *
 * 抽出来的原因见 scripts/__tests__/verify-deb-selection.test.ts 顶部：out/ 不复位，
 * 按文件名字典序取第一个会选到上一个版本的旧产物。
 */

/**
 * @param {string[]} debs      out/ 里所有 .deb 的路径
 * @param {string} currentVersion  package.json 的 version
 * @param {string} [explicit]  命令行显式指定的路径（优先）
 * @returns {string | undefined}
 */
export function selectDeb(debs, currentVersion, explicit) {
  if (explicit) return explicit
  const sorted = [...debs].sort()
  // `_<version>_` 前后都带分隔符，避免 1.1.12 前缀命中 1.1.120。
  const marker = `_${currentVersion}_`
  return sorted.find((f) => f.includes(marker)) ?? sorted[0]
}

/** 缺省选择是否退回到了「非当前版本」（调用方据此打印告警）。 */
export function selectionMismatches(debs, currentVersion, explicit) {
  if (explicit) return false
  return ![...debs].sort().some((f) => f.includes(`_${currentVersion}_`))
}
