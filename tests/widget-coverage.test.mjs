// 全模块巡检：把**每一张 ready 的卡片 id**单独喂进整条链跑一遍
// （合成 dashboard → 投影 → 构建 → 出口 payload → readingStyles）。
//
// 为什么是一条测试而不是手工点一遍：这一轮连着踩了四次同一个坑 ——
// co2 的 50 号、co2-pm 的 10/52/53/13–16 号卡，`fieldsByCardId` 没覆盖到，
// `present` 不命中，**模块整块消失且不报错**。手机上看不出是哪一块丢了。
//
// 实现（含合成数据与断言规则）在 `script/audit-widgets.mjs` —— 一份逻辑两个入口：
//   npm test                 → 这条（CI 守门）
//   node script/audit-widgets.mjs     → 打印每张卡的模块 / 读数 / 曲线，人工扫一眼
//
// 跑法：node --test tests/widget-coverage.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { auditModules } = await import('../script/audit-widgets.mjs')

test('每一张 ready 卡片都能单独走完整条链（模块出现 / 读数非空 / 样式表齐全）', async () => {
	const { rows, problems, ids } = await auditModules()
	await rm(path.join(here, '..', '.audit-build'), { recursive: true, force: true })

	// 卡片数太少说明规则表被砍了，或者 readyComponentIds 坏了 —— 断言一下防「空跑通过」
	assert.ok(ids.length >= 60, `ready 卡片只有 ${ids.length} 张，规则表是不是缺了？`)
	assert.equal(rows.length, ids.length, '每张卡都要有一行结果')

	if (problems.length) {
		const detail = problems.slice(0, 40).map((p) => `  ${p.id} (${p.component})  ${p.msg}`).join('\n')
		const more = problems.length > 40 ? `\n  …还有 ${problems.length - 40} 条` : ''
		assert.fail(`巡检发现 ${problems.length} 个问题：\n${detail}${more}`)
	}
})

test('字段对照页（sample-field-map.html）与规则表一一对齐', async () => {
	// 这张页以前是手写的：规则表加了 50+ 模块之后它还在写「17–24 / 76–91 全是 planned」。
	// 现在两张表由 script/gen-field-map.mjs 从 widget-spec.js 生成，这条测试盯着它别过期。
	const { execFileSync } = await import('node:child_process')
	const script = path.join(here, '..', 'script', 'gen-field-map.mjs')
	assert.doesNotThrow(
		() => execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' }),
		'页面过期了：跑 node script/gen-field-map.mjs'
	)
})
