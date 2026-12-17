// 渲染决策用例（JS 参考实现）：native/shared/widget-render-cases.json
//
// 这一层以前只有 parity 的字符串 grep（「字还在」），没有行为用例 ——
// 于是「第二行取哪条读数」两端各写各的：iOS 取「除主读数外的第一条」，
// Android 取「主读数之后的」，featured 不是第一条时两端画出来的不是同一条读数。
//
// 这里按原生的口径写一份参考实现（main → second → visual 选型），
// 直接跑那张共用用例表。原生两侧的决策点由 script/check_widget_parity.py 盯着。
//
// 跑法：node --test tests/widget-render.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-render')

const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'runtime'],
	['common/widget/spec', 'widget-spec'],
	['common/widget', 'build']
]
const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g
const stripAppOnly = (text) => text.replace(/^\s*\/\/ #ifdef APP-PLUS[\s\S]*?\/\/ #endif\r?\n/gm, '')

await mkdir(buildDir, { recursive: true })
for (const [dir, name] of FILES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	await writeFile(path.join(buildDir, `${name}.mjs`), stripAppOnly(src).replace(FLATTEN, "from './$1.mjs'"), 'utf8')
}
const toUrl = (name) => 'file://' + path.join(buildDir, `${name}.mjs`).replace(/\\/g, '/')

const { resolveWidgetModules } = await import(toUrl('payload'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const CASES = JSON.parse(await readFile(path.join(root, 'native/shared/widget-render-cases.json'), 'utf8')).cases

/**
 * 原生渲染前要做的三件事（参考实现，逐字对应 iOS / Android）：
 *   主读数  featured[m.key] 命中且该模块有这条读数 → 用它；否则 readings[0]
 *   第二行  除主读数之外的第一条（按数组顺序），条数 = slots[size] - 1
 *   视觉件  主读数摊平后的 visual.kind
 */
function renderPlan(payload) {
	const flat = resolveWidgetModules(payload)
	const featured = (payload && payload.selection && payload.selection.featured) || {}
	const slots = (payload && payload.slots) || { small: 2, medium: 2, tile: 1, main: 1 }
	const limit = (size) => Math.max(1, Number(slots[size]) || 1)

	const primary = {}
	const visual = {}
	const secondary = { small: {}, medium: {} }

	flat.forEach((m) => {
		const want = featured[m.key]
		const picked = (want && m.readings.find((r) => r.key === want)) || m.readings[0]
		primary[m.key] = picked ? picked.key : ''
		m.readings.forEach((r) => {
			visual[m.key + '.' + r.key] = r.visual ? r.visual.kind : null
		})
		;['small', 'medium'].forEach((size) => {
			const take = limit(size) - 1
			secondary[size][m.key] = take <= 0 || !picked
				? []
				: m.readings
					.filter((r) => r.key !== picked.key)
					.slice(0, take)
					.map((r) => r.key)
		})
	})
	return { primary, visual, secondary }
}

describe('渲染决策共用用例（widget-render-cases.json）', () => {
	CASES.forEach((item) => {
		test(`${item.name}：${item.why}`, () => {
			const plan = renderPlan(item.payload)
			const expect = item.expect || {}

			Object.keys(expect.primary || {}).forEach((key) => {
				assert.equal(plan.primary[key], expect.primary[key], `主读数选错（模块 ${key}）`)
			})

			Object.keys(expect.secondary || {}).forEach((size) => {
				Object.keys(expect.secondary[size]).forEach((key) => {
					assert.deepEqual(
						plan.secondary[size][key],
						expect.secondary[size][key],
						`${size} 的第二行选错（模块 ${key}）`
					)
				})
			})

			Object.keys(expect.visual || {}).forEach((uid) => {
				assert.equal(plan.visual[uid], expect.visual[uid], `视觉件选错（${uid}）`)
			})
		})
	})

	test('用例名不重复', () => {
		const names = CASES.map((c) => c.name)
		assert.equal(new Set(names).size, names.length)
	})

	test('每条用例都写了 why 与 expect', () => {
		CASES.forEach((c) => {
			assert.ok(c.why, `${c.name} 缺 why`)
			assert.ok(c.expect && Object.keys(c.expect).length, `${c.name} 缺 expect`)
		})
	})
})
