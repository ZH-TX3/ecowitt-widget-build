// 持久化边界：storage 的读写、坏数据、迁移与异常
//
// 配置全部落在 uni storage 里（一个 JSON），这一层没有后端兜底：
//   · 存坏了 / 解析不出 → 必须回落默认，不能把设置页和桌面一起搞挂
//   · 读写抛错（隐私模式 / 配额满）→ 调用方拿到归一后的配置，不抛
//   · 老 schema（标量 configVersion）→ 迁到 per-device 然后删键（不留第二来源）
//
// 跑法：node --test tests/widget-persistence.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-persist')

const SOURCES = [
	['common/widget', 'runtime'],
	['common/widget', 'payload'],
	['common/widget', 'request'],
	['common/widget', 'build'],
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

await mkdir(buildDir, { recursive: true })
for (const [dir, name] of SOURCES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	await writeFile(path.join(buildDir, `${name}.mjs`), rewrite(src), 'utf8')
}
const toUrl = (name) => 'file://' + path.join(buildDir, `${name}.mjs`).replace(/\\/g, '/')

// ---- 可控的 uni storage ----
const storage = new Map()
let throwOnRead = false
let throwOnWrite = false
globalThis.uni = {
	getStorageSync: (k) => {
		if (throwOnRead) throw new Error('storage unavailable')
		return storage.has(k) ? storage.get(k) : ''
	},
	setStorageSync: (k, v) => {
		if (throwOnWrite) throw new Error('quota exceeded')
		storage.set(k, v)
	},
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
const KEY = 'ecowitt_widget_config'

after(async () => {
	await rm(buildDir, { recursive: true, force: true })
})

const clear = () => {
	storage.clear()
	throwOnRead = false
	throwOnWrite = false
}

describe('storage 边界：读', () => {
	test('没存过 → 出厂默认（空表 / default 源）', () => {
		clear()
		const cfg = RT.getWidgetConfig()
		assert.deepEqual(cfg.configVersions, {})
		assert.deepEqual(cfg.configDirty, {})
		assert.equal(cfg.modulesSource, 'default')
		assert.equal(cfg.deviceId, '')
	})

	test('存了坏 JSON → 回落默认，不抛', () => {
		clear()
		storage.set(KEY, '{not json')
		const cfg = RT.getWidgetConfig()
		assert.equal(cfg.modulesSource, 'default')
		assert.ok(Array.isArray(cfg.modules))
	})

	test('存的是对象（旧写法）也能读', () => {
		clear()
		storage.set(KEY, { deviceId: 'A', modules: ['1', '2', '3'], modulesSource: 'remote' })
		const cfg = RT.getWidgetConfig()
		assert.equal(cfg.deviceId, 'A')
		assert.deepEqual(cfg.modules, ['1', '2', '3'])
		assert.equal(cfg.modulesSource, 'remote')
	})

	test('存的是别的类型（数字 / null）→ 回落默认', () => {
		clear()
		storage.set(KEY, 42)
		assert.equal(RT.getWidgetConfig().deviceId, '')
		storage.set(KEY, null)
		assert.ok(Array.isArray(RT.getWidgetConfig().modules))
	})

	test('storage 读抛错（隐私模式 / 权限）→ 默认，不抛', () => {
		clear()
		throwOnRead = true
		const cfg = RT.getWidgetConfig()
		throwOnRead = false
		assert.equal(cfg.modulesSource, 'default')
	})
})

describe('storage 边界：写与往返', () => {
	test('saveWidgetConfig 是补丁语义：只改一个字段，其余保留', () => {
		clear()
		RT.saveWidgetConfig({ deviceId: 'A', appearance: 'dark' })
		RT.saveWidgetConfig({ refreshMinutes: 60 })
		const cfg = RT.getWidgetConfig()
		assert.equal(cfg.deviceId, 'A')
		assert.equal(cfg.appearance, 'dark')
		assert.equal(cfg.refreshMinutes, 60, '补丁不该把别的字段冲掉')
	})

	test('版本号 / 脏位 / modulesSource 能存住也能读回', () => {
		clear()
		RT.saveWidgetConfig({
			deviceId: 'B',
			modulesSource: 'remote',
			configVersions: { B: 7, C: 2 },
			configDirty: { B: true }
		})
		const cfg = RT.getWidgetConfig()
		assert.deepEqual(cfg.configVersions, { B: 7, C: 2 })
		assert.deepEqual(cfg.configDirty, { B: true })
		assert.equal(cfg.modulesSource, 'remote')
	})

	test('写入抛错（配额满）→ 仍返回归一后的配置，不抛', () => {
		clear()
		throwOnWrite = true
		let cfg
		assert.doesNotThrow(() => {
			cfg = RT.saveWidgetConfig({ deviceId: 'A', appearance: 'light' })
		})
		throwOnWrite = false
		assert.equal(cfg.deviceId, 'A')
		assert.equal(cfg.appearance, 'light')
	})

	test('resetWidgetConfig 清掉 storage 回到默认', () => {
		clear()
		RT.saveWidgetConfig({ deviceId: 'A', appearance: 'dark' })
		RT.resetWidgetConfig()
		const cfg = RT.getWidgetConfig()
		assert.equal(cfg.deviceId, '')
		assert.equal(cfg.appearance, 'auto')
	})

	test('非法单位 / 刷新间隔在存的时候就被洗掉', () => {
		clear()
		RT.saveWidgetConfig({
			refreshMinutes: 7, // 不在 15 / 30 / 60 里
			units: { temperature: 'K', wind: 'mph' } // K 非法、mph 合法
		})
		const cfg = RT.getWidgetConfig()
		assert.equal([15, 30, 60].indexOf(cfg.refreshMinutes) >= 0, true, '刷新间隔必须是白名单值')
		assert.equal(cfg.units.wind, 'mph', '合法单位要留住')
		assert.notEqual(cfg.units.temperature, 'K', '非法单位要回落默认')
	})
})
