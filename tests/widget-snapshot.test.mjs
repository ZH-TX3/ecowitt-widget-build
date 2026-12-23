// 同步编排（mixin/widgetSnapshot.js）—— 之前零测试
//
// 这一层是「首页数据 / 远端数据 → payload → 写盘」的交汇点，规则全是踩出来的：
//   · remote 优先，失败/没底座就回落 dashboard
//   · 10 秒节流（MQTT 上报很密，不能连打）
//   · 首次写盘把桌面钉在首页这台设备上
//   · 配置里选了另一台设备 → 不覆盖桌面，改低频补拉（10 分钟 TTL）
//   · commitPayload 指纹去重（observedAt 必须算进去）
//
// 跑法：node --test tests/widget-snapshot.test.mjs
import { after, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-snapshot')

const MIXIN_SRC = 'mixin/widgetSnapshot.js'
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
		// 原生插件 import 摘掉：测试里用 globalThis 上的假实现顶替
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
  getGraphData: async () => ({ code: 0, data: { list: {} } }),
  getDashboardData: async () => ({ code: 0, data: {} })
}
export default devices
`,
	'utf8'
)
{
	const src = await readFile(path.join(root, MIXIN_SRC), 'utf8')
	await writeFile(path.join(buildDir, 'snapshot.mjs'), rewrite(src), 'utf8')
}
const toUrl = (name) => 'file://' + path.join(buildDir, `${name}.mjs`).replace(/\\/g, '/')

// ---- uni / 插件替身 ----
const storage = new Map()
let widgetData = ''
let pushCalls = []
globalThis.uni = {
	getStorageSync: (k) => (storage.has(k) ? storage.get(k) : ''),
	setStorageSync: (k, v) => storage.set(k, v),
	removeStorageSync: (k) => storage.delete(k),
	getLocale: () => 'en',
	getSystemInfoSync: () => ({ platform: 'ios' }),
	$on: () => {},
	$off: () => {}
}
globalThis.pushWidgetData = (json) => {
	pushCalls.push(JSON.parse(json))
	return { success: true, message: 'ok' }
}
globalThis.readWidgetData = () => widgetData
globalThis.pullWidgetData = () => ''
globalThis.takePendingNav = () => null
globalThis.pluginHasWidgets = () => true

const runtime = await import(toUrl('runtime'))
const devices = (await import(toUrl('devices'))).default
const payloadMod = await import(toUrl('payload'))
const fixture = await import(toUrl('fixture'))
const snapshotMixin = (await import(toUrl('snapshot'))).default
const dashboardSource = await import(toUrl('dashboardSource'))

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const DASH = {
	device_name: 'Station',
	list: [
		{
			id: 1,
			title: 'Outdoor',
			data: {
				tempf: { title: 'Temperature', value: '21.4', unit: '°C' },
				humidity: { title: 'Humidity', value: '62', unit: '%' }
			}
		}
	]
}

/** 给 mixin 造一个「假组件实例」：只带它自己的 data + 绑定好的 methods */
function makeVm(extra = {}) {
	const vm = { ...snapshotMixin.data(), ...extra }
	Object.keys(snapshotMixin.methods).forEach((k) => {
		vm[k] = snapshotMixin.methods[k].bind(vm)
	})
	vm.widgetSource = dashboardSource.createDashboardSource({})
	vm.$t = (k) => k
	vm.deviceName = 'Station'
	return vm
}

const lastPush = () => pushCalls[pushCalls.length - 1]
const reset = () => {
	storage.clear()
	pushCalls = []
	widgetData = ''
	runtime.resetWidgetConfig()
	devices.getWidgetData = async () => ({ code: 0, data: { modules: [] } })
	devices.getGraphData = async () => ({ code: 0, data: { list: {} } })
	devices.getDashboardData = async () => ({ code: 0, data: {} })
}

describe('syncWidgetSnapshot：编排', () => {
	test('首次写盘把桌面钉在首页这台设备上', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		const vm = makeVm()
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		t.mock.timers.tick(2000)
		assert.equal(runtime.getWidgetConfig().deviceId, 'A', '首次写盘要把 deviceId 钉住')
		assert.ok(pushCalls.length >= 1, '应该写了一次盘')
		assert.equal(lastPush().deviceId, 'A')
	})

	test('配置里选了另一台设备：不覆盖桌面，改补拉那台（10 分钟 TTL）', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		runtime.saveWidgetConfig({ deviceId: 'B' })
		let calls = []
		devices.getDashboardData = async (arg) => {
			calls.push(arg)
			return { code: 0, data: DASH }
		}
		const vm = makeVm()
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		assert.equal(calls.length, 1, '第二次在 TTL 内，不该再打')
		assert.equal(calls[0].device_id, 'B', '补拉的是配置那台 B')
		assert.ok(pushCalls.every((p) => p.deviceId === 'B'), '写出去的不该是首页那台 A')
	})

	test('same payload 指纹去重：重复推送只写一次', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		const vm = makeVm()
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		t.mock.timers.tick(2000)
		t.mock.timers.tick(2000)
		assert.equal(pushCalls.length, 1, '同样的 payload 只该写一次')
	})

	test('commitPayload 指纹：observedAt 前进要写盘，内容不变不写', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		const vm = makeVm()
		const base = { schemaVersion: 4, deviceId: 'A', modules: [], observedAt: 1000, updated: '10:00' }
		vm.commitPayload({ ...base })
		t.mock.timers.tick(2000)
		assert.equal(pushCalls.length, 1)
		// 同样的内容（updated/updatedShort 被排除）→ 不该写
		vm.commitPayload({ ...base, updated: '10:01', updatedShort: '10:01' })
		t.mock.timers.tick(2000)
		assert.equal(pushCalls.length, 1, '只改了 updated 不该重写')
		// 观测时间前进 → 必须写
		vm.commitPayload({ ...base, observedAt: 2000 })
		t.mock.timers.tick(2000)
		assert.equal(pushCalls.length, 2, 'observedAt 变了必须写盘')
	})

	test('remote 成功：用数据段合并写盘，不再走 dashboard 构建', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		uni.setStorageSync('user_id', 'u1') // remote 取数要登录态
		const vm = makeVm()
		// 先写一份底座（dashboard 构建）
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		t.mock.timers.tick(2000)
		widgetData = JSON.stringify(lastPush())
		pushCalls = []

		devices.getWidgetData = async () => ({
			code: 0,
			data: {
				modules: [
					{ key: '9', label: 'RemoteCard', readings: [{ key: 'pm25_co2', label: 'PM2.5', value: '12', unit: 'µg/m³' }] }
				],
				observedAt: 1234567890
			}
		})
		const vm2 = makeVm()
		await vm2.applyDashboard(DASH, runtime.getWidgetConfig(), 'A')
		t.mock.timers.tick(2000)
		assert.equal(pushCalls.length, 1, 'remote 成功应该写一次盘')
		assert.equal(lastPush().modules[0].key, '9', '写进去的应该是 remote 数据段，不是 dashboard 构建的那份')
		assert.equal(lastPush().modules[0].label, 'RemoteCard')
		assert.ok(lastPush().axis, '合并时必须补算 axis（token 段不跟着数据段更新）')
	})

	test('remote 空模块：不覆盖桌面，回落 dashboard', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		const vm = makeVm()
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		t.mock.timers.tick(2000)
		widgetData = JSON.stringify(lastPush())
		pushCalls = []
		uni.setStorageSync('user_id', 'u1')
		devices.getWidgetData = async () => ({ code: 0, data: { modules: [] } })
		const cfg = runtime.getWidgetConfig()
		const handled = await makeVm().applyRemote(cfg, 'A')
		assert.equal(handled, false, '空 modules 不算成功')
		assert.equal(pushCalls.length, 0, '不该写盘')
	})
})

describe('applyRemote：10 秒节流与回落', () => {
	test('10 秒内重复调用只打一次', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		let calls = 0
		devices.getWidgetData = async () => {
			calls += 1
			return {
				code: 0,
				data: {
					modules: [
						{
							key: '1',
							label: 'Outdoor',
							readings: [{ key: 'tempf', label: 'T', value: '21.4', unit: '°C' }]
						}
					],
					observedAt: Date.now()
				}
			}
		}
		const vm = makeVm()
		await vm.syncWidgetSnapshot(DASH, { deviceId: 'A' })
		t.mock.timers.tick(2000)
		widgetData = JSON.stringify(lastPush())
		const cfg = runtime.getWidgetConfig()
		const vm2 = makeVm({ widgetRemoteAt: Date.now() })
		const handled = await vm2.applyRemote(cfg, 'A')
		assert.equal(handled, true, '节流命中算「已处理」')
		assert.equal(calls, 0, '节流期内不该发请求')
	})

	test('remote 抛错 → 返回 false，交给 dashboard 兜底', async (t) => {
		reset()
		t.mock.timers.enable({ apis: ['setTimeout'] })
		devices.getWidgetData = async () => {
			throw { code: 500, msg: 'boom' }
		}
		const vm = makeVm()
		const handled = await vm.applyRemote(runtime.getWidgetConfig(), 'A')
		assert.equal(handled, false)
	})
})
