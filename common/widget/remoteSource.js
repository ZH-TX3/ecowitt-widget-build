/**
 * App 内取数走 `/widget/data` —— **默认数据源**，跟原生自拉取同一条 URL、同一份数据段。
 *
 * 请求走 `devices.getWidgetData` —— 复用统一封装（base url / token / Accept-Language /
 * 登录态 / 错误提示），这里只做两件本地的事：
 *
 *   1. 打同一条接口（原生那份 URL 由 `resolveFetchUrl` 生成，这里走统一的请求封装）
 *   2. 用 `mergeDataSegment` 把数据段合进 payload —— 跟原生 `merge()` 同一个白名单
 *
 * **不带 `cfg`**：桌面要哪些模块由 `POST /widget/config` 存在后端，两个数据源都只报
 * 「哪台设备」。URL 里再带一份配置的话，两份一旦不同步，桌面就会按 URL 那份渲染。
 *
 * 为什么它是默认：数据段归后端算，App 内看到的和桌面上原生拉到的才是同一份。
 * dashboard 那条路留着当兜底（第一份 payload 的 token 段、以及后端这轮没给数的时候），
 * 调试面板里可以显式切过去。
 */

import devices from '@/services/devices.js'
import {
	mergeDataSegment,
	sanitizeDataSegment,
	getWidgetConfig,
	readWidgetDataJson,
	syncWidgetPayload,
	isWidgetInstalled,
	WIDGET_ACTIVE_PULL_MS
} from './runtime.js'
import { axisLabelsOf } from './payload.js'

/** 数据源模式：`remote`（默认，打 `/widget/data`）| `dashboard`（首页那份数据） */
export const WIDGET_SOURCE_MODE_KEY = 'widgetSourceMode'

/**
 * 当前数据源。**默认 remote**：只有显式存过 `dashboard` 才走首页那条链路。
 * 存储读不到（隐私模式 / 存储异常）也当 remote —— 它才是跟桌面一致的那一份。
 */
export function readSourceMode() {
	try {
		return uni.getStorageSync(WIDGET_SOURCE_MODE_KEY) === 'dashboard' ? 'dashboard' : 'remote'
	} catch (e) {
		return 'remote'
	}
}

/**
 * 拉一次数据段并合进 payload。
 *
 * @param {object} basePayload 当前 payload（含 token 段），只拿它当底座
 * @param {object} config      `getWidgetConfig()` 的结果
 * @param {object} ctx         `{ deviceId, userId }`
 * @returns {Promise<{
 *   ok: boolean,
 *   payload?: object,     // 合并后的完整 payload
 *   segment?: object,     // 后端原样返回的数据段（调试用）
 *   reason?: string,      // 失败原因，给调试面板看
 *   code?: number,        // 后端业务码；非 0 时带回来
 *   msg?: string
 * }>}
 */
export async function fetchWidgetPayload(basePayload, config, ctx) {
	// `config` 目前用不到（配置走 POST /widget/config，不在请求里带），保留形参是为了
	// 调用方签名稳定 —— 将来若要恢复 `cfg` 查询参数，加在这里即可
	const c = ctx || {}
	const deviceId = String(c.deviceId || '')
	const userId = String(c.userId || '')
	if (!deviceId || !userId) return { ok: false, reason: 'no-device/user（配置或登录态缺失）' }

	let body
	try {
		body = await devices.getWidgetData({
			device_id: deviceId,
			user_id: userId
		})
	} catch (e) {
		/**
		 * `requestEvent` 对非 0 业务码会 reject（并且已经按 errorHandle 弹过提示），
		 * 所以这里能拿到业务码。注意 `40012`（暂无可用数据）也会走这条路。
		 */
		const code = e && e.code != null ? Number(e.code) : 0
		return { ok: false, code, msg: (e && e.msg) || '', reason: code ? 'code-' + code : 'rejected' }
	}
	// 未登录时 `requestEvent` 直接 `return` undefined，不会 reject
	if (!body) return { ok: false, reason: 'no-response（未登录？）' }

	const code = body.code == null ? 0 : Number(body.code)
	if (code !== 0) return { ok: false, code, msg: body.msg || '', reason: 'code-' + code }

	const segment = body.data
	if (!segment || typeof segment !== 'object') return { ok: false, reason: 'no-data' }
	if (!Array.isArray(segment.modules) || !segment.modules.length) {
		// 空 modules = 这次没有可渲染的东西。**不覆盖桌面**，保留旧数据
		return { ok: false, empty: true, reason: 'empty-modules', code, msg: body.msg || '' }
	}

	// 空壳模块（后端照着旧配置回的、设备上根本没有那张卡）在这里剔掉，别让它占排版格子
	const clean = sanitizeDataSegment(segment)
	if (!clean) {
		// 全是空壳 = 这次没有可渲染的东西，跟「一个模块都没有」一样处理：不覆盖桌面
		return { ok: false, empty: true, reason: 'empty-modules', code, msg: body.msg || '' }
	}

	const merged = mergeDataSegment(basePayload, clean)
	// `axis` 是 token 段、不在数据白名单里，合并不会动它。原生自拉取会自己重算，
	// App 这条路没有那一步 —— 不补的话曲线刻度会停在上班次构建的时刻。
	merged.axis = axisLabelsOf(segment.observedAt)

	return {
		ok: true,
		payload: merged,
		segment
	}
}

/**
 * App 在前台时自己补拉一次（iOS 用；Android 走原生 `pullWidgetDataIfStale`）。
 *
 * iOS 的 `pullWidgetData(true)` 只是 `reloadTimelines` —— 系统什么时候真的跑
 * `getTimeline` 不保证。用户回到 App 发现共享区数据老了，就在 App 里把 `/widget/data`
 * 打完并写盘（走同一条 `syncWidgetPayload` 出口）：前台写盘触发的 reload 不计入
 * WidgetKit 的刷新预算（官方豁免），这是「回到 App 再回桌面就是新的」最稳的一条路。
 *
 * 判据与 `pullWidgetDataIfStale` 一致：`observedAt` 在 `maxAgeMs` 内就不打扰。
 *
 * @param {number} [maxAgeMs] 数据超过这么久才算「老」（默认 15 分钟）
 * @returns {Promise<{pulled:boolean, reason:string}>}
 */
export async function pullWidgetPayloadIfStale(maxAgeMs = WIDGET_ACTIVE_PULL_MS) {
	if (!isWidgetInstalled()) return { pulled: false, reason: '桌面上没有组件' }
	const raw = readWidgetDataJson()
	if (!raw) return { pulled: false, reason: '共享区没有数据' }
	let base
	try {
		base = JSON.parse(raw)
	} catch (e) {
		return { pulled: false, reason: '共享区数据不是合法 JSON' }
	}
	const observedAt = Number(base && base.observedAt)
	// 有 observedAt 才谈「新不新」；没有 = 设备一次都没上报过，那也是该去拉的理由
	const fresh = isFinite(observedAt) && observedAt > 0 && Date.now() - observedAt <= maxAgeMs
	if (fresh) return { pulled: false, reason: '数据还新' }

	let currentId = ''
	let userId = ''
	try {
		currentId = String(uni.getStorageSync('currentId') || '')
		userId = String(uni.getStorageSync('user_id') || '')
	} catch (e) {}
	const config = getWidgetConfig()
	// 设备跟 mixin.widgetDeviceId 同一取法：配置钉住的那台 → 首页当前设备 → 共享区那份
	const deviceId = String(config.deviceId || '') || currentId || String((base.fetch && base.fetch.deviceId) || '')
	const res = await fetchWidgetPayload(base, config, { deviceId, userId })
	if (!res.ok) return { pulled: false, reason: res.reason || '拉取失败' }
	const pushed = syncWidgetPayload(res.payload)
	return { pulled: !!(pushed && pushed.success), reason: (pushed && pushed.message) || '' }
}
