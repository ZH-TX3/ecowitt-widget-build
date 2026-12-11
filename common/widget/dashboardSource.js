/**
 * dashboard 数据源 —— 首页那份 dashboard 响应 → 小组件数据段
 *
 * 从 `mixin/widgetSnapshot.js` 抽出来的一整块：投影 → 探针 → 拉曲线 → 定稿。
 *
 * 为什么抽：换数据源的时候（App 也去打 `/widget/data`、或者将来直接吃 MQTT 帧），
 * 只要再写一个**形状相同**的 source，装配和落盘一行都不用动。原来这四件事和
 * 「指纹去重 / 写盘」焊在一个方法里，换源等于重写。
 *
 * 边界：这个文件**只取数，不落盘**。指纹和写盘是所有数据源共用的，留在 mixin。
 *
 * 缓存跟着实例走（工厂闭包），不是模块级单例 —— 两个页面各持一份，行为和抽离前一致。
 */

import devices from '@/services/devices.js'
import {
	snapshotFromDashboard,
	historyFromGraph,
	graphTargetOf,
	historyUidsOf
} from './build.js'
import { buildWidgetPayloadV4 } from './payload.js'
import { toPayloadOptions } from './runtime.js'

/** 曲线缓存有效期：MQTT 每次上报都会触发一次现值刷新，历史要是每次都拉，一天上千次请求 */
const HISTORY_TTL = 10 * 60 * 1000

/**
 * dashboard 是不是「设备真的没数据」。
 *
 * 只认「list 是空数组 / 空对象」这一种：后端无数据时返回 `[]`，有数据时返回 `{}`，
 * 两种都见过（见 index.vue 里那条注释）。字段缺失、结构变了都不算 ——
 * 那种情况大概率是解析出意外，保留旧数据比刷成空态安全。
 */
function isEmptyDashboard(dashData) {
	if (!dashData) return false
	const list = dashData.list
	if (Array.isArray(list)) return list.length === 0
	if (list && typeof list === 'object') return Object.keys(list).length === 0
	return false
}

function readUserId() {
	try {
		return uni.getStorageSync('user_id')
	} catch (e) {
		return ''
	}
}

/** 曲线为空时说清 list 长什么样（数组/对象/长度/键名）—— TEMP 诊断，跟 reportWidgetHistory 配套 */
function emptyHistoryNote(data, uids) {
	if (uids.length) return 'OK ' + uids.length + ' 条：' + uids.join(' ')
	const body = data || {}
	const raw = body.list
	const shape = Array.isArray(raw) ?
		'数组[' + raw.length + ']' :
		raw ?
		'对象{' + Object.keys(raw).join('/') + '}' :
		'没有 list'
	return 'graph 返回了但没序列：list=' + shape + ' id=' + body.id
}

/**
 * @param {object} [options]
 * @param {number} [options.historyTtl]  曲线缓存有效期（毫秒）
 * @param {function} [options.onNote]    曲线取数诊断回调（空图为什么空）
 * @returns {{
 *   build: (dashData, config, ctx) => Promise<{payload, cachedSource}|null>,
 *   fetchHistory: (dashData, field, deviceId) => Promise<object>
 * }}
 */
export function createDashboardSource(options = {}) {
	const historyTtl = Number(options.historyTtl) > 0 ? Number(options.historyTtl) : HISTORY_TTL
	const onNote = typeof options.onNote === 'function' ? options.onNote : function () {}

	/** 曲线缓存：`deviceId:graphId` → { at, history } */
	let cache = {}

	/** 存一份曲线，只留最近 4 张图，别让它无限长 */
	function cacheHistory(cacheKey, history) {
		const next = {}
		next[cacheKey] = {
			at: Date.now(),
			history
		}
		const keys = Object.keys(cache).filter((k) => k !== cacheKey)
		// 新的排前面，超出的丢掉
		keys.slice(0, 3).forEach((k) => {
			next[k] = cache[k]
		})
		cache = next
	}

	/**
	 * 取一条曲线。
	 *
	 * 复用 graph 页现成的接口（`/graph/data`，mode=5 = 最近 24 小时），
	 * 一个 graph 里带多条序列（室外图 = 温度 + 湿度），全部收下。
	 *
	 * `field` 是 **dashboard 字段名**（`tempf` / `rainratein`），不是读数 uid：
	 * graph 返回的 list 键、规则表的 `series`、`historyFromGraph` 的键都是它。
	 *
	 * `deviceId` 由调用方保证非空 —— 这里不知道「首页当前设备」是什么。
	 */
	async function fetchHistory(dashData, field, deviceId) {
		const target = graphTargetOf(dashData && dashData.list, field)
		if (!target) {
			onNote('没有 graph_id，field=' + field)
			return {}
		}
		// 缓存键必须带设备：不同设备的 graph_id 可能一样，混用会把 A 的曲线画到 B 上
		const cacheKey = (deviceId || '') + ':' + target.graphId
		const hit = cache[cacheKey]
		if (hit && Date.now() - hit.at < historyTtl) {
			return hit.history
		}
		try {
			const res = await devices.getGraphData({
				user_id: readUserId(),
				device_id: deviceId || '',
				graph_id: target.graphId,
				mode: 5, // 最近 24 小时
				page: 0 // 页码从 0 开始：0 = 最新一页，-1 = 往前翻一页
			})
			const history = historyFromGraph(res.data)
			onNote(emptyHistoryNote(res.data, Object.keys(history)))
			cacheHistory(cacheKey, history)
			return history
		} catch (e) {
			onNote('请求失败：' + (e && e.message ? e.message : 'unknown'))
			// 历史拿不到不该挡住现值：有旧缓存就继续用旧的，没有就空图
			return hit ? hit.history : {}
		}
	}

	/**
	 * 一份 dashboard 响应 → 可直接写盘的 payload。
	 *
	 * 分两遍构建：第一遍只为算出「主角是哪条读数」，才知道该给哪张图要历史；
	 * 历史拿到后再构建一次。构建器是纯函数，两遍的代价可以忽略。
	 *
	 * @param {object} dashData  `res.data`：需要 `list` / `last_update` / `device_name`
	 * @param {object} config    `getWidgetConfig()` 的结果
	 * @param {object} ctx       `{ deviceId, stationName, t, systemDark, appLang }`
	 * @returns {Promise<{payload: object, cachedSource: object}|null>}  null = 这份数据不该覆盖桌面
	 */
	async function build(dashData, config, ctx) {
		const c = ctx || {}
		const deviceId = String(c.deviceId || '')
		let options
		try {
			const snapshot = snapshotFromDashboard(dashData, {
				fallbackStation: c.stationName || ''
			})
			if (!snapshot.reading) {
				// 激进策略：**设备真的没数据时也写一份空 payload**，让桌面跟着变空态，
				// 而不是永远停在最后一刻的旧值（那会让人以为传感器还在正常上报）。
				//
				// 但只在「list 确实是空」时才这么干：解析异常 / 字段对不上时
				// snapshot 也会没有 reading，那种情况保留旧数据更安全。
				if (!isEmptyDashboard(dashData)) return null
			}
			options = toPayloadOptions(config, {
				// 桌面上的固定文案（空图提示 / 时间窗）走应用的多语言，
				// 包括在线 merge 那份 —— 构建器不自己拼语言包
				t: c.t,
				reading: snapshot.reading,
				history: {},
				// 单位以接口返回的为准，盖掉设置里的那一份（后端说了算）
				units: snapshot.units,
				connected: snapshot.connected,
				source: 'station',
				deviceId,
				now: Date.now(),
				systemDark: !!c.systemDark,
				appLang: c.appLang
			})
		} catch (e) {
			console.warn('[widget] 构建 payload 失败', e)
			return null
		}

		// 第一遍：知道主角是谁，才知道该请求哪张图的历史
		const probe = buildWidgetPayloadV4(options)
		const fields = historyUidsOf(probe)
		const history = {}
		for (let i = 0; i < fields.length; i++) {
			try {
				Object.assign(history, await fetchHistory(dashData, fields[i], deviceId))
			} catch (e) {
				// 单张图失败不影响另一张
			}
		}
		options.history = history

		let payload
		try {
			payload = buildWidgetPayloadV4(options)
		} catch (e) {
			console.warn('[widget] 二次构建 payload 失败', e)
			return null
		}

		return {
			payload,
			// 留一份给设置页：它保存时要重建 payload，拿不到真实读数就会用样例数据覆盖桌面
			cachedSource: {
				at: Date.now(),
				deviceId,
				reading: options.reading,
				units: options.units,
				connected: options.connected,
				history: options.history
			}
		}
	}

	return {
		build,
		fetchHistory
	}
}
