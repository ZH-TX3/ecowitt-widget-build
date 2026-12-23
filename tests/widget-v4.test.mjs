// 单元测试：小组件 payload v4（模块 / 读数驱动契约）
//
// v4 是 iOS/Android 共用的数据契约，但渲染各自实现（SwiftUI / RemoteViews）。
// 这里锁的是「App 侧发出去的东西」：
//   1. 顶层骨架：schemaVersion / theme / typography / shape / icons
//   2. 数据模型：模块 → 读数 → 变化量/极值/附带项（读数由规则表构建器出）
//   3. 缺数据的降级：没值的模块不出现，没历史的走空图
//   4. 单位直通与配置（沿用 v3，不随 schema 变）
//   5. 平台门控与 payload 桥接（判错了是静默不生效，比崩溃更难查）
//   6. 数据源适配：dashboard → 信封袋 → 历史序列
//
// 跑法：node --test tests/widget-v4.test.mjs

import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup as cleanupHarness, installUni, loadModules } from './harness.mjs'

// common/widget 下是 uni-app 的源码，扩展名 .js 但内容是 ESM。
// node 在 "type" 不是 module 的包里会按 CJS 解析，所以先复制成 .mjs 再导入。
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-v4')

// widgetConfig 会读写 storage，先给个最小 uni 替身
const storage = new Map()
globalThis.uni = {
	getStorageSync: (k) => (storage.has(k) ? storage.get(k) : ''),
	setStorageSync: (k, v) => storage.set(k, v),
	removeStorageSync: (k) => storage.delete(k)
}

/** 所有相对 import 拍平到同一目录：'./x.js' / '../js/x.js' / './spec/x.js' → './x.mjs' */
const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g
const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'runtime'],
	// 规则表与规则表驱动的构建器：payload 的 modules 全部来自它们
	['common/widget/spec', 'widget-spec'],
	['common/widget', 'build']
]

/** node 里没有原生插件：App-only 块（插件 import 就在里面）整块剥掉 */
const stripAppOnly = (text) => text.replace(/^\s*\/\/ #ifdef APP-PLUS[\s\S]*?\/\/ #endif\r?\n/gm, '')

await mkdir(buildDir, { recursive: true })
for (const [dir, name] of FILES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	const out = stripAppOnly(src).replace(FLATTEN, "from './$1.mjs'")
	await writeFile(path.join(buildDir, `${name}.mjs`), out, 'utf8')
}

const toUrl = (name) => 'file://' + path.join(buildDir, name).replace(/\\/g, '/')

/**
 * 读原生源文件：仓库里是嵌套路径，CI stage 里是扁平路径，两种都试。
 * 都找不到就报错 —— 静默跳过等于这条一致性检查不存在。
 */
async function readNative(...candidates) {
	for (const rel of candidates) {
		try {
			return await readFile(path.join(root, rel), 'utf8')
		} catch (e) {
			// 换下一个候选
		}
	}
	throw new Error('找不到原生源文件，试过：' + candidates.join(' / '))
}

const { buildWidgetPayloadV4, resolveWidgetModules, WIDGET_SCHEMA_V4, WIDGET_RANGE_HOURS, MODULE_KEYS, MAX_MODULES, MIN_MODULES, modulesOf, availableModuleKeys } = await import(
	toUrl('payload.mjs')
)
const { buildHistory, DEMO_READING, MISSING_READING } = await import(toUrl('fixture.mjs'))
const { projectDashboard } = await import(toUrl('build.mjs'))
const {
	PARAMETER_KEYS,
	PARAMETERS,
	TOKENS,
	TYPE,
	SHAPE,
	LARGE_PLAN,
	CHART,
	TEXT_SHRINK,
	WIDGET_CANVAS,
	ICONS,
	ICON_KEYS,
	VISUAL_KINDS,
	ACCENT_SLOTS,
	SEMANTIC_SLOTS,
	SPACING,
	GEOMETRY,
	featureUidOf,
	normalizeType,
	typographyPayload,
	stalePayloadOf
} = await import(toUrl('payload.mjs'))
const { DEFAULT_UNITS, numberText } = await import(toUrl('payload.mjs'))
const {
	DEFAULT_CONFIG_,
	normalizeConfig,
	getWidgetConfig,
	saveWidgetConfig,
	resetWidgetConfig,
	resolveAppearance,
	resolveWidgetLang,
	toPayloadOptions,
	featureUidOfConfig,
	sanitizeDataSegment
} = await import(toUrl('runtime.mjs'))
const { WIRE_PARAM_KEYS, toWireConfig, buildWidgetRequest, fromWireFeatured } = await import(toUrl('request.mjs'))
const { snapshotFromDashboard, historyFromGraph, graphTargetOf, historyUidsOf, dashboardModuleKey, dashboardReadingKey, parseNumberText } = await import(
	toUrl('build.mjs')
)
const { semanticModuleKeyOf, semanticReadingKeyOf } = await import(toUrl('build.mjs'))
const {
	WIDGET_DATA_KEYS,
	WIDGET_FETCH_PATH,
	acceptLanguageOf,
	buildFetchSegment,
	attachWidgetFetch,
	dataSegmentOf,
	mergeDataSegment,
	resolveFetchUrl,
	setWidgetFetchBase
} = await import(toUrl('runtime.mjs'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
	await cleanupHarness()
})

const NOW = Date.parse('2026-02-19T14:32:00Z')
const READING = { ...DEMO_READING, observedAt: new Date(NOW).toISOString() }
const HISTORY = buildHistory(READING, NOW)

function build(overrides = {}) {
	return buildWidgetPayloadV4({
		reading: READING,
		history: HISTORY,
		parameter: 'temperature',
		appearance: 'dark',
		lang: 'en',
		now: NOW,
		source: 'demo',
		...overrides
	})
}

// 出口的模块 key 是**卡片 id**、读数 key 是**dashboard 字段名**，而规则表按语义名组织。
// 断言里照旧写语义名（'outdoor.temperature'）—— 这两个 helper 翻一次，
// 出口形状本身另有专门的几条盯着（见「出口词汇」）。
const moduleOf = (payload, key) => payload.modules.find((m) => m.key === dashboardModuleKey(READING, key))
const readingOf = (payload, uid) => {
	const dot = uid.indexOf('.')
	const moduleKey = uid.slice(0, dot)
	const readingKey = uid.slice(dot + 1)
	const m = moduleOf(payload, moduleKey)
	return m && m.readings.find((r) => r.key === dashboardReadingKey(moduleKey, readingKey))
}

/**
 * 一条读数的**静态声明**（payload 顶层的 `readingStyles`）。
 *
 * 视觉件的 kind / icon / 换算参数、以及 accent / small / stateSlot 都在这里，
 * 读数对象上只剩数值和「算不出来的参数」（bars 的 values、dial 的 bearing）。
 */
const styleOf = (payload, uid) => {
	const dot = uid.indexOf('.')
	const moduleKey = uid.slice(0, dot)
	const readingKey = uid.slice(dot + 1)
	const key = dashboardModuleKey(READING, moduleKey) + '.' + dashboardReadingKey(moduleKey, readingKey)
	return payload.readingStyles[key] || {}
}

/** 模块的样子（图标 / 配色）在 payload 顶层的 styles 里；**名字在 modules[] 上**（接口给的卡片 title） */
const moduleStyleOf = (payload, key) => payload.styles[dashboardModuleKey(READING, key)] || {}
const moduleLabelOf = (payload, key) => {
	const hit = payload.modules.find((m) => m.key === dashboardModuleKey(READING, key))
	return hit ? hit.label : undefined
}

/** 出口模块 → 语义模块名（反查，断言里要跟规则表比时用） */
const keyOf = (m) => semanticModuleKeyOf(m)
/** 出口模块的读数 → 语义读数 key 列表 */
const keysOfModule = (m) => {
	const moduleKey = keyOf(m)
	return m.readings.map((r) => semanticReadingKeyOf(moduleKey, r.key))
}
/** 出口模块 + 读数 → `模块.读数` 的语义 uid */
const uidOf = (m, r) => keyOf(m) + '.' + semanticReadingKeyOf(keyOf(m), r.key)

/**
 * 拿掉几个信封 —— 模拟「这台设备没这个传感器 / 这次没上报」。
 * 直接删 `envelopes` 的键就够，构建器只看信封袋。
 */
function without(payloadReading, ...fields) {
	const envelopes = { ...payloadReading.envelopes }
	const nodes = { ...payloadReading.nodes }
	fields.forEach((field) => {
		delete envelopes[field]
		delete nodes[field]
	})
	return { ...payloadReading, envelopes, nodes }
}

// ---------------------------------------------------------------------------
describe('顶层契约', () => {
	test('schemaVersion 是 4，两端据此分流', () => {
		assert.equal(WIDGET_SCHEMA_V4, 4)
		assert.equal(build().schemaVersion, 4)
	})

	test('theme 带齐 14 个色位：主题基础色 + 模块身份色 + 语义状态色', () => {
		const p = build()
		const expected = ['bg', 'ink', 'muted', 'well', 'border']
			.concat(ACCENT_SLOTS, SEMANTIC_SLOTS)
			.sort()
		assert.deepEqual(Object.keys(p.theme).sort(), expected)
		// 色值必须能过 #RRGGBB
		Object.entries(p.theme).forEach(([key, value]) => {
			assert.match(value, /^#[0-9a-f]{6}$/i, `theme.${key} 不是 6 位色值: ${value}`)
		})
	})

	test('语义状态色深浅一致，模块身份色两套主题不同', () => {
		const light = build({ appearance: 'light' })
		const dark = build({ appearance: 'dark' })
		SEMANTIC_SLOTS.forEach((slot) => {
			assert.equal(light.theme[slot], dark.theme[slot], `${slot} 不应随主题漂移`)
		})
		assert.notEqual(light.theme.temp, dark.theme.temp)
		assert.notEqual(light.theme.bg, dark.theme.bg)
	})

	test('typography 三档齐、数值全为偶数', () => {
		const t = build().typography
		assert.deepEqual(Object.keys(t).sort(), ['large', 'medium', 'small'])
		Object.entries(t).forEach(([family, scale]) => {
			Object.entries(scale).forEach(([key, value]) => {
				assert.equal(typeof value, 'number', `${family}.${key} 不是数字`)
				assert.equal(value % 2, 0, `${family}.${key} = ${value} 是奇数，@2x 会落半像素`)
			})
		})
		// 归一表必须与 TYPE 表同源
		assert.deepEqual(t.large, normalizeType('large'))
		assert.deepEqual(t, typographyPayload())
	})

	test('shape 带齐视觉件两档 + 布局类 + 预算常量', () => {
		const s = build().shape
		;['cardRadius', 'cardPadding', 'cardGap', 'cardGapLarge', 'wellRadius', 'chipSize', 'chipRadius'].forEach((key) => {
			assert.equal(typeof s[key], 'number', `shape.${key} 缺失`)
		})
		;['compass', 'ring', 'gauge', 'uvbar', 'barsH', 'sun', 'glyphW', 'glyphH', 'batteryH'].forEach((key) => {
			assert.ok(s.viz[key] > s.vizXs[key], `viz.${key} 应大于 vizXs.${key}`)
		})
		// 外边距按平台分开：iOS 交给系统 content margin（0），Android 必须自己加
		assert.equal(s.inset.ios, 0, 'iOS 不该再自己加内边距')
		assert.ok(s.inset.android > 0, 'Android 没有系统边距，必须自己加')
		// medium 左栏上限只给 Android 用（TextView 必须自己限宽）；iOS 不读它
		assert.ok(s.mediumLeftMax > 20 && s.mediumLeftMax <= 100, 'medium 左栏上限应是个合理百分比')
		assert.equal(s.mediumLeftMode, undefined, 'iOS 左栏不再有 content/ratio 模式，别再下发')
		assert.equal(s.mediumLeftRatio, undefined)
		// 明细行策略：hero/tile 各几行、瓦片是否带同行摘要
		assert.equal(typeof s.detail.mainRows, 'number')
		assert.equal(typeof s.detail.tileRows, 'number')
		assert.equal(typeof s.detail.inline, 'boolean')
		// 全局字缩系数：占位不够时整卡缩字（0.9 = 缩一成）
		assert.ok(build().fontScale > 0.5 && build().fontScale <= 2, 'fontScale 应在合理区间')
		assert.equal(s.plan.budget, LARGE_PLAN.budget)
		assert.equal(s.plan.tileMin, LARGE_PLAN.tileMin)
		// UV 光谱条是物理常量，5 段
		assert.equal(s.uvScale.length, 5)
		// 分区间距不单独下发：两端实际都读 cardGapLarge，发两份就是两份真相
		assert.equal(s.plan.zoneGap, undefined, 'zoneGap 是孤儿字段，别回填')
	})

	test('后端数据段：读数为空的模块直接剔掉，全是空壳就不覆盖桌面', () => {
		// 真机现场：后端照着旧配置回了 `50 室内二氧化碳` 这种设备上根本没有的卡，
		// readings 是空的 —— 原生排版还给它留一格，看着就是「少一块」。
		const seg = {
			observedAt: 1796369760000,
			modules: [
				{ key: '10', label: 'PM10', readings: [{ key: 'pm10_co2', value: '74' }] },
				{ key: '50', label: '室内二氧化碳', readings: [] },
				{ key: '52', label: 'PM1', readings: null }
			]
		}
		const clean = sanitizeDataSegment(seg)
		assert.deepEqual(clean.modules.map((m) => m.key), ['10'], '空 readings / 没有 readings 的都剔掉')
		assert.equal(clean.observedAt, seg.observedAt, '其余字段原样带过去')

		// 一个能画的都没有 = 这次不该覆盖桌面
		assert.equal(sanitizeDataSegment({ modules: [{ key: '50', readings: [] }] }), null)
		assert.equal(sanitizeDataSegment({ modules: [] }), null)
		assert.equal(sanitizeDataSegment(null), null)
	})

	test('曲线几何与字缩系数全量下发（可调项不许写死在原生）', () => {
		const p = build()
		const c = p.shape.chart
		assert.equal(c.gridRatios.length, 2, '两条网格线')
		c.gridRatios.forEach((r) => assert.ok(r > 0 && r < 1, '网格位置是高度比例'))
		assert.ok(c.lineW > 0 && c.gridW > 0, '线宽')
		assert.ok(c.dotR > 0, '末端圆点半径')
		assert.equal(c.dash.length, 2, '虚线 [实, 空]')
		assert.ok(c.padX > 0 && c.padY > 0, '采样区留白')
		assert.ok(c.padRatio > 0 && c.padRatio < 1, '值域取景比例')
		assert.ok(c.minPad > 0, '值域最小留白')
		assert.ok(c.minPoints >= 2, '少于 2 点画不出曲线')
		// x 轴跨度必须下发：两端要按**时间**落位，不能拿数据自己的最早/最晚当范围
		// （设备刚开机只传了几小时时，那几小时会被拉满整幅图，跟底下 24h 刻度对不上）
		assert.equal(c.domainMs, WIDGET_RANGE_HOURS * 3600 * 1000, 'x 轴 = 固定 24h 窗口')
		assert.ok(p.observedAt > 0, '窗口右端的锚点（数据段合并时跟着刷新）')

		const t = p.shape.textShrink
		;['value', 'tileValue', 'attach', 'footer', 'meta'].forEach((k) => {
			assert.ok(t[k] > 0 && t[k] <= 1, `textShrink.${k} 应在 (0,1]，1 = 不缩`)
		})
		// medium 左栏密度：默认跟设计稿一致（全显示），挤的时候靠这三个开关让位
		const m = p.shape.detail.medium
		assert.equal(typeof m.meta, 'boolean', 'medium.meta')
		assert.equal(typeof m.attach, 'boolean', 'medium.attach')
		assert.ok(['both', 'max', 'none'].includes(m.peaks), "medium.peaks ∈ both|max|none")
	})

	test('设计画布随 payload 下发，三档都带宽高', () => {
		const p = build()
		;['small', 'medium', 'large'].forEach((family) => {
			assert.ok(p.canvas[family].w > 0 && p.canvas[family].h > 0, `canvas.${family}`)
			assert.equal(p.canvas[family].w, WIDGET_CANVAS[family].w)
			assert.equal(p.canvas[family].h, WIDGET_CANVAS[family].h)
		})
	})

	test('icons 全量下发，每条都是非空 path', () => {
		const icons = build().icons
		assert.deepEqual(Object.keys(icons).sort(), ICON_KEYS.sort())
		Object.entries(icons).forEach(([name, d]) => {
			assert.equal(typeof d, 'string', name)
			assert.ok(d.length > 8 && d.indexOf('M') === 0, `${name} 路径不像 SVG: ${d}`)
		})
	})

	test('payload 可 JSON 往返，体积不超过 32KB', () => {
		const p = build()
		const json = JSON.stringify(p)
		const back = JSON.parse(json)
		assert.equal(back.schemaVersion, 4)
		assert.deepEqual(back.modules, p.modules)
		assert.ok(json.length < 32 * 1024, `payload 太大: ${json.length} 字节`)
	})
})

// ---------------------------------------------------------------------------
describe('数据模型：模块 → 读数', () => {
	test('演示读数产出十个模块，读数分布与规则表一致', () => {
		const p = build()
		// MAX_MODULES = 10：演示数据有 11 个模块实例，按 dashboard 卡片先后截到 10
		assert.equal(p.modules.length, 10)
		const shape = p.modules.map((m) => keyOf(m) + ':' + m.readings.length)
		assert.deepEqual(shape, [
			'outdoor:4', // temperature / humidity / dewPoint / vpd
			'indoor:3',
			'wind:3', // speed / gust / direction（maxGust 在规则表里注释掉了）
			// dash-rain 一个模板两张卡：4 = 翻斗、51 = 压电，各出一块
			'rain:5', // rate / daily / hourly / day24 / week（后三条由曲线求和）
			'rain:5',
			'pressure:2', // relative / absolute
			'solar:2', // radiation / index（maxToday 在规则表里注释掉了，sunrise / sunset 已去掉）
			'co2:2', // level / avg24（threshold 常量行已删）
			'co2Pm:2', // aqi / pm25（9 号组合卡不画 PM10，别凭空多出选项）
			'co2TempHumi:2'
		])
		// 出口 key 是卡片 id，两块雨量分得开（以前都撞成 "4"），各查自己那套字段
		const rain = p.modules.filter((m) => keyOf(m) === 'rain')
		assert.deepEqual(rain.map((m) => m.key), ['4', '51'])
		assert.equal(rain[0].readings[0].key, 'rainratein')
		assert.equal(rain[1].readings[0].key, 'rrain_piezo')
		// 雷电排在 MAX_MODULES 之后，默认全量时被截掉
		assert.equal(moduleOf(p, 'lightning'), undefined)
	})

	test('读数顺序 = 主次：第一条就是没设标志位时的主维度', () => {
		const p = build()
		assert.deepEqual(keysOfModule(moduleOf(p, 'outdoor')), ['temperature', 'humidity', 'dewPoint', 'vpd'])
		assert.deepEqual(keysOfModule(moduleOf(p, 'pressure')), ['relative', 'absolute'])
		assert.deepEqual(keysOfModule(moduleOf(p, 'solar')), ['radiation', 'index'])
	})

	test('每条读数都有值 / 单位 / 合法强调色 / 合法视觉件', () => {
		const p = build()
		let count = 0
		p.modules.forEach((m) => {
			// 名字是接口给的（卡片 title）→ 数据段；图标 / 配色是本地映射 → styles
			assert.equal(typeof m.label, 'string', `${m.key} 的 label 必须是字符串`)
			assert.equal(m.icon, undefined, `${m.key} 不该再带 icon`)
			assert.equal(m.accent, undefined, `${m.key} 不该再带 accent`)
			const meta = p.styles[m.key]
			assert.ok(meta, `${m.key} 缺 styles`)
			assert.equal(meta.label, undefined, `${m.key} 的 label 不该再进 styles`)
			assert.ok(ICON_KEYS.indexOf(meta.icon) >= 0, `${m.key} 的 icon ${meta.icon} 不在图标表`)
			assert.ok(ACCENT_SLOTS.indexOf(meta.accent) >= 0, `${m.key} 的 accent ${meta.accent} 非法`)
			m.readings.forEach((r) => {
				count += 1
				assert.ok(r.value !== '' && r.value != null, `${m.key}.${r.key} 缺 value`)
				assert.equal(typeof r.unit, 'string')
				// 配色是声明：在 readingStyles 里，"water" 这类槽位必须合法
				const readingAccent = p.readingStyles[m.key + '.' + r.key].accent
				assert.ok(!readingAccent || ACCENT_SLOTS.indexOf(readingAccent) >= 0, `${m.key}.${r.key} accent 非法`)
				// 视觉件声明在 readingStyles 里：kind 必须合法、图标必须在表内
				const style = p.readingStyles[m.key + '.' + r.key]
				assert.ok(style, `${m.key}.${r.key} 缺静态声明`)
				if (style.kind) {
					assert.ok(VISUAL_KINDS.indexOf(style.kind) >= 0, `visual ${style.kind} 非法`)
					if (style.kind === 'glyph' || style.kind === 'ring' || style.kind === 'dial' || style.kind === 'sun') {
						assert.ok(ICON_KEYS.indexOf(style.icon) >= 0, `${m.key}.${r.key} 的图标 ${style.icon} 不在图标表`)
					}
				}
				// 读数上只允许出现算不出来的参数
				if (r.visual) {
					assert.deepEqual(Object.keys(r.visual).filter((k) => k !== 'values' && k !== 'bearing'), [])
				}
			})
		})
		// 10 个模块合计 30 条读数（含雨量三条由曲线求和出来的派生读数；
		// 规则表里 maxGust / maxToday 两条注释掉了，各少一条；solar 的 sunrise / sunset 已去掉；
		// 9 号卡不再带 PM10；co2 的 threshold 常量行已删）
		assert.equal(count, 30)
	})

	test('缺数据不编数：值取不到，整条读数就不出现', () => {
		// 去掉逐小时曲线的点：hourly / day24 / week 三条派生读数一条都算不出来
		const p = build({ history: {} })
		assert.deepEqual(
			keysOfModule(moduleOf(p, 'rain')),
			['rate', 'daily'],
			'没有曲线就不该有派生累计'
		)
	})

	test('极值只允许 max，或 max + min；不允许只有 min', () => {
		const p = build()
		const peaks = []
		p.modules.forEach((m) => m.readings.forEach((r) => r.peak && peaks.push({ uid: uidOf(m, r), peak: r.peak })))
		assert.ok(peaks.length >= 5, '极值数量偏少')
		peaks.forEach(({ uid, peak }) => {
			assert.ok(peak.max && peak.max.value !== '', uid + ' 有 peak 却没 max')
			if (peak.min) assert.ok(peak.min.value !== '', uid + ' 的 min 没有值')
		})
		// 只有单向语义的量：当日最大阵风 / 风速 / 日照 / UV / AQI
		const maxOnly = []
		p.modules.forEach((m) =>
			m.readings.forEach((r) => r.peak && !r.peak.min && maxOnly.push(uidOf(m, r)))
		)
		assert.deepEqual(maxOnly.sort(), ['co2Pm.aqi', 'solar.index', 'solar.radiation', 'wind.gust', 'wind.speed'].sort())
	})

	test('极值只在后端给了 max_daily_ / min_daily_ 信封时出现', () => {
		// 同一个量，去掉信封就没有极值 —— 不按曲线自己算一个出来糊弄
		const p = build({ reading: without(READING, 'max_daily_uv', 'max_daily_solarradiation') })
		assert.equal(readingOf(p, 'solar.radiation').peak, null)
		assert.equal(readingOf(build(), 'solar.radiation').peak.max.value, '820')
	})

	test('变化量只给数据：一个带符号的数值原文，没有方向字段', () => {
		const p = build()
		let seen = 0
		p.modules.forEach((m) =>
			m.readings.forEach((r) => {
				if (!r.delta) return
				seen += 1
				// 只有 value；方向就是符号本身，怎么画是原生的事
				assert.deepEqual(Object.keys(r.delta), ['value'], `${m.key}.${r.key} delta 多了字段`)
				assert.match(r.delta.value, /^-?\d+(\.\d+)?$/, `${m.key}.${r.key} delta.value = ${r.delta.value}`)
			})
		)
		assert.ok(seen >= 3, '演示数据应该有几条变化量')
	})

	test('读数只有一层：没有 attach / lines 这类第二次表达的容器', () => {
		const p = build()
		const temp = readingOf(p, 'outdoor.temperature')
		assert.equal(temp.attach, undefined, 'attach 已经去掉')
		assert.equal(temp.lines, undefined, 'lines 已经去掉')
		// 同模块的其它维度平铺在 readings 里，不在读数内部再嵌一层
		assert.equal(moduleOf(p, 'outdoor').rows, undefined, 'rows 已经去掉')
		assert.equal(moduleOf(p, 'outdoor').compact, undefined, 'compact 已经去掉')
		assert.equal(moduleOf(p, 'outdoor').compactLabel, undefined, 'compactLabel 已经去掉')
	})

	test('文案只认接口：attachText 已经从契约里删掉', () => {
		const p = build()
		// 客户端不再拼「From SW · Gust 12」这种句子；字段整个不发了
		assert.equal(readingOf(p, 'wind.speed').attachText, undefined)
		assert.equal(readingOf(p, 'outdoor.temperature').attachText, undefined)
		p.modules.forEach((m) => m.readings.forEach((r) => {
			assert.ok(!('attachText' in r), `${m.key}.${r.key} 还在发 attachText`)
		}))
	})

	test('本地化数字文本（1,013.8 / 1.013,8 / 1 013,8）能解析出来', () => {
		assert.equal(parseNumberText('1,013.8'), 1013.8)
		assert.equal(parseNumberText('1.013,8'), 1013.8)
		assert.equal(parseNumberText('1 013,8'), 1013.8)
		assert.equal(parseNumberText("1'013.8"), 1013.8)
		// 单分隔符 + 后面正好 3 位、整数部分不是 0 → 千分位（读数最多 2 位小数）
		assert.equal(parseNumberText('1,013'), 1013)
		assert.equal(parseNumberText('1.013'), 1013)
		assert.equal(parseNumberText('21,4'), 21.4)
		assert.equal(parseNumberText('0,125'), 0.125)
		assert.equal(parseNumberText('−0,2'), -0.2)
		assert.equal(parseNumberText('1,234,567.8'), 1234567.8)
		assert.equal(parseNumberText('1.234.567,8'), 1234567.8)
		assert.equal(parseNumberText('-'), null)
		assert.equal(parseNumberText(''), null)
		assert.equal(parseNumberText(null), null)
	})

	test('本地化数字的读数照样能算视觉件（湿度 63,5 → ring fill 64）', () => {
		const flat = resolveWidgetModules({
			schemaVersion: 4,
			styles: { '1': { icon: 'house', accent: 'temp' } },
			readingStyles: { '1.humidity': { kind: 'ring', accent: 'temp', small: false, stateSlot: false, inSmall: false } },
			modules: [{ key: '1', label: 'Outdoor', readings: [{ key: 'humidity', value: '63,5' }] }]
		})
		assert.equal(flat[0].readings[0].visual.fill, 64)
	})

	test('视觉件按规则表选型：kind 进静态表，参数按 value 现算', () => {
		const p = build()
		// 声明（kind + 换算参数）
		assert.equal(styleOf(p, 'outdoor.humidity').kind, 'ring')
		assert.equal(styleOf(p, 'wind.speed').kind, 'dial')
		// 气压 / CO₂ 改成通用图标：仪表盘要按 value 算量程比例，本地化数字（1.013,8）
		// 算不对；这类「按范围判断」的视觉件不再用
		assert.equal(styleOf(p, 'pressure.relative').kind, 'glyph')
		assert.equal(styleOf(p, 'pressure.relative').icon, 'pressure')
		assert.equal(styleOf(p, 'solar.radiation').kind, 'sun')
		assert.equal(styleOf(p, 'solar.index').kind, 'uv')
		assert.equal(styleOf(p, 'solar.index').scale, 11)
		// 雨量不再画柱子：跟其它读数一样一个 glyph
		assert.equal(styleOf(p, 'rain.rate').kind, 'glyph')
		// AQI / PM2.5 用同一个图标：AQI 时有时无，主读数在两条间切换时图标不许跟着跳
		assert.equal(styleOf(p, 'co2Pm.aqi').kind, 'glyph')
		assert.equal(styleOf(p, 'co2Pm.aqi').icon, 'airQuality')
		assert.equal(styleOf(p, 'co2Pm.pm25').icon, 'airQuality')
		// 数据段只剩唯一算不出来的参数：风向角度（winddir 原样，不做展示换算）
		assert.equal(readingOf(p, 'wind.speed').visual.bearing, 135)
		assert.equal(readingOf(p, 'rain.rate').visual, undefined, '雨量读数不该再带视觉参数')
		// 其余读数的 visual 是 null，参数由原生按 value 算
		assert.equal(readingOf(p, 'outdoor.humidity').visual, undefined)
		assert.equal(readingOf(p, 'pressure.relative').visual, undefined)
	})

	test('每条签名都显式带布尔 inSmall（小卡画不画由 payload 决定，可热更新）', () => {
		const p = build()
		// inSmall 现在跟视觉件声明一起放进了 readingStyles
		const styles = Object.values(p.readingStyles).filter((s) => s.kind)
		assert.ok(styles.length > 0, '演示读数应该有视觉件声明')
		styles.forEach((s) => {
			assert.equal(typeof s.inSmall, 'boolean', `${s.kind} 的 inSmall 必须是显式布尔值`)
			// 默认全关：小卡太挤，要显示得在 payload 里单独打开
			assert.equal(s.inSmall, false, '默认不该有任何签名进小卡')
		})
	})

	test('数值长的读数标记 small，小卡与 hero 会降一档字', () => {
		const p = build()
		// small 是声明，搬到了 readingStyles
		assert.equal(styleOf(p, 'pressure.relative').small, true)
		assert.equal(styleOf(p, 'outdoor.temperature').small, false)
	})

	test('雨量有雨画状态、无雨留空（状态槽）', () => {
		const wet = readingOf(build(), 'rain.rate')
		assert.equal(styleOf(build(), 'rain.rate').stateSlot, true)
		// 语义枚举在出口处翻成展示文案：原生把 state 直接当文字上屏
		assert.equal(wet.state, 'raining')
		const dry = readingOf(build({ reading: { ...READING, rainState: null } }), 'rain.rate')
		assert.equal(dry.state, null, '无雨时状态槽必须是空的，不能退回图标')
		// 状态槽只挂在 rate 上，daily 不重复表达
		assert.equal(styleOf(build(), 'rain.daily').stateSlot, false)
	})
})

// ---------------------------------------------------------------------------
describe('趋势与时间轴', () => {
	test('窗口固定 24 小时：抽稀到 28 点以内且至少 2 点，没有范围切换', () => {
		const p = build()
		const m = moduleOf(p, 'outdoor')
		assert.ok(m.series.length >= 2, '点数不足')
		assert.ok(m.series.length <= 28, '抽稀失效')
		assert.equal(p.axis.length, 3, '时间轴三段')
		// v4 砍掉了 1H/6H/24H/7D 切换：payload 里不该再有范围字段
		assert.equal(p.rangeHours, undefined)
		assert.equal(p.ranges, undefined)
		assert.equal(build({ rangeHours: 168 }).axis.join(), p.axis.join(), '传范围也不该改变窗口')
		assert.equal(WIDGET_RANGE_HOURS, 24)
	})

	test('曲线只给第一块：其余模块 series 为 null', () => {
		const p = build()
		assert.equal(moduleOf(p, 'outdoor').series.length >= 2, true)
		p.modules.slice(1).forEach((m) => assert.equal(m.series, null, `${m.key} 不该带曲线`))
		// 换 hero 也一样：曲线跟着第一块走
		const ordered = build({ moduleKeys: ['wind', 'outdoor'] })
		assert.equal(keyOf(ordered.modules[0]), 'wind')
		assert.ok(ordered.modules[0].series.length >= 2)
		assert.equal(ordered.modules[1].series, null)
	})

	test('曲线跟主角读数走：雨量选天雨量就画天雨量，不画雨强', () => {
		const rainHistory = {
			...HISTORY,
			dailyrainin: HISTORY.rainratein.map((p, i) => ({
				t: p.t,
				v: 5 + i
			}))
		}
		// hero = 雨量（4 号卡），主读数选「天雨量」→ 曲线是 dailyrainin
		const daily = build({
			history: rainHistory,
			moduleKeys: ['rain', 'outdoor'],
			featured: { rain: 'daily' }
		})
		const dailyModule = moduleOf(daily, 'rain')
		const dailyLast = dailyModule.series[dailyModule.series.length - 1][1]
		// dailyrainin 的值是 5+i（几百），雨强只有个位数 —— 差三个量级一眼能分开
		assert.ok(dailyLast > 100, '曲线必须跟 featured 的字段（dailyrainin）')
		// 主读数是「雨强」→ 曲线是 rainratein
		const rate = build({
			history: rainHistory,
			moduleKeys: ['rain', 'outdoor'],
			featured: { rain: 'rate' }
		})
		const rateModule = moduleOf(rate, 'rain')
		const rateLast = rateModule.series[rateModule.series.length - 1][1]
		assert.ok(rateLast < 20, '曲线必须是 rainratein（个位数），不能被 dailyrainin 顶替')
	})

	test('buildHistory 吃读数单元（{text,unit,raw}）也不会崩', () => {
		// 设置页 / 调试台拿到的读数是信封，不是裸数字；直接喂进去曾导致
		// 「v.toFixed is not a function」整页白屏
		const cells = {
			envelopes: {
				tempf: { text: '21.4', unit: '°C', raw: 21.4 },
				humidity: { text: '62', unit: '%', raw: 62 },
				windspeedmph: { text: '14.8', unit: 'km/h', raw: 14.8 },
				uv: { text: '3.4', unit: '', raw: 3.4 }
			}
		}
		const h = buildHistory(cells, NOW)
		const points = h.tempf
		assert.ok(points.length > 2)
		points.forEach((p) => assert.equal(typeof p.v, 'number'))
		assert.equal(points[points.length - 1].v, 21.4)
		// 键是 dashboard 字段名，不是 `outdoor.temperature` 那种 uid
		assert.equal(h['outdoor.temperature'], undefined)
	})

	test('序列按时间升序且落在窗口内', () => {
		const p = build()
		const times = moduleOf(p, 'outdoor').series.map((x) => x[0])
		assert.deepEqual(times, times.slice().sort((a, b) => a - b))
		assert.ok(times[0] >= NOW - 24 * 3600 * 1000)
		assert.ok(times[times.length - 1] <= NOW)
	})

	test('模块曲线只跟自己的系列：阵风被放大也污染不到风速', () => {
		const gust = HISTORY.windspeedmph.map((p) => ({ t: p.t, v: p.v + 100 }))
		const p = buildWidgetPayloadV4({
			reading: READING,
			history: { ...HISTORY, windgustmph: gust },
			moduleKeys: ['wind', 'outdoor'],
			now: NOW,
			lang: 'en'
		})
		const series = moduleOf(p, 'wind').series
		const last = series[series.length - 1][1]
		assert.ok(Math.abs(last - 14.8) < 0.01, '模块曲线必须跟 windspeedmph')
	})

	test('历史已是展示单位，构建器不再换算', () => {
		// 华氏历史直接进 payload：原先这里会被 convert 二次换算，数值就错了
		const fahrenheit = HISTORY.tempf.map((p) => ({ t: p.t, v: p.v * 1.8 + 32 }))
		const c = buildWidgetPayloadV4({
			reading: READING,
			history: { ...HISTORY, tempf: fahrenheit },
			units: { ...DEFAULT_UNITS, temperature: 'F' },
			now: NOW,
			lang: 'en'
		})
		const series = moduleOf(c, 'outdoor').series
		const last = series[series.length - 1][1]
		const source = fahrenheit[fahrenheit.length - 1].v
		assert.ok(Math.abs(last - source) < 0.02, '曲线末点必须等于历史末点，不能再转一次')
	})

	test('无历史模块的 series 为 null，原生走空图分支', () => {
		const p = build({ history: {}, moduleKeys: ['outdoor', 'indoor', 'lightning'] })
		assert.equal(moduleOf(p, 'outdoor').series, null)
		assert.equal(moduleOf(p, 'lightning').series, null)
	})
})

// ---------------------------------------------------------------------------
describe('缺数据时的降级', () => {
	test('没有值的模块整块不出现', () => {
		const p = buildWidgetPayloadV4({
			reading: { ...MISSING_READING, observedAt: new Date(NOW).toISOString() },
			history: {},
			now: NOW
		})
		assert.equal(moduleOf(p, 'wind'), undefined, '风没有读数就不该出现')
		assert.equal(moduleOf(p, 'rain'), undefined, '雨量没有读数就不该出现')
		assert.equal(moduleOf(p, 'rain'), undefined)
		assert.ok(moduleOf(p, 'outdoor'), '室外还有温度湿度，必须保留')
	})

	test('完全没有读数时模块列表为空，状态是未连接', () => {
		const p = build({ reading: null, source: 'station' })
		assert.equal(p.modules.length, 0)
		assert.equal(p.status.text, 'notConnected')
		assert.equal(p.status.tone, 'muted')
		assert.deepEqual(p.selection.featured, {}, '一个模块都没有，也就没有主角读数')
	})

	test('状态文本与语气覆盖 6 种场景', () => {
		const cases = [
			[{ source: 'demo' }, 'ok', 'demo'],
			[{ source: 'fixture' }, 'muted', 'fixture'],
			[{ reading: null, source: 'station' }, 'muted', 'notConnected'],
			[{ source: 'station', connected: false }, 'warn', 'offline'],
			[{ source: 'station', connected: true, age: 30 * 60 * 1000 }, 'warn', 'stale'],
			[{ source: 'station', connected: true, age: 60 * 1000 }, 'ok', 'online']
		]
		cases.forEach(([opts, tone, text]) => {
			const reading = opts.reading === null ? null : { ...READING, observedAt: new Date(NOW - (opts.age || 0)).toISOString() }
			const p = build({ reading, source: opts.source, connected: opts.connected !== false })
			assert.equal(p.status.text, text)
			assert.equal(p.status.tone, tone)
		})
	})

	test('风向缺失时不画罗盘，改用线描图标', () => {
		// 信封里没有角度 → 不带 bearing，原生按声明里的 fallback 降级成 glyph:wind
		const p = build({ reading: without(READING, 'winddir') })
		const speed = readingOf(p, 'wind.speed')
		assert.equal(speed.visual, undefined, '角度算不出来就不带参数')
		assert.equal(styleOf(p, 'wind.speed').kind, 'dial', '声明还是 dial')
		assert.equal(styleOf(p, 'wind.speed').fallback, 'glyph:wind', '降级交给 fallback')
		assert.equal(speed.attachText, undefined, 'attachText 已从契约删除')
	})
})

// ---------------------------------------------------------------------------
describe('突出项与 hero', () => {
	test('五个参数都映射到一条真实读数', () => {
		const p = build()
		PARAMETER_KEYS.forEach((parameter) => {
			const uid = featureUidOf(parameter)
			assert.ok(readingOf(p, uid), `${parameter} 指向的读数 ${uid} 不存在`)
		})
	})

	test('feature 优先于 parameter，直接指定 uid 也生效', () => {
		const p = build({ feature: 'outdoor.humidity' })
		// 出口词汇：模块 key 是卡片 id、读数 key 是 dashboard 字段名
		// 主角读数 = featured[hero]，不再单独发 feature
		assert.equal(p.selection.feature, undefined, 'feature 已经删掉')
		assert.equal(p.selection.main, undefined, 'hero 也不发（首块恒为 modules[0]）')
		assert.equal(p.selection.featured['1'], 'humidity')
	})

	test('selection 只剩 featured；首块恒为 modules[0]，曲线也只给它', () => {
		const p = build()
		assert.deepEqual(Object.keys(p.selection), ['featured'])
		assert.ok(p.modules[0].series, '第一块该有曲线')
		p.modules.slice(1).forEach((m) => assert.equal(m.series, null, `${m.key} 不该有曲线`))
	})

	test('模块名归接口、读数名信封优先；桌面文案由调用方的 t 定', () => {
		const zh = build({ lang: 'zh' })
		const en = build({ lang: 'en' })
		// 模块名只取卡片 title（样例是英文），不随 lang 变
		assert.equal(moduleLabelOf(zh, 'outdoor'), 'Outdoor')
		assert.equal(moduleLabelOf(en, 'outdoor'), 'Outdoor')
		// 读数名只取信封 title（样例 fixture 现在按字段名补了一份英文），不随 lang 变
		assert.equal(readingOf(zh, 'outdoor.temperature').label, 'Temperature')
		assert.equal(readingOf(en, 'outdoor.temperature').label, 'Temperature')
		// 信封没给 title → 空，不用内置英文兜（名字只认接口）
		const bare = { ...READING, readingTitles: {} }
		assert.equal(
			buildWidgetPayloadV4({ reading: bare, history: HISTORY, now: NOW, lang: 'en' }).modules[0].readings[0].label,
			''
		)
		// 桌面文案（空图提示 / 时间窗）不归 lang 管：调用方给 t 就是 t，不给就是英文兜底。
		// 多语言是 App 那一层的事（本地包 + 在线 merge 都在那边），构建器不自己拼语言包。
		assert.deepEqual(zh.labels, {
			noHistory: 'Insufficient history',
			noTrend: 'No generated trend',
			refreshing: 'Refreshing…'
		})
		assert.deepEqual(en.labels, zh.labels)
		assert.equal(zh.footer.left, 'Last 24h')

		const dict = {
			'widgetSetting.noHistory': '历史数据不足',
			'widgetSetting.noTrend': '暂无趋势',
			'widgetSetting.footer24h': '近 24 小时'
		}
		const localized = build({ t: (key) => dict[key] || '' })
		assert.equal(localized.labels.noHistory, '历史数据不足')
		assert.equal(localized.labels.noTrend, '暂无趋势')
		assert.equal(localized.footer.left, '近 24 小时')
		// 首页写盘走的是 toPayloadOptions，它必须把 t 原样透传下去
		const viaOptions = buildWidgetPayloadV4(toPayloadOptions({}, {
			reading: READING,
			now: NOW,
			t: (key) => dict[key] || ''
		}))
		assert.equal(viaOptions.footer.left, '近 24 小时')
	})
})

// ---------------------------------------------------------------------------
// 用户配的「展示哪些模块 / 什么顺序 / 谁是 hero」必须原样落到 payload 上，
// 顺序错了原生只会安静地按老顺序画，看不出毛病但配置不生效。
describe('模块筛选与展示顺序', () => {
	test('moduleKeys 的数组顺序就是展示顺序（顺序只有一个来源）', () => {
		const p = build({ moduleKeys: ['rain', 'outdoor', 'co2'] })
		// `rain` 是模板名，这张设备上有 4 / 51 两张卡 → 两块都跟着它排在前面
		assert.deepEqual(p.modules.map(keyOf), ['rain', 'rain', 'outdoor', 'co2'])
	})

	test('dashboard 卡片顺序变了也不影响配置顺序', () => {
		const reversed = { ...READING, cards: [...READING.cards].reverse() }
		const p = build({ reading: reversed, moduleKeys: ['outdoor', 'co2'] })
		// 以前这里会跟着 dashboard 翻成 ['co2','outdoor'] —— 那就是「配置顺序没生效」的那条路
		assert.deepEqual(p.modules.map(keyOf), ['outdoor', 'co2'])
	})

	test('moduleKeys 里的非法 key 被丢弃，不影响其它模块', () => {
		const p = build({ moduleKeys: ['nope', 'co2', 'outdoor'] })
		assert.deepEqual(p.modules.map(keyOf), ['co2', 'outdoor'])
	})

	test('availableModuleKeys 只看设备有什么，不受勾选影响（叉掉还能加回来）', () => {
		const all = availableModuleKeys(READING, { now: NOW })
		// 配置层词汇是**卡片 id**：每一项都是一个能单独选 / 单独排的实例
		assert.ok(all.indexOf('1') >= 0, 'outdoor 的卡片 id 要在里面')
		assert.ok(all.every((k) => /^\d+$/.test(k)), '必须全是数字 id，不能混语义名')
		// fixture 里没有多通道卡（id 17–24），这类只在真机上出现
		assert.equal(all.indexOf('17'), -1)
		// 只勾一个模块：payload 只剩一个，但「设备有什么」不变 —— 设置页靠这个决定可选列表
		assert.deepEqual(build({ moduleKeys: ['1'] }).modules.map(keyOf), ['outdoor'])
		assert.deepEqual(availableModuleKeys(READING, { now: NOW }), all)
	})

	test('不传或传空数组时保持 dashboard 顺序全出', () => {
		const all = build().modules.map(keyOf)
		assert.deepEqual(build({ moduleKeys: [] }).modules.map(keyOf), all)
		assert.deepEqual(build({ moduleKeys: null }).modules.map(keyOf), all)
	})

	test('MODULE_KEYS 是模板全集，availableModuleKeys 给的是卡片 id', () => {
		const available = availableModuleKeys(READING, { now: NOW })
		// 两者的词汇不同：MODULE_KEYS 是规则表里的模板名，available 是这台设备的卡片 id
		assert.ok(MODULE_KEYS.indexOf('outdoor') >= 0)
		assert.equal(available.indexOf('outdoor'), -1)
		assert.ok(available.indexOf('1') >= 0)
		// 默认 payload 只放得下前 MAX_MODULES 个**实例**：雨量占了两块，雷电被挤出去
		const defaultKeys = build().modules.map(keyOf)
		assert.equal(defaultKeys.length, MAX_MODULES)
		assert.equal(defaultKeys.indexOf('lightning'), -1)
	})

	test('battery 不再是模块：spec 里它是 planned（电池卡是列表结构）', () => {
		assert.equal(MODULE_KEYS.indexOf('battery'), -1)
		// 就算 dashboard 有电池卡，也不会冒出电池模块
		const withBattery = {
			...READING,
			envelopes: { ...READING.envelopes, batt_low: { text: '1', unit: '', raw: 1 } },
			nodes: { ...READING.nodes, batt_low: { value: '1', unit: '' } }
		}
		assert.equal(moduleOf(buildWidgetPayloadV4({ reading: withBattery, history: HISTORY, now: NOW }), 'battery'), undefined)
	})

	test('传进来的 t 抛异常（比如没绑 this 的 $t）不能把整页带崩', () => {
		// vue-i18n 的 $t 裸传会丢 this，调用时抛 `this._i18n` undefined。
		// 文案丢了退回本地那份就行，绝不能让渲染炸掉。
		const boom = () => {
			throw new TypeError("undefined is not an object (evaluating 'this.$i18n')")
		}
		const p = build({ moduleKeys: ['outdoor'], t: boom })
		assert.ok(p.modules.length, '模块还得在')
		assert.ok(p.footer.left, '文案要有（退回本地包）')
		assert.ok(p.status && p.status.text, '状态文案要有')
	})

	test('featured 只回填标志位，不动 readings 顺序（顺序是兜底，不是主次）', () => {
		const p = build({ moduleKeys: ['outdoor'], featured: { outdoor: 'vpd' } })
		const outdoor = moduleOf(p, 'outdoor')
		// 出厂顺序原样保留：没有标志位时 readings[0] 才是主维度（兜底）
		assert.deepEqual(keysOfModule(outdoor), ['temperature', 'humidity', 'dewPoint', 'vpd'])
		// 用户选的那条靠标志位表达，渲染层按 featuredReading（featured → feature → readings[0]）取。
		// 入口传语义名，出口是 {卡片 id: 字段名}
		// 只回填标志位本身；hero 那块没单独挑过读数，这里会被补上它的第一条
		assert.deepEqual(p.selection.featured, { 1: 'vpd' })
		// 没设标志位时回填空对象，渲染层自然落到 readings[0]
		// hero 那块的读数总是被补上，所以不会是空对象
		assert.deepEqual(build({ moduleKeys: ['outdoor'] }).selection.featured, { 1: 'tempf' })
	})

	test('排第一的模块就是首块：曲线跟着它走', () => {
		const withCurve = (pl) => pl.modules.find((m) => m.series && m.series.length)
		const p = build({ moduleKeys: ['indoor', 'wind'] })
		assert.equal(p.modules[0].key, '2', 'indoor 来自 2 号卡')
		assert.equal(keyOf(withCurve(p)), 'indoor', '首块带曲线')
		// 换个顺序，首块和曲线一起换
		const q = build({ moduleKeys: ['wind', 'indoor'] })
		assert.equal(q.modules[0].key, '5', 'wind 来自 5 号卡')
		assert.equal(keyOf(withCurve(q)), 'wind')
	})
})

// ---------------------------------------------------------------------------
// 出口词汇：模块 key = 卡片 id 的字符串形式，读数 key = dashboard 字段名。
//
// 小组件是 dashboard 的另一种展示维度，发出去的那一份直接用 dashboard 的词 ——
// 后端拿到不用再反查「outdoor 是哪张卡、temperature 是哪个字段」。
// 内部（规则表 / 配置层 / availableModuleKeys）照旧是语义名，所以这里必须两边都锁住。
describe('出口词汇（id + 字段名）', () => {
	test('模块 key 就是卡片 id 的字符串形式，不另外下发 id 字段', () => {
		const p = build()
		p.modules.forEach((m) => {
			assert.equal(typeof m.key, 'string')
			// id 与 key 同值，只保留一个 —— 需要数字时用 Number(m.key)
			assert.equal(m.id, undefined, '不该同时下发 id 和 key')
			assert.match(m.key, /^\d+$/)
		})
	})

	test('读数 key 是 dashboard 字段名，不再是语义名', () => {
		const p = build()
		assert.deepEqual(
			moduleOf(p, 'outdoor').readings.map((r) => r.key),
			['tempf', 'humidity', 'drew_temp', 'vpd']
		)
		assert.deepEqual(
			moduleOf(p, 'wind').readings.map((r) => r.key),
			['windspeedmph', 'windgustmph', 'winddir']
		)
		// 名字起得不一样的那两条最能说明问题：semantic → dashboard
		assert.equal(dashboardReadingKey('outdoor', 'dewPoint'), 'drew_temp')
		assert.equal(dashboardReadingKey('co2', 'avg24'), 'co2_24h')
	})

	test('派生读数没有信封，保留自己的 key（唯一混用处）', () => {
		const p = build()
		assert.deepEqual(
			moduleOf(p, 'rain').readings.map((r) => r.key),
			['rainratein', 'dailyrainin', 'hourly', 'day24', 'week']
		)
		// 常量读数已删（co2 的 threshold），只剩字段读数
		assert.deepEqual(
			moduleOf(p, 'co2').readings.map((r) => r.key),
			['co2', 'co2_24h']
		)
	})

	test('产出里不会出现 "null" / "undefined" 这种 key，认不出的卡片安静跳过', () => {
		const p = build()
		const keys = p.modules.map((m) => m.key)
		keys.forEach((key) => assert.ok(key && key !== 'null' && key !== 'undefined', `坏 key: ${key}`))
		// 出口 key 是卡片 id，反查得回规则表的模板名
		p.modules.forEach((m) => assert.ok(semanticModuleKeyOf(m), `${m.key} 反查不到模板`))
		// 一张 id 认不出的卡片（新组件）：不渲染，也不影响别的模块
		const alien = {
			...READING,
			cards: [...READING.cards, { id: 999, title: 'Brand New', data: { foo: { value: '1' } } }]
		}
		assert.deepEqual(build({ reading: alien }).modules.map((m) => m.key), keys)
	})

	test('同一个模板的两张卡 = 两块模块，key 是各自的卡片 id', () => {
		const p = build()
		const rain = p.modules.filter((m) => keyOf(m) === 'rain')
		// 以前两块都撞成 "4"，原生拿到两个同 key 的模块
		assert.deepEqual(rain.map((m) => m.key), ['4', '51'])
		// 各查自己那套字段、各取自己那张卡的标题
		assert.deepEqual(rain.map((m) => m.readings[0].key), ['rainratein', 'rrain_piezo'])
		assert.deepEqual(rain.map((m) => m.label), ['Rain', 'Rain Piezo'])
	})

	test('resolveWidgetModules：摊平一次，展示层拿到的就是成品', () => {
		const p = build()
		const flat = resolveWidgetModules(p)
		assert.equal(flat.length, p.modules.length, '模块数不该变')
		flat.forEach((m) => {
			const raw = p.modules.find((x) => x.key === m.key)
			// 名字来自数据段（接口给的 title），不是 styles
			assert.equal(m.label, raw.label, `${m.key} 的 label 丢了`)
			// 图标 / 配色来自 token 段
			assert.equal(m.icon, p.styles[m.key].icon, `${m.key} 的 icon 查错了`)
			assert.equal(m.accent, p.styles[m.key].accent, `${m.key} 的 accent 查错了`)
			assert.ok(m.readings.length > 0)
			m.readings.forEach((r) => {
				assert.equal(typeof r.small, 'boolean', `${m.key}.${r.key} 的 small 必须是布尔`)
				assert.equal(typeof r.stateSlot, 'boolean', `${m.key}.${r.key} 的 stateSlot 必须是布尔`)
				if (r.delta) {
					// 出口只有 symbol：一个概念不许有两个名字
					assert.equal(typeof r.delta.dir, 'number', `${m.key}.${r.key} 的 delta.dir 没判出来`)
					assert.equal(r.delta.symbol, undefined, `${m.key}.${r.key} 的 delta 不该带 symbol`)
				}
			})
		})
		// 数据段没给名字就是空 —— 不拿 token 段兜底，别把「接口没给」这件事藏起来
		const blank = resolveWidgetModules({
			...p,
			modules: p.modules.map((m) => ({ ...m, label: '' }))
		})
		assert.equal(blank[0].label, '')
	})

	test('styles / readingStyles：样子进 token 段，接口不用给图标、配色和视觉件', () => {
		const p = build()
		// 卡片 id → 图标 / 配色
		p.modules.forEach((m) => {
			const style = p.styles[m.key]
			assert.ok(style, `${m.key} 缺 styles`)
			// 名字不在这里：它是接口给的卡片 title，走数据段
			assert.equal(style.label, undefined, `${m.key} 的 label 不应在 styles`)
			assert.ok(style.icon, `${m.key} 缺 icon`)
			assert.ok(style.accent, `${m.key} 缺 accent`)
		})
		// 模块key.字段名 → 视觉件声明；只有声明参数，没有算好的数值
		const baro = p.readingStyles['6.baromrelin']
		assert.equal(baro.kind, 'glyph')
		assert.equal(baro.icon, 'pressure')
		assert.equal(baro.inSmall, false)
		assert.equal(baro.ratio, undefined, '算好的数值不该进静态表')
		const rain = p.readingStyles['4.rainratein']
		assert.equal(rain.kind, 'glyph', '雨量不画柱子了')
		assert.equal(rain.stateSlot, true, '状态槽还挂在雨量主读数上')
		const dial = p.readingStyles['5.windspeedmph']
		assert.equal(dial.kind, 'dial')
		assert.equal(dial.bearing, undefined, '角度靠风向，只能留在数据段')
		// 键里的模块是卡片 id、读数是字段名 —— 跟数据段同一套词汇
		assert.ok(p.readingStyles['51.rrain_piezo'], '压电那张卡也要有自己的声明')
		// accent / small / stateSlot 也是声明，一起在这张表里
		assert.equal(p.readingStyles['6.baromrelin'].small, true, '气压是降档字')
		assert.equal(p.readingStyles['4.rainratein'].stateSlot, true, '雨量主读数挂状态槽')
		assert.equal(p.readingStyles['1.tempf'].small, false)
		// 没有视觉件的读数也要有声明（露点只有数值）
		assert.equal(p.readingStyles['1.drew_temp'].kind, undefined)
		// accent 统一取**模块色**：一个模块一套色，换 featured 不会换颜色，
		// 两台手机（各自的 featured 配置不同）也就不会显示成两种色
		assert.equal(p.readingStyles['1.drew_temp'].accent, 'temp')
		assert.equal(p.readingStyles['1.humidity'].accent, 'temp', '湿度也跟着模块色走')
		assert.equal(p.readingStyles['4.rainratein'].accent, 'water')
	})

	test('availableModuleKeys 是卡片 id（跟 config.modules 同一套词汇）', () => {
		const all = availableModuleKeys(READING, { now: NOW })
		assert.ok(all.indexOf('1') >= 0)
		assert.equal(all.indexOf('outdoor'), -1)
	})

	test('曲线反查只认第一块：它拿到的是 dashboard 字段名', () => {
		const p = build({ moduleKeys: ['rain', 'outdoor'] })
		// 语义名 `rain` → 这台设备上最先出现的雨量卡（4 号），它就是首块
		assert.equal(p.modules[0].key, '4')
		assert.deepEqual(historyUidsOf(p), ['rainratein'])
		// 把 outdoor 排前面，首块跟着换，反查的字段也跟着换
		const q = build({ moduleKeys: ['outdoor', 'rain'] })
		assert.equal(q.modules[0].key, '1')
		assert.equal(historyUidsOf(q)[0], 'tempf')
	})

	test('多通道首块：曲线反查的字段按通道展开（土壤 25 号 → soilmoisture1）', () => {
		// 少展开时拿到的是字面量 `soilmoisture{ch}`，graph 查不到那张图 → 接口压根不发
		const p = {
			modules: [{ key: '25', readings: [{ key: 'soilmoisture1', value: '33' }] }],
			selection: { featured: {} }
		}
		assert.deepEqual(historyUidsOf(p), ['soilmoisture1'])
	})

	test('所有多通道模板的首块都按通道展开（不是只有土壤）', () => {
		const cases = [
			['17', 'temp1f'], // temp-humi 1..8
			['24', 'temp8f'],
			['25', 'soilmoisture1'], // soil 旧 1..8
			['62', 'soilmoisture9'], // soil 新 9..16（firstChannel 接着排）
			['33', 'tf_ch1'], // temp-ch
			['41', 'leafwetness_ch1'], // leaf-ch
			['70', 'depth_ch1'], // lds（漏水）
			['76', 'soil_ec_hum1'], // soilEC
			['91', 'soil_ec_hum16']
		]
		cases.forEach(([cardId, field]) => {
			const p = {
				modules: [{ key: cardId, readings: [{ key: field, value: '1' }] }],
				selection: { featured: {} }
			}
			assert.deepEqual(historyUidsOf(p), [field], `${cardId} 应该反查到 ${field}`)
		})
	})
})

// ---------------------------------------------------------------------------
// large 的每一块显示哪条读数（selection.featured）。原生按三条规则取值：
//   1. featured[module.key] 存在且读数真在这个模块下 → 用它
//   2. 否则该模块就是 feature 所属模块 → 用 feature 那条
//   3. 再否则 → module.readings[0]
// payload 只负责把「真实存在的组合」下发，fallback 在原生侧。
describe('大卡每块的读数选择（featured）', () => {
	test('featured 缺省时 payload 与不传逐字节相同', () => {
		const base = JSON.stringify(build())
		assert.equal(JSON.stringify(build({ featured: undefined })), base)
		assert.equal(JSON.stringify(build({ featured: null })), base)
		assert.equal(JSON.stringify(build({ featured: {} })), base)
		// hero（1 号卡）那块一定会被补上它的第一条读数
		assert.deepEqual(build().selection.featured, { 1: 'tempf' })
	})

	test('合法 featured 原样进 selection.featured', () => {
		// 入口是语义名，出口换成 {卡片 id: dashboard 字段名}
		const featured = { outdoor: 'humidity', indoor: 'humidity', pressure: 'absolute' }
		assert.deepEqual(build({ featured }).selection.featured, { 1: 'humidity', 2: 'humidityin', 6: 'baromabsin' })
	})

	test('非法组合（无此模块 / 无此读数 / 空值 / 带 `.` 的 uid）被丢弃，其余保留', () => {
		const p = build({
			featured: {
				outdoor: 'nope', // 读数不存在
				nope: 'temperature', // 模块不存在
				wind: '', // 空值
				co2: null, // 非字符串
				pressure: 'sealevel', // 那条读数已经不在契约里
				rain: 'rate' // 合法
			}
		})
		// rate 的 dashboard 字段名是 rainratein（4 号卡）；hero 那块没挑过，补上它的第一条
		assert.deepEqual(p.selection.featured, { 1: 'tempf', 4: 'rainratein' })
	})

	test('全非法时只剩 hero 那块的兜底读数', () => {
		// 标志位全被丢弃，但 hero 那块（1 号卡）一定要有一条读数
		assert.deepEqual(build({ featured: { nope: 'x', outdoor: 'nope' } }).selection.featured, { 1: 'tempf' })
	})

	test('没勾进大卡的模块、设备没有的模块，其 featured 项也不下发', () => {
		const p = build({ moduleKeys: ['outdoor', 'co2'], featured: { outdoor: 'humidity', wind: 'gust' } })
		assert.deepEqual(p.selection.featured, { 1: 'humidity' })
		const missing = build({
			reading: { ...MISSING_READING, observedAt: new Date(NOW).toISOString() },
			history: {},
			featured: { wind: 'gust' }
		})
		// hero 那块（1 号卡）永远有一条兜底读数
		assert.deepEqual(missing.selection.featured, { 1: 'tempf' })
	})
})

// ---------------------------------------------------------------------------
describe('真实数据入口', () => {
	test('模块顺序跟随 dashboard，不随数据缺失变化', () => {
		const full = modulesOf({ reading: READING, history: HISTORY, now: NOW }).map((m) => m.key)
		// 顺序跟 dashboard 卡片先后一致，只是按大卡容量截到 MAX_MODULES
		assert.equal(full.length, MAX_MODULES)
		const shape = full.map((key) => semanticModuleKeyOf({ key }))
		assert.deepEqual(shape, ['outdoor', 'indoor', 'wind', 'rain', 'rain', 'pressure', 'solar', 'co2', 'co2Pm', 'co2TempHumi'])
	})
})

// ---------------------------------------------------------------------------
describe('单位直通与格式化', () => {
	test('数值按位格式化（只决定小数位，不做换算）', () => {
		assert.equal(numberText(21.4, 'temperature', { ...DEFAULT_UNITS, temperature: 'F' }), '21.4')
		assert.equal(numberText(63.4, 'humidity'), '63')
		assert.equal(numberText(12.34, 'wind'), '12.3')
		// inHg / 英寸雨量两位
		assert.equal(numberText(29.943, 'pressure', { ...DEFAULT_UNITS, pressure: 'inHg' }), '29.94')
		assert.equal(numberText(0.165, 'rainfall', { ...DEFAULT_UNITS, rain: 'in' }), '0.17')
		// 缺值一律破折号，不编 0
		assert.equal(numberText(null, 'temperature'), '—')
		assert.equal(numberText(undefined, 'wind'), '—')
	})

	test('湿度不带小数，缺值统一返回破折号', () => {
		assert.equal(numberText(62, 'humidity', DEFAULT_UNITS), '62')
		assert.equal(numberText(null, 'temperature'), '—')
	})

	test('单位直通：信封给什么就上屏什么，units 只影响没有信封的派生值', () => {
		const p = build({ units: { ...DEFAULT_UNITS, wind: 'mph', rain: 'in' } })
		// 值和小数位都是后端给的，客户端不换算
		assert.equal(readingOf(p, 'wind.speed').value, '14.8')
		assert.equal(readingOf(p, 'wind.speed').unit, 'km/h', '信封单位优先，units 不覆盖它')
		// 派生值（曲线求和）没有信封，只能用单位槽位
		assert.equal(readingOf(p, 'rain.hourly').unit, 'in')
		assert.equal(readingOf(build(), 'rain.hourly').unit, 'mm')
	})

	test('payload.units 反映真正生效的那一份：接口带来的 > 投影反推的 > 出厂默认', () => {
		// 样例数据从信封反推出 C / km/h / mm / hPa
		assert.deepEqual(build().units, DEFAULT_UNITS)
		// 调用方显式给的盖掉它
		assert.equal(build({ units: { ...DEFAULT_UNITS, temperature: 'F' } }).units.temperature, 'F')
		// 啥都没给：跟信封一致
		assert.equal(build({ units: null }).units.temperature, 'C')
	})
})

// ---------------------------------------------------------------------------
describe('设计 token 纪律', () => {
	test('TYPE / SHAPE 里的数字全为偶数', () => {
		const walk = (obj, prefix) => {
			Object.entries(obj).forEach(([key, value]) => {
				if (typeof value === 'number') {
					assert.equal(value % 2, 0, `${prefix}.${key} = ${value} 是奇数`)
				} else if (value && typeof value === 'object') {
					walk(value, prefix + '.' + key)
				}
			})
		}
		walk(TYPE, 'TYPE')
		walk(SHAPE, 'SHAPE')
		walk(LARGE_PLAN, 'LARGE_PLAN')
	})

	test('间距刻度是 2/4/6/8/10/12，只有六档', () => {
		assert.deepEqual(Object.values(SPACING), [2, 4, 6, 8, 10, 12])
	})

	test('三个尺寸的画布比例与 iOS 一致：small 方形、medium 同高更宽、large 更高', () => {
		assert.equal(GEOMETRY.standard.wide, 364)
		assert.ok(GEOMETRY.compact.large < GEOMETRY.standard.large)
		assert.equal(GEOMETRY.standard.small, 170)
	})

	test('LARGE_PLAN 的预算与规范文档一致', () => {
		assert.equal(LARGE_PLAN.budget, 328)
		assert.equal(LARGE_PLAN.zoneGap, SHAPE.cardGapLarge)
		assert.equal(LARGE_PLAN.mainCap, LARGE_PLAN.budget / 2)
		assert.equal(LARGE_PLAN.tileMin, 48)
		assert.equal(LARGE_PLAN.mainMin, 88)
	})

	test('PARAMETERS 的 accent 与 icon 都在白名单里', () => {
		PARAMETER_KEYS.forEach((key) => {
			const meta = PARAMETERS[key]
			assert.ok(ACCENT_SLOTS.indexOf(meta.accent) >= 0, key)
			assert.ok(ICON_KEYS.indexOf(meta.icon) >= 0, key)
			assert.ok(featureUidOf(key).indexOf('.') > 0, key)
		})
	})

	test('图标路径只用设计稿支持的命令（两端解析器各自实现这一套）', () => {
		Object.entries(ICONS).forEach(([name, d]) => {
			const commands = d.match(/[A-Za-z]/g) || []
			commands.forEach((c) => {
				assert.ok('MmLlHhVvCcSsQqTtAaZz'.indexOf(c) >= 0, `${name} 用了不支持的 SVG 命令 ${c}`)
			})
		})
	})
})

// ---------------------------------------------------------------------------
describe('用户配置', () => {
	test('默认值：温度 / °C / 跟随系统 / 15 分钟', () => {
		const c = normalizeConfig(null)
		assert.equal(c.parameter, 'temperature')
		assert.equal(c.units.temperature, 'C')
		assert.equal(c.appearance, 'auto')
		assert.equal(c.refreshMinutes, 15)
		assert.equal(c.fetchEnabled, true)
	})

	test('非法值一律退回默认，脏数据不进 payload', () => {
		const c = normalizeConfig({
			parameter: 'wind_speed',
			appearance: 'neon',
			refreshMinutes: 7,
			units: { temperature: 'K', wind: 'furlongs', rain: 'in', pressure: 'hPa' }
		})
		assert.equal(c.parameter, 'temperature')
		assert.equal(c.appearance, 'auto')
		assert.equal(c.refreshMinutes, 15)
		assert.equal(c.units.temperature, 'C')
		assert.equal(c.units.wind, 'km/h')
		assert.equal(c.units.rain, 'in')
	})

	test('默认值：与设计原型一致（七项，不含 PM / lightning / battery）', () => {
		const c = normalizeConfig(null)
		assert.deepEqual(c.modules, DEFAULT_CONFIG_.modules)
		// 卡片 id：1 outdoor / 2 indoor / 5 wind / 4 rain / 6 pressure / 3 solar / 8 co2
		assert.deepEqual(c.modules, ['1', '2', '5', '4', '6', '3', '8'])
		// 全集仍可用于勾选，只是默认不全选（19 个 ready 模板：单通道 14 + 多通道 5，电池卡还是 planned）
		assert.equal(MODULE_KEYS.length, 19)
	})

	test('modules 归一：保留用户给的顺序，去重并丢掉非法 key', () => {
		const c = normalizeConfig({ modules: ['8', '1', '8', 'nope', '5'] })
		assert.deepEqual(c.modules, ['8', '1', '5'])
	})

	test('modules 是脏值 / 空数组 / 全非法时回落默认全集', () => {
		assert.deepEqual(normalizeConfig({ modules: [] }).modules, DEFAULT_CONFIG_.modules)
		assert.deepEqual(normalizeConfig({ modules: 'outdoor' }).modules, DEFAULT_CONFIG_.modules)
		assert.deepEqual(normalizeConfig({ modules: ['nope'] }).modules, DEFAULT_CONFIG_.modules)
	})

	test('modules 只认设备上真有数据的 id：幽灵 id 只丢它自己，不许整份重排', () => {
		// 真机现场：后端配置写 co2 = 50（室内机），设备上只有 8（室外机）。
		// 只丢 50 —— 整份重排会把用户勾的顺序全冲掉，界面上就是「选项全回默认」
		const available = ['1', '2', '5', '8', '6', '7']
		assert.deepEqual(
			normalizeConfig({ modules: ['7', '50', '2', '1', '5', '8'] }, { available }).modules,
			['7', '2', '1', '5', '8'],
			'丢掉 50，其余一条不动、顺序照旧'
		)
		// 全部合法 → 一个字都不动，顺序照配置
		assert.deepEqual(
			normalizeConfig({ modules: ['8', '1', '2'] }, { available }).modules,
			['8', '1', '2']
		)
		// 雨量 4 / 51 两台都在设备上时，各自都留着（那可能是两颗不同的传感器）
		const rain = normalizeConfig({ modules: ['4', '51', '1'] }, { available: ['1', '2', '4', '51'] }).modules
		assert.deepEqual(rain, ['4', '51', '1'])
		// 不知道设备（没传 available）时不做过滤，行为跟以前一致
		assert.deepEqual(normalizeConfig({ modules: ['1', '50'] }).modules.slice(0, 2), ['1', '50'])
	})

	test('默认模块：知道设备就取它前 MAX_MODULES 个，出厂表只当兜底', () => {
		// 出厂表是一台特定设备的 id 快照（co2 是 8 号室外机），别的型号上根本不存在 ——
		// 所以只要知道「这台设备有哪几张卡」，默认值就必须按它算。
		const available = availableModuleKeys(READING, { now: NOW })
		assert.ok(available.length > MIN_MODULES)

		const c = normalizeConfig(null, { available })
		assert.deepEqual(c.modules, available.slice(0, MAX_MODULES), '默认 = 设备前十个，顺序跟 dashboard 卡片一致')

		// 设备只有两块：下限补不齐也不许塞它没有的卡（补的是 fromDevice 里剩下的）
		const two = available.slice(0, 2)
		assert.deepEqual(normalizeConfig({ modules: [] }, { available: two }).modules, two)

		// 用户勾过就按他的顺序来 —— 默认值只负责「空的那一次」，补下限仍从设备里补
		const mine = available[available.length - 1]
		assert.equal(normalizeConfig({ modules: [mine] }, { available }).modules[0], mine)

		// 请求层也要吃到这份默认：POST 上去的不能是别的型号的卡片 id
		const req = buildWidgetRequest(null, { deviceId: 'd1', availableModules: available })
		assert.deepEqual(req.modules, available.slice(0, MAX_MODULES))
	})

	test('大卡模块数上限：多出来的被截断，顺序仍然保留', () => {
		const all = availableModuleKeys(READING, { now: NOW })
		const many = all.concat(['ghost1', 'ghost2']) // 模型里不存在，只为超长
		const c = normalizeConfig({ modules: many })
		assert.equal(c.modules.length, MAX_MODULES)
		assert.deepEqual(c.modules.slice(0, 3), all.slice(0, 3))
		// 构建层也挡一次：直接喂超长 moduleKeys，payload 里的模块数不超过 MAX_MODULES
		const p = buildWidgetPayloadV4({
			reading: DEMO_READING,
			history: buildHistory(DEMO_READING, 1750000000000),
			now: 1750000000000,
			moduleKeys: many
		})
		assert.ok(p.modules.length <= MAX_MODULES)
	})

	test('hero 这个概念已经从配置里去掉：老配置里的残留键会被忽略', () => {
		const c = normalizeConfig({ modules: ['1', '8'], hero: '8' })
		assert.equal(c.main, undefined, '配置层不再有 hero')
		assert.deepEqual(c.modules.slice(0, 2), ['1', '8'])
	})

	test('featured 只做形状归一：两侧非空字符串、值里不许带 `.`', () => {
		const c = normalizeConfig({
			featured: {
				outdoor: 'humidity', // 合法
				indoor: '', // 空值
				wind: 'wind.speed', // 带 `.` 的是 uid
				'': 'x', // 空 key
				co2: 3 // 非字符串
			}
		})
		assert.deepEqual(c.featured, { outdoor: 'humidity' })
		assert.deepEqual(normalizeConfig(null).featured, {})
		assert.deepEqual(normalizeConfig({ featured: 'outdoor' }).featured, {})
		assert.deepEqual(normalizeConfig({ featured: ['outdoor'] }).featured, {})
	})

	test('存 / 取 / 重置', () => {
		resetWidgetConfig()
		// parameter 是 v3 的老词汇（五个可突出项之一），跟模块 key `rain` 不是一回事
		saveWidgetConfig({ parameter: 'rainfall', units: { rain: 'in' } })
		const got = getWidgetConfig()
		assert.equal(got.parameter, 'rainfall')
		assert.equal(got.units.rain, 'in')
		resetWidgetConfig()
		assert.equal(getWidgetConfig().parameter, 'temperature')
	})

	test('外观与语言解析', () => {
		assert.equal(resolveAppearance('auto', true), 'dark')
		assert.equal(resolveAppearance('auto', false), 'light')
		assert.equal(resolveAppearance('light', true), 'light')
		// 语言归一成**真实语言码**（服务端口径），不再压成 en / zh 两值
		assert.equal(resolveWidgetLang('auto', 'zh'), 'zh-cn')
		assert.equal(resolveWidgetLang('auto', 'en'), 'en-us')
		assert.equal(resolveWidgetLang('en', 'zh'), 'en-us')
		assert.equal(resolveWidgetLang('zh', 'de'), 'zh-cn')
		// 十种语言原样保留：`/setting/getLanguageList` 里 de / pt / pl 就是两字母
		assert.equal(resolveWidgetLang('auto', 'de'), 'de')
		assert.equal(resolveWidgetLang('auto', 'pt'), 'pt')
		assert.equal(resolveWidgetLang('auto', 'pl'), 'pl')
		assert.equal(resolveWidgetLang('auto', 'zh-cn'), 'zh-cn')
		assert.equal(resolveWidgetLang('auto', 'zh_TW'), 'zh-cn')
		// 脏值 / 空值一律英文
		assert.equal(resolveWidgetLang('auto', ''), 'en-us')
		assert.equal(resolveWidgetLang('auto', undefined), 'en-us')
	})

	test('appLang 传真实语言码 → payload.lang 不再压成 en', () => {
		const cfg = saveWidgetConfig({ lang: 'auto' })
		// App 是德语 / 波兰语 / 葡萄语时，payload.lang 要跟着走（以前一律 'en'）
		assert.equal(toPayloadOptions(cfg, { appLang: 'de' }).lang, 'de')
		assert.equal(toPayloadOptions(cfg, { appLang: 'pt' }).lang, 'pt')
		assert.equal(toPayloadOptions(cfg, { appLang: 'pl' }).lang, 'pl')
		assert.equal(toPayloadOptions(cfg, { appLang: 'zh-cn' }).lang, 'zh-cn')
		// 组件语言显式选过 → 听组件的（这两档只有 en / zh）
		assert.equal(toPayloadOptions({ ...cfg, lang: 'zh' }, { appLang: 'de' }).lang, 'zh-cn')
		assert.equal(toPayloadOptions({ ...cfg, lang: 'en' }, { appLang: 'zh-cn' }).lang, 'en-us')
	})

	test('toPayloadOptions 能直接喂给 buildWidgetPayloadV4', () => {
		const cfg = saveWidgetConfig({ parameter: 'wind', units: { wind: 'mph' }, appearance: 'dark' })
		const opts = toPayloadOptions(cfg, { systemDark: false })
		assert.equal(opts.parameter, 'wind')
		assert.equal(opts.units.wind, 'mph')
		assert.equal(opts.appearance, 'dark')
		assert.deepEqual(opts.moduleKeys, cfg.modules)
		assert.equal(opts.main, undefined, 'hero 概念已经去掉（首块恒为 modules[0]）')

		const pl = buildWidgetPayloadV4({ reading: READING, history: HISTORY, now: NOW, ...opts })
		// 没选读数 → modules[0] 的第一条；主角读数就是 featured[hero]
		assert.equal(pl.selection.featured['1'], 'tempf')
		assert.equal(pl.units.wind, 'mph')
		assert.equal(DEFAULT_CONFIG_.refreshMinutes, 15)
	})

	test('主角读数与 hero 都从 modules[0] + featured 派生（运行与预览同一份规则）', () => {
		const cfg = { modules: ['2', '1', '5'], featured: { '2': 'humidity' } }
		// 配置存语义读数 key（humidity），出口是 dashboard 字段名（humidityin）
		assert.equal(featureUidOfConfig(cfg), '2.humidityin')

		const opts = toPayloadOptions(cfg, {})
		assert.equal(opts.feature, '2.humidityin')
		// hero 不再作为入参传下去：首块恒为 modules[0]
		assert.equal(opts.main, undefined)

		const pl = buildWidgetPayloadV4({ reading: READING, history: HISTORY, now: NOW, lang: 'en', ...opts })
		assert.equal(pl.selection.featured['2'], 'humidityin')
		assert.equal(pl.modules[0].key, '2', 'indoor 排第一，它就是首块')
		assert.equal(readingOf(pl, 'indoor.humidity').value, '48')
	})

	test('没选读数时 feature 为空串，交给构建器的 readings[0] 兜底', () => {
		assert.equal(featureUidOfConfig({ modules: ['2'] }), '')
		const pl = buildWidgetPayloadV4({
			reading: READING,
			history: HISTORY,
			now: NOW,
			lang: 'en',
			...toPayloadOptions({ modules: ['2'] }, {})
		})
		assert.equal(pl.selection.featured['2'], 'tempinf', '没选就是该模块第一条读数')
	})

	test('把 indoor 排第一时主角就是 indoor —— 不会串回 outdoor', () => {
		const cfg = { modules: ['2', '1', '5'], featured: {} }
		const pl = buildWidgetPayloadV4({
			reading: READING,
			history: HISTORY,
			now: NOW,
			lang: 'en',
			...toPayloadOptions(cfg, {})
		})
		assert.equal(pl.selection.featured['2'], 'tempinf')
		assert.equal(pl.modules[0].key, '2')
		assert.equal(readingOf(pl, 'indoor.temperature').value, '23.1')
	})

	test('toPayloadOptions 把 featured 透传下去', () => {
		const opts = toPayloadOptions({ featured: { outdoor: 'humidity' } })
		assert.deepEqual(opts.featured, { outdoor: 'humidity' })
		const pl = buildWidgetPayloadV4({ reading: READING, history: HISTORY, now: NOW, ...opts })
		assert.deepEqual(pl.selection.featured, { 1: 'humidity' })
	})

	test('appearance=auto 靠 systemDark 判深浅，漏传就是亮色', () => {
		const cfg = { appearance: 'auto' }
		assert.equal(toPayloadOptions(cfg, { systemDark: true }).appearance, 'dark')
		assert.equal(toPayloadOptions(cfg, { systemDark: false }).appearance, 'light')
		// 调用方漏传会被当成亮色 —— 这是首页接线时真实踩过的坑
		assert.equal(toPayloadOptions(cfg).appearance, 'light')
	})

	test('数据源带了单位制时盖掉设置里的那一份', () => {
		const cfg = { units: { temperature: 'C', wind: 'km/h', rain: 'mm', pressure: 'hPa' } }
		const opts = toPayloadOptions(cfg, { units: { temperature: 'F', wind: 'mph', rain: 'in', pressure: 'inHg' } })
		assert.equal(opts.units.temperature, 'F')
		// 没带就还是用设置里的
		assert.equal(toPayloadOptions(cfg, {}).units.temperature, 'C')
	})
})

// ---------------------------------------------------------------------------
// 平台门控与 payload 桥接
//
// 它们决定「要不要真的去调原生」——判错了是静默不生效，比崩溃更难查。
// ---------------------------------------------------------------------------
describe('平台门控', () => {
	test('iOS 上识别为可写平台', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		const { sync } = await loadModules(true)
		assert.equal(sync.isIosApp(), true)
		assert.equal(sync.isAndroidApp(), false)
		assert.equal(sync.isWidgetPlatform(), true)
	})

	test('Android 上识别为可写平台', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'android' }) })
		const { sync } = await loadModules(true)
		assert.equal(sync.isAndroidApp(), true)
		assert.equal(sync.isIosApp(), false)
		assert.equal(sync.isWidgetPlatform(), true)
	})

	test('其它平台一律不认，避免误报成功', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'h5' }) })
		const { sync } = await loadModules(true)
		assert.equal(sync.isWidgetPlatform(), false)
	})

	test('非 App 构建：条件编译把整段剥掉，永远是 false', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		const { sync } = await loadModules(false)
		assert.equal(sync.isIosApp(), false)
		assert.equal(sync.isWidgetPlatform(), false)
	})
})

describe('payload 桥接', () => {
	const payload = { schemaVersion: 4, selection: { feature: 'outdoor.temperature' } }

	test('写入成功时透传插件返回值', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		const { sync } = await loadModules(true, { pushWidgetData: () => ({ success: true, message: 'ok' }) })
		const res = sync.syncWidgetPayload(payload)
		assert.equal(res.success, true)
		assert.equal(res.message, 'ok')
	})

	test('传给插件的是可解析的 JSON', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'android' }) })
		let received = ''
		const { sync } = await loadModules(true, {
			pushWidgetData: (json) => {
				received = json
				return { success: true, message: 'ok' }
			}
		})
		sync.syncWidgetPayload(payload)
		const out = JSON.parse(received)
		// 原 payload 的键一个不少
		assert.deepEqual(out.selection, payload.selection)
		assert.equal(out.schemaVersion, 4)
		// 另外会挂上自拉取段，见「原生自拉取」
		assert.ok(out.fetch && typeof out.fetch === 'object', '写盘时必须带 fetch 段')
	})

	test('插件抛异常时被接住，返回可读错误而不是崩页', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		const { sync } = await loadModules(true, {
			pushWidgetData: () => {
				throw new Error('基座未包含 ecowitt-widget 插件')
			}
		})
		const res = sync.syncWidgetPayload(payload)
		assert.equal(res.success, false)
		assert.ok(res.message.indexOf('基座未包含') >= 0, res.message)
	})

	test('非 App 平台返回明确提示，不假装成功', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'h5' }) })
		const { sync } = await loadModules(false)
		const res = sync.syncWidgetPayload(payload)
		assert.equal(res.success, false)
		assert.ok(res.message && res.message.length > 0, '必须给出可读原因')
	})
})

// ---------------------------------------------------------------------------
// dashboard 适配层：接口信封 → 信封袋
//
// 这里锁的是「后端给什么就显示什么」：单位不换算、变化量与极值不重算、
// 时间由 last_update 反推。任何一条失守，桌面上就是错数字。
// ---------------------------------------------------------------------------

describe('dashboard 适配层', () => {
	const DASH = {
		device_name: 'Backyard',
		last_update: 120,
		list: [
			{
				id: 1,
				data: {
					tempf: { value: '70.5', unit: '°F' },
					tempf_increment: { value: '-1.2', unit: '°F', symbol: -1 },
					max_daily_tempf: { value: '73.4', unit: '°F', time: '14:02' },
					min_daily_tempf: { value: '61.0', unit: '°F', time: '05:41' },
					humidity: { value: '62', unit: '%' },
					max_daily_humidity: { value: '78', unit: '%', time: '06:10' },
					min_daily_humidity: { value: '51', unit: '%', time: '15:20' },
					drew_temp: { value: '56.6', unit: '°F' },
					vpd: { value: '0.94', unit: 'kPa' },
					sendible_temp: { value: '70.9', unit: '°F' }
				}
			},
			{
				id: 4,
				data: {
					rainratein: { value: '0.02', unit: 'in/h' },
					dailyrainin: { value: '0.17', unit: 'in' },
					srain_piezo: { value: 1 }
				}
			},
			{ id: 5, data: { baromrelin: { value: '29.92', unit: 'inHg' } } }
		]
	}

	const snap = snapshotFromDashboard(DASH, { now: NOW })
	const payload = () =>
		buildWidgetPayloadV4({
			reading: snap.reading,
			history: snap.history,
			units: snap.units,
			connected: snap.connected,
			source: 'station',
			appearance: 'dark',
			lang: 'en',
			now: NOW
		})

	test('模块 key 就是 dashboard 卡片 id 的字符串形式（溯源即匹配）', () => {
		const named = snapshotFromDashboard(
			{
				device_name: 'X',
				last_update: 10,
				list: [
					{ id: 1, title: '室外', data: { tempf: { value: '21.4', unit: '°C' } } },
					{ id: 5, title: '风', data: { windspeedmph: { value: '8.2', unit: 'km/h' } } },
					{
						id: 4,
						title: '雨',
						data: { rainratein: { value: '0.4', unit: 'mm/h' }, dailyrainin: { value: '2.4', unit: 'mm' } }
					}
				]
			},
			{ now: NOW }
		)
		const pl = buildWidgetPayloadV4({ reading: named.reading, units: named.units, lang: 'en', now: NOW })
		const idOf = (key) => (moduleOf(pl, key) || {}).key
		assert.equal(idOf('outdoor'), '1')
		assert.equal(idOf('wind'), '5')
		// 一张卡出两个模块：翻斗和压电共用 dash-rain 的那张卡，key 相同是对的
		assert.equal(idOf('rain'), '4')
		// 出口的 key 是 id 的**字符串**形式，不是数字、也不是语义名
		assert.deepEqual(pl.modules.map((m) => m.key), ['1', '5', '4'])
	})

	test('reading 就是投影后的信封袋（不是一层改名）', () => {
		assert.deepEqual(Object.keys(snap.reading).sort(), [
			'cards',
			'connected',
			'envelopes',
			'moduleIds',
			'moduleInstances',
			'moduleOrder',
			'moduleTitles',
			'nodes',
			'observedAt',
			'owners',
			'rainState',
			'readingTitles',
			'stationName',
			'units'
		])
		// 信封 key 就是 dashboard 的 key
		assert.deepEqual(snap.reading.envelopes.tempf, { text: '70.5', unit: '°F', raw: 70.5 })
		assert.equal(snap.reading.stationName, 'Backyard')
	})

	test('观测时间由 last_update 反推，不再是 Date.now()', () => {
		assert.equal(snap.reading.observedAt, NOW - 120 * 1000)
	})

	test('单位制从信封读出来', () => {
		assert.equal(snap.units.temperature, 'F')
		assert.equal(snap.units.rain, 'in')
		assert.equal(snap.units.pressure, 'inHg')
	})

	test('后端给的数值与单位直通，前端不再换算', () => {
		const temp = readingOf(payload(), 'outdoor.temperature')
		assert.equal(temp.value, '70.5')
		assert.equal(temp.unit, '°F')
	})

	test('变化量与极值用后端的，不按历史重算', () => {
		const temp = readingOf(payload(), 'outdoor.temperature')
		// 后端给 `-1.2`，方向不另给字段
		assert.deepEqual(temp.delta, { value: '-1.2' })
		assert.deepEqual(temp.peak, {
			max: { value: '73.4', time: '14:02' },
			min: { value: '61.0', time: '05:41' }
		})
	})

	test('雨状态码原样下发，客户端不翻文案', () => {
		assert.equal(snap.reading.rainState, 'raining')
		assert.equal(readingOf(payload(), 'rain.rate').state, 'raining')
	})

	test('体感读数走 dashboard 信封（sendible_temp / apparent_temp），VPD 排最后', () => {
		const outdoor = moduleOf(payload(), 'outdoor')
		// 这份 fixture 只有 sendible_temp、没有 apparent_temp → 没上报的那条不出现
		assert.deepEqual(keysOfModule(outdoor), [
			'temperature', 'humidity', 'dewPoint', 'sensibleTemp', 'vpd'
		])
		// 值 / 单位直通，不编数
		const sensible = readingOf(payload(), 'outdoor.sensibleTemp')
		assert.equal(sensible.value, '70.9')
		assert.equal(sensible.unit, '°F')
	})

	test('缺测字段不编数：没有风速就没有 wind 模块', () => {
		const p = payload()
		assert.equal(moduleOf(p, 'wind'), undefined)
		// 有数据的模块照常出
		assert.ok(moduleOf(p, 'outdoor'))
		// 没上报的信封连键都没有，不是 0
		assert.equal(snap.reading.envelopes.rainratein.text, '0.02')
		assert.equal(snap.reading.envelopes.windspeedmph, undefined)
	})

	test('last_update = -1 视为未连接，不冒充在线', () => {
		const off = snapshotFromDashboard({ ...DASH, last_update: -1 }, { now: NOW })
		assert.equal(off.connected, false)
		assert.equal(off.reading.observedAt, null)
		const p = buildWidgetPayloadV4({ reading: off.reading, units: off.units, connected: off.connected, source: 'station', lang: 'en', now: NOW })
		assert.equal(p.status.text, 'offline')
	})

	test('空数据返回 reading = null，让上层走「未连接」而不是空壳卡片', () => {
		assert.equal(snapshotFromDashboard({ list: [], last_update: -1 }, { now: NOW }).reading, null)
		assert.equal(snapshotFromDashboard(null, { now: NOW }).reading, null)
	})

	test('模块名取 dashboard 卡片的标题，后端没给才用内置文案', () => {
		const titled = snapshotFromDashboard(
			{
				device_name: 'X',
				last_update: 10,
				list: [
					{ id: 1, title: '室外温湿度', title_custom: '', data: { tempf: { value: '70.5', unit: '°F' } } },
					{ id: 5, title: '风速风向', title_custom: '', data: { windspeedmph: { value: '14.8', unit: 'mph' } } }
				]
			},
			{ now: NOW }
		)
		assert.equal(titled.reading.moduleTitles.outdoor, '室外温湿度')
		assert.equal(titled.reading.moduleTitles.wind, '风速风向')

		const pl = buildWidgetPayloadV4({
			reading: titled.reading,
			units: titled.units,
			lang: 'en',
			now: NOW
		})
		assert.equal(moduleLabelOf(pl, 'outdoor'), '室外温湿度', '模块名必须跟后端走')
		assert.equal(moduleLabelOf(pl, 'wind'), '风速风向')

		// 后端没给标题的模块（样例数据没有 moduleTitles）退回内置英文
		const fallback = buildWidgetPayloadV4({ reading: READING, history: HISTORY, now: NOW, lang: 'en' })
		assert.equal(moduleLabelOf(fallback, 'outdoor'), 'Outdoor')
	})

	test('卡片 title 与 title_custom 同时存在时以 title 为准（改名写回的是 title）', () => {
		const renamed = snapshotFromDashboard(
			{
				device_name: 'X',
				last_update: 10,
				list: [
					{
						id: 1,
						title: '后山室外',
						title_custom: '室外温湿度',
						data: { tempf: { title: '气温', value: '21.4', unit: '°C' } }
					}
				]
			},
			{ now: NOW }
		)
		assert.equal(renamed.reading.moduleTitles.outdoor, '后山室外')
	})

	test('读数名取信封的 title，后端叫什么就显示什么', () => {
		const named = snapshotFromDashboard(
			{
				device_name: 'X',
				last_update: 10,
				list: [
					{
						id: 1,
						title: '室外',
						data: {
							tempf: { title: '气温', value: '70.5', unit: '°F' },
							humidity: { title: '相对湿度', value: '62', unit: '%' },
							drew_temp: { title: '露点温度', value: '56.6', unit: '°F' }
						}
					}
				]
			},
			{ now: NOW }
		)
		// 键是 dashboard 字段名，不是 uid
		assert.equal(named.reading.readingTitles.tempf, '气温')
		assert.equal(named.reading.readingTitles.drew_temp, '露点温度')

		const pl = buildWidgetPayloadV4({ reading: named.reading, units: named.units, lang: 'en', now: NOW })
		assert.equal(readingOf(pl, 'outdoor.temperature').label, '气温')
		assert.equal(readingOf(pl, 'outdoor.humidity').label, '相对湿度')
		assert.equal(readingOf(pl, 'outdoor.dewPoint').label, '露点温度')
		// 后端没给 title 的读数名 → 空，不用内置英文兜（名字只认接口）
		const bare = { ...READING, readingTitles: {} }
		assert.equal(
			buildWidgetPayloadV4({ reading: bare, history: HISTORY, now: NOW, lang: 'en' }).modules[0].readings[0].label,
			''
		)
	})

	test('模块顺序跟 dashboard 卡片返回的先后', () => {
		const dash = snapshotFromDashboard(
			{
				device_name: 'X',
				last_update: 10,
				list: [
					{ id: 4, title: '雨量', data: { rainratein: { value: '0.02', unit: 'mm/h' } } },
					{ id: 5, title: '风', data: { windspeedmph: { value: '14.8', unit: 'km/h' } } },
					{ id: 1, title: '室外', data: { tempf: { value: '21.4', unit: '°C' } } }
				]
			},
			{ now: NOW }
		)
		// 模板只有一个 `rain`，标题取这张卡的 title
		assert.equal(dash.reading.moduleTitles.rain, '雨量')

		const pl = buildWidgetPayloadV4({ reading: dash.reading, units: dash.units, lang: 'en', now: NOW })
		// 出口的 key 是卡片 id：顺序仍按卡片先后（4 → 5 → 1）
		assert.deepEqual(pl.modules.map((m) => m.key), ['4', '5', '1'])
		assert.deepEqual(pl.modules.map(keyOf), ['rain', 'wind', 'outdoor'])
		// 模块名取卡片标题（后端已按用户语言返回）
		assert.deepEqual(pl.modules.map((m) => m.label), ['雨量', '风', '室外'])
	})
})

// ---------------------------------------------------------------------------
// 历史序列：复用 graph 页的 /graph/data（mode=5）
// ---------------------------------------------------------------------------

describe('graph 历史适配', () => {
	const GRAPH = {
		title_arr: ['Temperature', 'Humidity'],
		units: ['°F', '%'],
		times: ['12:00', '13:00', '14:00'],
		dates: ['2026-02-19 12:00:00', '2026-02-19 13:00:00', '2026-02-19 14:00:00'],
		list: {
			tempf: [70.1, 70.3, 70.5],
			humidity: [62, 61, 60]
		}
	}
	const at = (h) => new Date(2026, 1, 19, h, 0, 0).getTime()

	test('序列 key 原样当键（就是 dashboard 字段名），时间从 dates 解析成毫秒', () => {
		const history = historyFromGraph(GRAPH, { now: NOW })
		assert.deepEqual(history.tempf.points, [
			[at(12), 70.1],
			[at(13), 70.3],
			[at(14), 70.5]
		])
		assert.deepEqual(history.humidity.points, [
			[at(12), 62],
			[at(13), 61],
			[at(14), 60]
		])
		// 不再有 uid 这一层
		assert.equal(history['outdoor.temperature'], undefined)
	})

	test('缺测点跳过，不把 null 画成断崖也不补 0', () => {
		const history = historyFromGraph(
			{ ...GRAPH, list: { tempf: [70.1, null, 70.5] } },
			{ now: NOW }
		)
		assert.deepEqual(history.tempf.points, [
			[at(12), 70.1],
			[at(14), 70.5]
		])
	})

	test('dates 缺失时按「末点 = now」等距反推，至少要能画出形状', () => {
		const history = historyFromGraph({ list: { tempf: [1, 2, 3] }, times: ['a', 'b', 'c'] }, { now: NOW })
		const points = history.tempf.points
		assert.equal(points.length, 3)
		assert.equal(points[2][0], NOW)
		assert.ok(points[0][0] < points[1][0] && points[1][0] < points[2][0])
	})

	test('点不足两条不出序列，构建器走空图', () => {
		const history = historyFromGraph({ list: { tempf: [70.1] }, dates: ['2026-02-19 12:00:00'] }, { now: NOW })
		assert.equal(history.tempf, undefined)
	})

	test('按 dashboard 字段找回承载它的卡片，拿到 graph_id', () => {
		const list = [
			{ id: 1, graph_id: '1', data: { tempf: { value: '70.5' }, humidity: { value: '62' } } },
			{ id: 4, graph_id: '4', data: { rainratein: { value: '0.02' } } }
		]
		assert.deepEqual(graphTargetOf(list, 'tempf'), { graphId: '1', sourceKey: 'tempf' })
		assert.deepEqual(graphTargetOf(list, 'rainratein'), { graphId: '4', sourceKey: 'rainratein' })
		assert.equal(graphTargetOf(list, 'uv'), null)
		// 读数 uid 不再认（那层改名已经删了）
		assert.equal(graphTargetOf(list, 'outdoor.temperature'), null)
	})
})

// ---------------------------------------------------------------------------
// 原生自拉取：fetch 段 + 数据段合并
//
// 这块跨三端（JS / Swift / Kotlin），任何一处漂移都表现为「桌面不动了」，
// 所以除了形状，还要断言两端原生里的键名和 JS 这份是同一份。
// ---------------------------------------------------------------------------
describe('原生自拉取', () => {
	const BASE = 'https://apitest.ecowitt.net'
	const CONFIG = { modules: ['outdoor', 'indoor'], refreshMinutes: 30, fetchEnabled: true }

	function samplePayload(extra = {}) {
		return {
			schemaVersion: 4,
			lang: 'zh',
			deviceId: 'DEV1',
			theme: { bg: '#141a23' },
			icons: { temperature: 'M4 4h8v8z' },
			labels: { noHistory: '--' },
			// 出口词汇：模块 key 是卡片 id、读数 key 是 dashboard 字段名
			modules: [{ id: 1, key: '1', readings: [{ key: 'tempf', value: '21' }] }],
			selection: { feature: '1.tempf', hero: '1', featured: { 1: 'tempf' } },
			station: 'OUT',
			updated: '16:00',
			updatedShort: '16:00',
			status: { text: 'Online', tone: 'ok' },
			observedAt: 1000,
			...extra
		}
	}

	test('地址是可配的完整请求，设备位置留 {id} 给原生替换', () => {
		setWidgetFetchBase(BASE)
		const segment = buildFetchSegment({
			enabled: true,
			token: 'tk',
			deviceId: 'DEV1',
			userId: '42',
			intervalMinutes: 30,
			payload: samplePayload(),
			config: CONFIG
		})
		assert.equal(segment.enabled, true)
		assert.ok(segment.url.startsWith(BASE + WIDGET_FETCH_PATH + '?'), segment.url)
		// 设备走 query 参数，不是路径段
		assert.ok(segment.url.indexOf('device_id={id}') >= 0, segment.url)
		assert.ok(segment.url.indexOf('user_id=42') >= 0, segment.url)
		// 不传 cfg：配置由 POST /widget/config 存在后端，URL 里再带一份会和它打架
		assert.equal(segment.url.indexOf('cfg='), -1, segment.url)
		assert.equal(segment.authHeader, 'Token')
		assert.equal(segment.authValue, 'tk')
		// 语言单独一个头：服务端按它回模块名 / 读数名。没给语言就是英文
		assert.equal(segment.acceptLanguage, 'en-us')
		assert.equal(segment.timeoutMs, 5000)
		setWidgetFetchBase('')
	})

	test('acceptLanguage：缺省英文，但十种语言不许被压成 en', () => {
		// `/setting/getLanguageList` 就是这十个，其中 de / it / nl / es / cs / fr / pt / pl
		// 本来就只有主语言码 —— 只判 zh/en 的写法会把它们全变成英文桌面
		for (const code of ['en-us', 'zh-cn', 'de', 'it', 'nl', 'es', 'cs', 'fr', 'pt', 'pl']) {
			assert.equal(acceptLanguageOf(code), code)
		}
		// 主语言码补成服务端口径
		assert.equal(acceptLanguageOf('zh'), 'zh-cn')
		assert.equal(acceptLanguageOf('en'), 'en-us')
		// 大小写 / 下划线 / 完整头上写法都归一
		assert.equal(acceptLanguageOf('zh_CN'), 'zh-cn')
		assert.equal(acceptLanguageOf('EN-US'), 'en-us')
		assert.equal(acceptLanguageOf('de-DE,de;q=0.9'), 'de-de')
		// 缺省与脏值一律英文，别让一个奇怪的字符串把桌面语言打乱
		assert.equal(acceptLanguageOf(''), 'en-us')
		assert.equal(acceptLanguageOf(undefined), 'en-us')
		assert.equal(acceptLanguageOf('简体中文'), 'en-us')
	})

	test('自拉取的语言跟 payload 的 lang 走，缺了才退回 App 语言', () => {
		setWidgetFetchBase(BASE)
		const store = new Map([['token', 'tk'], ['user_id', '42'], ['CURRENT_LANG', 'de']])
		const prev = globalThis.uni.getStorageSync
		globalThis.uni.getStorageSync = (k) => (store.has(k) ? store.get(k) : '')
		let de
		let zh
		let fallback
		try {
			// 德语用户：payload 的 lang 已经是 'de'（resolveWidgetLang 归一过的），桌面不能变英文
			de = attachWidgetFetch(samplePayload({ lang: 'de' }), { ...CONFIG })
			// 组件语言显式设成中文
			zh = attachWidgetFetch(samplePayload({ lang: 'zh-cn' }), { ...CONFIG })
			// 老 payload 没有 lang：退回 App 当前语言
			fallback = attachWidgetFetch(samplePayload({ lang: undefined }), { ...CONFIG })
		} finally {
			globalThis.uni.getStorageSync = prev
			setWidgetFetchBase('')
		}
		assert.equal(de.fetch.acceptLanguage, 'de')
		assert.equal(zh.fetch.acceptLanguage, 'zh-cn')
		assert.equal(fallback.fetch.acceptLanguage, 'de')
	})

	test('fetch 段带失败熔断：maxFailures=3，每次写盘 failures 归零', () => {
		setWidgetFetchBase(BASE)
		const segment = buildFetchSegment({
			enabled: true,
			token: 'tk',
			deviceId: 'DEV1',
			userId: '42',
			payload: samplePayload(),
			config: CONFIG
		})
		// 原生按这个数熔断（连续失败几次就不再请求），改它发版 JS 即可
		assert.equal(segment.maxFailures, 3)
		// App 每次写整份 payload 都会把 fetch 段重建 → 计数归零，这就是「App 一进前台自愈」
		assert.equal(segment.failures, 0)
		// 顶栏手动刷新按钮：默认开，显隐与图标都在 token 段，改一个字段就生效
		assert.deepEqual(segment.refreshButton, {
			show: true,
			icon: 'refresh',
			busyIcon: 'spinner',
			busySeconds: 20
		})
		// 手动刷新冷却：连点不能打出连发请求
		// 手动刷新不再有单独的冷却字段：唯一的速度限制是原生的 10 秒并发去重
		assert.equal(segment.manualCooldownSeconds, undefined, '冷却字段已下线')
		assert.equal(segment.refreshButton.show, true)
		setWidgetFetchBase('')
	})

	test('不传 cfg：桌面要哪些模块由 POST /widget/config 存在后端', () => {
		setWidgetFetchBase(BASE)
		const segment = buildFetchSegment({
			enabled: true,
			token: 'tk',
			deviceId: 'DEV1',
			userId: '42',
			payload: samplePayload(),
			config: CONFIG
		})
		const url = new URL(segment.url)
		// 只报「哪台设备」。配置已经通过 POST /widget/config 存到后端，
		// URL 里再带一份的话，两份不同步时桌面会按 URL 那份渲染
		assert.equal(url.searchParams.get('cfg'), null)
		assert.deepEqual([...url.searchParams.keys()].sort(), ['device_id', 'user_id'])
		setWidgetFetchBase('')
	})
	test('没有基址 / 没有登录态 → 关掉，绝不带着空 token 打接口', () => {
		setWidgetFetchBase('')
		const noBase = buildFetchSegment({ enabled: true, token: 'tk', payload: samplePayload(), config: CONFIG })
		assert.equal(noBase.enabled, false)
		assert.equal(noBase.url, '')

		setWidgetFetchBase(BASE)
		const noToken = buildFetchSegment({ enabled: true, token: '', payload: samplePayload(), config: CONFIG })
		assert.equal(noToken.enabled, false)
		setWidgetFetchBase('')
	})

	test('间隔与超时有兜底，脏值不会下发', () => {
		setWidgetFetchBase(BASE)
		const segment = buildFetchSegment({ enabled: true, token: 'tk', payload: samplePayload(), config: CONFIG, intervalMinutes: 0 })
		assert.equal(segment.intervalMinutes, 30)
		// 失败重试间隔与抖动也走 payload：改它们不用重打基座
		assert.equal(segment.retryMinutes, 15)
		assert.equal(segment.jitterSeconds, 120)
		setWidgetFetchBase('')
	})

	test('兜底阈值默认比间隔小 5 分钟，且有下限', () => {
		setWidgetFetchBase(BASE)
		// 30 分钟一拉 → 25 分钟内前台写过盘就跳过（避开边界抖动）
		const normal = buildFetchSegment({ enabled: true, token: 'tk', payload: samplePayload(), config: CONFIG, intervalMinutes: 30 })
		assert.equal(normal.minAgeMinutes, 25)
		// 间隔调得再小，阈值也不低于 5 分钟，否则等于没兜底、纯费电
		const fast = buildFetchSegment({ enabled: true, token: 'tk', payload: samplePayload(), config: CONFIG, intervalMinutes: 2 })
		assert.equal(fast.minAgeMinutes, 5)
		setWidgetFetchBase('')
	})

	test('attachWidgetFetch 整段覆盖，不会累积旧段', () => {
		const stale = samplePayload({ fetch: { enabled: true, url: 'http://old', intervalMinutes: 5 } })
		const next = attachWidgetFetch(stale, { ...CONFIG, fetchEnabled: false })
		assert.equal(next.fetch.enabled, false)
		assert.equal(next.fetch.url, '')
		assert.equal(next.fetch.intervalMinutes, 30)
		// 数据段原样保留
		assert.equal(next.station, 'OUT')
		assert.deepEqual(next.modules, stale.modules)
	})

	test('dataSegmentOf 只摘数据键', () => {
		const segment = dataSegmentOf(samplePayload())
		assert.deepEqual(Object.keys(segment).sort(), [...WIDGET_DATA_KEYS].sort())
		assert.equal(segment.theme, undefined)
		assert.equal(segment.icons, undefined)
	})

	test('mergeDataSegment 只覆盖数据键，token 段一个不动', () => {
		const before = samplePayload()
		const merged = mergeDataSegment(before, {
			station: 'NEW',
			modules: [],
			theme: { bg: '#fff' }, // 数据段里混进了 token 键：必须被丢掉
			icons: {},
			unknownKey: 1
		})
		assert.equal(merged.station, 'NEW')
		assert.deepEqual(merged.modules, [])
		// token 段保持原样
		assert.deepEqual(merged.theme, before.theme)
		assert.deepEqual(merged.icons, before.icons)
		assert.equal(merged.unknownKey, undefined)
	})

	test('数据段里缺的键不会被删，也不会变成 undefined', () => {
		const before = samplePayload()
		const merged = mergeDataSegment(before, { station: 'NEW' })
		assert.equal(merged.status.text, 'Online')
		assert.equal(merged.observedAt, 1000)
		assert.ok(!('deviceId' in merged) === false)
	})

	test('两端原生抄的键名与 WIDGET_DATA_KEYS 一致', async () => {
		// 仓库里是 native/ios-widget + uni_modules 的嵌套布局；
		// CI 的 stage 是扁平布局（Ecowidget/、app-android/ 在根上），两种都要找得到
		const swift = await readNative('EcowittWidget/WidgetFetcher.swift', 'native/ios-widget/EcowittWidget/WidgetFetcher.swift')
		const kotlin = await readNative('app-android/hybrid.kt', 'uni_modules/ecowitt-widget/utssdk/app-android/hybrid.kt')
		WIDGET_DATA_KEYS.forEach((key) => {
			assert.ok(swift.indexOf('"' + key + '"') >= 0, 'WidgetFetcher.swift 缺 ' + key)
			assert.ok(kotlin.indexOf('"' + key + '"') >= 0, 'hybrid.kt 缺 ' + key)
		})
	})

	test('historyUidsOf 只取第一块模块的曲线字段（dashboard 字段名）', () => {
		// 第一块是 indoor → 取 indoor 声明的系列 tempinf
		const payload = samplePayload({
			selection: { featured: {} },
			modules: [
				{ key: 'indoor', readings: [{ key: 'humidity' }] },
				{ key: 'outdoor', readings: [{ key: 'temperature' }] }
			]
		})
		// 声明的系列在前；这块的第一条读数（featured[hero] 缺省 = readings[0]）跟着排第二
		assert.deepEqual(historyUidsOf(payload), ['tempinf', 'humidityin'])
		// 主角（featured[首块]）落在目标模块上 → 声明的系列优先，其次才是它自己的字段
		const same = samplePayload({
			selection: { featured: { outdoor: 'vpd' } },
			modules: [{ key: 'outdoor', readings: [{ key: 'temperature' }] }]
		})
		assert.deepEqual(historyUidsOf(same), ['tempf', 'vpd'])
		// 没有 featured 也没关系 → 落在 modules[0]
		const noFeat = samplePayload({
			selection: { featured: {} },
			modules: [
				{ key: 'wind', readings: [{ key: 'speed' }] },
				{ key: 'outdoor', readings: [{ key: 'temperature' }] }
			]
		})
		assert.deepEqual(historyUidsOf(noFeat), ['windspeedmph'])
		// 空 payload 不炸
		assert.deepEqual(historyUidsOf({}), [])
		assert.deepEqual(historyUidsOf(null), [])
	})
})

// ---------------------------------------------------------------------------
// 接口地址的热更新：改完地址不能等下一次 dashboard 写盘
// ---------------------------------------------------------------------------
describe('自拉取地址热更新', () => {
	const BASE = 'https://apitest.ecowitt.net'
	const NEW_BASE = 'https://tiara-corded-theressa.ngrok-free.dev'

	function sharedPayload(url) {
		return {
			schemaVersion: 4,
			lang: 'en',
			deviceId: 'DEV1',
			modules: [{ key: 'outdoor', readings: [{ key: 'temperature', value: '21' }] }],
			selection: { feature: 'outdoor.temperature', hero: 'outdoor', featured: {} },
			station: 'OUT',
			threshold: 1,
			fetch: { enabled: true, url, deviceId: 'DEV1', intervalMinutes: 15, minAgeMinutes: 10 }
		}
	}

	test('地址变了 → 立刻重写并刷新', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }), getStorageSync: (k) => (k === 'token' ? 'tk' : '') })
		let pushed = ''
		const { sync, fetch } = await loadModules(true, {
			readWidgetData: () => JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}')),
			pushWidgetData: (json) => {
				pushed = json
				return { success: true, message: 'ok' }
			}
		})
		fetch.setWidgetFetchBase(NEW_BASE)
		const res = sync.syncWidgetFetchIfChanged()
		assert.equal(res.applied, true)
		const out = JSON.parse(pushed)
		assert.ok(out.fetch.url.indexOf(NEW_BASE) === 0, out.fetch.url)
		// 数据段原样带走，不是只发个 fetch 段
		assert.equal(out.station, 'OUT')
		assert.deepEqual(out.modules, sharedPayload('').modules)
	})

	test('地址没变 → 不写盘（不制造多余写入、不打扰门控）', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }), getStorageSync: (k) => (k === 'token' ? 'tk' : '') })
		// 共享区的内容用「上一次真正写出去的那份」，才等价于线上情况
		// （手写一个 url 会和构建器拼出来的差 user_id / cfg，永远判成「变了」）
		let shared = JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}'))
		let writes = 0
		const { sync, fetch } = await loadModules(true, {
			readWidgetData: () => shared,
			pushWidgetData: (json) => {
				writes++
				shared = json
				return { success: true, message: 'ok' }
			}
		})
		fetch.setWidgetFetchBase(NEW_BASE)
		assert.equal(sync.syncWidgetFetchIfChanged().applied, true)
		assert.equal(writes, 1)
		// 第二次：地址已经对齐，不该再写
		const res = sync.syncWidgetFetchIfChanged()
		assert.equal(res.applied, false)
		assert.equal(writes, 1)
	})

	test('token 变了 → 共享区那份跟着换（节流 60s，force 跳过）', async () => {
		let token = 'tk-old'
		installUni({
			getSystemInfoSync: () => ({ platform: 'ios' }),
			getStorageSync: (k) => (k === 'token' ? token : (k === 'user_id' ? 'U1' : ''))
		})
		// 共享区那份属于同一个账号（url 里带 user_id=U1），只是 token 旧了
		let shared = JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}&user_id=U1'))
		let writes = 0
		const { sync, fetch } = await loadModules(true, {
			readWidgetData: () => shared,
			pushWidgetData: (json) => {
				writes++
				shared = json
				return { success: true, message: 'ok' }
			}
		})
		fetch.setWidgetFetchBase(BASE)

		// 先强制对齐一次，把节流窗口建立起来
		assert.equal(sync.syncWidgetFetchAuth(true).applied, true)
		assert.equal(writes, 1)
		const first = JSON.parse(shared).fetch
		assert.equal(first.enabled, true, '同账号且 token 齐全 → 自拉取要开着')
		assert.equal(first.authValue, 'tk-old')

		// 服务端换了 token：立刻同步会被节流挡住（App 在前台时组件又不会拉，不必每次都写盘）
		token = 'tk-new'
		assert.equal(sync.syncWidgetFetchAuth().applied, false)
		assert.equal(writes, 1)
		assert.equal(JSON.parse(shared).fetch.authValue, 'tk-old', '节流期间不许写')

		// 切后台 / 冷启动用 force：这一次必须写进去，否则组件带着过期 token 去打接口
		assert.equal(sync.syncWidgetFetchAuth(true).applied, true)
		assert.equal(JSON.parse(shared).fetch.authValue, 'tk-new')
	})

	test('换了账号 → 绝不把新 token 写进旧 payload，直接把自拉取关掉', async () => {
		// 共享区里那份是 A 的（user_id=A），storage 里已经是 B 的登录态
		installUni({
			getSystemInfoSync: () => ({ platform: 'ios' }),
			getStorageSync: (k) => (k === 'token' ? 'tk-B' : (k === 'user_id' ? 'B' : ''))
		})
		let shared = JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}&user_id=A'))
		const { sync, fetch } = await loadModules(true, {
			readWidgetData: () => shared,
			pushWidgetData: (json) => {
				shared = json
				return { success: true, message: 'ok' }
			}
		})
		fetch.setWidgetFetchBase(BASE)

		const res = sync.syncWidgetFetchAuth(true)
		assert.equal(res.applied, true)
		const seg = JSON.parse(shared).fetch
		assert.equal(seg.enabled, false, '账号对不上就不许再拉：那等于拿 B 的凭证去要 A 的设备')
		assert.equal(seg.url, '', '地址要清掉，避免留着旧账号的 user_id')
	})

	test('登出（token 没了）→ 共享区的自拉取被关掉', async () => {
		let token = 'tk'
		installUni({
			getSystemInfoSync: () => ({ platform: 'ios' }),
			getStorageSync: (k) => (k === 'token' ? token : (k === 'user_id' ? 'U1' : ''))
		})
		let shared = JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}&user_id=U1'))
		const { sync, fetch } = await loadModules(true, {
			readWidgetData: () => shared,
			pushWidgetData: (json) => {
				shared = json
				return { success: true, message: 'ok' }
			}
		})
		fetch.setWidgetFetchBase(BASE)
		sync.syncWidgetFetchAuth(true)
		assert.equal(JSON.parse(shared).fetch.enabled, true, '先确认是开着的')

		token = ''
		sync.syncWidgetFetchAuth(true)
		const seg = JSON.parse(shared).fetch
		assert.equal(seg.enabled, false, '没有登录态就不许再打接口')
		assert.equal(seg.authValue, '')
	})

	test('用户回到 App：数据老了才催原生拉，还新就不打扰', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		const NOW = Date.now()
		// 原生插件函数在测试里靠 globalThis 顶替（跟 pushWidgetData 一个套路）
		const calls = []
		globalThis.pullWidgetData = (userInitiated) => {
			calls.push(userInitiated)
			return { success: true, message: 'ok' }
		}
		let shared = ''
		const { sync } = await loadModules(true, { readWidgetData: () => shared })

		// 1) 数据新鲜（5 分钟前）→ 不催
		shared = JSON.stringify({ ...sharedPayload(BASE + '/widget/data?device_id={id}'), observedAt: NOW - 5 * 60 * 1000 })
		assert.deepEqual(sync.pullWidgetDataIfStale().pulled, false)
		assert.equal(calls.length, 0, '数据还新就不该打扰原生')

		// 2) 数据老了（40 分钟前）→ 催一次，且是「用户主动」档
		shared = JSON.stringify({ ...sharedPayload(BASE + '/widget/data?device_id={id}'), observedAt: NOW - 40 * 60 * 1000 })
		assert.deepEqual(sync.pullWidgetDataIfStale().pulled, true)
		assert.deepEqual(calls, [true], 'userInitiated 要传 true，否则会被 minAge 门控挡掉')

		// 3) 没有 observedAt（设备从没上报过）→ 也算老，要催
		shared = JSON.stringify(sharedPayload(BASE + '/widget/data?device_id={id}'))
		assert.deepEqual(sync.pullWidgetDataIfStale().pulled, true)

		// 4) 共享区空 → 安静返回
		shared = ''
		assert.deepEqual(sync.pullWidgetDataIfStale().pulled, false)
		delete globalThis.pullWidgetData
	})

	test('共享区没数据 → 安静返回，不抛异常', async () => {
		installUni({ getSystemInfoSync: () => ({ platform: 'android' }) })
		const { sync } = await loadModules(true, { readWidgetData: () => '' })
		const res = sync.syncWidgetFetchIfChanged()
		assert.equal(res.applied, false)
	})
})

// 联调开关：门控阈值默认 interval−5（最少 10 分钟），验一次太慢
describe('兜底阈值的联调覆盖', () => {
	test('storage 覆盖生效，脏值忽略', async () => {
		const { fetch } = await loadModules(true, {})
		fetch.setWidgetFetchBase('https://a.example.com')
		const base = { enabled: true, token: 'tk', payload: { selection: {}, lang: 'en' }, config: { modules: ['outdoor'] }, intervalMinutes: 30 }
		// 默认 interval−5
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }) })
		assert.equal(fetch.buildFetchSegment(base).minAgeMinutes, 25)
		// 覆盖成 1 分钟（iOS 联调就靠这个，不用等 25 分钟）
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }), getStorageSync: (k) => (k === 'widgetFetchMinAge' ? 1 : '') })
		assert.equal(fetch.buildFetchSegment(base).minAgeMinutes, 1)
		// 脏值 / 越界 → 回默认
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }), getStorageSync: (k) => (k === 'widgetFetchMinAge' ? 'abc' : '') })
		assert.equal(fetch.buildFetchSegment(base).minAgeMinutes, 25)
		installUni({ getSystemInfoSync: () => ({ platform: 'ios' }), getStorageSync: (k) => (k === 'widgetFetchMinAge' ? 999 : '') })
		assert.equal(fetch.buildFetchSegment(base).minAgeMinutes, 25)
	})
})

// 大卡最少 3 块：少了会摊成一条空的横向带子
describe('模块数量下限', () => {
	test('配置不足 3 个时自动补齐', () => {
		assert.ok(MIN_MODULES === 3)
		// 配置层是卡片 id：1 = outdoor、2 = indoor、7 = lightning
		assert.ok(normalizeConfig({ modules: [] }).modules.length >= MIN_MODULES)
		assert.ok(normalizeConfig({ modules: ['1'] }).modules.length >= MIN_MODULES)
		assert.ok(normalizeConfig({ modules: ['1', '2'] }).modules.length >= MIN_MODULES)
		// 用户选的保留在前，缺的从默认模块里补
		const one = normalizeConfig({ modules: ['7'] }).modules
		assert.equal(one[0], '7')
		assert.ok(one.length >= MIN_MODULES)
		// 正常数量不受影响（卡片 id：1/2/5/4/6）
		const five = normalizeConfig({ modules: ['1', '2', '5', '4', '6'] }).modules
		assert.equal(five.length, 5)
		// 上限仍然生效
		const all = normalizeConfig({ modules: availableModuleKeys(READING, { now: NOW }) }).modules
		assert.equal(all.length, MAX_MODULES)
	})
})


// 多通道：主角读数也是「出口前按通道展开」的一处，漏了就是静默回落到 readings[0]
describe('多通道：feature 在出口前展开成 dashboard 字段名', () => {
	const reading = () =>
		projectDashboard(
			{
				last_update: 5,
				list: [
					{
						id: 17,
						title: 'T&H 1',
						data: {
							temp1f: { value: '21.5', unit: '°C' },
							humidity1: { value: '62', unit: '%' }
						}
					}
				]
			},
			{ now: NOW }
		)

	test('语义名 feature → 卡片 id + 本通道字段', () => {
		const p = buildWidgetPayloadV4({ reading: reading(), now: NOW, feature: 'temp-humi.humidity' })
		assert.deepEqual(p.selection.featured, { 17: 'humidity1' })
	})

	test('已经是出口形态的 feature 原样保留', () => {
		const p = buildWidgetPayloadV4({ reading: reading(), now: NOW, feature: '17.humidity1' })
		assert.deepEqual(p.selection.featured, { 17: 'humidity1' })
	})
})


// readingStyles 是多通道最容易漏的一处：原生拿出口的 `模块key.读数key` 查表，
// 留着 `{ch}` 字面量就是整张表查不到，图标 / 配色 / 视觉件全回落默认值
describe('多通道：readingStyles 的 key 也按通道展开', () => {
	const p = buildWidgetPayloadV4({
		reading: projectDashboard(
			{
				last_update: 5,
				list: [
					{
						id: 25,
						title: 'Soil 1',
						data: {
							soilmoisture1: { value: '33', unit: '%' },
							soilad1: { value: '120', unit: 'µS/cm' }
						}
					},
					{
						id: 17,
						title: 'T&H 1',
						data: {
							temp1f: { value: '21.5', unit: '°C' },
							humidity1: { value: '62', unit: '%' }
						}
					}
				]
			},
			{ now: NOW }
		),
		now: NOW
	})

	test('key 是 dashboard 字段名，没有 {ch} 残留', () => {
		const keys = Object.keys(p.readingStyles)
		assert.ok(keys.includes('25.soilmoisture1'), '找得到 25.soilmoisture1')
		assert.ok(keys.includes('17.humidity1'), '找得到 17.humidity1')
		assert.ok(
			keys.every((k) => k.indexOf('{ch}') < 0),
			'不该有 {ch} 字面量'
		)
	})

	test('视觉件声明跟着展开后的 key 走', () => {
		assert.equal(p.readingStyles['25.soilmoisture1'].kind, 'ring')
		assert.equal(p.readingStyles['25.soilmoisture1'].icon, 'soil')
		assert.equal(p.readingStyles['17.humidity1'].kind, 'ring')
	})
})



// 配置上报：只有 modules + featured 两项，但 **featured 必须写全**（默认读数也要发）
describe('配置上报 /widget/config', () => {
	test('featured 的词汇能一来一回：上报是字段名，读回来是语义 key', () => {
		// 设置页的读数选择器比的是**语义 key**（`level`），后端存的是 **dashboard 字段名**
		// （`co2in`）。少了反向换算，拉回来的配置一律对不上 → 选项全显示成第一条。
		const cfg = {
			modules: ['50', '10', '4', '8', '1'],
			featured: { 50: 'level', 10: 'aqi', 4: 'hourly', 8: 'level', 1: 'temperature' }
		}
		const wire = toWireConfig(cfg)
		// 发上去的是字段名
		assert.equal(wire.featured['50'], 'co2in')
		assert.equal(wire.featured['10'], 'pm10_real_time_aqi_co2')
		assert.equal(wire.featured['4'], 'hourly', '派生读数没有信封，原样发')
		assert.equal(wire.featured['8'], 'co2')

		// 读回来必须还原成语义 key
		assert.deepEqual(fromWireFeatured(wire.featured), cfg.featured)

		// 后端给了我们不认识的字段名 → 丢掉，让它走 readings[0] 兜底
		assert.deepEqual(fromWireFeatured({ 50: 'nonsense_field', 10: 'aqi' }), { 10: 'aqi' })
	})

	test('只发 modules + featured + readings 三项', () => {
		const wire = toWireConfig(null)
		assert.deepEqual(Object.keys(wire).sort(), [...WIRE_PARAM_KEYS].sort())
		assert.deepEqual([...WIRE_PARAM_KEYS].sort(), ['featured', 'modules', 'readings'])
		assert.ok(wire.modules.every((id) => /^\d+$/.test(id)), 'modules 必须是卡片 id')
	})

	test('readings：每个模块下拉里能选的字段，按声明顺序（派生读数不算）', () => {
		const wire = toWireConfig({ modules: ['1', '4', '5', '8', '9', '17', '62'] })
		// 室外是四条并列读数，顺序照规则表
		assert.deepEqual(wire.readings['1'], ['tempf', 'humidity', 'drew_temp', 'sendible_temp', 'apparent_temp', 'vpd'])
		// 雨量：只有 rate / daily 两项可选（hourly / day24 / week 是曲线求和的派生读数，不给选）
		assert.deepEqual(wire.readings['4'], ['rainratein', 'dailyrainin'])
		assert.deepEqual(wire.readings['5'], ['windspeedmph', 'windgustmph', 'winddir'])
		// CO₂ 的 threshold 常量行已删：只剩 level / avg24
		assert.deepEqual(wire.readings['8'], ['co2', 'co2_24h'])
		// co2-pm 二选一按 variants 顺序去重合并（aqi 在前，pm25 两条只留一次）
		assert.deepEqual(wire.readings['9'], ['pm25_real_time_aqi_co2', 'pm25_co2'])
		// 多通道按卡片 id 展开
		assert.deepEqual(wire.readings['17'], ['temp1f', 'humidity1'])
		assert.deepEqual(wire.readings['62'], ['soilmoisture9', 'soilad9'])
		// 没勾进大卡的模块不进 readings
		assert.equal(wire.readings['2'], undefined)
	})

	test('featured 覆盖每一个勾选的模块（用户没挑的用默认读数）', () => {
		const wire = toWireConfig({ modules: ['1', '2', '5'] })
		assert.deepEqual(Object.keys(wire.featured).sort(), ['1', '2', '5'].sort())
		// 室外默认温度、室内默认温度、风速
		assert.equal(wire.featured['1'], 'tempf')
		assert.equal(wire.featured['2'], 'tempinf')
		assert.equal(wire.featured['5'], 'windspeedmph')
	})

	test('用户挑过的读数覆盖默认值', () => {
		const wire = toWireConfig({ modules: ['1'], featured: { 1: 'humidity' } })
		assert.equal(wire.featured['1'], 'humidity')
	})

	test('多通道：默认读数也按通道展开', () => {
		const wire = toWireConfig({ modules: ['17', '62'] })
		assert.equal(wire.featured['17'], 'temp1f', '17 号卡是通道 1')
		assert.equal(wire.featured['62'], 'soilmoisture9', 'soil 62–69 是 9–16')
	})

	test('没勾进大卡的模块不进 featured', () => {
		const wire = toWireConfig({ modules: ['1'], featured: { 17: 'humidity' } })
		assert.equal(wire.featured['17'], undefined)
	})
})

// ---------------------------------------------------------------------------
// 熔断占位态：stalePayloadOf
//
// 原生自拉取连续失败到上限之后，桌面不能继续显示上一份数据（时间戳、数值、曲线全是旧的，
// 用户会以为传感器还在正常上报）。规则在这里定一次，Swift / Kotlin 各抄一份，parity 盯着。
// ---------------------------------------------------------------------------
describe('熔断占位态（stalePayloadOf）', () => {
	const OFFLINE = { value: '-', note: 'Data out of date' }

	/** 带 fetch / offline 段的 payload（buildWidgetPayloadV4 自己不管这两段） */
	const withFetch = (failures, overrides = {}) => ({
		...build(overrides),
		fetch: { failures, maxFailures: 3 },
		offline: OFFLINE
	})

	test('没到上限：一个字都不动，返回同一个对象', () => {
		const p = withFetch(2)
		assert.equal(stalePayloadOf(p), p)
	})

	test('熔断后读数全换成占位符，变化量 / 极值 / 状态一起清', () => {
		const p = stalePayloadOf(withFetch(3))
		assert.ok(p.modules.length > 0)
		p.modules.forEach((m) => {
			m.readings.forEach((r) => {
				assert.equal(r.value, OFFLINE.value)
				assert.equal(r.state, '')
				if (r.delta) assert.equal(r.delta.value, '')
				if (r.peak && r.peak.max) assert.equal(r.peak.max.value, '')
				if (r.peak && r.peak.min) assert.equal(r.peak.min.value, '')
			})
		})
	})

	test('头部时间位换成提示，曲线清空', () => {
		const p = stalePayloadOf(withFetch(3))
		assert.equal(p.updatedShort, OFFLINE.note)
		assert.equal(p.labels.noHistory, OFFLINE.note, '图区不能还写着「历史数据不足」')
		assert.ok(p.modules.every((m) => m.series === null), '不许留一条看着正常的曲线')
	})

	test('站名 / 模块名是身份，不清', () => {
		const src = withFetch(3)
		const p = stalePayloadOf(src)
		assert.equal(p.station, src.station)
		assert.deepEqual(p.modules.map((m) => m.label), src.modules.map((m) => m.label))
	})

	test('老 payload 没有 offline 模板：原样返回', () => {
		const p = { ...build(), fetch: { failures: 9, maxFailures: 3 } }
		delete p.offline
		assert.equal(stalePayloadOf(p), p)
	})

	test('没有 fetch 段（还没接自拉取）：原样返回', () => {
		const p = build()
		assert.equal(stalePayloadOf(p), p)
	})

	test('占位符和文案取自 payload，不在 JS 写死', () => {
		const p = stalePayloadOf({
			...build(),
			fetch: { failures: 3, maxFailures: 3 },
			offline: { value: '—', note: 'Daten veraltet' }
		})
		assert.equal(p.updatedShort, 'Daten veraltet')
		assert.equal(p.modules[0].readings[0].value, '—')
	})

	test('上限由 payload 决定，不是写死 3', () => {
		const p = { ...build(), fetch: { failures: 5, maxFailures: 5 }, offline: OFFLINE }
		assert.equal(stalePayloadOf(p).updatedShort, OFFLINE.note)
		const q = { ...build(), fetch: { failures: 4, maxFailures: 5 }, offline: OFFLINE }
		assert.equal(stalePayloadOf(q), q)
	})
})

// ---------------------------------------------------------------------------
// 刷新之后罗盘不许变线描
//
// 真后端的数据段只给 value，不算 `dial.bearing`。而 `dial` 是「声明 + 参数」两半：
// 声明（kind/icon）来自 payload 一直在，参数（角度）以前只认数据段 → 点一次刷新
// （数据段换成后端那份）风速 / 阵风 / 风向三条罗盘整批走声明的 fallback，
// 用户看到的就是「刷新后图标变了」。角度其实可以从同一模块的 `winddir` 读数推出来。
// ---------------------------------------------------------------------------
describe('视觉件：bearing 可推导（刷新后罗盘不变）', () => {
	/** 风那张卡（id 5），可以按需改数据段 */
	const windPayload = (mutate) => {
		const p = build({ parameter: 'wind' })
		const wind = p.modules.find((m) => m.key === '5')
		mutate(wind)
		return p
	}
	const flatReading = (p, readingKey) => {
		const wind = resolveWidgetModules(p).find((m) => m.key === '5')
		return wind && wind.readings.find((r) => r.key === readingKey)
	}

	test('数据段不带 visual（真后端的形状）：罗盘还在，角度从 winddir 推', () => {
		const p = windPayload((m) => m.readings.forEach((r) => { delete r.visual }))
		const dir = flatReading(p, 'winddir')
		const speed = flatReading(p, 'windspeedmph')
		assert.equal(dir.visual.kind, 'dial')
		assert.equal(speed.visual.kind, 'dial', '风速的指针也靠风向角度，不能降级')
		assert.equal(dir.visual.bearing, 135)
		assert.equal(speed.visual.bearing, 135)
	})

	test('数据段带了完整 visual 就照用（契约：visual-given-wins-over-declaration）', () => {
		const p = windPayload((m) => {
			m.readings.forEach((r) => {
				if (r.key === 'windspeedmph') r.visual = { kind: 'glyph', icon: 'wind' }
			})
		})
		assert.equal(flatReading(p, 'windspeedmph').visual.kind, 'glyph')
	})

	test('数据段给了 bearing 就用它的（后端算好了的情况）', () => {
		const p = windPayload((m) => {
			m.readings.forEach((r) => {
				// 数据段的 bearing 优先于「按 winddir 推」，所以两边都给不同的值来验优先级
				if (r.key === 'winddir') { r.value = '20'; delete r.visual }
				if (r.key === 'windspeedmph') r.visual = { bearing: 300 }
			})
		})
		assert.equal(flatReading(p, 'windspeedmph').visual.bearing, 300)
		assert.equal(flatReading(p, 'winddir').visual.bearing, 20, '风向自己按自己的值转')
	})

	test('模块里没有风向：按声明的 fallback 降级，不留空', () => {
		const p = windPayload((m) => {
			m.readings = m.readings
				.filter((r) => r.key !== 'winddir')
				.map((r) => ({ ...r, visual: undefined }))
		})
		const speed = flatReading(p, 'windspeedmph')
		assert.equal(speed.visual.kind, 'glyph')
		assert.equal(speed.visual.icon, 'wind')
	})

	test('角度读哪条读数由 payload 的 bearingFrom 决定（改它不用重打基座）', () => {
		const p = windPayload((m) => m.readings.forEach((r) => { delete r.visual }))
		// 声明表里改一行：角度改成读阵风那条 —— 不碰任何原生代码
		p.readingStyles['5.windspeedmph'] = { ...p.readingStyles['5.windspeedmph'], bearingFrom: 'windgustmph' }
		const speed = flatReading(p, 'windspeedmph')
		assert.equal(speed.visual.kind, 'dial')
		assert.equal(speed.visual.bearing, Number(flatReading(p, 'windgustmph').value))
	})
})

// ---------------------------------------------------------------------------
// 配置版本号按设备存
//
// 后端配置是 `per device_id` 存的，本地以前只有一个标量 `configVersion`。
// 后果：A 设备保存过几次（本地 6），切到 B（后端版本 1）→ `1 < 6` 直接 return，
// B 的配置永远拉不回来，表现就是「切设备没反应」。
// ---------------------------------------------------------------------------
describe('配置版本号按设备存', () => {
	test('出厂是空表：本地版本 0，后端说了算', () => {
		const cfg = normalizeConfig(null)
		assert.deepEqual(cfg.configVersions, {})
	})

	test('老配置的标量 configVersion 迁到当前设备名下，旧键删掉', () => {
		const cfg = normalizeConfig({ deviceId: 'A', configVersion: 4 })
		assert.deepEqual(cfg.configVersions, { A: 4 })
		assert.equal('configVersion' in cfg, false, '迁移完不许留着第二个来源')
	})

	test('每台设备各存一格，互不影响', () => {
		const cfg = normalizeConfig({ deviceId: 'A', configVersions: { A: 4, B: 1 } })
		assert.equal(cfg.configVersions.A, 4)
		assert.equal(cfg.configVersions.B, 1)
	})

	test('脏值一律丢掉：非数字 / 0 / 负数 / 不是对象', () => {
		const cfg = normalizeConfig({ deviceId: 'A', configVersions: { A: 'x', B: 0, C: -3 } })
		assert.deepEqual(cfg.configVersions, {})
		assert.deepEqual(normalizeConfig({ configVersions: 'nope' }).configVersions, {})
	})

	test('没有 deviceId 时老标量无处可挂，直接丢掉', () => {
		const cfg = normalizeConfig({ configVersion: 7 })
		assert.deepEqual(cfg.configVersions, {})
	})
})

// ---------------------------------------------------------------------------
// 默认模块 = 这台设备有数据的前 10 个
//
// 后端对一台设备还没有配置（初始化 / 从没保存过）时，配置里那份 `modules` 不该是
// 「上一台设备的清单被过滤后的残渣」，也不该是出厂那张写死 id 表 ——
// 按这台设备的 dashboard 顺序取前 10 个，不支持的顺位顶上。
// 判断「这份清单是谁定的」靠 `modulesSource`，不靠「是不是等于出厂表」去猜。
// ---------------------------------------------------------------------------
describe('默认模块：设备前 10 个', () => {
	const DEVICE = ['1', '2', '3', '4', '5', '6', '8', '9', '10', '11', '51', '62']

	test('没人认领（default）时按设备重铺，取满 10 个', () => {
		const cfg = normalizeConfig({ modules: ['1', '2'] }, { available: DEVICE, resetModules: true })
		assert.deepEqual(cfg.modules, DEVICE.slice(0, 10))
	})

	test('旧清单里全是这台设备没有的号：照样铺满 10 个', () => {
		const cfg = normalizeConfig({ modules: ['50', '99'] }, { available: DEVICE, resetModules: true })
		assert.deepEqual(cfg.modules, DEVICE.slice(0, 10))
	})

	test('设备可用不足 10 个：按实际数量给，不编', () => {
		const cfg = normalizeConfig({}, { available: ['1', '2', '5'], resetModules: true })
		assert.deepEqual(cfg.modules, ['1', '2', '5'])
	})

	test('后端定的那份只过滤，不补齐', () => {
		const cfg = normalizeConfig({ modules: ['1', '2', '5'], modulesSource: 'remote' }, { available: DEVICE })
		assert.deepEqual(cfg.modules, ['1', '2', '5'])
	})

	test('只有两个来源：default / remote，别的值（含老的 user）一律回落 default', () => {
		assert.equal(normalizeConfig({ modulesSource: 'nope' }).modulesSource, 'default')
		assert.equal(normalizeConfig({ modulesSource: 'user' }).modulesSource, 'default')
		assert.equal(normalizeConfig({ modulesSource: 'remote' }).modulesSource, 'remote')
	})
})

// ---------------------------------------------------------------------------
// 脏位：本地改过、POST 还没确认的设备
//
// 版本号完全归后端（本地不自增），所以「刚保存完、后端还没落库」那一小段只能靠这一位
// 挡住远端覆盖。POST 成功才清；一直失败就一直留着，下次进页面补推。
// ---------------------------------------------------------------------------
describe('configDirty：还没确认上报的设备', () => {
	test('出厂是空表', () => {
		assert.deepEqual(normalizeConfig(null).configDirty, {})
	})

	test('只留 true，false / 脏值丢掉', () => {
		const cfg = normalizeConfig({ configDirty: { A: true, B: false, C: 'x', D: 0 } })
		assert.deepEqual(cfg.configDirty, { A: true })
	})

	test('不是对象就当空表', () => {
		assert.deepEqual(normalizeConfig({ configDirty: 'nope' }).configDirty, {})
		assert.deepEqual(normalizeConfig({ configDirty: [1, 2] }).configDirty, {})
	})

	test('按设备各存一格，跟版本号互不影响', () => {
		const cfg = normalizeConfig({
			configVersions: { A: 3 },
			configDirty: { B: true }
		})
		assert.deepEqual(cfg.configVersions, { A: 3 })
		assert.deepEqual(cfg.configDirty, { B: true })
	})
})
