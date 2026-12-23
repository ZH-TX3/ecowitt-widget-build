// 取数层：remoteSource（/widget/data）与 dashboardSource（首页数据源）
//
// 这两块是「数据进来」的第一站，之前完全没有测试：
//   · fetchWidgetPayload：错误分型、空数据不覆盖、合并白名单、axis 补算
//   · createDashboardSource：两遍构建、曲线缓存（10 分钟 / 按设备分离）、空数据的两种语义
//
// 跑法：node --test tests/widget-source.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-source')

const SOURCES = [
	['common/widget', 'runtime'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'build'],
	['common/widget', 'dashboardSource'],
	['common/widget', 'remoteSource'],
	['common/widget/spec', 'widget-spec'],
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture']
]
const rewrite = (text) =>
	text
		.replace(/^import\s*\{[^}]*\}\s*from\s*'@\/uni_modules\/ecowitt-widget'\s*$/m, '')
		.replace(/from '@\/common\/widget\/([\w-]+)\.js'/g, "from './$1.mjs'")
		.replace(/from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g, "from './$1.mjs'")
		.replace(/from '@\/services\/devices\.js'/g, "from './devices.mjs'")

await mkdir(buildDir, { recursive: true })
for (const [dir, name] of SOURCES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	await writeFile(path.join(buildDir, `${name}.mjs`), rewrite(src), 'utf8')
}
await writeFile(
	path.join(buildDir, 'devices.mjs'),
	`const devices = {
  getWidgetData: async () => ({ code: 0, data: { modules: [] } }),
  getGraphData: async () => ({ code: 0, data: { list: {} } })
}
export default devices
`,
	'utf8'
)
const toUrl = (name) => 'file://' + path.join(buildDir, `${name}.mjs`).replace(/\\/g, '/')

const storage = new Map()
globalThis.uni = {
	getStorageSync: (k) => (storage.has(k) ? storage.get(k) : ''),
	setStorageSync: (k, v) => storage.set(k, v),
	removeStorageSync: (k) => storage.delete(k),
	getLocale: () => 'en',
	getSystemInfoSync: () => ({ platform: 'ios' })
}
globalThis.pushWidgetData = () => ({ success: true })
globalThis.readWidgetData = () => ''
globalThis.pullWidgetData = () => ''
globalThis.takePendingNav = () => null
globalThis.pluginHasWidgets = () => true

const RT = await import(toUrl('runtime'))
const payloadMod = await import(toUrl('payload'))
const fixture = await import(toUrl('fixture'))
const devices = (await import(toUrl('devices'))).default
const { fetchWidgetPayload, readSourceMode, pullWidgetPayloadIfStale } = await import(toUrl('remoteSource'))
const { createDashboardSource } = await import(toUrl('dashboardSource'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const BASE = {
	schemaVersion: 4,
	deviceId: 'A',
	modules: [],
	updated: '10:00',
	updatedShort: '10:00',
	observedAt: 1000,
	axis: ['old', 'old', 'old'],
	styles: { 1: { icon: 'temperature', accent: 'temp' } }
}

const CTX = { deviceId: 'A', userId: 'u1' }

describe('fetchWidgetPayload：错误分型与合并', () => {
	test('缺 deviceId / userId → 直接判失败', async () => {
		const r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), { deviceId: '', userId: 'u' })
		assert.equal(r.ok, false)
		assert.match(r.reason, /no-device/)
	})

	test('请求抛错：带业务码透传', async () => {
		devices.getWidgetData = async () => {
			throw { code: 40012, msg: 'no data' }
		}
		const r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, false)
		assert.equal(r.code, 40012)
		assert.equal(r.reason, 'code-40012')
	})

	test('未登录（requestEvent 返回 undefined）不算成功', async () => {
		devices.getWidgetData = async () => undefined
		const r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, false)
		assert.match(r.reason, /no-response/)
	})

	test('非 0 业务码 / 空 modules / 全空壳模块 都不覆盖', async () => {
		devices.getWidgetData = async () => ({ code: 5, msg: 'x', data: { modules: [{ key: '1', readings: [] }] } })
		let r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, false)
		assert.equal(r.code, 5)

		devices.getWidgetData = async () => ({ code: 0, data: { modules: [] } })
		r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, false)
		assert.equal(r.empty, true)

		devices.getWidgetData = async () => ({ code: 0, data: { modules: [{ key: '1', readings: [] }] } })
		r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, false)
		assert.equal(r.empty, true, '全空壳等同一个都没有')
	})

	test('成功：数据段换掉 modules，token 段不动，axis 按 observedAt 重算', async () => {
		devices.getWidgetData = async () => ({
			code: 0,
			data: {
				modules: [{ key: '9', label: 'Card 9', readings: [{ key: 'pm25', value: '12' }] }],
				observedAt: Date.UTC(2026, 0, 1, 12, 0, 0),
				updated: '12:00',
				updatedShort: '12:00'
			}
		})
		const r = await fetchWidgetPayload(BASE, RT.getWidgetConfig(), CTX)
		assert.equal(r.ok, true)
		assert.equal(r.payload.modules[0].key, '9')
		assert.deepEqual(r.payload.styles, BASE.styles, 'token 段不该被数据段冲掉')
		assert.notDeepEqual(r.payload.axis, BASE.axis, 'axis 必须按新 observedAt 重算')
		assert.equal(BASE.modules.length, 0, '不许改调用方传进来的 base（要返回新对象）')
	})
})

describe('readSourceMode：默认 remote', () => {
	test('没存过 / 存了别的值都算 remote，只有显式 dashboard 才切', () => {
		storage.clear()
		assert.equal(readSourceMode(), 'remote')
		uni.setStorageSync('widgetSourceMode', 'dashboard')
		assert.equal(readSourceMode(), 'dashboard')
		uni.setStorageSync('widgetSourceMode', 'nonsense')
		assert.equal(readSourceMode(), 'remote')
	})
})

describe('createDashboardSource：两遍构建 + 曲线缓存', () => {
	const config = () => RT.normalizeConfig({ deviceId: 'A' })
	const ctx = () => ({ deviceId: 'A', stationName: 'S', t: (k) => k, systemDark: false, appLang: 'en' })

	test('没有 graph_id：照样出 payload，只是没有曲线', async () => {
		let calls = 0
		devices.getGraphData = async () => {
			calls += 1
			return { code: 0, data: { list: {} } }
		}
		const src = createDashboardSource()
		const out = await src.build(fixture.DEMO_DASHBOARD, config(), ctx())
		assert.ok(out && out.payload, '应该构建出 payload')
		assert.equal(calls, 0, '没有 graph_id 不该发请求')
	})

	test('带 graph_id：按 mode=5 / page=0 / device_id 取图，历史进 payload', async () => {
		const dash = JSON.parse(JSON.stringify(fixture.DEMO_DASHBOARD))
		dash.list[0].graph_id = 77
		let arg = null
		devices.getGraphData = async (a) => {
			arg = a
			return { code: 0, data: { list: { tempf: ['19', '20', '21', '21.4'], humidity: ['60', '61', '62', '62'] } } }
		}
		const src = createDashboardSource()
		const out = await src.build(dash, config(), ctx())
		assert.ok(out && out.payload)
		assert.equal(String(arg.graph_id), '77')
		assert.equal(arg.mode, 5)
		assert.equal(arg.page, 0)
		assert.equal(arg.device_id, 'A')
		assert.ok(out.cachedSource && out.cachedSource.history.tempf, '缓存里要有拿到的历史')
	})

	test('10 分钟缓存：TTL 内第二次 build 不再请求，跨设备要分开缓存', async () => {
		const dash = JSON.parse(JSON.stringify(fixture.DEMO_DASHBOARD))
		dash.list[0].graph_id = 77
		let calls = 0
		devices.getGraphData = async () => {
			calls += 1
			return { code: 0, data: { list: { tempf: ['19', '20', '21', '21.4'] } } }
		}
		const src = createDashboardSource()
		await src.build(dash, config(), ctx())
		await src.build(dash, config(), ctx())
		assert.equal(calls, 1, '同一设备同一张图，TTL 内只该请求一次')
		await src.build(dash, config(), { ...ctx(), deviceId: 'B' })
		assert.equal(calls, 2, '缓存键必须带设备：不能把 A 的曲线画到 B 上')
	})

	test('TTL 过期后重新请求', async () => {
		const dash = JSON.parse(JSON.stringify(fixture.DEMO_DASHBOARD))
		dash.list[0].graph_id = 77
		let calls = 0
		devices.getGraphData = async () => {
			calls += 1
			return { code: 0, data: { list: { tempf: ['19', '20', '21', '21.4'] } } }
		}
		const src = createDashboardSource({ historyTtl: 5 })
		await src.build(dash, config(), ctx())
		await new Promise((r) => setTimeout(r, 15))
		await src.build(dash, config(), ctx())
		assert.equal(calls, 2, 'TTL 过了就该重新取')
	})

	test('取图失败：不挡住现值，照样出 payload', async () => {
		const dash = JSON.parse(JSON.stringify(fixture.DEMO_DASHBOARD))
		dash.list[0].graph_id = 77
		devices.getGraphData = async () => {
			throw new Error('boom')
		}
		const src = createDashboardSource()
		const out = await src.build(dash, config(), ctx())
		assert.ok(out && out.payload, '曲线失败不该让整份 build 挂掉')
		assert.ok(out.payload.modules.length > 0, '模块还在')
	})

	test('设备真的没数据（list 是空数组）→ 出空 payload，不是保留旧数据', async () => {
		const src = createDashboardSource()
		const out = await src.build({ device_name: 'S', list: [] }, config(), ctx())
		assert.ok(out && out.payload, '空数据要写一份空态 payload')
		assert.equal(out.payload.modules.length, 0)
	})

	test('结构不对（没 list / 解析异常）→ 返回 null，保留旧数据', async () => {
		const src = createDashboardSource()
		const out = await src.build({ device_name: 'S' }, config(), ctx())
		assert.equal(out, null, '解析异常时宁可不动桌面')
	})
})

describe('pullWidgetPayloadIfStale：回到 App 时自己补拉（iOS）', () => {
	const NOW = Date.now()
	const ORIG_READ = globalThis.readWidgetData
	const ORIG_PUSH = globalThis.pushWidgetData
	const shared = (observedAt) => JSON.stringify({
		schemaVersion: 4,
		deviceId: 'A',
		observedAt,
		updated: '10:00',
		updatedShort: '10:00',
		fetch: { enabled: true, url: 'https://example.com/widget/data?device_id={id}&user_id=u1', deviceId: 'A', failures: 2 },
		modules: [{ key: '9', label: 'Card 9', readings: [{ key: 'pm25', value: '12' }] }]
	})

	after(() => {
		globalThis.readWidgetData = ORIG_READ
		globalThis.pushWidgetData = ORIG_PUSH
		storage.delete('ecowitt_widget_config')
	})

	test('数据还新 → 不发请求、不写盘', async () => {
		let calls = 0
		let pushed = 0
		devices.getWidgetData = async () => {
			calls += 1
			return { code: 0, data: { modules: [] } }
		}
		globalThis.readWidgetData = () => shared(NOW - 5 * 60 * 1000)
		globalThis.pushWidgetData = () => {
			pushed += 1
			return { success: true }
		}
		const r = await pullWidgetPayloadIfStale()
		assert.equal(r.pulled, false)
		assert.equal(calls, 0, '数据还新就别打接口')
		assert.equal(pushed, 0)
	})

	test('数据老了 → 自己打 /widget/data 并写盘，fetch 段重建（failures 归零）', async () => {
		let pushed = ''
		let arg = null
		devices.getWidgetData = async (a) => {
			arg = a
			return {
				code: 0,
				data: {
					modules: [{ key: '9', label: 'Card 9', readings: [{ key: 'pm25', value: '12' }] }],
					observedAt: NOW
				}
			}
		}
		storage.delete('ecowitt_widget_config')
		storage.set('user_id', 'u1')
		storage.set('token', 'tk')
		storage.set('currentId', 'A')
		globalThis.readWidgetData = () => shared(NOW - 40 * 60 * 1000)
		globalThis.pushWidgetData = (json) => {
			pushed = json
			return { success: true, message: 'ok' }
		}
		const r = await pullWidgetPayloadIfStale()
		assert.equal(r.pulled, true)
		assert.equal(arg.device_id, 'A')
		assert.equal(arg.user_id, 'u1')
		const out = JSON.parse(pushed)
		assert.equal(out.modules[0].key, '9')
		assert.equal(out.fetch.failures, 0, 'App 写盘会重建 fetch 段，失败计数归零')
	})

	test('没有 observedAt 也去拉；空 modules 不覆盖桌面', async () => {
		let pushed = 0
		devices.getWidgetData = async () => ({ code: 0, data: { modules: [] } })
		globalThis.readWidgetData = () => shared(0)
		globalThis.pushWidgetData = () => {
			pushed += 1
			return { success: true }
		}
		const r = await pullWidgetPayloadIfStale()
		assert.equal(r.pulled, false)
		assert.equal(pushed, 0, '空 modules 不覆盖桌面')
	})

	test('共享区空 → 安静返回', async () => {
		globalThis.readWidgetData = () => ''
		const r = await pullWidgetPayloadIfStale()
		assert.equal(r.pulled, false)
	})
})
