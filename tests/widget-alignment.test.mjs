// 端到端：用户在设置页选了什么 → 后端存什么 → 桌面画什么
//
// 这条链路有四跳、两套词汇表（语义 key ↔ dashboard 字段名），每跳单测都绿，
// 但从来没有人把它们串起来跑过：
//
//   cfg.featured      { "5": "direction" }        设置页（语义读数 key）
//      ↓ toWireConfig
//   wire.featured     { "5": "winddir" }          后端（dashboard 字段名）
//      ↓ fromWireFeatured
//   cfg.featured      { "5": "direction" }        读回来还是语义 key
//      ↓ toPayloadOptions → buildWidgetPayloadV4
//   selection.featured{ "5": "winddir" }          payload 出口词汇
//      ↓ 渲染选主读数（featured 命中 → 用它，否则 readings[0]）
//   桌面主读数         "winddir"                  ← 用户选的那条
//
// 跑法：node --test tests/widget-alignment.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-align')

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

const { buildWidgetPayloadV4, availableModuleKeys } = await import(toUrl('payload'))
const { normalizeConfig, toPayloadOptions } = await import(toUrl('runtime'))
const { toWireConfig, fromWireFeatured } = await import(toUrl('request'))
const {
	semanticModuleKeyOf,
	dashboardReadingKey,
	expandChannel
} = await import(toUrl('build'))
const { WIDGET_SPEC, channelOfId } = await import(toUrl('widget-spec'))
const F = await import(toUrl('fixture'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const NOW = Date.parse('2026-02-19T14:32:00Z')
const READING = { ...F.DEMO_READING, observedAt: new Date(NOW).toISOString() }
const HISTORY = F.buildHistory(READING, NOW)
const AVAILABLE = availableModuleKeys(READING, { now: NOW })

const payloadOf = (cfg, overrides = {}) => {
	const opts = toPayloadOptions(cfg, { appLang: 'en', availableModules: AVAILABLE })
	return buildWidgetPayloadV4({
		t: (k) => k,
		reading: READING,
		history: HISTORY,
		feature: opts.feature,
		hero: opts.moduleKeys[0] || '',
		featured: opts.featured,
		moduleKeys: opts.moduleKeys,
		connected: true,
		deviceId: 'A',
		appearance: 'dark',
		units: READING.units,
		lang: 'en',
		now: NOW,
		...overrides
	})
}

/** 渲染选主读数：featured 命中就用它，否则 readings[0]（与 widget-render 同一套参考实现） */
const featured = (payload) => (payload.selection && payload.selection.featured) || {}
const primaryOf = (payload, moduleKey) => {
	const module = (payload.modules || []).find((m) => String(m.key) === String(moduleKey))
	if (!module || !module.readings || !module.readings.length) return ''
	const want = featured(payload)[moduleKey]
	const hit = want && module.readings.find((r) => r.key === want)
	return (hit || module.readings[0]).key
}

describe('配置对齐：用户选了哪条读数 → 桌面就是哪条', () => {
	/** 用「不设 featured」的正常 payload 拿到这张卡真正会渲染的读数 */
	const readingsOf = (cardId) => {
		const cfg = normalizeConfig({ deviceId: 'A', modules: [cardId] }, { available: AVAILABLE })
		const payload = payloadOf(cfg)
		const module = (payload.modules || []).find((m) => String(m.key) === String(cardId))
		return module ? module.readings.map((r) => r.key) : []
	}

	test('每张卡 × 每条读数：四跳之后主读数还是用户选的那条', () => {
		let checked = 0
		AVAILABLE.forEach((cardId) => {
			const semantic = semanticModuleKeyOf({ key: cardId })
			const entry = WIDGET_SPEC.components[semantic]
			if (!entry) return
			// 这台设备真会渲染的读数（按出口字段名）
			const fields = readingsOf(cardId)
			if (!fields.length) return
			const decls = (entry.readings || []).concat(
				...(entry.variants || []).map((variant) => variant.readings || [])
			)
			decls.forEach((decl) => {
				if (!decl || !decl.key) return
				// 语义 key → 出口字段名（按这张卡的通道 / 字段表展开）
				const field = expandChannel(dashboardReadingKey(semantic, decl.key, cardId), channelOfId(cardId))
				if (fields.indexOf(field) < 0) return // 这台设备没有这条读数，跳过
				const cfg = normalizeConfig(
					{ deviceId: 'A', modules: [cardId], featured: { [cardId]: decl.key } },
					{ available: AVAILABLE }
				)
				// ① 上报：语义 key → dashboard 字段名
				const wire = toWireConfig(cfg, { availableModules: AVAILABLE })
				assert.equal(wire.featured[cardId], field, `上报 ${cardId}:${decl.key} 应变成 ${field}`)
				// ② 读回：字段名 → 语义 key
				assert.equal(fromWireFeatured(wire.featured)[cardId], decl.key, `读回 ${cardId}:${field} 应还原成 ${decl.key}`)
				// ③ payload 出口：selection.featured 用字段名
				const payload = payloadOf(cfg)
				assert.equal(featured(payload)[cardId], field, `payload 里 ${cardId} 的 featured 不对`)
				// ④ 渲染：主读数就是它（不是回落 readings[0] 蒙对的）
				assert.equal(primaryOf(payload, cardId), field, `卡 ${cardId} 桌面主读数不是 ${field}`)
				checked += 1
			})
		})
		assert.ok(checked >= 20, `覆盖的读数太少：${checked}`)
	})

	test('不设 featured：主读数是 readings[0]，不是别人', () => {
		AVAILABLE.forEach((cardId) => {
			const cfg = normalizeConfig({ deviceId: 'A', modules: [cardId] }, { available: AVAILABLE })
			const payload = payloadOf(cfg)
			const module = (payload.modules || []).find((m) => String(m.key) === String(cardId))
			if (!module) return
			assert.equal(primaryOf(payload, cardId), module.readings[0].key)
		})
	})

	test('选了这台设备没有的读数：不会串到别的卡上，回落到 readings[0]', () => {
		const cardId = AVAILABLE[0]
		const cfg = normalizeConfig(
			{ deviceId: 'A', modules: [cardId], featured: { [cardId]: 'definitely_not_a_reading', 999: 'tempf' } },
			{ available: AVAILABLE }
		)
		const wire = toWireConfig(cfg, { availableModules: AVAILABLE })
		const plain = toWireConfig(
			normalizeConfig({ deviceId: 'A', modules: [cardId] }, { available: AVAILABLE }),
			{ availableModules: AVAILABLE }
		)
		// 认不出的读数 key 不许发出去：回落到规则表的默认读数
		assert.equal(wire.featured[cardId], plain.featured[cardId], '认不出的读数应回落到默认读数')
		assert.notEqual(wire.featured[cardId], 'definitely_not_a_reading')
		assert.equal(wire.featured[999], undefined, '不在 modules 里的卡不该出现在 featured 里')
		const payload = payloadOf(cfg)
		assert.equal(primaryOf(payload, cardId), readingsOf(cardId)[0], '应回落 readings[0]')
	})

	test('多通道：通道展开 / 回退也走得通（不靠 demo 有数据的卡）', () => {
		const channels = ['17', '18', '62', '63']
		let checked = 0
		channels.forEach((cardId) => {
			const semantic = semanticModuleKeyOf({ key: cardId })
			const entry = WIDGET_SPEC.components[semantic]
			if (!entry) return
			const decls = (entry.readings || []).slice()
			decls.forEach((decl) => {
				if (!decl || !decl.key) return
				const want = expandChannel(dashboardReadingKey(semantic, decl.key, cardId), channelOfId(cardId))
				const cfg = normalizeConfig(
					{ deviceId: 'A', modules: [cardId], featured: { [cardId]: decl.key } },
					{ available: [cardId] }
				)
				const wire = toWireConfig(cfg, { availableModules: [cardId] })
				if (wire.featured[cardId] === undefined) return // 没有字段名的派生素数
				assert.equal(wire.featured[cardId], want, `通道 ${cardId}:${decl.key} 展开错`)
				assert.equal(fromWireFeatured(wire.featured)[cardId], decl.key, `通道 ${cardId} 读回错`)
				checked += 1
			})
		})
		assert.ok(checked >= 2, `多通道覆盖太少：${checked}`)
	})
})
