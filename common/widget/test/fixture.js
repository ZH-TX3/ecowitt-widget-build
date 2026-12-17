/**
 * 小组件内置示例数据（fixture）
 *
 * 调试台和设置页在没有登录态 / 没连设备时用它把视觉定死。
 * 数据是确定性生成的（固定种子），同一时刻刷新结果一致，方便对图。
 *
 * 结构跟生产路径**完全一样**：一份假的 dashboard 响应 → `projectDashboard()`
 * → 信封袋。这样样例数据和真实数据走同一条构建链路，不会出现「样例能画、真机画不出」
 * 这种只在预览里成立的形状。
 *
 * 历史按 **dashboard 字段名** 归类（`tempf` / `rainratein`），与 `buildModules` 的
 * `history` 入参同一套拼写。点里的数值就是展示单位：构建器不再换算。
 */

import { projectDashboard } from '../build.js'

/** 一张卡：data 里每个键就是一个信封，跟接口返回的 list 项同形状 */
/**
 * 一张卡片。**title 必给** —— 模块名就取它（客户端的 i18n 不再兜模块名，
 * 真实接口一定带 title，样例不带就会显示空白）。
 */
/**
 * 读数名（信封的 `title`）。**真实接口一定会给**，样例里不给的话桌面次级行就没有标题 ——
 * 调试台上验证 medium 左栏时会被误当成「布局把标题吃了」。
 * 这里按 dashboard 字段名钉一份英文，跟卡片名（Outdoor / Wind…）同一语言。
 */
const FIELD_TITLES = {
	tempf: 'Temperature', tempinf: 'Temperature',
	humidity: 'Humidity', humidityin: 'Humidity',
	drew_temp: 'Dew Point', drew_tempin: 'Dew Point',
	vpd: 'VPD',
	windspeedmph: 'Wind Speed', windgustmph: 'Gust', winddir: 'Direction',
	rainratein: 'Rain Rate', dailyrainin: 'Daily', eventrainin: 'Event',
	rrain_piezo: 'Rain Rate', drain_piezo: 'Daily', erain_piezo: 'Event', srain_piezo: 'Status',
	baromrelin: 'Relative', baromabsin: 'Absolute',
	solarradiation: 'Solar', uv: 'UV',
	co2: 'CO2', co2_24h: '24h Avg',
	pm25_co2: 'PM2.5', pm10_co2: 'PM10', pm25_real_time_aqi_co2: 'AQI',
	tf_co2: 'Temperature', humi_co2: 'Humidity',
	lightning: 'Distance', lightning_num: 'Strikes',
	sunrise_time: 'Sunrise', sunset_time: 'Sunset'
}

/** 卡片：模块名取 `title`，读数名取信封的 `title`（样例按字段名补一份） */
const card = (id, title, data) => ({
	id,
	title,
	data: Object.fromEntries(Object.entries(data).map(([field, value]) => {
		const hit = FIELD_TITLES[field]
		return [field, hit && value && value.title == null ? Object.assign({ title: hit }, value) : value]
	}))
})
const env = (value, unit, extra) => Object.assign({ value, unit }, extra || {})

/**
 * 演示用 dashboard。卡片顺序 = 小组件的模块顺序（跟随首页的排布），
 * 所以这里按「室外 → 室内 → 风 → 雨 → 气压 → 日照 → CO₂ → PM → CO₂温湿度 → 雷电」排。
 *
 * 卡片**不写标题**：一是让预览走文案兜底（多语言才生效），二是真实 dashboard 的标题
 * 由用户在首页改，样例里钉死一个名字反而会跟桌面上的对不上。
 */
export const DEMO_DASHBOARD = {
	device_name: 'Backyard Station',
	// 距上次上报的秒数；-1 = 无数据
	last_update: 30,
	list: [
		card(1, 'Outdoor', {
			tempf: env('21.4', '°C'),
			humidity: env('62', '%'),
			drew_temp: env('13.7', '°C'),
			vpd: env('0.94', 'kPa'),
			tempf_increment: env('0.3', '°C', { symbol: 1 }),
			max_daily_tempf: env('24.6', '°C', { time: '14:20' }),
			min_daily_tempf: env('15.2', '°C', { time: '05:10' }),
			max_daily_humidity: env('78', '%', { time: '04:50' }),
			min_daily_humidity: env('51', '%', { time: '15:05' })
		}),
		card(2, 'Indoor', {
			tempinf: env('23.1', '°C'),
			humidityin: env('48', '%'),
			drew_tempin: env('12.8', '°C'),
			tempinf_increment: env('-0.2', '°C', { symbol: -1 }),
			max_daily_tempinf: env('24.2', '°C', { time: '15:10' }),
			min_daily_tempinf: env('21.8', '°C', { time: '06:30' })
		}),
		card(5, 'Wind', {
			windspeedmph: env('14.8', 'km/h'),
			windgustmph: env('26.3', 'km/h'),
			winddir: env('135', '°', { direction: 'SE' }),
			max_daily_windgustmph: env('31.2', 'km/h')
		}),
		// dash-rain 是一个模板被两个 id 实例化：4 = 翻斗、51 = 压电。
		// 真机一台设备只会有其中一张卡（dash-rain.vue 也是按 id 选字段表），
		// 这里两张都给，好让预览能同时看到两种实例。
		card(4, 'Rain', {
			rainratein: env('0.6', 'mm/h'),
			dailyrainin: env('4.2', 'mm'),
			eventrainin: env('1.8', 'mm'),
			srain_piezo: env('1', '')
		}),
		card(51, 'Rain Piezo', {
			rrain_piezo: env('0.4', 'mm/h'),
			drain_piezo: env('3.8', 'mm'),
			erain_piezo: env('1.2', 'mm'),
			srain_piezo: env('1', '')
		}),
		card(6, 'Pressure', {
			baromrelin: env('1013.8', 'hPa'),
			baromabsin: env('1009.2', 'hPa'),
			baromrelin_increment: env('0.1', 'hPa', { symbol: 1 }),
			max_daily_baromrelin: env('1015.2', 'hPa', { time: '10:00' }),
			min_daily_baromrelin: env('1011.4', 'hPa', { time: '03:00' })
		}),
		card(3, 'Solar', {
			solarradiation: env('486', 'W/m²'),
			uv: env('3.4', ''),
			max_daily_solarradiation: env('820', 'W/m²', { time: '12:05' }),
			max_daily_uv: env('5.1', '', { time: '12:30' }),
			sunrise_time: env('06:12', ''),
			sunset_time: env('18:41', '')
		}),
		card(8, 'CO₂', {
			co2: env('612', 'ppm'),
			co2_24h: env('588', 'ppm'),
			max_daily_co2: env('780', 'ppm', { time: '08:20' }),
			min_daily_co2: env('520', 'ppm', { time: '16:40' })
		}),
		card(9, 'CO₂ / PM', {
			pm25_real_time_aqi_co2: env('42', ''),
			max_daily_pm25_real_time_aqi_co2: env('68', '', { time: '09:15' }),
			pm25_co2: env('8', 'µg/m³'),
			pm10_co2: env('14', 'µg/m³')
		}),
		card(11, 'CO₂ / T&H', {
			tf_co2: env('22.4', '°C'),
			humi_co2: env('51', '%')
		}),
		card(7, 'Lightning', {
			lightning_num: env('12', ''),
			lightning: env('9', 'km'),
			min_1h_lightning: env('3', ''),
			min_daily_lightning: env('12', '')
		})
	]
}

/**
 * 无风雨的演示 dashboard：用来验证 chart-empty / 缺数据不编数的分支。
 * 少了风卡和雨卡，模块自然不出现（不是「有模块没读数」）。
 */
export const MISSING_DASHBOARD = {
	...DEMO_DASHBOARD,
	list: DEMO_DASHBOARD.list.filter((item) => item.id !== 4 && item.id !== 51 && item.id !== 5)
}

/** 基准读数：投影后的信封袋 + 用户可见的设备名 */
function readingOf(dashboard) {
	return {
		...projectDashboard(dashboard, { now: Date.now() }),
		stationName: dashboard.device_name
	}
}

export const DEMO_READING = readingOf(DEMO_DASHBOARD)

/** 无历史数据的读数，用来验证 chart-empty 分支 */
export const MISSING_READING = readingOf(MISSING_DASHBOARD)

const HOUR = 3600 * 1000
const SAMPLE_STEP = 15 * 60 * 1000 // 15 分钟一个点，7 天 = 672 点

/** 线性同余伪随机，保证每次生成完全一致 */
function seeded(seed) {
	let s = seed >>> 0
	return function next() {
		s = (s * 1664525 + 1013904223) >>> 0
		return s / 4294967296
	}
}

/**
 * 取某个 dashboard 字段的数值。
 *
 * 新结构读信封（`{ text, unit, raw }`）；旧结构 / 裸数字（样例、画图工具手写的
 * `{raw}`）也认 —— 否则 `base + 波动` 会变成字符串拼接，后面 `v.toFixed` 直接报
 * 「not a function」。
 */
function numeric(value) {
	if (value == null) return null
	if (typeof value === 'object') return isFinite(Number(value.raw)) ? Number(value.raw) : null
	const n = Number(value)
	return isFinite(n) ? n : null
}

function valueOf(reading, field) {
	if (!reading) return null
	const env = reading.envelopes && reading.envelopes[field]
	if (env !== undefined) return numeric(env)
	return numeric(reading[field])
}

/**
 * 生成 7 天历史。
 * 每条序列都围绕读数本身的量级波动，末端强制收敛到当前读数，
 * 这样趋势图的最后一格和主数值是对得上的。
 *
 * 键是 **dashboard 字段名**：规则表里模块的 `series`、`/graph/data` 的 list 键
 * 用的都是这套拼写，构建器一个键查到底。
 */
export function buildHistory(reading = DEMO_READING, now = Date.now()) {
	const rnd = seeded(20260219)
	const total = Math.floor((7 * 24 * 60 * 60 * 1000) / SAMPLE_STEP)

	/** 生成一条围绕 base 波动的序列，最后一点等于 base */
	function series(base, swing, seedOffset) {
		const points = []
		for (let i = 0; i <= total; i++) {
			const t = now - (total - i) * SAMPLE_STEP
			const phase = (i + seedOffset) / 26
			const wave = Math.sin(phase) * swing + Math.sin(phase * 2.7) * swing * 0.35
			const noise = (rnd() - 0.5) * swing * 0.22
			const decay = i / total // 越靠后越贴近当前值
			const v = base + (wave + noise) * (1 - decay * 0.75)
			points.push({ t, v: Number(v.toFixed(2)) })
		}
		points[points.length - 1] = { t: now, v: base }
		return points
	}

	// 风速是 0 起跳的正值，气压波动小，雨量偶尔冒尖
	const clamp = (lo, hi) => (p) => ({ t: p.t, v: Math.min(hi, Math.max(lo, p.v)) })
	const value = (field) => valueOf(reading, field)
	const wind = series(value('windspeedmph') == null ? 12 : value('windspeedmph'), 9, 0).map(clamp(0, 200))
	const rain = series(value('rainratein') == null ? 0.4 : value('rainratein'), 1.6, 71).map(clamp(0, 80))
	const piezo = series(value('rrain_piezo') == null ? 0.4 : value('rrain_piezo'), 1.6, 83).map(clamp(0, 80))
	const humidity = series(value('humidity') == null ? 60 : value('humidity'), 14, 13).map(clamp(0, 100))

	return {
		tempf: series(value('tempf') == null ? 20 : value('tempf'), 5.5, 37),
		humidity,
		tempinf: series(value('tempinf') == null ? 23 : value('tempinf'), 1.2, 7),
		windspeedmph: wind,
		rainratein: rain,
		rrain_piezo: piezo,
		baromrelin: series(value('baromrelin') == null ? 1013 : value('baromrelin'), 2.4, 53),
		solarradiation: series(value('solarradiation') == null ? 300 : value('solarradiation'), 120, 91).map(
			clamp(0, 1400)
		),
		uv: series(value('uv') == null ? 3 : value('uv'), 1.6, 103).map(clamp(0, 11)),
		co2: series(value('co2') == null ? 600 : value('co2'), 90, 11).map(clamp(400, 2000)),
		tf_co2: series(value('tf_co2') == null ? 22 : value('tf_co2'), 1.1, 29),
		humi_co2: series(value('humi_co2') == null ? 50 : value('humi_co2'), 6, 31).map(clamp(0, 100)),
		pm25_real_time_aqi_co2: series(
			value('pm25_real_time_aqi_co2') == null ? 40 : value('pm25_real_time_aqi_co2'),
			12,
			17
		).map(clamp(0, 300))
	}
}

/**
 * 取窗口内的点并按目标点数抽稀。
 * 抽稀用「桶内保留极值幅度最大的点」，比等间隔采样更能保住曲线形状。
 */
