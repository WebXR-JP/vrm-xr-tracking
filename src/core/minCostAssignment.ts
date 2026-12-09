/**
 * 行と列の最小コスト割り当て（ハンガリアン法、O(n²m)）を解く。
 *
 * @param cost - `cost[row][col]` が行を列に割り当てるコスト。全行が同じ列数で、行数は列数以下。
 * @returns 行ごとに割り当てた列の添字。総コストが最小になる。
 * @remarks
 * 行数が列数を超える入力は扱わない。呼び出し側で「割り当てない」を表すダミー列を足して列を行以上にする。
 */
export function solveMinCostAssignment(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length
  if (n === 0) return []
  const m = cost[0].length
  if (n > m) throw new RangeError(`rows (${n}) must not exceed columns (${m})`)

  // ADR: 1 始まりの添字で書く標準形（e-maxx）。添字 0 は番兵の仮想行・列に使う
  const u = new Array<number>(n + 1).fill(0)
  const v = new Array<number>(m + 1).fill(0)
  const rowOfCol = new Array<number>(m + 1).fill(0)
  const way = new Array<number>(m + 1).fill(0)

  for (let i = 1; i <= n; i++) {
    rowOfCol[0] = i
    let col0 = 0
    const minv = new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY)
    const used = new Array<boolean>(m + 1).fill(false)
    do {
      used[col0] = true
      const row0 = rowOfCol[col0]
      let delta = Number.POSITIVE_INFINITY
      let col1 = 0
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue
        const reduced = cost[row0 - 1][j - 1] - u[row0] - v[j]
        if (reduced < minv[j]) {
          minv[j] = reduced
          way[j] = col0
        }
        if (minv[j] < delta) {
          delta = minv[j]
          col1 = j
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[rowOfCol[j]] += delta
          v[j] -= delta
        } else {
          minv[j] -= delta
        }
      }
      col0 = col1
    } while (rowOfCol[col0] !== 0)
    do {
      const col1 = way[col0]
      rowOfCol[col0] = rowOfCol[col1]
      col0 = col1
    } while (col0 !== 0)
  }

  const result = new Array<number>(n).fill(-1)
  for (let j = 1; j <= m; j++) {
    if (rowOfCol[j] !== 0) result[rowOfCol[j] - 1] = j - 1
  }
  return result
}
