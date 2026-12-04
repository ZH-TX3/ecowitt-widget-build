// 摊平（parse）规则的共用用例：`native/shared/widget-parse-cases.json`
//
// 三端各写一份 parse（JS / Swift / Kotlin），这里跑 JS 那一份。
// 原生两端的实现由 script/check_widget_parity.py 核对决策点是否还在；
// 这个文件保证「规则本身」是钉住的：谁改摊平逻辑，先让这些用例过。
//
// 跑法：node --test tests/widget-parse.test.mjs

import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { build, cleanup, installUni } from './harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

installUni()
const buildDir = await build('app')
const { resolveWidgetModules } = await import(pathToFileURL(path.join(buildDir, 'payload.mjs')).href)

const { cases } = JSON.parse(await readFile(path.join(root, 'native/shared/widget-parse-cases.json'), 'utf8'))

after(cleanup)

/**
 * 局部比对：只关心用例写出来的字段。
 * 数组要长度一致、顺序逐项比 —— 模块 / 读数的顺序本身就是契约（首块 = modules[0]）。
 */
function assertPartial(actual, expected, where) {
	if (expected === null || typeof expected !== 'object') {
		assert.deepEqual(actual, expected, where)
		return
	}
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual), `${where}：应该是数组，实际 ${JSON.stringify(actual)}`)
		assert.equal(actual.length, expected.length, `${where}：长度对不上`)
		expected.forEach((item, i) => assertPartial(actual[i], item, `${where}[${i}]`))
		return
	}
	assert.ok(actual && typeof actual === 'object', `${where}：应该是对象，实际 ${JSON.stringify(actual)}`)
	Object.keys(expected).forEach((key) => {
		assertPartial(actual[key], expected[key], where ? `${where}.${key}` : key)
	})
}

describe('摊平规则（三端共用用例）', () => {
	assert.ok(cases.length > 0, '用例文件不能是空的')

	cases.forEach((item) => {
		test(`${item.name}：${item.why}`, () => {
			const actual = resolveWidgetModules(item.payload)
			assertPartial(actual, item.expect, item.name)
		})
	})

	test('用例名不重复', () => {
		const names = cases.map((item) => item.name)
		assert.deepEqual(names, [...new Set(names)], '同一个名字两条用例，出问题时分不清是谁红')
	})
})
