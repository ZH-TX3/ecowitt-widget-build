// 验证：新的通用构建器 `buildModules`（规则表驱动）与旧的 12 个手写构建器
// `modulesOf` 对同一份 dashboard 给出**同样的读数**，且新的输出结构满足契约铁律
// （readings 是唯一数据源，没有 attach / lines / rows / compact）。
//
// 跑法：node --test tests/widget-build.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const buildDir = path.join(here, '.build-build')

globalThis.uni = { getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {} }

// 仓库不是 `type: module`：把源码复制成 .mjs，相对 import 拍平成 ./x.mjs
const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g
const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget/spec', 'widget-spec'],
	['common/widget', 'build']
]
await mkdir(buildDir, { recursive: true })
for (const [dir, name] of FILES) {
	const src = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
	await writeFile(path.join(buildDir, `${name}.mjs`), src.replace(FLATTEN, "from './$1.mjs'"), 'utf8')
}
const toUrl = (n) => 'file://' + path.join(buildDir, n).replace(/\\/g, '/')

const { buildModules } = await import(toUrl('build.mjs'))
const { projectDashboard } = await import(toUrl('build.mjs'))
const { modulesOf } = await import(toUrl('payload.mjs'))
const { snapshotFromDashboard } = await import(toUrl('build.mjs'))

test.after(async () => rm(buildDir, { recursive: true, force: true }))

// ---------------------------------------------------------------------------
// 样例数据：一份完整的 dashboard
// ---------------------------------------------------------------------------

const NOW = 1771000000000
const env = (value, unit, extra) => Object.assign({ value, unit }, extra || {})

const STATION = {
	device_name: 'Backyard',
	last_update: 30,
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
				drew_tempin: env('12.8', '°C'),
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
		},
		{
			id: 11,
			title: 'CO₂ T&H',
			data: {
				tf_co2: env('22.4', '°C'),
				humi_co2: env('51', '%')
			}
		},
		{
			id: 7,
			title: 'Lightning',
			data: {
				lightning_num: env('12', ''),
				lightning: env('9', 'km'),
				min_1h_lightning: env('3', ''),
				min_daily_lightning: env('12', '')
			}
		}
	]
}

/** 少量历史序列（key 是 dashboard 字段名），用来验「曲线只给第一块」 */
const HISTORY = {
	tempf: [
		[NOW - 2 * 3600 * 1000, 20.1],
		[NOW - 3600 * 1000, 20.8],
		[NOW, 21.4]
	],
	tempinf: [
		{ t: NOW - 3600 * 1000, v: 23.0 },
		{ t: NOW, v: 23.1 }
	]
}

const buildOf = (data, extra) =>
	buildModules(Object.assign({ projected: projectDashboard(data, { now: NOW }), now: NOW }, extra || {}))

const readingsOf = (modules, key) => (modules.find((m) => m.key === key) || {}).readings || []
const readingOf = (modules, key, readingKey) =>
	readingsOf(modules, key).find((r) => r.key === readingKey) || null

// ---------------------------------------------------------------------------
// 结构
// ---------------------------------------------------------------------------

test('outdoor：4 条并列读数，顺序照 spec，主读数来自 tempf', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	const outdoor = modules.find((m) => m.key === '1')
	assert.ok(outdoor)
	assert.deepEqual(
		outdoor.readings.map((r) => r.key),
		['temperature', 'humidity', 'dewPoint', 'vpd']
	)
	const temp = outdoor.readings[0]
	assert.equal(temp.value, '21.4')
	assert.equal(temp.unit, '°C')
	// 读数名取信封的 title（后端文案优先）
	assert.equal(temp.label, 'Outdoor Temperature')
	// glyph 是纯声明：kind / icon / inSmall 都在 payload 顶层的 readingStyles 里，读数上不带
	assert.equal(temp.visual, undefined)
	assert.equal(outdoor.label, 'Outdoor')
	assert.equal(outdoor.key, '1')
	// buildModules 是中间层：还没跑 rewriteIdentity，accent 还在
	assert.equal(outdoor.accent, 'temp')
})

test('读数没有 attach / lines / rows / compact，模块没有 rows / compact', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	assert.ok(modules.length >= 6)
	for (const module of modules) {
		for (const banned of ['rows', 'compact', 'compactLabel']) {
			assert.equal(module[banned], undefined, `${module.key} 不该有 ${banned}`)
		}
		for (const reading of module.readings) {
			for (const banned of ['attach', 'lines', 'rows', 'compact']) {
				assert.equal(reading[banned], undefined, `${module.key}.${reading.key} 不该有 ${banned}`)
			}
			// 视觉件声明（inSmall 等）已经整体搬到 payload 的 readingStyles，读数上只可能剩 values / bearing
			if (reading.visual) {
				const keys = Object.keys(reading.visual)
				assert.ok(
					keys.every((k) => k === 'values' || k === 'bearing'),
					`${module.key}.${reading.key} 只该带 values / bearing，实际带了 ${keys.join(',')}`
				)
			}
		}
	}
})

test('曲线只给最终列表的第一个模块', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	assert.equal(modules[0].key, '1')
	assert.equal(modules[0].series.length, 3)
	assert.deepEqual(modules[0].series[modules[0].series.length - 1], [NOW, 21.4])
	modules.slice(1).forEach((m) => assert.equal(m.series, null, `${m.key} 不该有曲线`))
})

test('wind：direction 那条读数在（旧构建器漏了）', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	const wind = modules.find((m) => m.key === '5')
	assert.ok(wind)
	assert.deepEqual(
		wind.readings.map((r) => r.key),
		['speed', 'gust', 'direction']
	)
	assert.equal(readingOf(modules, '5', 'direction').value, '225')
	// 指针角度是「算不出来的那点参数」：kind / icon 在 readingStyles，这里只剩下角度。
	// bearing = 风向原样（225）—— 指向来源还是去向是画的事，原生各自 +180
	assert.deepEqual(readingOf(modules, '5', 'speed').visual, { bearing: 225 })
})

test('wind：没有方向角就不带 bearing，由原生按 fallback 降级成线描图标', () => {
	const data = JSON.parse(JSON.stringify(STATION))
	data.list[2].data.winddir = env('', '')
	const modules = buildOf(data, { history: HISTORY })
	const speed = readingOf(modules, '5', 'speed')
	assert.equal(speed.visual, undefined, '角度算不出来就不带参数，降级交给声明里的 fallback')
})

test('lightning：主读数是 lightning_num（次数），不是 lightning（距离）', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	const lightning = modules.find((m) => m.key === '7')
	assert.ok(lightning)
	assert.equal(lightning.readings[0].key, 'strikes')
	assert.equal(lightning.readings[0].value, '12')
	assert.equal(readingOf(modules, '7', 'closest').value, '9')
	assert.equal(readingOf(modules, '7', 'closest').unit, 'km')
	assert.equal(lightning.series, null)
})

// ---------------------------------------------------------------------------
// 缺数据不编数
// ---------------------------------------------------------------------------

test('没有 windspeedmph 就没有 wind 模块（只有风向角不算有风）', () => {
	const data = {
		last_update: 10,
		list: [
			{
				id: 5,
				title: 'Wind',
				data: { winddir: env('225', '°', { direction: 'SW' }) }
			}
		]
	}
	assert.deepEqual(buildOf(data), [])
})

test('present 生效：只有 tempf 时 outdoor 仍然出现，但只有 1 条读数', () => {
	const data = {
		last_update: 10,
		list: [{ id: 1, title: 'Outdoor', data: { tempf: env('21.4', '°C') } }]
	}
	const modules = buildOf(data)
	assert.deepEqual(modules.map((m) => m.key), ['1'])
	assert.equal(modules[0].readings.length, 1)
	assert.equal(modules[0].readings[0].key, 'temperature')
})

test('雨量：派生累计由曲线求和（点数 ÷ 4），窗口内点不够就给 null', () => {
	// 1 小时窗口只有 1 个点 → 算不出来
	const thin = { rainratein: [[NOW, 0.4]] }
	const thinModules = buildOf(STATION, { history: thin })
	assert.equal(readingOf(thinModules, '4', 'hourly'), null)

	// 4 个点（每个 0.4）= 1.6 ÷ 4 = 0.4
	const history = {
		rainratein: [
			[NOW - 45 * 60 * 1000, 0.4],
			[NOW - 30 * 60 * 1000, 0.4],
			[NOW - 15 * 60 * 1000, 0.4],
			[NOW, 0.4]
		]
	}
	const modules = buildOf(STATION, { history })
	const hourly = readingOf(modules, '4', 'hourly')
	assert.equal(hourly.value, '0.4')
	assert.equal(hourly.unit, 'mm')
	// 雨量不再画柱子：读数上不带任何视觉参数（声明在 readingStyles，参数按 value 现算）
	assert.equal(readingOf(modules, '4', 'rate').visual, undefined)
	assert.equal(readingOf(modules, '4', 'daily').visual, undefined)
	// 状态是**数据**（只有 rate 有），stateSlot 是**声明**（已搬到 readingStyles）
	assert.equal(readingOf(modules, '4', 'rate').state, 'raining')
	assert.equal(readingOf(modules, '4', 'daily').state, null)
})

test('雨量派生读数用自己的字段标题当名字，不跟 rate 撞名', () => {
	// 以前 label 都按 slot=rate 查标题，三条派生读数全叫「雨强」——
	// 设置页把雨量拖到第一位时多有出这三条（history 才有雨量曲线），下拉里就是三个重复项
	const data = {
		last_update: 30,
		list: [
			{
				id: 4,
				title: 'Rain',
				data: {
					rainratein: env('0.4', 'mm/h', { title: '雨强' }),
					dailyrainin: env('2.4', 'mm', { title: '今日雨量' }),
					hourlyrainin: env('0.4', 'mm', { title: '时降雨量' }),
					last24hrainin: env('5.6', 'mm', { title: '24 小时降雨量' }),
					weeklyrainin: env('12.3', 'mm', { title: '本周降雨量' })
				}
			}
		]
	}
	const history = {
		rainratein: [
			[NOW - 45 * 60 * 1000, 0.4],
			[NOW - 30 * 60 * 1000, 0.4],
			[NOW - 15 * 60 * 1000, 0.4],
			[NOW, 0.4]
		]
	}
	const readings = readingsOf(buildOf(data, { history }), '4')
	assert.deepEqual(
		readings.map((r) => r.key + '=' + r.label),
		['rate=雨强', 'daily=今日雨量', 'hourly=时降雨量', 'day24=24 小时降雨量', 'week=本周降雨量']
	)
})

test('co2-pm 二选一：有 AQI 出 aqi，没有就出 pm25', () => {
	const withAqi = {
		last_update: 10,
		list: [
			{
				id: 9,
				title: 'CO₂ / PM',
				data: {
					pm25_real_time_aqi_co2: env('42', ''),
					pm25_co2: env('8', 'µg/m³')
				}
			}
		]
	}
	const aqiModules = buildOf(withAqi)
	// 9 号组合卡只有 AQI / PM2.5 两条读数 —— dashboard 的 9 号分支不画 PM10，
	// 就算数据里带了 pm10_co2 也不该冒出一条「PM10」选项
	assert.deepEqual(aqiModules[0].readings.map((r) => r.key), ['aqi', 'pm25'])
	assert.equal(aqiModules[0].readings[0].visual, undefined, 'gauge 的 ratio 是 value 的函数，原生自己算')

	const noAqi = {
		last_update: 10,
		list: [{ id: 9, title: 'CO₂ / PM', data: { pm25_co2: env('8', 'µg/m³') } }]
	}
	const pmModules = buildOf(noAqi)
	assert.deepEqual(pmModules[0].readings.map((r) => r.key), ['pm25'])
	assert.equal(pmModules[0].readings[0].visual, undefined)
})

test('co2 / co2-pm：一个模板多张卡，字段按卡片 id 解，不许整块消失', () => {
	// 真机踩过：8 = 室外 CO2（co2 / co2_24h）、50 = **室内** CO2（co2in / co2in_24h）。
	// 规则表以前只写死 8 号那套，50 号卡 present 不命中 → 模块连影子都没有，
	// 设置页 config.modules 里有 50、界面上却少一块。
	const dash = {
		last_update: 10,
		list: [
			{
				id: 8,
				title: 'CO2',
				data: {
					co2: env('612', 'ppm'),
					co2_24h: env('588', 'ppm'),
					max_daily_co2: env('780', 'ppm', { time: '08:20' }),
					min_daily_co2: env('520', 'ppm', { time: '16:40' })
				}
			},
			{
				id: 50,
				title: 'CO2 Indoor',
				data: {
					co2in: env('915', 'ppm'),
					co2in_24h: env('870', 'ppm'),
					max_daily_co2in: env('1200', 'ppm', { time: '09:10' }),
					min_daily_co2in: env('640', 'ppm', { time: '17:30' })
				}
			},
			// co2-pm 八张卡各测一个粒径：10 = PM10、52 = PM1、53 = PM4、13 = PM2.5 通道 1
			{ id: 10, title: 'PM10', data: { pm10_real_time_aqi_co2: env('55', ''), pm10_co2: env('21', 'µg/m³') } },
			{ id: 52, title: 'PM1', data: { pm1_real_time_aqi_co2: env('33', ''), pm1_co2: env('5', 'µg/m³') } },
			{ id: 53, title: 'PM4', data: { pm4_real_time_aqi_co2: env('44', ''), pm4_co2: env('9', 'µg/m³') } },
			{ id: 13, title: 'PM ch1', data: { real_time_aqi_ch1: env('30', ''), pm25_ch1: env('7', 'µg/m³') } }
		]
	}
	const modules = buildOf(dash)
	assert.deepEqual(modules.map((m) => m.key), ['8', '50', '10', '52', '53', '13'])

	// 两个 id 各自读自己的那份，互不借数
	assert.equal(readingOf(modules, '8', 'level').value, '612')
	assert.equal(readingOf(modules, '50', 'level').value, '915')
	assert.equal(readingOf(modules, '50', 'avg24').value, '870')
	// 极值按解出来的字段拼（max_daily_co2in / min_daily_co2in），不是写死的 co2
	assert.deepEqual(readingOf(modules, '50', 'level').peak, {
		max: { value: '1200', time: '09:10' },
		min: { value: '640', time: '17:30' }
	})
	assert.deepEqual(readingOf(modules, '8', 'level').peak, {
		max: { value: '780', time: '08:20' },
		min: { value: '520', time: '16:40' }
	})

	// co2-pm：AQI 打头，读数来自那张卡自己的粒径；没有 AQI 的卡才落到 PM 当前值
	assert.deepEqual(readingsOf(modules, '10').map((r) => r.key), ['aqi', 'pm25'])
	assert.equal(readingOf(modules, '10', 'aqi').value, '55')
	assert.equal(readingOf(modules, '10', 'pm25').value, '21')
	assert.equal(readingOf(modules, '52', 'aqi').value, '33')
	assert.equal(readingOf(modules, '53', 'aqi').value, '44')
	assert.equal(readingOf(modules, '13', 'aqi').value, '30')
	assert.equal(readingOf(modules, '13', 'pm25').value, '7')
})

test('排序：没有 moduleKeys 时跟 dashboard 卡片先后走，limit 生效', () => {
	const modules = buildOf(STATION, { history: HISTORY })
	assert.deepEqual(
		modules.map((m) => m.key),
		['1', '2', '5', '4', '6', '3', '11', '7']
	)
	// 压电雨量没有任何读数 → 不进列表（缺数据不做空壳）
	// 压电同属 `rain` 模板，但这台设备只有 4 号卡 → 只有一块雨量模块
	assert.equal(modules.filter((m) => m.key === '4').length, 1)

	const limited = buildOf(STATION, { history: HISTORY, limit: 3 })
	assert.deepEqual(limited.map((m) => m.key), ['1', '2', '5'])

	// 顺序只有一个来源：配置里 modules 的数组顺序
	const ordered = buildOf(STATION, {
		history: HISTORY,
		moduleKeys: ['pressure', 'outdoor'] })
	assert.deepEqual(ordered.map((m) => m.key), ['6', '1'])
	assert.equal(ordered[0].series, null)
	assert.ok(ordered[1].series === null)
})

test('曲线兜底：声明的 series 没数据时按读数顺序找一条（souv：辐射优先，没有才拿 UV）', () => {
	const data = {
		last_update: 10,
		list: [
			{
				id: 3,
				title: 'Solar',
				data: { solarradiation: env('412', 'W/m²'), uv: env('4.2', '') }
			}
		]
	}
	const modules = buildOf(data, {
		history: { uv: [[NOW - 3600 * 1000, 4.0], [NOW, 4.2]] }
	})
	assert.equal(modules[0].key, '3')
	assert.equal(modules[0].series.length, 2)
})

// ---------------------------------------------------------------------------
// 极值补全：dashboard 画了但规则表以前没声明的四条读数
// ---------------------------------------------------------------------------

test('极值：绝对气压 / 阵风 / PM2.5·PM10 / UV 都跟着读数出 peak', () => {
	const data = {
		last_update: 10,
		list: [
			{
				id: 6,
				title: 'Pressure',
				data: {
					baromrelin: env('1013.2', 'hPa'),
					baromabsin: env('1008.1', 'hPa'),
					max_daily_baromabsin: env('1010.0', 'hPa', { time: '10:00' }),
					min_daily_baromabsin: env('1006.2', 'hPa', { time: '03:00' })
				}
			},
			{
				id: 5,
				title: 'Wind',
				data: {
					windspeedmph: env('12.4', 'km/h'),
					windgustmph: env('21.7', 'km/h'),
					winddir: env('180', '°'),
					max_daily_windgustmph: env('27.9', 'km/h')
				}
			},
			{
				id: 9,
				title: 'CO₂ / PM',
				data: {
					pm25_real_time_aqi_co2: env('42', 'AQI'),
					pm25_co2: env('8', 'µg/m³'),
					max_daily_pm25_co2: env('31', 'µg/m³', { time: '09:15' })
				}
			},
			{
				id: 3,
				title: 'Solar',
				data: {
					solarradiation: env('412', 'W/m²'),
					uv: env('4.2', ''),
					max_daily_uv: env('6.8', '', { time: '12:30' })
				}
			}
		]
	}
	const modules = buildOf(data)

	// 绝对气压：以前只有相对气压带极值，最高最低躺在信封里出不来
	assert.deepEqual(readingOf(modules, '6', 'absolute').peak, {
		max: { value: '1010.0', time: '10:00' },
		min: { value: '1006.2', time: '03:00' }
	})
	// 阵风只有当日最大，单向语义
	assert.deepEqual(readingOf(modules, '5', 'gust').peak, { max: { value: '27.9', time: '' } })
	// PM2.5 同样只有最大
	assert.deepEqual(readingOf(modules, '9', 'pm25').peak, { max: { value: '31', time: '09:15' } })
	// UV
	assert.deepEqual(readingOf(modules, '3', 'index').peak, { max: { value: '6.8', time: '12:30' } })
})

// ---------------------------------------------------------------------------
// 新增组件：bgt（暑热指数）/ wb64（干湿状态）
// ---------------------------------------------------------------------------

test('bgt：wbgt + bgt 两条读数，各自带极值，bgt 还有变化量', () => {
	const data = {
		last_update: 10,
		list: [
			{
				id: 75,
				title: 'Heat Index',
				data: {
					wbgt: env('31.2', '°C', { title: 'WBGT' }),
					bgt: env('38.4', '°C', { title: 'BGT' }),
					bgt_increment: env('0.4', '°C'),
					max_daily_wbgt: env('34.6', '°C', { time: '14:10' }),
					min_daily_wbgt: env('26.1', '°C', { time: '05:20' }),
					max_daily_bgt: env('44.2', '°C', { time: '14:05' }),
					min_daily_bgt: env('30.0', '°C', { time: '05:30' })
				}
			}
		]
	}
	const modules = buildOf(data)
	assert.deepEqual(modules.map((m) => m.key), ['75'])
	assert.equal(modules[0].label, 'Heat Index')
	assert.deepEqual(modules[0].readings.map((r) => r.key), ['wbgt', 'bgt'])

	const wbgt = readingOf(modules, '75', 'wbgt')
	assert.equal(wbgt.value, '31.2')
	assert.equal(wbgt.label, 'WBGT')
	assert.deepEqual(wbgt.peak, {
		max: { value: '34.6', time: '14:10' },
		min: { value: '26.1', time: '05:20' }
	})

	const bgt = readingOf(modules, '75', 'bgt')
	assert.deepEqual(bgt.delta, { value: '0.4' })
	assert.deepEqual(bgt.peak, {
		max: { value: '44.2', time: '14:05' },
		min: { value: '30.0', time: '05:30' }
	})
})

test('wb64：上屏的是节点里的 direction 文本，不是那个 0/1', () => {
	const capped = (value, direction) => {
		const node = env(value, '')
		node.direction = direction
		node.title = 'Rain Level'
		return node
	}
	const wet = buildOf({
		last_update: 10,
		list: [{ id: 93, title: 'Rain Level', data: { rain_level: capped('1', 'Wet') } }]
	})
	assert.deepEqual(wet.map((m) => m.key), ['93'])
	assert.equal(wet[0].readings[0].key, 'rain_level')
	assert.equal(wet[0].readings[0].value, 'Wet')
	assert.equal(wet[0].readings[0].label, 'Rain Level')
	// value=1 = 有雨 → 状态槽给 raining（两端据此画水滴）
	assert.equal(wet[0].readings[0].state, 'raining')

	// value=0 = 干燥 → state 必须是 null（留空，不是 'dry' 这种枚举：
	// 没声明状态槽的读数会被原生把枚举当文字画出来）
	const dry = buildOf({
		last_update: 10,
		list: [{ id: 93, title: 'Rain Level', data: { rain_level: capped('0', 'Dry') } }]
	})
	assert.equal(dry[0].readings[0].value, 'Dry')
	assert.equal(dry[0].readings[0].state, null)

	// 离线：value 是 '-' → 放开 '-' 的限制后照收，上屏的仍是 direction 文本
	const offline = buildOf({
		last_update: 10,
		list: [{ id: 93, title: 'Rain Level', data: { rain_level: capped('-', 'Offline') } }]
	})
	assert.deepEqual(offline.map((m) => m.key), ['93'])
	assert.equal(offline[0].readings[0].value, 'Offline')
	assert.equal(offline[0].readings[0].state, null)
})

test('wqt：八条并列读数，顺序照 dashboard，状态行打头、值直通', () => {
	const data = {
		last_update: 10,
		list: [
			{
				id: 92,
				title: 'Water Quality',
				data: {
					// 状态节点：值是文本、没有 unit（dashboard 里带 des_key 供详情页用）
					wqt_st: { title: 'Status', value: 'Good', des_key: 'wqt_st' },
					wqt_ec: env('215', 'µS/cm', { title: 'EC', color: '#8dac2d' }),
					wqt_tds: env('143', 'ppm', { title: 'TDS' }),
					wqt_cod: env('12', 'mg/L', { title: 'COD' }),
					wqt_toc: env('4.2', 'mg/L', { title: 'TOC' }),
					wqt_turb: env('3.5', 'NTU', { title: 'Turbidity' }),
					wqt_co2: env('412', 'ppm', { title: 'CO₂' }),
					wqt_temp: env('21.4', '°C', { title: 'Temperature' })
				}
			}
		]
	}
	const modules = buildOf(data)
	assert.deepEqual(modules.map((m) => m.key), ['92'])
	assert.equal(modules[0].label, 'Water Quality')
	assert.deepEqual(
		modules[0].readings.map((r) => r.key),
		['st', 'ec', 'tds', 'cod', 'toc', 'turb', 'co2', 'temp']
	)

	const status = readingOf(modules, '92', 'st')
	assert.equal(status.value, 'Good')
	assert.equal(status.unit, '')
	assert.equal(status.label, 'Status')

	// 数值 / 单位照信封直通，不重新格式化
	const ec = readingOf(modules, '92', 'ec')
	assert.equal(ec.value, '215')
	assert.equal(ec.unit, 'µS/cm')
	assert.equal(ec.label, 'EC')
	// 值只给到一条也照收（缺数据不编数）
	const solo = buildOf({
		last_update: 10,
		list: [{ id: 92, title: 'Water Quality', data: { wqt_temp: env('21.4', '°C', { title: 'Temperature' }) } }]
	})
	assert.deepEqual(solo[0].readings.map((r) => r.key), ['temp'])
})

// ---------------------------------------------------------------------------
// 多通道：soil / temp-ch / leaf-ch / lds / soilEC
// ---------------------------------------------------------------------------

test('多通道：五个模板的字段按卡片通道展开', () => {
	const data = {
		last_update: 10,
		list: [
			{
				// 25 → 通道 1
				id: 25,
				title: 'Soil 1',
				data: {
					soilmoisture1: env('33', '%', { title: 'Soil Moisture' }),
					soilad1: env('120', 'µS/cm'),
					max_daily_soilmoisture1: env('41', '%', { time: '12:00' }),
					min_daily_soilmoisture1: env('29', '%', { time: '06:00' })
				}
			},
			{
				// 62 → 通道 9（firstChannel，不是 1）
				id: 62,
				title: 'Soil 9',
				data: {
					soilmoisture9: env('47', '%'),
					max_daily_soilmoisture9: env('52', '%'),
					min_daily_soilmoisture9: env('44', '%')
				}
			},
			{
				id: 33,
				title: 'Temp Ch1',
				data: {
					tf_ch1: env('18.6', '°C'),
					max_daily_tf_ch1: env('24.1', '°C'),
					min_daily_tf_ch1: env('12.3', '°C')
				}
			},
			{
				id: 41,
				title: 'Leaf Ch1',
				data: {
					leafwetness_ch1: env('58', '%'),
					max_daily_leafwetness_ch1: env('91', '%'),
					min_daily_leafwetness_ch1: env('12', '%')
				}
			},
			{
				id: 70,
				title: 'Leak 1',
				data: {
					air_ch1: env('21.0', '°C'),
					max_daily_air_ch1: env('26.5', '°C'),
					min_daily_air_ch1: env('15.8', '°C'),
					depth_ch1: env('3', 'mm'),
					ldsheat_ch1: env('1', ''),
					peak_ch1: env('0', '')
				}
			},
			{
				id: 76,
				title: 'Soil EC 1',
				data: {
					soil_ec_hum1: env('44', '%'),
					soil_ec1: env('186', 'µS/cm'),
					soil_ec_temp1: env('17.2', '°C'),
					max_daily_soil_ec_hum1: env('49', '%'),
					min_daily_soil_ec_hum1: env('41', '%'),
					max_daily_soil_ec1: env('240', 'µS/cm'),
					min_daily_soil_ec1: env('150', 'µS/cm'),
					max_daily_soil_ec_temp1: env('22.0', '°C'),
					min_daily_soil_ec_temp1: env('14.5', '°C')
				}
			}
		]
	}
	const modules = buildOf(data)
	assert.deepEqual(modules.map((m) => m.key), ['25', '62', '33', '41', '70', '76'])

	// soil：62 号卡是通道 9，不是通道 1
	assert.deepEqual(readingOf(modules, '25', 'moisture').peak, {
		max: { value: '41', time: '12:00' },
		min: { value: '29', time: '06:00' }
	})
	assert.equal(readingOf(modules, '62', 'moisture').value, '47')
	assert.equal(readingOf(modules, '25', 'soilad').value, '120')

	// temp-ch / leaf-ch：单读数 + 双向极值
	assert.deepEqual(readingOf(modules, '33', 'temperature').peak.max, { value: '24.1', time: '' })
	assert.equal(readingOf(modules, '41', 'leafwetness').value, '58')

	// lds：深度打头（这块卡的身份是漏水），空气温度第二并带极值
	assert.deepEqual(
		readingsOf(modules, '70').map((r) => r.key),
		['depth', 'air', 'peak']
	)
	assert.deepEqual(readingOf(modules, '70', 'air').peak, {
		max: { value: '26.5', time: '' },
		min: { value: '15.8', time: '' }
	})

	// soilEC：湿度 / EC / 温度三条，各有极值
	assert.deepEqual(
		readingsOf(modules, '76').map((r) => r.key),
		['humidity', 'ec', 'temperature']
	)
	assert.equal(readingOf(modules, '76', 'ec').value, '186')
	assert.deepEqual(readingOf(modules, '76', 'temperature').peak, {
		max: { value: '22.0', time: '' },
		min: { value: '14.5', time: '' }
	})
})
