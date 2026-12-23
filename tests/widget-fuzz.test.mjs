// 属性测试：构建层 + 数据段合并，喂随机构造的输入，撞不变量
//
// 为什么要有这层：单测覆盖的是「我想得到的输入」，而这套契约的脏数据是**后端**给的
// （读数名对不上、值是脏的、visual 缺参数、一堆不存在的卡片 id）。靠人一条条列用例
// 列不全，这里用固定种子的随机输入跑一遍，把「不许崩 / 不许丢键 / 不许越界」钉住。
//
// 覆盖的不变量：
//   1. 任意配置 + 任意 dashboard，构建都不抛；模块数 ≤ MAX_MODULES
//   2. payload 里的模块必须真的在这台设备上（available 非空时）
//   3. 每条读数都有值、都有 `readingStyles` 条目、没有 `{ch}` 残留
//   4. 曲线点数 2..seriesPoints，且点都落在 24h 窗口内、值不是 NaN
//   5. 摊平（resolveWidgetModules）后字段类型正确、visual 带 kind
//   6. 数据段回环：本地构建 → dataSegmentOf → mergeDataSegment，八个键一模一样
//   7. 熔断占位态 + 脏数据段合并都不抛，且合并后摊平仍然类型正确
//
// 种子固定 —— 失败可复现；改规则表导致行为变化时，这条会第一个红。
//
// 跑法：node --test tests/widget-fuzz.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-fuzz')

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

const P = await import(toUrl('payload'))
const RT = await import(toUrl('runtime'))
const F = await import(toUrl('fixture'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const NOW = Date.parse('2026-02-19T14:32:00Z')
const READING = { ...F.DEMO_READING, observedAt: new Date(NOW).toISOString() }
const HISTORY = F.buildHistory(READING, NOW)
const IDS = P.availableModuleKeys(READING, { now: NOW })

/** 线性同余，固定种子 */
const rng = (seed) => {
	let s = seed >>> 0
	return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

describe(`随机输入：${IDS.length} 个可用模块的设备`, () => {
	test('300 组随机配置 + 随机数据，跑完整条构建链', () => {
		const rand = rng(20261214)
		const pick = (list) => list[Math.floor(rand() * list.length)]
		const maybe = (p) => rand() < p

		const fails = []
		const bad = (msg) => fails.push(msg)

		for (let i = 0; i < 300; i++) {
			// --- 随机配置：可能来自另一台设备（99 / 50 是别的机型才有的卡）---
			const modules = []
			const n = Math.floor(rand() * 12)
			for (let k = 0; k < n; k++) modules.push(maybe(0.25) ? pick(['99', '50', '4', '51']) : pick(IDS))
			const featured = {}
			modules.forEach((m) => {
				if (maybe(0.5)) featured[m] = pick(['tempf', 'humidity', 'nonsense', 'level', 'co2in'])
			})
			const cfg = RT.normalizeConfig({
				deviceId: pick(['A', 'B', '']),
				modules,
				featured,
				modulesSource: pick(['default', 'remote']),
				configDirty: maybe(0.2) ? { A: true } : {},
				configVersions: maybe(0.5) ? { A: 3 } : {}
			}, { available: maybe(0.2) ? [] : IDS })

			let payload
			try {
				const opts = RT.toPayloadOptions(cfg, { appLang: 'en', availableModules: IDS })
				payload = P.buildWidgetPayloadV4({
					t: (k) => k,
					reading: READING,
					history: maybe(0.2) ? {} : HISTORY,
					feature: opts.feature,
					hero: opts.moduleKeys[0] || '',
					featured: opts.featured,
					moduleKeys: opts.moduleKeys,
					connected: true,
					deviceId: cfg.deviceId,
					appearance: pick(['light', 'dark', 'auto']),
					units: READING.units || cfg.units,
					lang: 'en',
					now: NOW
				})
			} catch (e) {
				bad('构建抛了: ' + e.message)
				continue
			}

			try {
				assert.ok(Array.isArray(payload.modules), 'modules 不是数组')
				assert.ok(payload.modules.length <= P.MAX_MODULES, '模块数超过 MAX_MODULES')
				const lo = NOW - 24 * 3600 * 1000
				payload.modules.forEach((m) => {
					assert.ok(IDS.indexOf(String(m.key)) >= 0, `payload 出现设备没有的模块 ${m.key}`)
					assert.ok(m.readings && m.readings.length, `模块 ${m.key} 没有读数`)
					m.readings.forEach((r) => {
						assert.ok(r.value, `读数 value 为空 ${m.key}.${r.key}`)
						const styleKey = m.key + '.' + r.key
						assert.ok(!styleKey.includes('{ch}'), `样式 key 残留 {ch}: ${styleKey}`)
						assert.ok(payload.readingStyles[styleKey], `读数缺 readingStyles: ${styleKey}`)
					})
					;(m.series || []).forEach((pt) => {
						assert.ok(pt[0] >= lo - 1 && pt[0] <= NOW + 1, `曲线点跑到窗口外`)
						assert.ok(isFinite(Number(pt[1])), `曲线值是 NaN`)
					})
					if (m.series != null) {
						assert.ok(m.series.length >= 2 && m.series.length <= 28, `series 点数越界 ${m.series.length}`)
					}
				})
				assert.ok(!JSON.stringify(payload).includes('{ch}'), 'payload 里有 {ch} 残留')

				// 摊平
				P.resolveWidgetModules(payload).forEach((m) => m.readings.forEach((r) => {
					assert.equal(typeof r.small, 'boolean')
					assert.equal(typeof r.stateSlot, 'boolean')
					if (r.visual) assert.ok(r.visual.kind, 'visual 缺 kind')
				}))

				// 数据段回环：本地构建 → 数据段 → 合并回来，八个键必须一样
				const seg = RT.dataSegmentOf(payload)
				const back = RT.mergeDataSegment(payload, seg)
				RT.WIDGET_DATA_KEYS.forEach((k) => {
					assert.equal(JSON.stringify(back[k]), JSON.stringify(payload[k]), `数据段回环丢了 ${k}`)
				})

				// 熔断占位态：没熔断就原样，熔断了不许还有曲线
				const failures = maybe(0.5) ? 3 : 1
				const source = { ...payload, fetch: { maxFailures: 3, failures } }
				const tripped = P.stalePayloadOf(source)
				if (failures >= 3) {
					assert.ok(tripped.modules.every((m) => m.series === null), '熔断后还有曲线')
					assert.equal(tripped.updatedShort, source.offline.note, '头部要换成提示')
				} else {
					assert.equal(tripped, source, '没熔断不许改一个字')
				}

				// 脏数据段合并 + 摊平：后端乱发也不许崩
				const dirtySeg = {
					modules: maybe(0.3) ? [] : payload.modules.slice(0, 3).map((m) => ({ ...m, readings: m.readings.slice(0, 2) })),
					version: pick([0, 2, 'x', null])
				}
				const merged = RT.mergeDataSegment(payload, RT.sanitizeDataSegment(dirtySeg))
				assert.ok(Array.isArray(merged.modules), 'merge 后 modules 丢了')
				P.resolveWidgetModules(merged).forEach((m) => m.readings.forEach((r) => {
					assert.equal(typeof r.small, 'boolean')
				}))
			} catch (e) {
				bad(e.message)
			}
		}

		assert.deepEqual([...new Set(fails)].slice(0, 5), [], '随机输入撞出了不变量')
	})
})
