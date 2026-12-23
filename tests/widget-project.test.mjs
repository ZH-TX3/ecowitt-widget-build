// 验证：`projectDashboard`（dashboard 响应 → 信封袋）的投影结果。
//
// 以前这个文件是「新投影 vs 旧六张映射表」的对拍测试 —— 那六张表已经随
// `widgetSource.js` 一起删了，对照物没得抄，所以现在直接断言**内联的固定期望值**：
// 同一份 dashboard 投出来必须永远是这些信封、这些变化量、这些极值。
//
// 跑法：node --test tests/widget-project.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-project')

globalThis.uni = { getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {} }

const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g
const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget', 'payload'],
	['common/widget', 'build'],
	['common/widget/spec', 'widget-spec']
]
await mkdir(buildDir, { recursive: true })
for (const [dir, name] of FILES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	await writeFile(path.join(buildDir, `${name}.mjs`), src.replace(FLATTEN, "from './$1.mjs'"), 'utf8')
}
const toUrl = (n) => 'file://' + path.join(buildDir, n).replace(/\\/g, '/')

const { projectDashboard, deltaOf, peakOf, cellOf, rainStateOf, rememberDashboard, recentDashboardOf } = await import(toUrl('build.mjs'))

test.after(async () => rm(buildDir, { recursive: true, force: true }))

const NOW = 1000000
const env = (value, unit, extra) => Object.assign({ value, unit }, extra || {})
const GOLDEN = {
	device_name: 'Backyard',
	last_update: 90,
	list: [
		{
			id: 1,
			title: 'Outdoor',
			data: {
				tempf: env('21.4', '°C', { title: 'Outdoor Temperature' }),
				humidity: env('63', '%', { title: 'Outdoor Humidity' }),
				drew_temp: env('14.1', '°C'),
				vpd: env('0.86', 'kPa'),
				tempf_increment: env('0.3', '°C', { symbol: 1 }),
				max_daily_tempf: env('26.8', '°C', { time: '14:20' }),
				min_daily_tempf: env('11.2', '°C', { time: '05:10' }),
				max_daily_humidity: env('88', '%', { time: '04:50' }),
				min_daily_humidity: env('41', '%', { time: '15:05' })
			}
		},
		{
			id: 2,
			title: 'Indoor',
			data: {
				tempinf: env('23.1', '°C'),
				humidityin: env('55', '%'),
				tempinf_increment: env('-0.2', '°C', { symbol: -1 })
			}
		},
		{
			id: 5,
			title: 'Wind',
			data: {
				windspeedmph: env('8.2', 'km/h'),
				windgustmph: env('19.8', 'km/h'),
				winddir: env('225', '°', { direction: 'SW' }),
				max_daily_windgustmph: env('26.5', 'km/h')
			}
		},
		{
			id: 4,
			title: 'Rain',
			data: {
				rainratein: env('0.4', 'mm/h'),
				dailyrainin: env('2.4', 'mm'),
				srain_piezo: env('1', '')
			}
		},
		{
			id: 6,
			title: 'Pressure',
			data: {
				baromrelin: env('1012.3', 'hPa'),
				baromabsin: env('1008.4', 'hPa'),
				baromrelin_increment: env('0.1', 'hPa', { symbol: 1 }),
				max_daily_baromrelin: env('1013.0', 'hPa', { time: '10:00' }),
				min_daily_baromrelin: env('1010.2', 'hPa', { time: '03:00' })
			}
		},
		{
			id: 3,
			title: 'Solar',
			data: {
				solarradiation: env('412', 'W/m²'),
				uv: env('4.2', ''),
				max_daily_uv: env('6.8', '', { time: '12:30' }),
				sunrise_time: env('06:12', ''),
				sunset_time: env('17:48', '')
			}
		}
	]
}

const projected = () => projectDashboard(GOLDEN, { now: NOW })

test('信封：key 就是 dashboard 的 key，text / unit / raw 三层原样', () => {
	const p = projected()
	const expected = {
		tempf: { text: '21.4', unit: '°C', raw: 21.4 },
		humidity: { text: '63', unit: '%', raw: 63 },
		drew_temp: { text: '14.1', unit: '°C', raw: 14.1 },
		vpd: { text: '0.86', unit: 'kPa', raw: 0.86 },
		tempinf: { text: '23.1', unit: '°C', raw: 23.1 },
		humidityin: { text: '55', unit: '%', raw: 55 },
		windspeedmph: { text: '8.2', unit: 'km/h', raw: 8.2 },
		windgustmph: { text: '19.8', unit: 'km/h', raw: 19.8 },
		max_daily_windgustmph: { text: '26.5', unit: 'km/h', raw: 26.5 },
		rainratein: { text: '0.4', unit: 'mm/h', raw: 0.4 },
		dailyrainin: { text: '2.4', unit: 'mm', raw: 2.4 },
		baromrelin: { text: '1012.3', unit: 'hPa', raw: 1012.3 },
		baromabsin: { text: '1008.4', unit: 'hPa', raw: 1008.4 },
		solarradiation: { text: '412', unit: 'W/m²', raw: 412 },
		uv: { text: '4.2', unit: '', raw: 4.2 },
		// 时间这类非数值文本：只给 text / unit，没有 raw
		sunrise_time: { text: '06:12', unit: '' }
	}
	Object.keys(expected).forEach((field) => {
		assert.deepEqual(p.envelopes[field], { ...expected[field] })
	})
	// 缺测不是 0，是「这个键根本没有」
	assert.equal(p.envelopes.co2, undefined)
	// 非数值文本也照收，只是没有 raw（`06:12` 这种要原样上屏）
	assert.equal(p.envelopes.sunrise_time.text, '06:12')
	assert.equal(p.envelopes.sunrise_time.raw, undefined)
})

test('信封：空串才算缺测；`-` 放开，按原文保留', () => {
	assert.equal(cellOf({ value: '' }), null)
	assert.deepEqual(cellOf({ value: '-' }), { text: '-', unit: '' })
	assert.equal(cellOf({ value: null }), null)
	assert.equal(cellOf(null), null)
	// 认不出单位的照给 text，raw 只在能转成数字时才有
	assert.deepEqual(cellOf({ value: 'abc', unit: 'x' }), { text: 'abc', unit: 'x' })
})

test('变化量按 <field>_increment 推：只给带符号的数值原文', () => {
	const p = projected()
	// 方向就是符号本身，没有 dir / symbol 这类第二个字段：
	// 升降怎么画是原生的事（正 ▲ / 负 ▼ / 零不画）
	assert.deepEqual(deltaOf(p.nodes, 'tempf'), { value: '0.3' })
	assert.deepEqual(deltaOf(p.nodes, 'tempinf'), { value: '-0.2' })
	assert.deepEqual(deltaOf(p.nodes, 'baromrelin'), { value: '0.1' })
	// 没有 *_increment 信封 = 这个量没有变化量，不是错误
	assert.equal(deltaOf(p.nodes, 'humidity'), null)
	assert.equal(deltaOf(p.nodes, 'solarradiation'), null)
})

test('极值按 max_daily_ / min_daily_ 推；同值也照发 min', () => {
	const p = projected()
	assert.deepEqual(peakOf(p.nodes, 'tempf'), {
		max: { value: '26.8', time: '14:20' },
		min: { value: '11.2', time: '05:10' }
	})
	assert.deepEqual(peakOf(p.nodes, 'humidity'), {
		max: { value: '88', time: '04:50' },
		min: { value: '41', time: '15:05' }
	})
	// 单向语义：只有 max 信封，就没有 min
	assert.deepEqual(peakOf(p.nodes, 'windspeedmph'), null)
	assert.deepEqual(peakOf(p.nodes, 'max_daily_windgustmph'), null)
	// 最高最低同值也发：跨零点只有一个采样、读数恒定时两边文本一样，
	// 数据层不替渲染层决定「值一样就别画」
	const flat = { max_daily_tempf: { value: '20' }, min_daily_tempf: { value: '20' } }
	assert.deepEqual(peakOf(flat, 'tempf'), {
		max: { value: '20', time: '' },
		min: { value: '20', time: '' }
	})
})

test('单位制 / 连接状态 / 采样时刻 / 雨状态', () => {
	const p = projected()
	assert.deepEqual(p.units, { temperature: 'C', wind: 'km/h', rain: 'mm', pressure: 'hPa' })
	assert.equal(p.connected, true)
	// last_update 是「距上次上报的秒数」
	assert.equal(p.observedAt, NOW - 90 * 1000)
	assert.equal(p.rainState, 'raining')
	// -1 = 无数据：不冒充在线，也不给采样时刻
	const off = projectDashboard({ ...GOLDEN, last_update: -1 }, { now: NOW })
	assert.equal(off.connected, false)
	assert.equal(off.observedAt, null)
	// 雨状态码 2 = 漏水传感器离线 → 不宣称有没有雨
	assert.equal(rainStateOf({ srain_piezo: { value: '2' } }), null)
	// 0 = 无雨：**也是 null**。设计稿是「有雨画水滴、无雨留空」，
	// 两端原生只判 state 是否为空、不看内容，给 'dry' 它们照样画一个水滴
	assert.equal(rainStateOf({ srain_piezo: { value: '0' } }), null)
	assert.equal(rainStateOf({ srain_piezo: { value: '9' } }), 'raining')
	assert.equal(rainStateOf({}), null)
})

test('模块名和顺序按 dashboard 卡片的 id 走', () => {
	const p = projected()
	// 卡片顺序就是顺序；`rain` 是一个模板，这张设备上只有 4 号卡一块
	assert.deepEqual(p.moduleOrder, ['outdoor', 'indoor', 'wind', 'rain', 'pressure', 'solar'])
	assert.equal(p.moduleTitles.outdoor, 'Outdoor')
	assert.equal(p.moduleTitles.solar, 'Solar')
	assert.equal(p.moduleTitles.rain, 'Rain')
	// 同一张卡上既有翻斗信封也不影响：模板只有一个，不会分裂成两块
	assert.equal(p.moduleInstances.rain.length, 1)
	assert.deepEqual(p.moduleIds.rain, 4)
	// 读数名取信封自己的 title，键是 dashboard 字段名
	assert.equal(p.readingTitles.tempf, 'Outdoor Temperature')
	assert.equal(p.readingTitles.humidity, 'Outdoor Humidity')
	assert.equal(p.readingTitles.drew_temp, undefined)
	// 信封归属于哪张卡片（模块名兜底时会用到）
	assert.equal(p.owners.tempf, 'Outdoor')
})

test('没有数据 / 没有 list 都不抛，返回空袋子', () => {
	const empty = projectDashboard(null)
	assert.deepEqual(empty.envelopes, {})
	assert.deepEqual(empty.moduleOrder, [])
	assert.equal(empty.connected, false)
	assert.equal(empty.observedAt, null)
	assert.equal(projectDashboard({}).connected, false)
	// list 是对象 map 也认（接口两种形状都用过）
	const asMap = projectDashboard({ last_update: 10, list: { a: GOLDEN.list[0] } }, { now: NOW })
	assert.deepEqual(asMap.moduleOrder, ['outdoor'])
	assert.equal(asMap.envelopes.tempf.text, '21.4')
})

test('首页 dashboard 内存缓存：按设备存、同名覆盖、过期失效', () => {
	const a = { list: [] }
	rememberDashboard('D1', a, 1000)
	assert.equal(recentDashboardOf('D1', 60 * 1000, 2000), a)
	// 别的设备不串
	assert.equal(recentDashboardOf('D2', 60 * 1000, 2000), null)
	// 过期后返回 null
	assert.equal(recentDashboardOf('D1', 60 * 1000, 1000 + 61 * 1000), null)
	// 同设备再记一笔会覆盖
	const b = { list: [{ id: 1 }] }
	rememberDashboard('D1', b, 5000)
	assert.equal(recentDashboardOf('D1', 60 * 1000, 6000), b)
	// 空 id / 空数据不记
	rememberDashboard('', a, 7000)
	rememberDashboard('D3', null, 7000)
	assert.equal(recentDashboardOf('', 60 * 1000, 7000), null)
	assert.equal(recentDashboardOf('D3', 60 * 1000, 7000), null)
})
