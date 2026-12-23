/**
 * 首页渲染健康探针 —— 判据边界与误判测试
 *
 * 跑：node tests/healthProbe.test.mjs
 *
 * 为什么重点测误判：探针判死的动作是 plus.runtime.restart()。
 * 漏判只是维持现状，误判是直接把用户的 App 重启掉。所以"不该判死"的用例比"该判死"的多。
 *
 * healthProbe.js 是 ESM 且被 uni 的构建链加载，Node 直接 import 会因为 package.json
 * 没有 "type": "module" 当成 CJS 解析而失败。这里复制成临时 .mjs 再动态 import，
 * 保证测的就是仓库里那一份源码，不另存副本。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'unit', 'healthProbe.js')

let hp
let tmpFile

async function loadProbe() {
	tmpFile = path.join(os.tmpdir(), 'healthProbe.' + process.pid + '.mjs')
	fs.copyFileSync(SRC, tmpFile)
	hp = await import('file://' + tmpFile.replace(/\\/g, '/'))
}

let pass = 0
let fail = 0

function eq(name, got, want) {
	const ok = got === want
	if (ok) pass++
	else fail++
	console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   实测 ' + JSON.stringify(got) + ' / 期望 ' + JSON.stringify(want)))
}

/** judgeViewText 的便捷调用：只要 reason */
function jv(scan, expected) {
	const r = hp.judgeViewText(scan, expected)
	return r ? r.reason : null
}

function card(o) {
	return Object.assign({
		i: 0,
		undef: 0,
		slots: 30,
		vid: '-1,0,0;wqt01',
		noClass: 0,
		kids: 2,
		len: 40
	}, o)
}

async function main() {
	await loadProbe()

	console.log('\n--- judgeViewText: 不该判死（误判防护）---')
	eq('健康卡', jv({ shells: 1, cards: [card({})] }, 1), null)
	eq('真机实测 54 张卡 undef 全 0', jv({
		shells: 3,
		cards: [card({ slots: 55 }), card({ slots: 273 }), card({ slots: 22 })]
	}, 3), null)
	eq('空白文本（数据缺失/值为 0）', jv({ shells: 1, cards: [card({ len: 0, kids: 0 })] }, 1), null)
	eq('部分空白', jv({ shells: 1, cards: [card({ len: 8, kids: 2 })] }, 1), null)
	eq('renderjs 无响应（null）放行', jv(null, 1), null)
	eq('scan 不是对象', jv(undefined, 1), null)
	eq('页面还没渲染（shells/cards 都是 0）', jv({ shells: 0, cards: [] }, 0), null)
	eq('找不到 vm（vid 空）不算 slots-empty', jv({ shells: 1, cards: [card({ vid: '', slots: 0 })] }, 1), null)
	eq('空文本但结构在', jv({ shells: 1, cards: [card({ len: 0, kids: 3 })] }, 1), null)

	console.log('\n--- judgeViewText: 该判死（漏判防护）---')
	eq('单卡出现 1 处 undefined', jv({ shells: 1, cards: [card({ undef: 1 })] }, 1), 'text-undefined')
	eq('多卡中只有一张坏', jv({ shells: 2, cards: [card({}), card({ undef: 21 })] }, 2), 'text-undefined')
	eq('$r 槽位表空掉', jv({ shells: 1, cards: [card({ slots: 0 })] }, 1), 'slots-empty')
	eq('.dash-wrap 比外壳少', jv({ shells: 3, cards: [card({}), card({})] }, 3), 'module-missing')
	eq('renderjs 抛错', jv({ error: 'boom', shells: 0, cards: [] }, 1), 'scan-error')
	eq('同时有 undefined 和数量不符 → 先报文本', jv({ shells: 3, cards: [card({ undef: 2 })] }, 3), 'text-undefined')

	console.log('\n--- evaluateModuleDom ---')
	const SH = { width: 320, height: 200 }
	const MOD = { width: 300, height: 170 }
	const em = (res, n) => {
		const r = hp.evaluateModuleDom(res, n)
		return r.ok ? 'ok' : r.reason
	}
	eq('健康', em([[SH], [MOD]], 1), 'ok')
	eq('多卡健康', em([[SH, SH], [MOD, MOD]], 2), 'ok')
	eq('class 槽位丢失（模块根查不到）', em([[SH], []], 1), 'module-class-lost')
	eq('少渲染一张卡', em([[SH, SH], [MOD]], 2), 'module-class-lost')
	eq('塌成窄条（宽度 < 外壳 50%）', em([[SH], [{ width: 120, height: 170 }]], 1), 'module-collapsed')
	eq('高度塌到 8px 以下', em([[SH], [{ width: 300, height: 5 }]], 1), 'module-collapsed')
	eq('高度 < 外壳 15%', em([[SH], [{ width: 300, height: 20 }]], 1), 'module-collapsed')
	eq('外壳数量与 dataList 不符', em([[SH, SH], [MOD, MOD]], 1), 'shell-mismatch')
	eq('视图层无响应', em([null, []], 1), 'no-response')
	eq('没有卡片是正常态', em([[], []], 0), 'ok')
	eq('只有一张卡也不因 expected=0 判死', em([[SH], [MOD]], 0), 'ok')

	console.log('\n--- 数值边界 ---')
	eq('宽度刚好 50% 不算塌', em([[SH], [{ width: 160, height: 170 }]], 1), 'ok')
	eq('宽度 49% 算塌', em([[SH], [{ width: 156, height: 170 }]], 1), 'module-collapsed')
	eq('高度刚好 15% 不算塌', em([[SH], [{ width: 300, height: 30 }]], 1), 'ok')
	eq('高度 14.5% 算塌', em([[SH], [{ width: 300, height: 29 }]], 1), 'module-collapsed')
	// 外壳很矮时按比例抓不住，靠绝对高度兜底
	eq('外壳 40px、模块 7px 靠绝对值判塌', em([[{ width: 320, height: 40 }], [{ width: 300, height: 7 }]], 1), 'module-collapsed')
	eq('外壳 40px、模块 8px 不算塌', em([[{ width: 320, height: 40 }], [{ width: 300, height: 8 }]], 1), 'ok')
	eq('外壳宽度为 0 时不按比例判', em([[{ width: 0, height: 200 }], [{ width: 300, height: 170 }]], 1), 'ok')
}

try {
	await main()
} catch (e) {
	console.error('\n测试脚本异常：', e)
	fail++
} finally {
	if (tmpFile && fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
}

console.log('\n' + (fail ? '失败 ' + fail + ' 项 / 通过 ' + pass + ' 项' : '全部通过（' + pass + ' 项）'))
process.exit(fail ? 1 : 0)
