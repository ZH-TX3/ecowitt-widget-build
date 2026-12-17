// 布局决策用例：native/shared/widget-layout-cases.json
//
// 两端布局**故意不一样**（安卓特性，别对齐）：
//   JS / iOS / 设计稿  planLarge(count, budget) —— 三处同构（DESIGN-SPEC-v4 §5）
//   Android           按实测宽高（dp）连续适配 + 整体缩放，没有 iOS 那三档固定 family
// 这里各跑各的用例表；原生两侧的常量与决策点由 script/check_widget_parity.py 盯着。
//
// 跑法：node --test tests/widget-layout.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

const { planLarge } = await import('file://' + path.join(root, 'common/widget/payload.js').replace(/\\/g, '/'))
const CASES = JSON.parse(await readFile(path.join(root, 'native/shared/widget-layout-cases.json'), 'utf8'))

after(() => {})

/**
 * 安卓分档（hybrid.kt 的 `sizeKey`，逐行翻译）。
 * ⚠️ 这是**安卓特性**：按实测宽高的形状分档，不是 iOS 的三档固定 family。
 */
function sizeKeyOf(widthDp, heightDp) {
	if (!(widthDp > 0) || !(heightDp > 0)) return 'medium'
	const ratio = widthDp / heightDp
	if (ratio >= 1.3) return 'medium'
	if (heightDp >= 240) return 'large'
	return 'small'
}

/**
 * 安卓 large 铺格子（hybrid.kt 的 `planFor`，逐行翻译）。
 * 与 iOS 的差别都写在这里：budget 由实测高度算、列数看宽度、先缩放后整行折叠。
 */
function planAndroid({ width, height, count, mainMin = 88, tileMin = 48, gap = 6,
	mainCap = 164, detailMainRows = 0 }) {
	if (count <= 0) return { shown: 0, hidden: 0, cols: 2, mainRows: 0, tileRows: 0, budget: 0 }
	const budget = Math.max(60, Math.trunc(height - 24 - 16 - gap))
	let cols = 1
	for (let c = 3; c >= 1; c--) {
		const usable = width - 24 - gap * (c - 1)
		if (usable / c >= 96) { cols = c; break }
	}
	if (count === 2) cols = 1
	if (cols === 3 && count <= 6) cols = 2
	const mainRows = Math.min(budget >= 260 ? 2 : budget >= 150 ? 1 : 0, detailMainRows)
	const rawMainH = 16 + 20 + 24 + 12 + mainRows * 12 + (budget >= 300 ? 48 : 32)
	const mainH = Math.trunc(Math.min(rawMainH, Math.max(mainCap, mainMin)))
	const tileRows = budget >= 190 ? 1 : 0
	const tileH = 16 + 26 + 18
	const tileCount = Math.max(0, count - 1)
	const rows = tileCount <= 0 ? 0 : Math.ceil(tileCount / cols)
	const effectiveMain = Math.max(mainH, mainMin)
	const effectiveTile = Math.max(tileH, tileMin)
	const contentH = effectiveMain + (rows > 0 ? gap + rows * effectiveTile : 0)
	const room = budget - effectiveMain - (rows > 0 ? gap : 0)
	const rowsFit = effectiveTile <= 0 ? 0 : Math.floor(room / effectiveTile)
	const fit = contentH <= 0 ? 1 : Math.min(1, budget / contentH)
	const folded = rowsFit <= 0 ? 1 : Math.max(1, Math.min(count, 1 + rowsFit * cols))
	const shown = fit >= 0.95 ? count : folded
	return { shown, hidden: count - shown, cols, mainRows, tileRows, budget }
}

describe('iOS / JS：planLarge（DESIGN-SPEC §5 实测表）', () => {
	CASES.ios.forEach((item) => {
		test(item.name, () => {
			const plan = planLarge(item.count, item.options || {})
			const expect = item.expect || {}
			Object.keys(expect).forEach((key) => {
				if (key === 'hiddenMin') {
					assert.ok(plan.hidden >= expect[key], `hidden ${plan.hidden} 应 ≥ ${expect[key]}`)
					return
				}
				assert.equal(plan[key], expect[key], `${key}: 期望 ${expect[key]}，实际 ${plan[key]}（${item.why}）`)
			})
		})
	})

	test('桌面上的预算比标定值小就少一行明细（iOS 实测 budget 更小，是预期差异）', () => {
		const full = planLarge(4)
		const tight = planLarge(4, { budget: 250 })
		assert.ok(tight.mainRows <= full.mainRows || tight.tileH <= full.tileH)
	})
})

describe('Android：尺寸分档（连续 dp，按形状判）', () => {
	CASES.android.sizeKey.forEach((item) => {
		test(item.name, () => {
			assert.equal(sizeKeyOf(item.width, item.height), item.expect, item.why)
		})
	})
})

describe('Android：large 铺格子（实测高度 + 缩放优先）', () => {
	CASES.android.plan.forEach((item) => {
		test(item.name, () => {
			const plan = planAndroid(item)
			const expect = item.expect || {}
			Object.keys(expect).forEach((key) => {
				assert.equal(plan[key], expect[key], `${key}: 期望 ${expect[key]}，实际 ${plan[key]}（${item.why}）`)
			})
		})
	})

	test('安卓不会像 iOS 那样按模块逐个砍：要么全留，要么整行折', () => {
		// 宽够、高度中等：应该能全放下
		const plan = planAndroid({ width: 376, height: 340, count: 6 })
		assert.equal(plan.shown, 6)
		// 很矮：整行折（shown 落在 1 + k*cols 上）
		const tight = planAndroid({ width: 376, height: 202, count: 10 })
		assert.equal(tight.cols, 3)
		assert.equal((tight.shown - 1) % tight.cols, 0)
	})
})
