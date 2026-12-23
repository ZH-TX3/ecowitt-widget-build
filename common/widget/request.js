/**
 * 请求侧 —— 桌面**要什么**，以及把 dashboard 的答复裁到只剩这些
 *
 * 合并自 `request.js` + `filter.js`。两半是同一条链的同一头：
 *
 *   buildWidgetRequest(cfg)   配置 → 提交参数（7 个键，键名就是接口键名）
 *   filterDashboard(data, r)  按提交参数裁 `data.list`，其余字段原样带过去
 *
 * 规则不在这个文件里：参数说「要 outdoor / wind」，规则说「outdoor 是哪张卡、
 * 里面有哪些读数、怎么组装」—— 规则表是 `spec/widget-spec.js`。这里只做两件事：
 * 把配置翻成参数（翻译层只有 `runtime.js` 的 `toPayloadOptions` 一处，别推导第二遍），
 * 认卡片（**只认 `item.id`**，跟首页 `renderComponent` 同一条路；认不出就保留 —— 宁可多解析一张）。
 */

import { normalizeConfig, toPayloadOptions } from './runtime.js'
import { WIDGET_SPEC_VERSION, WIDGET_SPEC, modulesOfDashId, channelOfId } from './spec/widget-spec.js'
import { dashboardReadingKey, semanticModuleKeyOf, expandChannel, specEntryOf } from './build.js'

/**
 * 语义模块 key → 卡片 id（**数组**）。上线路用 id，不用语义名。
 *
 * 一个模板可能被多个 id 实例化：`dash-rain` 就是 4（翻斗）和 51（压电）两张卡。
 * 客户端不知道这台设备装的是哪种，所以全部发上去，后端按设备实际有的卡片返回 ——
 * 没那张卡就跳过，多要一个 id 不花钱。
 */
const CARD_IDS_OF_MODULE = (() => {
	const out = {}
	Object.keys(WIDGET_SPEC.componentIds).forEach((id) => {
		const entry = WIDGET_SPEC.components[WIDGET_SPEC.componentIds[id]]
		if (!entry) return
		const mods = entry.modules || (entry.module ? [entry.module] : [])
		mods.forEach((moduleKey) => {
			const list = out[moduleKey] || (out[moduleKey] = [])
			if (list.indexOf(String(id)) < 0) list.push(String(id))
		})
	})
	return out
})()

// ---------------------------------------------------------------------------
// 原 request.js —— 提交参数：桌面要什么
// ---------------------------------------------------------------------------
/**
 * 提交参数：桌面**要什么**。
 *
 * 只有七样东西 —— 参数本身不复杂，复杂的是规则（在 `spec/widget-spec.js`）：
 *   参数说「要 outdoor / wind」，规则说「outdoor 是哪张卡、里面有哪些读数、怎么组装」。
 *
 * 刻意**不放**进参数的东西：
 *   - `units`：单位归后端。dashboard 已经按用户设置返回单位，前端零换算
 *   - `graph`：曲线窗口是规则（`limits.rangeHours`），不是每次请求的变量
 *   - `scope`：那是客户端的视角（预览 vs 可选列表），是 `filterDashboard` 的入参，
 *     不该出现在接口上 —— 后端只需要知道「要哪些模块」
 *   - `hero`：和 `modules[0]` 语义重复，两处并存必然分叉（以前就分叉过）
 *
 * 键名就是接口键名。改这里等于改契约。
 */

/** 参数版本与规则版本是同一个号：参数离不开规则，两套版本号只会对不上 */
export const WIDGET_REQUEST_VERSION = WIDGET_SPEC_VERSION

/**
 * 配置 → 提交参数。
 *
 * 走 `toPayloadOptions` 是为了**只有一个翻译层**：模块、主角、顺序、语言的换算都在
 * 那里。这里再推导一遍就是第二个实现，迟早和它算得不一样。
 *
 * @param {object} config 用户配置（未归一也行）
 * @param {object} [ctx]
 * @param {string} [ctx.deviceId] 配置的那台设备
 * @param {string} [ctx.appLang]  App 当前语言，`lang: 'auto'` 靠它解析
 * @param {string[]} [ctx.availableModules] 这台设备有数据的卡片 id。
 *   不给的话默认模块只能用出厂表 —— 那台设备的 id 一旦不同（co2 的 50、雨量的 51），
 *   大卡就会凭空少几块。任何知道设备的调用方都该传。
 * @returns {{v:number, deviceId:string, modules:string[], featured:object, feature:string, order:boolean, lang:string}}
 */
export function buildWidgetRequest(config, ctx = {}) {
	const cfg = normalizeConfig(config, { available: ctx.availableModules })
	const opts = toPayloadOptions(cfg, {
		units: null,
		appLang: ctx.appLang,
		availableModules: ctx.availableModules
	})
	return {
		v: WIDGET_REQUEST_VERSION,
		deviceId: ctx.deviceId == null ? cfg.deviceId : String(ctx.deviceId),
		/**
		 * 桌面要的模块，数组顺序即偏好顺序。
		 * 已经按规则补齐到 `limits.minModules`、截断到 `limits.maxModules` ——
		 * 后端照这份处理即可，不用再补一遍。
		 */
		modules: [...opts.moduleKeys],
		/** 每块大卡瓦片显示哪条读数：{模块key: 读数key} */
		featured: { ...opts.featured },
		/** 主角读数，`模块key.读数key`；空串 = 按 modules[0] 的第一条读数兜底 */
		feature: opts.feature,
		/** modules 的顺序要不要照搬（false = 跟 dashboard 卡片顺序） */
		lang: opts.lang
	}
}

// ---------------------------------------------------------------------------
// 真正上线的那份参数
// ---------------------------------------------------------------------------

/**
 * 上报给 `POST /widget/config` 的 body 就三项：`modules` + `featured` + `readings`。
 *
 * **`featured` 必须写全**：每个勾进大卡的模块都要有一项，用户没挑读数的那几块
 * 用规则表的默认读数（`readings[0]`）填上。以前只发用户动过的那些块，
 * 剩下的让后端自己推 —— 它推的规则跟我们不一定一样（尤其多通道按通道展开这一段），
 * 一对不上 `selection.featured` 就落空，桌面显示的是哪条读数全看对面。
 *
 * `readings` 是每个模块「下拉里能选的读数」的字段名（**有序**，见 `wireReadingFields`）：
 * `{ "1": ["tempf","humidity","drew_temp","vpd"], "4": ["rainratein","dailyrainin"] }`。
 * 后端照这个顺序回 `modules[].readings[]`，返回字段顺序就对齐了。
 *
 * 不发的：`appearance` / `lang` / `units` / `refreshMinutes` / `fetchEnabled` /
 * `parameter` —— 那些是这台机器的渲染偏好，后端不消费。
 */
export const WIRE_PARAM_KEYS = ['modules', 'featured', 'readings']

/**
 * 设置页下拉里能选的读数 → **有序**的 dashboard 字段名（上报的 `readings` 那一项）。
 *
 * 口径跟下拉一致，只列「能当主读数」的：
 *   - 派生读数（雨量 hourly / day24 / week，靠曲线求和）不算
 *   - 常量行（constant）不算
 *   - 顺序 = 规则表声明顺序；二选一（co2-pm）按 variants 顺序去重合并（aqi 在前）
 * 多通道按卡片 id 展开成真实字段（`temp1f` / `soilmoisture9` …）。
 *
 * 后端照这份顺序回 `modules[].readings[]`，前端不用再猜顺序。
 */
export function wireReadingFields(cardId) {
	const n = Number(cardId)
	if (!isFinite(n)) return []
	const semantic = semanticModuleKeyOf({ key: cardId })
	const entry = specEntryOf(semantic)
	if (!entry) return []
	const decls = (entry.readings || []).concat(
		...(entry.variants || []).map((variant) => variant.readings || [])
	)
	const out = []
	decls.forEach((decl) => {
		if (!decl || !decl.key) return
		if (decl.derived || decl.constant != null) return
		const field = expandChannel(dashboardReadingKey(semantic, decl.key, n), channelOfId(n))
		if (field && out.indexOf(field) < 0) out.push(field)
	})
	return out
}

/**
 * 规则表里这个模块的**默认读数**（没数据时能确定的那条）：`readings[0]`，
 * 二选一的组件（co2-pm）退到第一个 variant 的第一条。
 */
/**
 * 这个语义读数 key 在规则表里存在吗（含 variants 里的声明）。
 * 用来把「配置层残留的坏 key」挡在上报之前。
 */
function isKnownReadingKey(semantic, key) {
	if (!key) return false
	const entry = specEntryOf(semantic)
	if (!entry) return false
	const decls = (entry.readings || []).concat(
		...(entry.variants || []).map((variant) => variant.readings || [])
	)
	return decls.some((decl) => decl && decl.key === key)
}

function defaultReadingKeyOf(semantic) {
	const entry = specEntryOf(semantic)
	if (!entry) return ''
	const first = (entry.readings && entry.readings[0]) ||
		(entry.variants && entry.variants[0] && entry.variants[0].readings && entry.variants[0].readings[0])
	return first && first.key ? first.key : ''
}

/**
 * `buildWidgetRequest` 的产物 → 上线参数：模块 / 主角那两项换成后端词汇
 * （语义名 → 卡片 id、读数 key → dashboard 字段名）。自拉取 URL 的 `cfg` 用它。
 */
export function toWireParams(request) {
	const req = request && typeof request === 'object' ? request : {}
	const modules = []
	const push = (id) => {
		if (modules.indexOf(id) < 0) modules.push(id)
	}
	;(Array.isArray(req.modules) ? req.modules : []).forEach((moduleKey) => {
		// 语义名 → 卡片 id；一个模板多个实例时全发，后端按设备实际有的卡片挑
		const ids = CARD_IDS_OF_MODULE[moduleKey] || [String(moduleKey)]
		ids.forEach(push)
	})

	const featured = {}
	const src = req.featured && typeof req.featured === 'object' ? req.featured : {}
	Object.keys(src).forEach((moduleKey) => {
		const ids = CARD_IDS_OF_MODULE[moduleKey] || [String(moduleKey)]
		// 读数 key 也翻成 dashboard 字段名（槽位按卡片 id 收口，派生读数保留原名）。
		// 多通道还要按这张卡的通道展开 —— `humidity` 要变成 `humidity1`，
		// 否则后端拿它跟数据段的读数 key 对不上。
		ids.forEach((cardId) => {
			const n = Number(cardId)
			const semantic = semanticModuleKeyOf({ key: cardId })
			const field = expandChannel(dashboardReadingKey(semantic, src[moduleKey], n), channelOfId(n))
			if (field) featured[cardId] = field
		})
	})

	return { modules, featured }
}

/**
 * 配置 → `POST /widget/config` 的 body（不含 `device_id` / `user_id`，那两个由调用方补）。
 *
 * 跟 `toWireParams` 的区别只有一个：**`featured` 补齐到每个模块都有**，
 * 用户没挑的用规则表默认读数。其余（外观 / 语言 / 单位 / 刷新）一概不发。
 *
 * @param {object} config
 * @param {object} [opts]
 * @param {string[]} [opts.availableModules] 设备有数据的卡片 id；配置里一块都没留下时
 *   默认模块按它算（否则会把出厂表里那几块别的型号的卡发上去）
 */
export function toWireConfig(config, opts = {}) {
	const cfg = normalizeConfig(config, { available: opts.availableModules })
	// 配置层已经是卡片 id（`normalizeModules` 用 `isReadyComponentId` 校验过），不用再换算模块名
	const modules = []
	cfg.modules.forEach((id) => {
		const text = String(id)
		if (modules.indexOf(text) < 0) modules.push(text)
	})
	const featured = {}
	modules.forEach((cardId) => {
		const n = Number(cardId)
		if (!isFinite(n)) return
		const semantic = semanticModuleKeyOf({ key: cardId })
		const picked = cfg.featured ? cfg.featured[cardId] : ''
		// 用户挑过就用他的 —— 但**认得出的才算**：配置里可能还留着旧版本 / 别的机型 /
		// 手动改坏的读数 key。不校验就发出去，后端会存一个永远不存在的字段名。
		// 认不出 / 没挑过 → 用规则表的默认读数，这两样都要发，别留空让后端猜
		const known = picked && isKnownReadingKey(semantic, picked) ? picked : ''
		const readingKey = known || defaultReadingKeyOf(semantic)
		if (!readingKey) return
		const field = expandChannel(dashboardReadingKey(semantic, readingKey, n), channelOfId(n))
		if (field) featured[cardId] = field
	})
	/**
	 * 每个勾选模块「下拉里能选的读数」的字段名，**按顺序**：后端照它排
	 * `modules[].readings[]` 的返回顺序（见 `wireReadingFields` 的口径）。
	 */
	const readings = {}
	modules.forEach((cardId) => {
		const list = wireReadingFields(cardId)
		if (list.length) readings[cardId] = list
	})
	return { modules, featured, readings }
}

/**
 * `GET /widget/config` 的 `featured` → 本页能用的词汇。
 *
 * **两个方向用的不是一套 key**，这一条踩过一次、又反复出现，写清楚：
 *
 *   配置层 / 设置页读数选择器：`{ 卡片id: 语义读数 key }`     → `{"50":"level"}`
 *   上线 / 后端存储：            `{ 卡片id: dashboard 字段名 }` → `{"50":"co2in"}`
 *
 * 上报时 `toWireConfig` 做了这层换算，**读回来必须做反向换算**。不做的话
 * 选择器拿 `co2in` 去比语义 key `level`，永远对不上 → 界面上全显示成第一条读数，
 * 看着就像「后端配置没回填」。
 *
 * 翻不回来的（后端给了我们不认识的字段名）直接丢掉 —— 让它走 `readings[0]` 兜底，
 * 总比在 UI 上显示一条张冠李戴的读数强。
 *
 * @param {object} featured 后端返回的 `featured`
 * @returns {object} `{ 卡片id: 语义读数 key }`
 */
export function fromWireFeatured(featured) {
	const src = featured && typeof featured === 'object' ? featured : {}
	const out = {}
	Object.keys(src).forEach((cardId) => {
		const field = String(src[cardId] == null ? '' : src[cardId])
		if (!field) return
		const n = Number(cardId)
		const semantic = semanticModuleKeyOf({ key: cardId })
		const entry = specEntryOf(semantic)
		if (!entry) return
		const decls = (entry.readings || []).concat(
			...(entry.variants || []).map((variant) => variant.readings || [])
		)
		// 认得出是哪条声明：字段名对得上、或者派生 / 常量读数本来就叫这个名字
		const hit = decls.filter((decl) => {
			if (!decl || !decl.key) return false
			if (decl.key === field) return true
			if (decl.field === field) return true
			const resolved = expandChannel(dashboardReadingKey(semantic, decl.key, n), channelOfId(n))
			return resolved === field
		})[0]
		if (hit) out[cardId] = hit.key
	})
	return out
}

// ---------------------------------------------------------------------------
// 原 filter.js —— 按参数裁 dashboard 卡片
// ---------------------------------------------------------------------------
/**
 * 按参数裁剪 dashboard 响应。
 *
 * dashboard 回答的是「这台设备有什么」，不是「桌面要什么」。这一步按参数把
 * 桌面用不到的卡片裁掉，下游（拍平 / 构建 / 找 graph_id）就只处理要用的那几张。
 *
 * 认模块**只认 id**：`item.id` → `componentOfId()`，跟首页 `renderComponent` 同一条路。
 * 以前 id 认不出还会拿信封猜（锚点表），逐卡实例之后那条路走不通 —— 认不出模板就
 * 没有字段表、没有读数声明，猜出来也画不了。所以整块删了。
 *
 * 认不出的卡片**保留**：battery 卡只有电池列表、新组件更是什么都不认识。
 * 宁可多解析一张（不渲染而已），也不能把模块误杀。
 */

/** dashboard 的 `list` 允许是数组或对象 map（两种形状接口都用过），统一成数组 */
function cardList(list) {
	if (!list) return []
	if (Array.isArray(list)) return list
	return Object.keys(list).map((k) => list[k])
}

/**
 * 一张卡片承载哪些模块。
 * @returns {string[]} 空数组 = 认不出来（调用方应当保留这张卡）
 */
export function modulesOfCard(item) {
	if (!item || typeof item !== 'object') return []
	return modulesOfDashId(item.id)
}

/**
 * 按参数裁剪 `data.list`。
 *
 * 只动 `list`，其余字段（`last_update` / `device_name` / `graph_id`…）原样带过去，
 * 下游 `snapshotFromDashboard` / `graphTargetOf` 一行都不用改。
 *
 * @param {object} data dashboard 的 `res.data`
 * @param {object} request `buildWidgetRequest` 的产物
 * @param {object} [options]
 * @param {string} [options.scope] `desktop`（默认）只留要的；`picker` 原样返回
 * @returns {object} 新的 data（不修改入参）
 */
export function filterDashboard(data, request, options = {}) {
	if (!data || typeof data !== 'object') return data
	// picker：设置页要「这台设备有哪些模块」，不能被用户勾选影响
	if (options.scope === 'picker') return data
	const wanted = request && Array.isArray(request.modules) ? request.modules : []
	if (!wanted.length) return data
	const items = cardList(data.list)
	if (!items.length) return data
	const kept = items.filter((item) => {
		const mods = modulesOfCard(item)
		if (!mods.length) return true // 认不出的卡片不误杀
		// 参数用卡片 id（上线路的词汇）；旧调用方传语义名也认，两种都放行
		if (item.id != null && wanted.indexOf(String(item.id)) >= 0) return true
		return mods.some((moduleKey) => wanted.indexOf(moduleKey) >= 0)
	})
	return { ...data, list: kept }
}
