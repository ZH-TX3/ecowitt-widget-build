// 单元测试：设置页的配置编排（pages/index/widgetFlow）
//
// 这一层的规则以前只活在 widgetSetting.vue 里，一条测试都没有 —— 只能靠人在真机上点。
// 抽成纯函数之后这里直接跑决策 + 随机序列，钉住四条不变量：
//   1. 切设备一定走到这台设备的配置决策（不能再「压根不发请求」）
//   2. 版本号只认后端：本地从不自增，「本地领先 → 后端永远收不到」的死角不存在
//   3. 保存了但 POST 没确认的那一份，不会被远端旧数据覆盖（脏位）
//   4. default 源的 modules 永远是「这台设备有数据的前 MAX_MODULES 个」
//
// 跑法：node --test tests/widget-flow.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-flow')

/** 需要哪些源（跟 widget-v4 那套一样：摊平 import、剥 APP-PLUS 块） */
const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'runtime'],
	['common/widget/spec', 'widget-spec'],
	['common/widget', 'build'],
	['pages/index/widgetFlow', 'index']
]

const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g
const stripAppOnly = (text) => text.replace(/^\s*\/\/ #ifdef APP-PLUS[\s\S]*?\/\/ #endif\r?\n/gm, '')

await mkdir(buildDir, { recursive: true })
for (const [dir, name] of FILES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	const out = stripAppOnly(src).replace(FLATTEN, "from './$1.mjs'")
	const target = name === 'index' ? 'flow.mjs' : `${name}.mjs`
	await writeFile(path.join(buildDir, target), out, 'utf8')
}
const toUrl = (name) => 'file://' + path.join(buildDir, name).replace(/\\/g, '/')

const { normalizeConfig, DEFAULT_CONFIG_ } = await import(toUrl('runtime.mjs'))
const { MAX_MODULES } = await import(toUrl('payload.mjs'))
const { fromWireFeatured } = await import(toUrl('request.mjs'))
const {
	resolveDeviceId,
	configForSwitch,
	planRemoteSync,
	healConfig,
	markSaved,
	markReported,
	isConfigDirty,
	deviceVersion
} = await import(toUrl('flow.mjs'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const DEVICES = ['1', '2', '3', '4', '5', '6', '8', '9', '10', '11', '51', '62']
const cfg = (patch) => normalizeConfig({ deviceId: 'A', ...(patch || {}) })

describe('resolveDeviceId：桌面钉在哪台设备', () => {
	test('配置里那台还在 → 用它', () => {
		assert.equal(resolveDeviceId({ deviceId: 'B' }, ['A', 'B'], 'A'), 'B')
	})

	test('没配过 / 已失效 → 跟随首页 currentId', () => {
		assert.equal(resolveDeviceId({ deviceId: '' }, ['A', 'B'], 'B'), 'B')
		assert.equal(resolveDeviceId({ deviceId: 'Z' }, ['A', 'B'], 'A'), 'A')
	})

	test('都不在 → 列表第一台；列表空 → 空串', () => {
		assert.equal(resolveDeviceId({ deviceId: 'Z' }, ['A', 'B'], 'Y'), 'A')
		assert.equal(resolveDeviceId({ deviceId: 'Z' }, [], 'Y'), '')
	})
})

describe('configForSwitch：切设备的配置来源', () => {
	test('切回上次落盘的那台 → 直接用落盘那份', () => {
		const stored = cfg({ deviceId: 'A', modules: ['1', '2', '3'] })
		const current = cfg({ deviceId: 'B', modules: ['4', '5', '6'] })
		const next = configForSwitch(stored, current, 'A')
		assert.equal(next, stored, '必须就是那份对象，不要重新构造')
	})

	test('切到没落盘过的设备 → 只改指针，其余沿用内存里的', () => {
		const stored = cfg({ deviceId: 'A', modules: ['1', '2', '3'] })
		const current = cfg({ deviceId: 'B', modules: ['4', '5', '6'] })
		const next = configForSwitch(stored, current, 'C')
		assert.equal(next.deviceId, 'C')
		assert.deepEqual(next.modules, ['4', '5', '6'])
	})
})

describe('planRemoteSync：拿到远端配置之后的决策', () => {
	const base = () => cfg({ modules: ['1', '2', '3'] })
	const remote = (data) => ({ ok: true, data })

	test('没有设备 / 请求失败 / 后端空配置', () => {
		assert.equal(planRemoteSync({ config: base(), deviceId: '', remote: remote({ modules: ['1'] }) }).kind, 'no-device')
		assert.equal(planRemoteSync({ config: base(), deviceId: 'A', remote: { ok: false } }).kind, 'failed')
		assert.equal(planRemoteSync({ config: base(), deviceId: 'A', remote: remote({ modules: [] }) }).kind, 'empty')
		assert.equal(planRemoteSync({ config: base(), deviceId: 'A', remote: remote(null) }).kind, 'empty')
	})

	test('内容一致 → same，版本号记下来就够了', () => {
		const c = base()
		const plan = planRemoteSync({
			config: c,
			deviceId: 'A',
			remote: remote({ modules: ['1', '2', '3'], featured: {}, version: 0 })
		})
		assert.equal(plan.kind, 'same')
	})

	test('后端不同 → apply，版本号写进这台设备那一格，清单归后端', () => {
		const plan = planRemoteSync({
			config: base(),
			deviceId: 'A',
			remote: remote({ modules: ['2', '1'], featured: { 1: 'tempf' }, version: 5 })
		})
		assert.equal(plan.kind, 'apply')
		assert.deepEqual(plan.config.modules, ['2', '1'])
		assert.equal(plan.config.modulesSource, 'remote')
		assert.equal(plan.config.configVersions.A, 5)
		assert.deepEqual(plan.config.featured, fromWireFeatured({ 1: 'tempf' }))
	})

	test('后端版本回退也照样以后端为准（本地不自增，只可能是后端回退）', () => {
		const c = cfg({ modules: ['1', '2', '3'], configVersions: { A: 9 } })
		const plan = planRemoteSync({
			config: c,
			deviceId: 'A',
			remote: remote({ modules: ['4'], featured: {}, version: 2 })
		})
		assert.equal(plan.kind, 'apply')
		assert.equal(plan.config.configVersions.A, 2)
	})

	test('脏位挡在最前面：本地有未确认的改动时，远端再新也不套用', () => {
		const c = cfg({ modules: ['1'], configDirty: { A: true } })
		const plan = planRemoteSync({
			config: c,
			deviceId: 'A',
			remote: remote({ modules: ['2', '3'], featured: {}, version: 99 })
		})
		assert.equal(plan.kind, 'dirty')
		assert.equal(plan.config, undefined, 'dirty 时不产出新配置')
	})
})

describe('healConfig：拿到 dashboard 之后要不要重铺', () => {
	const avail = () => DEVICES.slice(0, 12)

	test('default 且干净 → 按设备前 10 个重铺', () => {
		const plan = healConfig({
			config: cfg({ modules: ['1', '2'] }),
			deviceId: 'A',
			available: avail()
		})
		assert.equal(plan.changed, true)
		assert.deepEqual(plan.modules, DEVICES.slice(0, MAX_MODULES))
	})

	test('default 但脏（保存了还没决定上报）→ 只过滤，不重铺', () => {
		const plan = healConfig({
			config: cfg({ modules: ['1', '2', '3'], configDirty: { A: true } }),
			deviceId: 'A',
			available: avail()
		})
		assert.equal(plan.changed, false)
		assert.deepEqual(plan.modules, ['1', '2', '3'])
	})

	test('remote 源 → 只过滤，不补齐（后端定的清单不许动）', () => {
		const plan = healConfig({
			config: cfg({ modules: ['1', '2', '3'], modulesSource: 'remote' }),
			deviceId: 'A',
			available: avail()
		})
		assert.equal(plan.changed, false)
		assert.deepEqual(plan.modules, ['1', '2', '3'])
	})

	test('设备可用模块 < 10 → 有多少给多少', () => {
		const plan = healConfig({
			config: cfg({ modules: [] }),
			deviceId: 'A',
			available: ['1', '2', '5']
		})
		assert.equal(plan.changed, true)
		assert.deepEqual(plan.modules, ['1', '2', '5'])
	})

	test('available 空 → 什么都不动', () => {
		const c = cfg({ modules: ['1', '2'] })
		const plan = healConfig({ config: c, deviceId: 'A', available: [] })
		assert.equal(plan.changed, false)
		assert.equal(plan.config, c)
	})
})

describe('markSaved / markReported：脏位与版本号', () => {
	test('保存只标脏，**不动版本号**', () => {
		const before = cfg({ configVersions: { A: 3 } })
		const after = markSaved(before, 'A')
		assert.deepEqual(after.configDirty, { A: true })
		assert.deepEqual(after.configVersions, { A: 3 }, '版本号归后端，本地不许自增')
		assert.equal(deviceVersion(after, 'A'), 3)
	})

	test('上报成功：清脏位，并把清单归到后端', () => {
		const before = markSaved(cfg({ modulesSource: 'default' }), 'A')
		const after = markReported(before, 'A')
		assert.equal(isConfigDirty(after, 'A'), false)
		assert.equal(after.modulesSource, 'remote')
	})

	test('按设备各记各的：B 的脏不影响 A', () => {
		const before = markSaved(cfg({ deviceId: 'B' }), 'B')
		assert.equal(isConfigDirty(before, 'B'), true)
		assert.equal(isConfigDirty(before, 'A'), false)
	})
})

// ---------------------------------------------------------------------------
// 随机序列：把「页面会做的操作」随机串起来跑，撞不变量
//
// 模拟器只做一件事：按页面的顺序调用同一批纯函数。任何一次断言红了，
// 都说明这些决策拼在一起会产生「人点不出来、但迟早会碰到」的状态。
// ---------------------------------------------------------------------------
describe('随机序列：保存 / 上报成败 / 切设备 / 重铺', () => {
	/** 线性同余，固定种子 —— 失败可复现 */
	const rng = (seed) => {
		let s = seed >>> 0
		return () => {
			s = (s * 1664525 + 1013904223) >>> 0
			return s / 4294967296
		}
	}
	const AVAILABLE = ['1', '2', '3', '4', '5', '6', '8', '9', '10', '11', '51', '62']

	for (const seed of [7, 42, 999]) {
		test(`500 步随机序列（seed=${seed}）`, () => {
			const rand = rng(seed)
			const pick = (list) => list[Math.floor(rand() * list.length)]
			/**
			 * 落盘那份跟内存那份必须是两个对象（页面里 `getWidgetConfig()` 每次都重新解析，
			 * 天然是两份）—— 不克隆的话模拟器自己会「写穿」，把不变量测成假红。
			 */
			const clone = (obj) => JSON.parse(JSON.stringify(obj))
			let stored = normalizeConfig({ deviceId: '' })
			let live = clone(stored)
			let dashboardAvailable = AVAILABLE

			// 每台设备一份后端配置：{modules, featured, version}
			const backend = { A: { modules: ['1', '2', '3'], featured: {}, version: 1 }, B: null }

			const sync = (deviceId, persist) => {
				const remote = backend[deviceId]
					? { ok: true, data: backend[deviceId] }
					: { ok: true, data: { modules: [], featured: {}, version: 0 } }
				const plan = planRemoteSync({ config: live, deviceId, remote })
				// 落盘与否由调用方决定；这里只模拟「内存里那份跟着变」
				if (plan.kind === 'apply') live = plan.config
				return plan
			}

			for (let step = 0; step < 500; step++) {
				const op = pick(['save-ok', 'save-fail', 'sync', 'switch', 'heal'])
				const deviceId = live.deviceId || 'A'

				if (op === 'save-ok' || op === 'save-fail') {
					// 用户改一下清单再保存
					const next = live.modules.slice()
					next.reverse()
					live = { ...live, modules: next }
					live = markSaved(live, deviceId)
					if (op === 'save-ok') {
						const cur = backend[deviceId] || { version: 0 }
						backend[deviceId] = {
							modules: live.modules.slice(),
							featured: {},
							version: (Number(cur.version) || 0) + 1
						}
						live = markReported(live, deviceId)
					}
					stored = clone(live)
					if (op === 'save-ok') {
						// 不变量：上报成功之后脏位必须清掉
						assert.equal(isConfigDirty(live, deviceId), false, '上报成功还脏着')
						// 不变量：上报成功之后再 sync，绝不能被脏位挡住
						// —— 挡住就意味着后端永远收不到这份配置（那几个静默失败的老坑）
						const check = planRemoteSync({
							config: live,
							deviceId,
							remote: { ok: true, data: backend[deviceId] }
						})
						assert.notEqual(check.kind, 'dirty', '上报成功后还被脏位挡着 = 后端永远收不到')
					} else {
						assert.equal(isConfigDirty(live, deviceId), true, '上报失败必须留着脏位')
					}
					continue
				}

				if (op === 'sync') {
					const wasDirty = isConfigDirty(live, deviceId)
					const plan = sync(deviceId, true)
					if (wasDirty) {
						// 不变量：脏着就不许套远端（用户刚改的不能被旧数据盖回去）
						assert.equal(plan.kind, 'dirty', '脏位没挡住远端覆盖')
					}
					if (plan.kind === 'apply') {
						// 套用后：内容与后端一致，且版本号等于后端
						assert.deepEqual(plan.config.modules, backend[deviceId].modules)
						assert.equal(deviceVersion(plan.config, deviceId), backend[deviceId].version)
					}
					stored = live
					continue
				}

				if (op === 'switch') {
					const target = pick(['A', 'B'])
					const frozen = JSON.stringify(stored)
					live = clone(configForSwitch(stored, live, target))
					// 不变量：切设备必须走一次配置决策（这就是「切了不发请求」那类 bug）
					const plan = sync(target, false)
					assert.ok(
						['apply', 'same', 'dirty', 'empty'].indexOf(plan.kind) >= 0,
						'切设备没有走到配置决策'
					)
					if (!(plan.kind === 'apply' || plan.kind === 'same')) live.modulesSource = 'default'
					// 不变量：换设备那条路（persist=false）不许改落盘那份
					assert.equal(JSON.stringify(stored), frozen, '切设备改到了落盘那份')
					continue
				}

				if (op === 'heal') {
					dashboardAvailable = AVAILABLE.slice()
					const plan = healConfig({ config: live, deviceId, available: dashboardAvailable })
					if (plan.changed) live = plan.config
					// 不变量：模块集合永远是设备可用集合的子集，且不超过上限
					assert.ok(live.modules.length <= MAX_MODULES, '模块数超过 MAX_MODULES')
					live.modules.forEach((id) => {
						assert.ok(dashboardAvailable.indexOf(id) >= 0, `模块 ${id} 不在这台设备上`)
					})
				}
			}
		})
	}
})

// ---------------------------------------------------------------------------
// 对抗性边界：把「人想不到但要真碰上了」的组合逐个钉住
// ---------------------------------------------------------------------------
describe('边界：脏位 / 空设备 / 脏数据 / 反复失败', () => {
	test('切到一台 dirty 的设备：不许套远端，也不许被重铺', () => {
		const c = cfg({ deviceId: 'B', modules: ['1', '2', '3'], configDirty: { B: true } })
		const plan = planRemoteSync({
			config: c,
			deviceId: 'B',
			remote: { ok: true, data: { modules: ['9'], featured: {}, version: 7 } }
		})
		assert.equal(plan.kind, 'dirty')
		const healed = healConfig({ config: c, deviceId: 'B', available: DEVICES })
		assert.equal(healed.changed, false, '脏着的设备不许按设备默认重铺')
	})

	test('设备列表空了（账号没设备）：resolveDeviceId 给空串，别乱指一台', () => {
		assert.equal(resolveDeviceId({ deviceId: 'A' }, [], 'A'), '')
	})

	test('设备被删了：配置里那台已失效 → 跟着 currentId 走', () => {
		assert.equal(resolveDeviceId({ deviceId: 'A' }, ['B', 'C'], 'C'), 'C')
	})

	test('后端 featured 是垃圾字段名：认不出的丢掉，不污染配置', () => {
		const plan = planRemoteSync({
			config: cfg({ modules: ['1'] }),
			deviceId: 'A',
			remote: { ok: true, data: { modules: ['1'], featured: { 1: 'nonsense_field', 99: 'tempf' }, version: 2 } }
		})
		assert.equal(plan.kind, 'apply')
		assert.deepEqual(plan.config.featured, fromWireFeatured({ 1: 'nonsense_field', 99: 'tempf' }))
		Object.keys(plan.config.featured).forEach((k) => {
			assert.notEqual(plan.config.featured[k], 'nonsense_field', '认不出的字段名不许留在配置里')
		})
	})

	test('连续失败再成功：最终能清掉脏位，不卡死', () => {
		let c = cfg({ modules: ['1', '2', '3'] })
		// 连点三次保存，POST 全失败
		for (let i = 0; i < 3; i++) {
			c = markSaved(c, 'A')
			const plan = planRemoteSync({
				config: c,
				deviceId: 'A',
				remote: { ok: true, data: { modules: ['9'], featured: {}, version: 5 } }
			})
			assert.equal(plan.kind, 'dirty', '失败期间不许被远端覆盖')
		}
		// 第四次成功
		c = markReported(c, 'A')
		assert.equal(isConfigDirty(c, 'A'), false)
		const after = planRemoteSync({
			config: c,
			deviceId: 'A',
			remote: { ok: true, data: { modules: ['1', '2', '3'], featured: {}, version: 6 } }
		})
		assert.notEqual(after.kind, 'dirty', '成功后还卡着脏位 = 后端永远收不到')
	})

	test('available 里有重复 / 非字符串 id：归一后仍不越界', () => {
		const plan = healConfig({
			config: cfg({ modules: [] }),
			deviceId: 'A',
			available: ['1', 1, '2', '2', '3', '4', '5', '6', '8', '9', '10', '11', '51', '62']
		})
		assert.ok(plan.modules.length <= MAX_MODULES)
		assert.equal(new Set(plan.modules).size, plan.modules.length, '模块不许重复')
	})
})
