// 单元测试：小组件契约层（规则表 + 提交参数 + 按参数裁剪 dashboard）
//
// 锁的是「参数说什么、规则怎么认」这三件事：
//   1. 参数形状稳定（键名就是接口键名，改了后端要跟着改）
//   2. 模块靠 dashboard 组件 id 认，id 认不出才退回锚点信封
//   3. 规则表和首页的 id 表 / source 的锚点表不许分叉
//
// 跑法：node --test tests/widget-filter.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-filter')

globalThis.uni = {
	getStorageSync: () => '',
	setStorageSync: () => {},
	removeStorageSync: () => {}
}

/** 所有相对 import 都拍平到同一个目录：'./x.js' / '../js/x.js' / './spec/x.js' → './x.mjs' */
const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g

const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'runtime'],
	['common/widget', 'build'],
	['common/widget', 'request'],
	['common/widget/spec', 'widget-spec'],
	// 首页的 id → 组件表：小组件的 id 表不许凭空造，得在它里面
	['pages/index', 'config', 'index-config']
]

/** 这个测试在 node 里跑，插件 import 和 App-only 块要剥掉（等价于非 App 平台那一套） */
const stripAppOnly = (text) => text.replace(/^\s*\/\/ #ifdef APP-PLUS[\s\S]*?\/\/ #endif\r?\n/gm, '')

await mkdir(buildDir, { recursive: true })
for (const [dir, name, out] of FILES) {
	const source = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	const out2 = stripAppOnly(source).replace(FLATTEN, "from './$1.mjs'")
	await writeFile(path.join(buildDir, `${out || name}.mjs`), out2, 'utf8')
}
const toUrl = (name) => 'file://' + path.join(buildDir, name).replace(/\\/g, '/')

const { buildWidgetRequest, WIDGET_REQUEST_VERSION, filterDashboard, modulesOfCard, wireReadingFields } = await import(
	toUrl('request.mjs')
)
const { WIDGET_SPEC, modulesOfDashId, componentOfId, modulesOfComponent } = await import(toUrl('widget-spec.mjs'))
const payloadMod = await import(toUrl('payload.mjs'))
const { snapshotFromDashboard } = await import(toUrl('build.mjs'))
const { componentList } = await import(toUrl('index-config.mjs'))

test.after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

/** 一张卡片：id 决定它是什么模块 */
const card = (id, title, data) => ({ id, title, graph_id: 'g-' + id, data })

/** 一个组件声明的全部读数（readings + variants 二选一） */
const declsOfEntry = (entry) =>
	(entry.readings || []).concat(...(entry.variants || []).map((variant) => variant.readings || []))

/**
 * 一个组件认识的**槽位名**（读数声明里的 `slot` + 模块的 `series`）。
 *
 * `present` / `variants.when` 现在两种写法都收：字段名（大多数组件），或者槽位名
 * （逐卡实例的模板 —— co2 的 `level`、co2-pm 的 `aqi`）。写死字段名的话，
 * 一个模板八张卡就不可能同时对。
 */
function slotNamesOf(entry) {
	const out = new Set()
	declsOfEntry(entry).forEach((decl) => {
		if (decl && decl.slot) out.add(decl.slot)
	})
	if (entry.series) out.add(entry.series)
	return out
}

/**
 * 一个组件声明能产出的**全部 dashboard 字段**。
 *
 * 槽位读数（rain 的 `rate`）本身没有 field，字段在 `fieldsByCardId` 里按卡片 id 分开，
 * 所以要把每张卡的映射都摊开算进去。
 */
function declaredFieldsOf(entry) {
	const fields = new Set()
	declsOfEntry(entry).forEach((decl) => {
		if (decl.field) fields.add(decl.field)
		if (!decl.slot || !entry.fieldsByCardId) return
		Object.keys(entry.fieldsByCardId).forEach((id) => {
			const field = entry.fieldsByCardId[id][decl.slot]
			if (field) fields.add(field)
		})
	})
	return fields
}

/** 户外(1) / 室内(2) / 风(5) / 气压(6) / 电池(49) */
function dashboardFixture() {
	return {
		device_name: 'Backyard',
		last_update: 120,
		list: [
			card(1, 'Outdoor', {
				tempf: { title: 'Outdoor Temperature', value: '21.4', unit: '°C' },
				humidity: { title: 'Outdoor Humidity', value: '63', unit: '%' }
			}),
			card(2, 'Indoor', {
				tempinf: { title: 'Indoor Temperature', value: '23.1', unit: '°C' }
			}),
			card(5, 'Wind', {
				windspeedmph: { title: 'Wind Speed', value: '8.2', unit: 'km/h' }
			}),
			card(6, 'Pressure', {
				baromrelin: { title: 'Relative Pressure', value: '1012.3', unit: 'hPa' }
			}),
			card(49, 'Battery', {
				batt_low: { title: 'Battery', value: '1', unit: '' }
			}),
			// dash-status(74)：spec 里没有这个模块，属于「认不出」的卡片
			card(74, 'Status', {
				last_update: { title: 'Status', value: '0', unit: '' }
			})
		]
	}
}

test('参数：六样东西，不多不少', () => {
	const req = buildWidgetRequest({ modules: ['5', '1'], featured: { '5': 'windgustmph' } }, { deviceId: '284693', appLang: 'zh' })
	assert.deepEqual(Object.keys(req).sort(), ['deviceId', 'feature', 'featured', 'lang', 'modules', 'v'])
	assert.equal(req.v, WIDGET_REQUEST_VERSION)
	assert.equal(req.deviceId, '284693')
	// 语言归一成真实语言码（`resolveWidgetLang` → 服务端口径），不再是 en / zh 两值
	assert.equal(req.lang, 'zh-cn')
	assert.equal(req.feature, '5.windgustmph')
	// 单位 / 曲线窗口 / scope 都是规则或客户端视角，不上线路
	assert.equal(req.units, undefined)
	assert.equal(req.graph, undefined)
	assert.equal(req.scope, undefined)
	// 顺序标志已经删掉：modules 的数组顺序就是展示顺序，不再有第三个开关
	assert.equal(req.order, undefined)
})

test('参数：模块补齐到下限，顺序就是数组顺序', () => {
	// 配置层补齐到 MIN_MODULES(3)，参数带着补齐后的结果 —— 后端不用再补
	assert.deepEqual(buildWidgetRequest({ modules: ['1'] }).modules, ['1', '2', '5'])
	// 用户排的顺序原样带出去；以前那个 order 布尔已经不再需要
	assert.deepEqual(buildWidgetRequest({ modules: ['5', '1', '2'] }).modules, ['5', '1', '2'])
})

test('id：认得单元件 id 与区间 id，认不出给空数组', () => {
	assert.deepEqual(modulesOfDashId(1), ['outdoor'])
	assert.deepEqual(modulesOfDashId('5'), ['wind'])
	// 区间：13-16 是 dash-co2-pm
	assert.deepEqual(modulesOfDashId(13), ['co2Pm'])
	assert.deepEqual(modulesOfDashId('16'), ['co2Pm'])
	// 区间：17-24 是多通道温湿度，规则表已 ready
	assert.deepEqual(modulesOfDashId(17), ['temp-humi'])
	assert.deepEqual(modulesOfDashId(24), ['temp-humi'])
	// 区间：33-40 是温度通道，也已经接上
	assert.deepEqual(modulesOfDashId(33), ['temp-ch'])
	assert.deepEqual(modulesOfDashId(40), ['temp-ch'])
	// 不在任何区间 / 没有对应组件的 id 仍然认不出
	assert.deepEqual(modulesOfDashId(60), [])
	assert.deepEqual(modulesOfDashId(999), [])
	assert.deepEqual(modulesOfDashId(null), [])
})

test('id：翻斗和压电是同一个模板的两个实例，id 分得开', () => {
	// `dash-rain` 只对应一个模块；4 / 51 是它的两次实例化，
	// 具体查哪套字段由卡片的 id 在 spec.fieldsByCardId 里决定
	assert.deepEqual(modulesOfDashId(4), ['rain'])
	assert.deepEqual(modulesOfDashId(51), ['rain'])
})

test('认卡片：只认 id，认不出给空数组', () => {
	// id 说得清楚时不信信封 —— 卡里恰好带别的 key 也不影响
	assert.deepEqual(modulesOfCard(card(5, 'Wind', { tempf: {} })), ['wind'])
	// 没 id / 新 id：认不出。以前还会拿信封猜（锚点表），逐卡实例之后那条路走不通了，
	// 认不出模板就没有字段表、没有读数声明，猜出来也画不了
	assert.deepEqual(modulesOfCard({ title: 'Wind', data: { windspeedmph: {} } }), [])
	assert.deepEqual(modulesOfCard({ id: 999, data: { windspeedmph: {} } }), [])
	assert.deepEqual(modulesOfCard(card(74, 'Status', { status: {} })), [])
	assert.deepEqual(modulesOfCard(null), [])
})

test('裁剪：只留要的卡片，认不出的保留，其它字段原样', () => {
	const data = dashboardFixture()
	const out = filterDashboard(data, buildWidgetRequest({ modules: ['1'] }))
	// Battery(49) 的模块已降到 planned（电池卡是列表结构），所以现在算「认不出」→ 保留；
	// Status(74) spec 里根本没有对应模块 → 也保留
	assert.deepEqual(out.list.map((item) => item.title), ['Outdoor', 'Indoor', 'Wind', 'Battery', 'Status'])
	assert.equal(out.device_name, 'Backyard')
	assert.equal(out.last_update, 120)
	// 不修改入参
	assert.equal(data.list.length, 6)
})

test('裁剪：picker 原样返回（设置页靠它列「设备有哪些模块」）', () => {
	const data = dashboardFixture()
	const out = filterDashboard(data, buildWidgetRequest({ modules: ['1'] }), { scope: 'picker' })
	assert.equal(out, data)
})

test('裁剪 → 拍平：没被选中的模块连信封都不再解析', () => {
	const data = dashboardFixture()
	const filtered = filterDashboard(data, buildWidgetRequest({ modules: ['1'] }))
	const { reading } = snapshotFromDashboard(filtered, { now: 1000000 })
	// 信封 key 就是 dashboard 的 key，没有中间那层改名
	assert.equal(reading.envelopes.tempf.text, '21.4')
	assert.equal(reading.envelopes.windspeedmph.text, '8.2')
	// 气压卡(6)没被选中 → 信封不存在，模块自然不出现
	assert.equal(reading.envelopes.baromrelin, undefined)

	const all = snapshotFromDashboard(data, { now: 1000000 })
	assert.equal(all.reading.envelopes.baromrelin.text, '1012.3')
})

test('裁剪：list 是对象 map 也认（接口两种形状都用过）', () => {
	const data = dashboardFixture()
	const asMap = { ...data, list: { a: data.list[0], b: data.list[3] } }
	const out = filterDashboard(asMap, buildWidgetRequest({ modules: ['1'] }))
	assert.deepEqual(out.list.map((item) => item.title), ['Outdoor'])
})

test('裁剪：没有 list / 没点名模块时原样返回', () => {
	const req = buildWidgetRequest({ modules: ['1'] })
	assert.equal(filterDashboard(null, req), null)
	const noList = { device_name: 'x' }
	assert.equal(filterDashboard(noList, req), noList)
	assert.equal(filterDashboard(dashboardFixture(), { scope: 'desktop', modules: [] }).list.length, 6)
})

test('不许凭空造值：声明里用到的视觉件 / 图标 / 配色 / 单位槽位都必须先登记', () => {
	const { visuals, enums } = WIDGET_SPEC
	const unitSlots = WIDGET_SPEC.units.slots
	const check = (name, reading) => {
		const v = reading.visual
		if (v) {
			assert.ok(visuals[v.kind], `${name}.${reading.key} 用了未登记的视觉件 ${v.kind}`)
			if (v.icon) assert.ok(enums.icons.includes(v.icon), `${name}.${reading.key} 用了未登记的图标 ${v.icon}`)
			if (v.fallback && v.fallback.includes(':')) {
				const icon = v.fallback.split(':')[1]
				assert.ok(enums.icons.includes(icon), `${name}.${reading.key} 的 fallback 图标未登记 ${icon}`)
			}
		}
		if (reading.accent) assert.ok(enums.accents.includes(reading.accent), `${name}.${reading.key} 用了未登记的配色 ${reading.accent}`)
		if (reading.unit && unitSlots[reading.unit] === undefined && reading.unit !== '') {
			assert.fail(`${name}.${reading.key} 用了未登记的单位槽位 ${reading.unit}`)
		}
	}
	Object.keys(WIDGET_SPEC.components).forEach((name) => {
		const entry = WIDGET_SPEC.components[name]
		if (entry.accent) assert.ok(enums.accents.includes(entry.accent), `${name} 用了未登记的配色 ${entry.accent}`)
		if (entry.icon) assert.ok(enums.icons.includes(entry.icon), `${name} 用了未登记的图标 ${entry.icon}`)
		const all = []
		if (entry.readings) all.push(...entry.readings)
		;(entry.variants || []).forEach((v) => all.push(...v.readings))
		all.forEach((reading) => check(name, reading))
	})
	// 每个视觉件都要写明参数怎么算 —— 后端照这个实现
	Object.keys(visuals).forEach((kind) => {
		assert.ok(Array.isArray(visuals[kind].params), `${kind} 缺 params`)
		assert.ok(visuals[kind].note, `${kind} 缺 note`)
	})
	// 读数怎么用：主 = 标志位/第一条，其余按顺序；每档画几条由 slots 定
	assert.ok(WIDGET_SPEC.output.render.primary, 'render.primary 没定义')
	;['small', 'medium', 'main', 'tile'].forEach((slot) => {
		assert.ok(WIDGET_SPEC.output.slots[slot] >= 1, `slots.${slot} 没定义`)
	})
})

test('field 用 dashboard 原始 key；没有 fieldTbd 遗留', () => {
	// 8 个待确认字段已全部查清（2026-11）：seaLevel / uvLevelText 不存在于 dashboard，
	// pm10 → pm10_co2，闪电三个 → min_1h_lightning / min_daily_lightning / lightning，
	// batteryVolt/Status 属于「电池卡是列表结构」的问题，整个模块降级 planned。
	const KNOWN_TBD = []
	const seen = []
	const walk = (readings) =>
		readings.forEach((r) => {
			if (!r.field) return
			if (r.fieldTbd) seen.push(r.field)
			// 我们的旧字段名（outdoorCelsius 这类）不许再出现在 field 里 —— 那一层改名已经删了
			else assert.ok(!/Celsius$|HPA$|KPH$|MMH$|WM2$/.test(r.field), `${r.key} 还在用旧字段名 ${r.field}`)
		})
	Object.keys(WIDGET_SPEC.components).forEach((name) => {
		const e = WIDGET_SPEC.components[name]
		if (e.readings) walk(e.readings)
		;(e.variants || []).forEach((v) => walk(v.readings))
	})
	assert.deepEqual([...new Set(seen)].sort(), KNOWN_TBD, 'fieldTbd 清单变了，先确认 dashboard 有没有这个信封')
})

test('不许过期：给后端的 widget-spec.json 与源码一致', async () => {
	// 改了 spec 忘了重新导出 → 后端拿到的是旧规则，这种错查起来最费时间
	const committedRaw = await readFile(path.join(root, 'native/ios-widget/widget-spec.json'), 'utf8')
	// Windows + core.autocrlf 会把文件签出成 CRLF：只比内容，不比换行符
	const committed = committedRaw.split('\r\n').join('\n')
	assert.equal(committed, JSON.stringify(WIDGET_SPEC, null, 2) + '\n', '跑 node script/gen-widget-spec.mjs')
})

test('不许过期：给后端的 widget-readings-fields.json 与 wireReadingFields 全量一致', async () => {
	// 这份是「全量卡片 → 下拉可选读数（字段名，按顺序）」的配置，后端照它排 readings 顺序；
	// 由 node script/gen-widget-readings-fields.mjs 从 widget-spec.json 生成
	const raw = await readFile(path.join(root, 'native/ios-widget/widget-readings-fields.json'), 'utf8')
	const committed = raw.split('\r\n').join('\n')
	const ids = new Set()
	Object.keys(WIDGET_SPEC.componentIds).forEach((id) => ids.add(String(Number(id))))
	WIDGET_SPEC.componentRanges.forEach((range) => {
		for (let id = range.from; id <= range.to; id++) ids.add(String(id))
	})
	const want = {}
	Array.from(ids)
		.sort((a, b) => Number(a) - Number(b))
		.forEach((id) => {
			const list = wireReadingFields(id)
			if (list.length) want[id] = list
		})
	assert.equal(committed, JSON.stringify(want, null, 2) + '\n', '跑 node script/gen-widget-readings-fields.mjs')
})

test('全量覆盖：首页渲染的每个 id 在规则表里都有归属', () => {
	// 少了任何一个，那张卡就会掉进「id 认不出」的兜底里 —— 不报错，但扩展时就漏了它
	const mapped = componentList()
		.map((item) => String(item.id))
		.filter((id) => componentOfId(id))
	assert.deepEqual(mapped.sort(), componentList().map((item) => String(item.id)).sort())
})

test('结构：ready 的组件必须有读数声明，planned 的必须有 module:null', () => {
	const { MODULE_KEYS } = payloadMod
	Object.keys(WIDGET_SPEC.components).forEach((name) => {
		const entry = WIDGET_SPEC.components[name]
		if (entry.status === 'planned') {
			assert.equal(entry.module, null, `${name} 是 planned，不该挂模块`)
			return
		}
		assert.equal(entry.status, 'ready', `${name} 的 status 只能是 ready / planned`)
		// 读数可以在 readings 里，也可以在 variants 里（二选一）
		const groups = []
		if (entry.readings) groups.push(entry.readings)
		;(entry.variants || []).forEach((variant) => groups.push(variant.readings))
		assert.ok(groups.length, `${name} 没有读数声明`)
		groups.forEach((readings) => {
			assert.ok(readings.length, `${name} 的读数组是空的`)
			readings.forEach((reading) => {
				// 取值来源：dashboard 信封 / 槽位（按卡片 id 解字段）/ 派生 / 常量
				const source = reading.field || reading.slot || reading.derived || reading.constant
				assert.ok(source != null, `${name}.${reading.key} 没有取值来源`)
				// 有字段表就必须用槽位（否则读了隔壁卡的那套字段），用槽位就必须有字段表
				if (entry.fieldsByCardId) {
					assert.ok(reading.slot || reading.derived || reading.constant, `${name}.${reading.key} 该用 slot`)
				} else {
					assert.equal(reading.slot, undefined, `${name}.${reading.key} 用了槽位，但组件没有 fieldsByCardId`)
				}
				assert.ok(reading.label, `${name}.${reading.key} 缺 label`)
				// 铁律 2：读数并列，没有主从 —— 任何「谁是主」的字段都不许出现在这里。
				// 主维度由标志位（selection.feature / featured）决定，缺省用第一条。
				assert.equal(reading.role, undefined, `${name}.${reading.key} 不该有 role`)
			})
			// 顺序有意义：第一项就是用户没设标志位时的出厂主维度，所以 key 必须齐
			assert.ok(readings[0].key, `${name} 的第一条读数没有 key`)
			const keys = readings.map((r) => r.key)
			assert.equal(new Set(keys).size, keys.length, `${name} 的读数 key 有重复`)
		})
		// 铁律 3 + 没有渲染点：rows / compact 这些派生容器不许再出现在规则表里
		assert.equal(entry.rows, undefined, `${name} 不该有 rows`)
		assert.equal(entry.compact, undefined, `${name} 不该有 compact`)
		assert.equal(entry.compactLabel, undefined, `${name} 不该有 compactLabel`)
		// 模块 key 必须是构建器那边真有的，不许凭空造
		modulesOfComponent(name).forEach((key) => {
			assert.ok(MODULE_KEYS.includes(key), `${name} 指向了不存在的模块 ${key}`)
		})
	})
})

test('不许凭空造 id：spec 的 id 与组件名都得对得上首页那张表', () => {
	const known = {}
	componentList().forEach((item) => {
		known[String(item.id)] = item.component
	})
	/** 我们叫 outdoor，首页叫 dash-outdoor —— 差一个前缀，其余必须一模一样 */
	const sameAsHome = (id, component) => {
		assert.ok(known[id], `spec 用了首页表里没有的 id: ${id}`)
		assert.equal('dash-' + component, known[id], `id ${id} 的组件名不一致`)
	}
	Object.keys(WIDGET_SPEC.componentIds).forEach((id) => sameAsHome(id, WIDGET_SPEC.componentIds[id]))
	WIDGET_SPEC.componentRanges.forEach((range) => {
		for (let id = range.from; id <= range.to; id++) sameAsHome(String(id), range.component)
	})
})

test('present / variants.when 里的字段必须真的出现在读数里', () => {
	// 踩过一次：field 从 outdoorCelsius 改成 tempf 时，present 忘了跟着改，
	// 结果 present 判定的字段根本不存在 —— 模块永远不出现，而且是静默的。
	Object.keys(WIDGET_SPEC.components).forEach((name) => {
		const e = WIDGET_SPEC.components[name]
		if (e.status !== 'ready') return
		const fields = declaredFieldsOf(e)
		const slots = slotNamesOf(e)
		const known = (key) => fields.has(key) || slots.has(key)
		;(e.present || []).forEach((key) => {
			assert.ok(known(key), `${name}.present 里的 ${key} 既不是读数会读的字段，也不是任何读数/曲线的槽位`)
		})
		;(e.variants || []).forEach((v) => {
			;(v.when || []).forEach((key) => {
				assert.ok(known(key), `${name}.variants.when 里的 ${key} 既不是读数会读的字段，也不是任何读数/曲线的槽位`)
			})
		})
	})
})

test('字段表：键必须是能映射到该组件的卡片 id，用到的槽位每张卡都得有', () => {
	// 这张表是「同一模板被多个 id 实例化」的唯一差异点，写错了就是静默不出数：
	// 4 号卡去查压电那套字段 → 一条读数都没有 → 整块消失。
	//
	// 反向不管：表是从 dashboard 组件整张抄下来的，槽位可能比小组件当前渲染的多
	// （rain 的 event / week / month / year 就还没做成读数）。
	Object.keys(WIDGET_SPEC.components).forEach((name) => {
		const entry = WIDGET_SPEC.components[name]
		const table = entry.fieldsByCardId
		if (!table) return
		// `optional: true` 的槽位不要求每张卡都有（机制保留；当前规则表里没有这种槽位）
		const used = new Set(
			declsOfEntry(entry)
				.filter((decl) => decl.slot && !decl.optional)
				.map((decl) => decl.slot)
		)
		// 曲线也可能是一个槽位（rain 的 `series: 'rate'`）
		if (entry.series) used.add(entry.series)
		Object.keys(table).forEach((id) => {
			assert.equal(componentOfId(id), name, `fieldsByCardId 的 ${id} 号卡映射不到 ${name}`)
		})
		used.forEach((slot) => {
			Object.keys(table).forEach((id) => {
				assert.ok(table[id][slot], `${name}.fieldsByCardId[${id}] 缺槽位 ${slot}，那个实例会整块不出现`)
			})
		})
		// 每张能映射到本组件的卡片都必须有字段表，否则会因为「解不出字段」而整块不出现
		Object.keys(WIDGET_SPEC.componentIds).forEach((id) => {
			if (WIDGET_SPEC.componentIds[id] !== name) return
			assert.ok(table[id], `${id} 号卡是 ${name}，但 fieldsByCardId 里没有它`)
		})
	})
})
