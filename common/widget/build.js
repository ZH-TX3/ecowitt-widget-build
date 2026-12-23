/**
 * 数据侧 —— dashboard 响应一路走到 `modules[]` 和预览缓存
 *
 * 合并自 `project.js` + `build.js` + `source.js`，四跳，按本文件的章节顺序：
 *
 *   1. 信封袋  projectDashboard(data)    `item.data[x]` → `envelopes[x] = {text, unit, raw}`
 *                                       **不改名**，信封 key 就是 dashboard 的 key
 *   2. 模块    buildModules(opts)       信封袋 + 历史 + 规则表 → `modules[]`（读数 / 极值 /
 *                                       变化量 / 曲线），缺数据不编数，模块空了整块丢掉
 *   3. 曲线    windowSeries(points)     抽稀到 `limits.seriesPoints`。原本在 `test/fixture.js`，
 *                                       搬进来是为了断开 build → fixture → build 的循环引用
 *   4. 快照    snapshotFromDashboard()  首页 dashboard / graph 响应 → 构建器入参 + 预览缓存
 *
 * 「声明在规则表，算术在这里」：模块长什么样、有哪些读数、主次顺序，全部写死在
 * `spec/widget-spec.js`；这个文件只留规则表表达不了的算术（派生值、指针角度、
 * 极值三段式、曲线求和与抽稀）。
 *
 * 找函数：信封 → project 段；模块 / 派生值 → build 段；曲线 → windowSeries；
 * 设备名 / 历史序列 / 预览缓存 → source 段。
 */

import { DEFAULT_UNITS } from './payload.js'
import { WIDGET_SPEC, componentOfId, modulesOfComponent, channelOfId } from './spec/widget-spec.js'

// ---------------------------------------------------------------------------
// 原 project.js —— dashboard 响应 → 信封袋
// ---------------------------------------------------------------------------
/**
 * dashboard 响应 → 信封袋
 *
 * 这是整条链路的第一跳，也是唯一一跳转换：
 *
 *     item.data['tempf']  →  envelopes['tempf'] = { text, unit, raw }
 *
 * **不做改名**。以前这里有一层 `tempf → outdoorCelsius` 的中转，纯改名没有信息量，
 * 却养着 FIELDS / DELTAS / PEAKS / TEXTS / DASH_UIDS / SERIES_KEYS 六张表（106 条）。
 * 现在信封 key 就是 dashboard 的 key，读数声明里写 `field: 'tempf'` 直接对上。
 *
 * 极值和变化量也不建表 —— dashboard 的命名有规律，按 `conventions` 推：
 *   max_daily_<field> / min_daily_<field> / <field>_increment
 * 推不到 = 这个量没有极值 / 没有变化量（单向语义），不是错误。
 */

/** 后端单位文本 → 配置层的单位枚举。认不出来的不覆盖默认值 */
const UNIT_TOKENS = {
	'°C': 'C',
	'℃': 'C',
	'°F': 'F',
	'℉': 'F',
	'km/h': 'km/h',
	mph: 'mph',
	'm/s': 'm/s',
	mm: 'mm',
	in: 'in',
	'mm/h': 'mm',
	'in/h': 'in',
	hPa: 'hPa',
	inHg: 'inHg'
}

/** dashboard 的 `list` 允许是数组或对象 map（两种形状接口都用过），统一成数组 */
function cardList(list) {
	if (!list) return []
	if (Array.isArray(list)) return list
	return Object.keys(list).map((k) => list[k])
}

/** 卡片标题：卡片上显示的是 `title`（用户改名写回的就是它），`title_custom` 只是改名框的 placeholder */
function cardTitleOf(item) {
	if (!item) return ''
	return String(item.title || item.title_custom || item.name || '')
}

/**
 * 解析后端给的「本地化数字文本」（`1,013.8` / `1.013,8` / `1 013,8` …）。
 *
 * 读数的 `value` 是原样上屏的字符串，有些语言会用逗号当小数点、句点当千分位；
 * 直接 `Number(text)` 会得到 NaN —— 仪表盘 / 环形 / UV 位置这些「按数值算范围」
 * 的视觉件就画不出来（或被 clamp 到 0）。
 *
 * 规则（与 Android / iOS 的同名函数逐条一致，parity 盯着）：
 *   1. 去空白 / NBSP / 撇号（瑞士千分位），`−`（U+2212）当 `-`
 *   2. `.` `,` 都有 → 后出现的是小数点，另一个是千分位
 *   3. 只有一种分隔符：≥2 个 = 千分位；只有 1 个且后面正好 3 位、整数部分不是 0 → 千分位
 *      （读数最多 2 位小数，见规则表的 digits / digitsByUnit），否则当小数点
 *   4. 收尾必须匹配 [-+]?数字(.数字)?，否则返回 null（`-` / `--` 这类占位值）
 */
export function parseNumberText(text) {
	if (text == null) return null
	const src = String(text).trim()
	let buf = ''
	for (let i = 0; i < src.length; i++) {
		const code = src.charCodeAt(i)
		// 空白（含 NBSP / 窄 NBSP）、撇号（瑞士千分位）直接去掉
		if (code === 0x20 || code === 0xa0 || code === 0x202f || code === 0x27 || code === 0x2019) continue
		// 各种减号（U+2212 / U+2013 / U+2014）统一成 ASCII 的 -
		if (code === 0x2212 || code === 0x2013 || code === 0x2014) buf += '-'
		else buf += src[i]
	}
	let s = buf
	if (!s) return null
	const lastDot = s.lastIndexOf('.')
	const lastComma = s.lastIndexOf(',')
	if (lastDot >= 0 && lastComma >= 0) {
		s = lastDot > lastComma ? s.split(',').join('') : s.split('.').join('').replace(/,/g, '.')
	} else if (lastComma >= 0 || lastDot >= 0) {
		const sep = lastComma >= 0 ? ',' : '.'
		const count = s.split(sep).length - 1
		if (count > 1) {
			s = s.split(sep).join('')
		} else {
			const idx = s.indexOf(sep)
			const before = s.slice(0, idx)
			const after = s.slice(idx + 1)
			const intPart = before.replace(/^[-+]/, '')
			const thousands = after.length === 3 && /^\d{3}$/.test(after) && intPart !== '' && intPart !== '0'
			s = thousands ? before + after : before + '.' + after
		}
	}
	if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null
	const n = Number(s)
	return isFinite(n) ? n : null
}

/**
 * 信封 → 读数单元 `{ text, unit, raw }`；缺测返回 null。
 * `text` 是后端给的字符串原样 —— 值和小数位都由后端定，客户端不重新格式化。
 */
export function cellOf(node) {
	if (!node || node.value == null) return null
	const raw = node.value
	// 空串才是缺测。`-` 是后端「暂时没有读数」的占位值，照样按原文上屏
	// （设备有卡片、读数暂时全是 `-` 的时候，模块依然要存在，不能把整块吞掉）
	if (raw === '') return null
	const unit = node.unit == null ? '' : String(node.unit)
	const num = parseNumberText(raw)
	if (num == null) return { text: String(raw), unit }
	return { text: String(raw), unit, raw: num }
}

/** 按 `conventions.*` 的模板把字段名拼成信封名 */
function nameOf(template, field) {
	return template.replace('{field}', field)
}

/**
 * 变化量：`<field>_increment`。
 *
 * **只给数据**：`{ value }` —— 带符号的数值原文（`-0.2` / `0.3` / `0.0`）。
 * 没有 `dir`、没有 `symbol`、没有箭头：升降方向是**画的事**，原生按符号自己判
 * （`Double(value)` → 正 ▲ / 负 ▼ / 零不画），跟 `bearing` 同一套原则。
 *
 * 为什么必须带符号：符号就是方向，是数据本身。dashboard 的文本一般自带负号，
 * 但 `symbol` 才是权威 —— 文本没带而 `symbol` 说降，这里补一个 `-`，
 * 保证原生只看 `value` 就能判出来，不用再信任第二个字段。
 *
 * @returns {{value: string}|null}
 */
export function deltaOf(nodes, field) {
	const node = nodes[nameOf(WIDGET_SPEC.conventions.delta.envelope, field)]
	const cell = cellOf(node)
	if (!cell) return null
	if (node.symbol == null && cell.raw == null) return null
	const text = String(cell.text).trim()
	const symbol = Number(node.symbol)
	// 已经带符号的照抄；没带而 symbol 说降的，把负号补上
	const signed = /^[-+−]/.test(text) ?
		text.replace(/^−/, '-') :
		(isFinite(symbol) && symbol < 0 ? '-' + text : text)
	return {
		value: signed
	}
}

/**
 * 当日极值：`max_daily_<field>` / `min_daily_<field>`。
 * 两个都缺返回 null。
 *
 * 最高最低同值也照发 —— 跨零点后只有一个采样、或者读数恒定（整数格式化的
 * PM1、稳定湿度）时两边文本会一样，以前这里把 min 吞掉，看着就是「极值没返回」。
 * 画不画是渲染层的事，数据层不许替它做决定。
 * @returns {{max?: object, min?: object}|null}
 */
export function peakOf(nodes, field) {
	const rules = WIDGET_SPEC.conventions.peak
	const maxNode = nodes[nameOf(rules.max, field)]
	const minNode = nodes[nameOf(rules.min, field)]
	const max = cellOf(maxNode)
	const min = cellOf(minNode)
	if (!max && !min) return null
	const out = {}
	if (max) out.max = { value: max.text, time: maxNode.time == null ? '' : String(maxNode.time) }
	if (min) out.min = { value: min.text, time: minNode.time == null ? '' : String(minNode.time) }
	return out
}

/**
 * 雨状态：`srain_piezo.value` 2 = 漏水传感器离线，0 = 无雨，其余 = 有雨。
 *
 * **只有「在下雨」才返回值**，无雨 / 离线一律 null —— 设计稿的口径是
 * 「有雨画水滴、无雨留空」，所以不需要用 `dry` 这种值去表达「没下雨」：
 * 一给了值，两个平台都会照着画一个水滴（它们只判空不判内容）。
 * @returns {'raining'|null}
 */
export function rainStateOf(nodes) {
	const node = nodes.srain_piezo
	if (!node) return null
	const code = Number(node.value)
	if (!isFinite(code) || code === 0 || code === 2) return null
	return 'raining'
}

/** 从信封单位反推用户单位制；认不出来的项保持默认 */
function unitsOf(nodes) {
	const out = { ...DEFAULT_UNITS }
	const token = (key) => {
		const cell = cellOf(nodes[key])
		return cell && cell.unit ? UNIT_TOKENS[cell.unit] || null : null
	}
	const pick = (keys, field) => {
		for (let i = 0; i < keys.length; i++) {
			const t = token(keys[i])
			if (t) {
				out[field] = t
				return
			}
		}
	}
	pick(['tempf', 'tempinf'], 'temperature')
	pick(['windspeedmph', 'windgustmph'], 'wind')
	pick(['rainratein', 'dailyrainin', 'rrain_piezo'], 'rain')
	pick(['baromrelin', 'baromabsin'], 'pressure')
	return out
}

const EMPTY = () => ({
	envelopes: {},
	nodes: {},
	owners: {},
	readingTitles: {},
	moduleTitles: {},
	moduleOrder: [],
	// 模块 → 它来自哪张 dashboard 卡片（payload 里带出去，排查时能和 id 对上）
	moduleIds: {},
	// 语义名 → 它出现在哪几张卡上（多通道展开用，同一个组件类型多个实例）
	moduleInstances: {},
	observedAt: null,
	connected: false,
	units: { ...DEFAULT_UNITS },
	rainState: null,
	cards: []
})

/**
 * 把整份 dashboard 拍成一张信封表 + 与「哪个模块叫什么、按什么顺序」。
 *
 * @param {object} data dashboard 的 `res.data`（需要 `list` / `last_update` / `device_name`）
 * @param {object} [opts]
 * @param {number} [opts.now] 当前毫秒（测试注入）
 * @param {string} [opts.fallbackStation] 设备名为空时的兜底
 * @returns {object} 见 EMPTY() 的形状
 */
export function projectDashboard(data, opts = {}) {
	if (!data) return EMPTY()
	const now = opts.now || Date.now()
	const out = EMPTY()
	out.cards = cardList(data.list)

	out.cards.forEach((item) => {
		const d = item && item.data
		if (!d) return
		const cardTitle = cardTitleOf(item)
		Object.keys(d).forEach((key) => {
			if (d[key] == null) return
			if (out.nodes[key] == null) {
				out.nodes[key] = d[key]
				out.envelopes[key] = cellOf(d[key])
				if (d[key].title != null) out.readingTitles[key] = String(d[key].title)
			}
			if (out.owners[key] == null && cardTitle) out.owners[key] = String(cardTitle)
		})
		/**
		 * **一个组件 = 一个模板，一张卡 = 一个实例**。
		 *
		 * 认卡片只认 id（跟首页 `renderComponent` 同一条路），没有第二条：
		 * id 认不出就是认不出，卡片照样保留在原处，但不出模块。
		 *
		 * 这里记的「这个模板最先出现在哪张卡」只给三处用：语义名 → 卡片 id 的换算
		 * （`dashboardModuleKey`）、设置页的模块顺序、模块名兜底。
		 */
		const cardId = item.id == null ? null : Number(item.id)
		const modules = modulesOfComponent(componentOfId(item.id))
		modules.forEach((moduleKey) => {
			// 语义名一份（`labelOfModule` 的兜底）+ 卡片 id 一份（设置页列表一项一行）
			if (out.moduleTitles[moduleKey] == null && cardTitle) out.moduleTitles[moduleKey] = String(cardTitle)
			if (cardId != null && out.moduleTitles[cardId] == null && cardTitle) out.moduleTitles[cardId] = String(cardTitle)
			if (out.moduleOrder.indexOf(moduleKey) < 0) out.moduleOrder.push(moduleKey)
			if (out.moduleIds[moduleKey] == null && cardId != null) out.moduleIds[moduleKey] = cardId
			// 多通道展开时一个语义名对应多张卡，实例清单要能装下
			if (!out.moduleInstances[moduleKey]) out.moduleInstances[moduleKey] = []
			if (out.moduleInstances[moduleKey].indexOf(cardId) < 0) out.moduleInstances[moduleKey].push(cardId)
		})
	})

	// last_update 是「距上次上报的秒数」，-1 = 无数据。没这个字段就没法定 stale
	const seconds = Number(data.last_update)
	out.connected = isFinite(seconds) && seconds >= 0
	out.observedAt = out.connected ? now - seconds * 1000 : null
	out.units = unitsOf(out.nodes)
	out.rainState = rainStateOf(out.nodes)
	return out
}

// ---------------------------------------------------------------------------
// 原 build.js —— 信封袋 + 曲线 + 规则表 → modules[]
// ---------------------------------------------------------------------------
/**
 * 通用构建器 —— 规则表 + 信封袋 → `modules[]`
 *
 * 唯一入口 `buildModules(opts)`：`project.js` 投出来的信封袋 + 历史序列进，
 * 一份 `modules[]` 出。**声明全部来自 `spec/widget-spec.js`**，这个文件只留
 * 规则表表达不了的那点算术（曲线求和、指针角度这类）。
 * 文案一律取 dashboard 的 title，客户端不拼句、不兜 i18n。
 *
 * 改之前先读 spec 顶部那张铁律表，这里只重复四条：
 *
 *   1. 读数顺序 = 主次。`readings[0]` 是用户没设标志位时的主维度，构建只负责保序，
 *      标志位由调用方（`selection.feature`）处理。
 *   2. 一个键只有一个来源。读数里**没有** `attach` / `lines` / `rows` / `compact` ——
 *      同一条读数在一份 payload 里只出现一次。
 *   3. 数值和单位都是直通：信封的 `text` / `unit` 优先（dashboard 已按用户单位设置
 *      换算好），规则表里的 `digits` / `unit` 只在信封没给时兜底。
 *   4. 缺数据不编数：一条读数没值就整条丢掉，模块一条都不剩就整块丢掉。
 *   5. 图表只给 `modules[0]`，其余模块 `series` 为 null。
 */

/**
 * 罗盘指针读哪个信封：`dial.bearing = winddir 原样`，由声明的 `bearingFrom` 指定，
 * 缺省 `winddir`（spec.visuals.dial 定的）。它只是**缺省值** —— 真正的来源写在规则表里，
 * 跟其它可调项一样随 payload 下发，改它不用重打基座。
 */
const DIAL_SOURCE = 'winddir'

/** 电池格数：2.8V 以下 0 格，3.8V 以上 5 格（spec.visuals.battery 的 note） */
const BATTERY = { base: 2.8, step: 0.2, min: 0, max: 5 }


// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const HOUR = 3600 * 1000

function clamp(value, lo, hi) {
	return Math.min(hi, Math.max(lo, value))
}

/** 数组里第一个非空的结果；一个都没有就空串（图标 / 配色兜底用） */
function firstOf(list, pick) {
	for (let i = 0; i < (list || []).length; i++) {
		const value = pick(list[i])
		if (value) return value
	}
	return ''
}

/** 信封 → 原始数值。非数值文本（`06:12` 这种）返回 null */
function rawOfEnv(env) {
	if (!env) return null
	if (env.raw != null && isFinite(env.raw)) return Number(env.raw)
	return parseNumberText(env.text)
}

/** 某个 dashboard 字段的原始数值 */
function rawOfField(field, ctx) {
	if (!field) return null
	return rawOfEnv(ctx.envelopes[field])
}

/**
 * 多通道占位符。规则表把字段写成 `temp{ch}f`，构建时按卡片所在通道展开。
 *
 * 只影响**字段名**，不影响出口：展开后 `modules[].readings[].key` 仍是 `temp3f`
 * 这种 dashboard 原样拼写，原生两端一行不用改。
 */
const CHANNEL_TOKEN = '{ch}'

/**
 * `temp{ch}f` + channel=3 → `temp3f`。
 *
 * 单通道组件的字段本来就不带占位符，`indexOf` 直接短路 —— 不需要在外面判断
 * 「这个组件是不是多通道」。
 */
export function expandChannel(field, channel) {
	if (!field || channel == null) return field
	return field.indexOf(CHANNEL_TOKEN) < 0 ? field : field.split(CHANNEL_TOKEN).join(String(channel))
}

/**
 * 声明的取数字段。
 *
 * 声明写 `slot` 时走**这张卡**的字段表（`entry.fieldsByCardId[卡片 id]`）：
 * 同一个 `dash-rain` 模板被 id 4 / 51 实例化，槽位 `rate` 在 4 号上是 `rainratein`，
 * 在 51 号上是 `rrain_piezo`。没有字段表（绝大多数组件）就还是 `decl.field`。
 *
 * 这就是「小组件跟 dashboard 同一个渲染逻辑」的那一层：`dash-rain.vue` 的
 * `setDataKey()` 按 id 选一张表，这里按 id 查一张表，选法一模一样。
 * 字段表分开了，两张卡就不会互相借数 —— 所以信封袋还是投影那份合并的就够了。
 */
function fieldOf(decl, ctx) {
	if (!decl) return null
	if (decl.slot && ctx.fieldMap && ctx.fieldMap[decl.slot] != null) return ctx.fieldMap[decl.slot]
	return expandChannel(decl.field, ctx.channel) || null
}

/**
 * `present` / `variants.when` 里那个名字对应哪个信封。
 *
 * 这两张清单以前只认字段名。逐卡实例的模板（co2 的 8/50、co2-pm 的 9/10/52/53/13–16）
 * 字段名一张卡一个样，写死哪一张都会把别的卡判定成「没数据」——**模块整块消失**。
 * 所以先当**槽位**查这张卡的字段表，查不到再当字段名用。
 *
 * 没有字段表的组件（绝大多数）行为完全不变。
 */
function presenceFieldOf(name, ctx) {
	if (name == null) return null
	const mapped = ctx.fieldMap && ctx.fieldMap[name] != null ? ctx.fieldMap[name] : null
	return expandChannel(mapped || name, ctx.channel) || null
}

/** 这个信封有没有值 —— `present` / `variants.when` 的公共判据 */
function hasEnvelope(name, ctx) {
	const field = presenceFieldOf(name, ctx)
	return !!field && ctx.envelopes[field] != null
}

/** 模块曲线的字段：`entry.series` 也可能是槽位名（rain 的 `rate`） */
function seriesFieldOf(entry, ctx) {
	const series = entry && entry.series
	if (!series) return null
	if (ctx.fieldMap && ctx.fieldMap[series] != null) return ctx.fieldMap[series]
	return expandChannel(series, ctx.channel)
}

/**
 * 历史序列 → `[{t, v}]`。
 * 两种点都收：`[ms, value]`（接口）和 `{t, v}`（fixture）。
 */
function pointsOf(history, field) {
	const entry = field ? history[field] : null
	if (!entry) return []
	const list = Array.isArray(entry) ? entry : entry.points || []
	const out = []
	for (let i = 0; i < list.length; i++) {
		const p = list[i]
		const t = Array.isArray(p) ? Number(p[0]) : Number(p && p.t)
		const v = Array.isArray(p) ? Number(p[1]) : Number(p && p.v)
		if (isFinite(t) && isFinite(v)) out.push({ t, v })
	}
	return out
}

/** 窗口内的原始点；窗口里一个都没有就 null（跟旧构建器的 windowOf 一致） */
function windowOf(points, hours, now) {
	if (!points || !points.length) return null
	const start = now - hours * HOUR
	const inWindow = points.filter((p) => p.t >= start && p.t <= now)
	return inWindow.length ? inWindow : null
}

/**
 * 单位槽位的文本：`°{temperature}` 里的 `{x}` 用当前单位制替换。
 * 信封没给单位时才走到这里（派生值、常量、样例数据）。
 */
function slotText(slotKey, units, cumulative) {
	const slot = WIDGET_SPEC.units.slots[slotKey]
	if (!slot) return ''
	const template = cumulative && slot.historyText ? slot.historyText : slot.text
	return template.replace(/\{(\w+)\}/g, (m, key) => units[key] || WIDGET_SPEC.units.defaults[key] || '')
}

/** 单位槽位的小数位：声明里的 `digits` 优先，其次槽位，再按单位制覆盖 */
function digitsOf(decl, units) {
	if (decl.digits != null) return decl.digits
	const slot = decl.unit ? WIDGET_SPEC.units.slots[decl.unit] : null
	if (!slot) return 1
	const byUnit = slot.digitsByUnit
	if (byUnit) {
		const unit = units[decl.unit]
		if (unit != null && byUnit[unit] != null) return byUnit[unit]
	}
	return slot.digits == null ? 1 : slot.digits
}

// ---------------------------------------------------------------------------
// 读数：值 / 单位 / 文案
// ---------------------------------------------------------------------------

/**
 * 一条读数的值。返回 `{ text, raw }`，取不到就是 null —— 调用方把整条读数丢掉。
 *
 * 四种来源（spec 里四选一）：
 *   field      dashboard 信封，`text` 直通
 *   textField  **信封里**的某个子字段当文本（wb64 的 `rain_level.direction`：干 / 湿）
 *   derived    sum（曲线求和）/ batteryLevel（电压 → 格数）
 *   constant   写死的提示值
 */
function valueOf(decl, ctx) {
	if (decl.constant != null) {
		const text = String(decl.constant)
		const num = Number(text)
		return { text, raw: isFinite(num) ? num : null }
	}

	if (decl.derived === 'sum') {
		// 照旧构建器 rainTotals：窗口内求和 ÷ 4（假设 15 分钟一点），少于 2 个点算不出来
		const points = pointsOf(ctx.history, fieldOf(decl, ctx))
		const hours = decl.hours == null ? WIDGET_SPEC.limits.rangeHours : decl.hours
		const w = windowOf(points, hours, ctx.now)
		if (!w || w.length < 2) return null
		const text = (w.reduce((acc, p) => acc + p.v, 0) / 4).toFixed(1)
		return { text, raw: Number(text) }
	}

	if (decl.derived === 'batteryLevel') {
		const volt = rawOfField(fieldOf(decl, ctx), ctx)
		if (volt == null) return null
		const level = clamp(Math.round((volt - BATTERY.base) / BATTERY.step), BATTERY.min, BATTERY.max)
		return { text: String(level), raw: level }
	}

	const field = fieldOf(decl, ctx)
	if (!field) return null
	const env = ctx.envelopes[field]
	if (!env) return null
	/**
	 * 文本读数：值在节点的子字段里，不在 `value` 上。
	 * 门槛还是那道 `env`（空串才判成缺测；`-` 已放开），过了才去取子字段。
	 */
	if (decl.textField) {
		const node = ctx.nodes[field]
		const text = node && node[decl.textField] != null ? String(node[decl.textField]) : ''
		return text ? { text, raw: null } : null
	}
	// 后端给的字符串原样上屏，不重新格式化
	if (env.text != null && env.text !== '') return { text: String(env.text), raw: rawOfEnv(env) }
	const raw = rawOfEnv(env)
	if (raw == null) return null
	if (decl.raw) return { text: String(raw), raw }
	return { text: raw.toFixed(digitsOf(decl, ctx.units)), raw }
}

/**
 * 一条读数的单位。信封的 `unit` 优先（dashboard 已经换算好），
 * 没给才用 `unitText`（固定文本）或 `unit`（单位槽位）。
 */
function unitOfDecl(decl, ctx, cumulative) {
	if (decl.unitText != null) return String(decl.unitText)
	/**
	 * 信封的单位只归**读数自己那条信封**。
	 * 派生读数（曲线求和）借的是主读数的字段查历史，但它的单位是槽位（`historyText`，
	 * 累计雨量不带 `/h`），不是那条信封的 `mm/h` —— 所以派生 / 常量读数不查信封。
	 */
	if (!decl.derived && decl.constant == null) {
		const field = fieldOf(decl, ctx)
		const env = field ? ctx.envelopes[field] : null
		if (env && env.unit) return String(env.unit)
	}
	if (decl.unit) return slotText(decl.unit, ctx.units, cumulative)
	return ''
}

/**
 * 读数名：**只认 dashboard 信封的 `title`**，没有就留空。
 *
 * 模块名和读数名都归接口 —— 后端已经按用户语言返回 title，客户端不再兜一层 i18n。
 * 那样是第二来源，会掩盖「接口没给名字」这个事实，也让 lang 在桌面 payload 里失去意义。
 */
function labelOfReading(decl, ctx) {
	// 派生读数（雨量的 hourly / day24 / week）的值取自 rate 曲线求和，但**名字**不是 rate：
	// 用它自己的 `labelSlot` 查这张卡的字段标题（hourlyrainin / hrain_piezo…）。
	// 跟 rate 共用 slot 的话三条派生读数全叫「雨强」，设置页下拉就是三个重复项。
	const field = decl.labelSlot ? fieldOf({ slot: decl.labelSlot }, ctx) : fieldOf(decl, ctx)
	const title = field ? ctx.readingTitles[field] : null
	return title ? String(title) : ''
}

/**
 * 模块名：**只认这张卡片的标题**，没有就留空。
 *
 * 一张卡 = 一个实例，所以名字取自它自己那张卡（`dash-rain` 的两张卡可以一个叫
 * 「翻斗雨量」一个叫「压电雨量」，改的就是各自的 `title`）。
 *
 * 不再用多语言兜底 —— 那份 `L.outdoor` / `L.wind` 是重复的第二来源，
 * 后端已经按用户语言返回了卡片名，客户端再兜一层只会掩盖「接口没给名字」这个事实。
 */
function labelOfModule(ctx) {
	const title = cardTitleOf(ctx.card) || ctx.projected.moduleTitles[ctx.cardId]
	return title ? String(title) : ''
}

// ---------------------------------------------------------------------------
// 读数：视觉件 —— 数据段里只留「算不出来的那点参数」
// ---------------------------------------------------------------------------
/**
 * 视觉件现在是**声明 + 值**两半：
 *
 *   声明  `kind` / 图标 / 换算参数（gauge 的 from-to、uv 的 scale…）
 *         连 `inSmall`、`accent`、`small`、`stateSlot` 一起，进 payload 顶层的
 *         `readingStyles`（token 段），原生按 `模块key.读数key` 查。
 *   参数  `fill` / `ratio` / `pos` / `level` **都是 value 的函数**，原生自己算 ——
 *         所以读数里不再带它们。
 *
 * 只有一样算不出来，必须留在这条读数上：
 *   dial → `{ bearing: 315 }`    指针靠**风向**，不是本读数的 value
 *
 * `bearing` 是**风向原始角度**（`winddir` 原样，0 = 正北、顺时针），不做任何换算。
 * 「指针该指向来源还是去向」是画的事 —— 那句 `+180` 在原生各自的旋转里
 * （气象惯例：风是**从哪里来**的，气流往反方向走）。放在这里等于在数据段里做翻译：
 * `bearing` 就不再等于 dashboard 的 `winddir`，后端也没法照抄。
 *
 * 缺了它（或者没给 visual）就按声明里的 `fallback` 降级，卡片不会空。
 */
function visualRuntimeOf(decl, ctx) {
	const shape = decl.visual
	if (!shape) return null
	if (shape.kind === 'dial') {
		const deg = rawOfField(shape.bearingFrom || DIAL_SOURCE, ctx)
		return deg == null ? null : { bearing: deg }
	}
	return null
}

// ---------------------------------------------------------------------------
// 读数：变化量 / 极值
// ---------------------------------------------------------------------------

/**
 * 变化量：dashboard 只给 `<field>_increment`，`delta.hours` 只是语义标注
 * （窗口多长），由 `project.deltaOf` 按约定推信封名。
 */
function deltaFor(decl, ctx) {
	if (!decl.delta || decl.delta.hours == null) return null
	const field = fieldOf(decl, ctx)
	if (!field) return null
	return deltaOf(ctx.nodes, field)
}

/**
 * 当日极值：`max_daily_<field>` / `min_daily_<field>`，推不到就是没有。
 *
 * 两处声明的特例：
 *   `peak.min === false`  单向语义（当日最大风速 / AQI / UV），只留最大
 *   `peak.prefer`         自带极值取不到时先看这几条信封（风速看「当日最大阵风」）
 */
function peakFor(decl, ctx) {
	if (!decl.peak) return null
	const field = fieldOf(decl, ctx)
	let peak = field ? peakOf(ctx.nodes, field) : null
	if (!peak && decl.peak.prefer) {
		for (let i = 0; i < decl.peak.prefer.length; i++) {
			const env = ctx.envelopes[decl.peak.prefer[i]]
			if (env) {
				peak = { max: { value: env.text, time: '' } }
				break
			}
		}
	}
	if (!peak) return null
	if (decl.peak.min === false) return peak.max ? { max: peak.max } : null
	return peak
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 读数：组装
// ---------------------------------------------------------------------------

/**
 * 一条读数。取不到值返回 null（缺数据不编数）。
 *
 * **读数上只剩数据**：值 / 单位 / 文案 / 变化量 / 极值 / 状态，
 * 外加视觉件里唯一算不出来的那个参数（dial 的 bearing）。
 *
 * 配色（accent）、降档（small）、状态槽（stateSlot）、视觉件声明（kind / icon / inSmall…）
 * 全在 payload 顶层的 `readingStyles` 里 —— 那是规则表的事，不随数据变。
 */
/**
 * 状态槽的值。只有声明了 `stateSlot` 的读数才有。
 *
 * 两个来源：
 *   1. 全局雨状态（`srain_piezo`）—— 雨量主读数用这个
 *   2. `stateWhen`：**读数自己的原始值**命中白名单就算「有雨」（wb64 的 `rain_level=1`）
 *
 * 值域只有一个 `'raining'`，无雨一律 null。两端原生的逻辑都是「state 非空就画水滴」，
 * 给个 `dry` 它们照样画；而没声明 stateSlot 的读数会把 state 原样当**文字**上屏。
 */
function stateOfReading(decl, ctx) {
	if (!decl.stateSlot) return null
	if (ctx.rainState) return ctx.rainState
	const when = decl.stateWhen
	if (!when || !when.length) return null
	const field = fieldOf(decl, ctx)
	const node = field ? ctx.nodes[field] : null
	const own = node && node.value != null ? String(node.value) : ''
	return own && when.indexOf(own) >= 0 ? 'raining' : null
}

function readingOf(decl, ctx) {
	const value = valueOf(decl, ctx)
	if (!value) return null
	const reading = {
		/**
		 * 声明里的 key（语义名，如 `temperature` / `hourly`）。
		 *
		 * 出口前由 `rewriteIdentity` 换成 dashboard 字段名 —— **不能**在这里直接用
		 * `fieldOf`：派生读数（雨量的 `hourly` / `day24` / `week`）也有 `field`，
		 * 但那是「拿哪个字段的曲线去求和」，不是出口名字。撞成字段名就三条读数同名了。
		 */
		key: decl.key,
		label: labelOfReading(decl, ctx),
		value: value.text,
		unit: unitOfDecl(decl, ctx, decl.derived === 'sum'),
		delta: deltaFor(decl, ctx),
		peak: peakFor(decl, ctx),
		// 状态槽只挂在雨量 rate 上；没状态就留空，不回落成别的 visual
		state: stateOfReading(decl, ctx)
	}
	// 没有算不出来的参数就连这个键都不发（原生按 readingStyles 的声明自己画）
	const visual = visualRuntimeOf(decl, ctx)
	if (visual) reading.visual = visual
	return reading
}

/**
 * 这组读数声明。`variants` 是二选一（co2-pm）：第一组 `when` 命中的赢，
 * 都不命中就用 `readings`。
 */
function declsOf(entry, ctx) {
	const variants = entry.variants
	if (!variants || !variants.length) return entry.readings || []
	for (let i = 0; i < variants.length; i++) {
		const variant = variants[i]
		const when = variant.when || []
		const hit = when.some((field) => hasEnvelope(field, ctx))
		if (hit) return variant.readings || []
	}
	return entry.readings || []
}

/** `present`：数组里任一字段有值，模块才出现（缺数据不做空壳） */
function isPresent(entry, ctx) {
	const present = entry.present
	if (!present || !present.length) return true
	return present.some((field) => hasEnvelope(field, ctx))
}

/**
 * 一个模块实例（一张卡一块）。三条都满足才出现：
 *   `present` 命中、至少一条读数有值、不是 planned。
 */
function moduleOf(entry, ctx) {
	if (!isPresent(entry, ctx)) return null
	const decls = declsOf(entry, ctx)
	const readings = []
	decls.forEach((decl) => {
		const reading = readingOf(decl, ctx)
		if (reading) readings.push(reading)
	})
	if (!readings.length) return null

	return {
		module: {
			// 模块 key 就是**卡片 id**：多通道一个模板对应一串 id，id 才是实例身份。
			// 语义名（`temp-humi`）只是规则表的键，不进 payload
			key: String(ctx.cardId),
			label: labelOfModule(ctx),
			/**
			 * 图标 / 配色都是**本地映射**的结果，接口可以不给（`icon` 是可选的）。
			 * 规则表没写就借首条读数那条的 —— 它一定有一个（visual 或 accent）。
			 */
			icon: entry.icon || firstOf(readings, (r) => (r.visual && r.visual.icon) || ''),
			accent: entry.accent || firstOf(readings, (r) => r.accent || ''),
			// 曲线在出口处只给第一个模块，见 buildModules
			series: null,
			readings
		},
		// 曲线按声明的 series 取；没有数据时按读数顺序找一条有曲线的
		// （spec 的 souv：辐射优先，没有辐射才拿 UV 的曲线）
		seriesFields: [seriesFieldOf(entry, ctx)]
			.concat(decls.map((decl) => fieldOf(decl, ctx)))
			.filter(Boolean)
	}
}

// ---------------------------------------------------------------------------
// 排序 / 曲线
// ---------------------------------------------------------------------------

/**
 * 一个模块实例的两个名字：语义名（规则表 / 配置层）和卡片 id（出口 / 上线参数）。
 *
 * 过滤和排序两个都认 —— 客户端传语义名，后端从上线路拿到的是卡片 id，
 * 说的是同一个模块。桥的删除判据：配置层整体改成卡片 id 之后只留一个名字。
 */
function tagsOf(moduleKey, cardId) {
	const tags = [String(moduleKey == null ? '' : moduleKey)]
	if (cardId != null) tags.push(String(cardId))
	return tags
}

/** 这个实例在偏好顺序里的名次；没被提到返回 -1 */
function rankOf(record, keys) {
	for (let i = 0; i < keys.length; i++) {
		if (record.tags.indexOf(keys[i]) >= 0) return i
	}
	return -1
}

/**
 * 模块过滤 / 排序 / 截断。
 *
 * 记录是按 dashboard 卡片先后产出的，所以「不排」就是那个顺序 —— 用户不用为了
 * 对齐桌面再排一遍。`moduleKeys` 给了就按它的名次排 —— **数组顺序就是展示顺序**，
 * 没有第二个开关（以前有个 `useConfigOrder`，用它区分「拖过没拖过」，实际只会让
 * 配置里的顺序看起来没生效）。不给 `moduleKeys`（比如「设备有哪些模块」）才按
 * dashboard 的卡片先后。
 */
function orderOf(records, opts) {
	const keys = Array.isArray(opts.moduleKeys) ? opts.moduleKeys.map(String) : []
	let list = records
	if (keys.length) {
		// 名次就是配置里的数组顺序；rankOf 返回 -1 的是没被点名的，先筛掉
		list = list
			.filter((rec) => rankOf(rec, keys) >= 0)
			.slice()
			.sort((a, b) => rankOf(a, keys) - rankOf(b, keys))
	}
	const limit = opts.limit == null ? WIDGET_SPEC.limits.maxModules : opts.limit
	return list.slice(0, limit)
}

/**
 * 模块曲线：抽稀到 `limits.seriesPoints`，点形状 `[ms, value]`。
 * 少于 2 个点就没有曲线（画不出来，别让原生画一条直线）。
 */
function seriesOfModule(record, ctx) {
	for (let i = 0; i < record.seriesFields.length; i++) {
		const picked = seriesOfField(ctx.history, record.seriesFields[i], ctx.now)
		if (picked) return picked
	}
	return null
}

/**
 * 单条字段的 24h 曲线（窗口过滤 + 抽稀 + 两点以下算没有）。
 *
 * 抽出来给两处用：`seriesOfModule` 按 spec.series 找第一条有历史的字段；
 * 出口处「曲线跟主角读数走」用它换系列（雨量选了天雨量就画天雨量，不画雨强）。
 */
export function seriesOfField(history, field, now) {
	const hours = WIDGET_SPEC.limits.rangeHours
	const points = pointsOf(history, field)
	if (!points.length) return null
	const picked = windowSeries(points, hours, now, WIDGET_SPEC.limits.seriesPoints)
	if (picked.length < 2) return null
	return picked.map((p) => [p.t, Number(Number(p.v).toFixed(2))])
}

// ---------------------------------------------------------------------------
// 出口
// ---------------------------------------------------------------------------

/**
 * 规则表进，`modules[]` 出。
 *
 * @param {object} opts
 * @param {object} opts.projected    `projectDashboard()` 的返回值
 * @param {object} [opts.history]    `{ [dashboardField]: points }`，点 `[ms, value]` 或 `{t, v}`
 * @param {object} [opts.units]      单位制，默认取 `projected.units`
 * @param {string} [opts.lang]       真实语言码（`en-us` / `zh-cn` / `de`…）。
 *                                   **当前实现不消费它** —— 读数名来自服务端 `title`，
 *                                   组件固定文案来自调用方注入的 `t()`。留着是为了将来
 *                                   要加「接口没给 title 时的本地兜底」时有位置可落。
 * @param {number} [opts.now]
 * @param {string[]} [opts.moduleKeys] 用户勾的模块；null = 全部
 * @param {number} [opts.limit]      默认 `limits.maxModules`
 * @returns {Array} modules
 */
export function buildModules(opts = {}) {
	const projected = opts.projected || {}
	const base = {
		projected,
		// 信封袋用投影那份（全设备合并的）：字段表按卡片 id 分开，两张卡不会互相借数
		envelopes: projected.envelopes || {},
		nodes: projected.nodes || {},
		readingTitles: projected.readingTitles || {},
		history: opts.history || {},
		units: Object.assign({}, DEFAULT_UNITS, projected.units || {}, opts.units || {}),
		now: opts.now || Date.now(),
		rainState: projected.rainState || null,
		entry: null,
		fieldMap: null,
		card: null
	}

	/**
	 * **一张卡 = 一个组件实例 = 一块模块**。
	 *
	 * 认模板只认 id —— `componentOfId()` 跟首页 `renderComponent` 是同一个查法；
	 * 一张卡的读数声明、槽位字段表都从那个模板上取。这就是「小组件跟 dashboard
	 * 同一个渲染逻辑，只是 UI 不同」：dashboard 的 `v-for` 在这里就是 `cards.forEach`。
	 */
	const records = []
	cardList(projected.cards).forEach((card) => {
		if (!card || !card.data) return
		const entry = WIDGET_SPEC.components[componentOfId(card.id)]
		if (!entry || entry.status !== 'ready') return
		const cardId = card.id == null ? null : Number(card.id)
		if (cardId == null) return
		const ctx = Object.assign({}, base, {
			entry,
			card,
			cardId,
			// 多通道：字段名里的 `{ch}` 按这张卡在第几路展开（17→1、18→2…）
			channel: channelOfId(cardId),
			// 槽位表按卡片 id 选：同一模板被 4 / 51 实例化时，各查各的字段
			fieldMap: entry.fieldsByCardId && cardId != null ? entry.fieldsByCardId[String(cardId)] || null : null
		})
		const record = moduleOf(entry, ctx)
		if (!record) return
		/**
		 * 排序匹配集：**卡片 id 在前，组件名在后**。
		 *
		 * 产品路径只发 id（`config.modules` / `cfg.modules` 都是 id），所以正常情况
		 * 第一个就命中。组件名留着有两个用处：`{ch}` 多通道的 id 段变了不用改文档，
		 * 以及测试里仍然可以用 `'rain'` 这种模板名写断言。
		 * 它**不进 payload**，只是 `rankOf` 的匹配集。
		 */
		record.tags = [String(cardId), componentOfId(cardId)]
		records.push(record)
	})

	// 过滤 / 排序 / 截断。曲线**只给第一块**（大卡首块 = modules[0]，排序即首块），
	// 一次 /graph/data 只服务这一块。
	const picked = orderOf(records, opts)
	return picked.map((record, i) => {
		if (i === 0) record.module.series = seriesOfModule(record, base)
		return record.module
	})
}

// ---------------------------------------------------------------------------
// 出口改名：语义名 → dashboard 的 id + 字段名
// ---------------------------------------------------------------------------
/**
 * 小组件是 dashboard 的另一种展示维度，所以**发出去的那一份**用 dashboard 自己的词汇：
 *
 *   模块 key = `String(卡片 id)`      → `{"key":"4"}`
 *   读数 key = 读数解出来的字段名      → `{"key":"rainratein","value":"0.6"}`
 *
 * 内部照旧按语义名组织（规则表、图标 / 配色、`moduleKeys` 配置、`availableModuleKeys`
 * 全是语义名），改名只发生在 `buildWidgetPayloadV4` 那一道「要发出去了」的边界上 ——
 * 见 `rewriteIdentity`。
 *
 * 唯一的混用：**派生读数**（`derived: 'sum'` 的 hourly / day24 / week、
 * `derived: 'batteryLevel'`）和常量读数（`constant`）没有 dashboard 信封，
 * 没有字段名可换，保留声明里自己的 key —— 它们本来就只能用自己的名字当标识。
 */

/**
 * 语义读数 key → 它可能的 dashboard 字段，按模块分组。
 *
 * 一条声明的字段可能不止一个：`rain` 的 `rate` 在 4 号卡上是 `rainratein`、
 * 在 51 号卡上是 `rrain_piezo`。所以表里存的是**候选字段清单**，
 * 出口时按卡片 id 收成一个（以 `fieldsByCardId` 为准）。
 */
const READING_FIELDS = {}

/** 规则表里某个语义模块的模板 */
export function specEntryOf(moduleKey) {
	if (!moduleKey) return null
	const names = Object.keys(WIDGET_SPEC.components)
	for (let i = 0; i < names.length; i++) {
		const entry = WIDGET_SPEC.components[names[i]]
		if (!entry) continue
		const keys = entry.modules || (entry.module ? [entry.module] : [])
		if (keys.indexOf(moduleKey) >= 0) return entry
	}
	return null
}

/** 一个槽位在**所有卡片**上的字段（反查用；出口按 id 收成一个） */
function fieldsOfSlot(entry, slot) {
	const maps = entry.fieldsByCardId
	if (!maps || !slot) return []
	const out = []
	Object.keys(maps).forEach((id) => {
		const field = maps[id][slot]
		if (field && out.indexOf(field) < 0) out.push(field)
	})
	return out
}

/** 一条声明的候选字段；派生 / 常量读数没有信封，返回空数组 */
function fieldsOfDecl(decl, entry) {
	if (!decl || decl.derived || decl.constant) return []
	if (decl.slot) return fieldsOfSlot(entry, decl.slot)
	return decl.field ? [decl.field] : []
}

function indexReadingFields(moduleKey, entry) {
	const table = READING_FIELDS[moduleKey] || (READING_FIELDS[moduleKey] = {})
	// 两种声明形状：readings / variants（co2-pm 二选一）
	const decls = (entry.readings || []).concat(
		...(entry.variants || []).map((variant) => variant.readings || [])
	)
	decls.forEach((decl) => {
		if (!decl || !decl.key || table[decl.key] != null) return
		const fields = fieldsOfDecl(decl, entry)
		if (!fields.length) return
		// `field` 是「第一张卡的字段」，只在不给 cardId 时用
		table[decl.key] = { field: fields[0], slot: decl.slot || null, fields }
	})
}

Object.keys(WIDGET_SPEC.components).forEach((name) => {
	const entry = WIDGET_SPEC.components[name]
	if (!entry || entry.status !== 'ready') return
	const keys = entry.modules || (entry.module ? [entry.module] : [])
	keys.forEach((moduleKey) => indexReadingFields(moduleKey, entry))
})

/**
 * 语义读数 key → 出口 key（dashboard 字段名）。
 * 派生读数 / 常量读数 / 本来就叫字段名的，原样返回。
 *
 * 槽位声明的字段跟卡片走：给了 `cardId` 就查那张卡的字段表；
 * 不给就用主字段（第一张卡的），只够做「大致对得上」的换算。
 */
export function dashboardReadingKey(moduleKey, readingKey, cardId) {
	const table = READING_FIELDS[moduleKey]
	const hit = table ? table[readingKey] : null
	if (!hit) return readingKey
	if (hit.slot && cardId != null) {
		const entry = specEntryOf(moduleKey)
		const map = entry && entry.fieldsByCardId ? entry.fieldsByCardId[String(cardId)] : null
		if (map && map[hit.slot]) return map[hit.slot]
	}
	return hit.field
}

/**
 * 语义模块 key → 出口 key（卡片 id 的字符串形式）。
 * 投影里查不到这个模块的 id 就**保留语义名** —— 不许产出 `"null"` 这种 key。
 */
export function dashboardModuleKey(projected, moduleKey) {
	const ids = projected && projected.moduleIds
	const id = ids ? ids[moduleKey] : null
	return id == null ? String(moduleKey == null ? '' : moduleKey) : String(id)
}

/**
 * 反查：出口形态的模块 → 规则表里的语义模块 key。
 *
 * `runtime.js` 拼自拉取 cfg 要用它 —— cfg 的 `modules` / `featured` 一直是语义名
 * （WIDGET-FILTER.md §2），而 payload 出口是卡片 id + 字段名，这里把两边接上。
 */
export function semanticModuleKeyOf(module) {
	if (!module) return ''
	const key = String(module.key == null ? '' : module.key)
	// `key` 已经是卡片 id 时由 id 反查模板名；还是语义名时 componentOfId 认不出，原样返回
	const keys = modulesOfComponent(componentOfId(key))
	return keys.length ? keys[0] : key
}

/** 反查：出口 key（字段名）→ 语义读数 key。派生读数查不到，原样返回 */
export function semanticReadingKeyOf(moduleKey, readingKey) {
	const table = READING_FIELDS[moduleKey]
	const text = String(readingKey == null ? '' : readingKey)
	if (table) {
		const keys = Object.keys(table)
		for (let i = 0; i < keys.length; i++) {
			if (table[keys[i]].fields.indexOf(text) >= 0) return keys[i]
		}
	}
	return text
}

/**
 * 出口改名：`modules[]` 就地换成 id + 字段名。
 *
 * 调用方只有 `buildWidgetPayloadV4` —— 那是唯一「要发出去」的边界。
 * 其余内部消费者（设置页可勾选列表、`availableModuleKeys`、曲线反查）继续按语义名
 * 跟配置层对账，所以这段**不能**塞进 `buildModules`。
 *
 * @param {Array} modules `buildModules` 的产出（`module.id` 已赋值）
 * @returns {Array} 同一份数组（就地改）
 */
export function rewriteIdentity(modules) {
	if (!Array.isArray(modules)) return modules
	modules.forEach((module) => {
		if (!module) return
		// 模块 key 已经是卡片 id；换算要用**组件名**去查规则表
		const cardId = module.key == null ? null : Number(module.key)
		if (cardId == null || !isFinite(cardId)) return
		/**
		 * 组件名 ≠ 模块名：`souv → solar`、`co2-pm → co2Pm`、`co2-temp-humi → co2TempHumi`。
		 * `READING_FIELDS` 是按**模块名**索引的，所以这里要走 `semanticModuleKeyOf`
		 * 而不是 `componentOfId` —— 用错名字的话这三家的读数 key 换不出来。
		 */
		const semantic = semanticModuleKeyOf(module)
		// 多通道：`READING_FIELDS` 里存的是 `temp{ch}f` 这种带占位符的原样声明，
		// 出口前按这张卡的通道展开 —— 展开后就是 dashboard 字段名，原生不用认识占位符
		const channel = channelOfId(cardId)
		;(module.readings || []).forEach((reading) => {
			if (!reading) return
			// 查不到表就原样保留 —— 派生读数（雨量 `hourly` / `day24` / `week`）
			// 和常量读数（`constant`）出口名就是自己的语义 key
			reading.key = expandChannel(dashboardReadingKey(semantic, reading.key, cardId), channel)
		})
	})
	return modules
}

// ---------------------------------------------------------------------------
// 原 source.js —— dashboard → 快照 / 曲线 / 预览缓存
// ---------------------------------------------------------------------------
/**
 * 小组件数据源适配层
 *
 * 把首页 dashboard 接口（GET /dashboard/data）的响应拍成**信封袋**，喂给
 * `buildWidgetPayloadV4`。真正的投影在**本文件的 project 段**（`projectDashboard`），这里只做三件事：
 *
 *   1. 给投影补上用户可见的字段（`stationName`）、决定「有没有数据」
 *   2. 把 `/graph/data` 的历史序列整理成「dashboard 字段名 → 点集」
 *   3. 回答「要拉哪张图」，以及把最近一次真实数据留一份给设置页
 *
 * 以前这里还有一层 `tempf → outdoorCelsius` 的改名，养着 FIELDS / DELTAS / PEAKS /
 * TEXTS / DASH_UIDS / SERIES_KEYS 六张表。改名没有信息量，已经整体删掉：
 * 信封 key 就是 dashboard 的 key，读数声明里写 `field: 'tempf'` 直接对上。
 *
 * 键名照抄接口原样拼写（`tempf`、`windspeedmph`、`drew_temp`、`rrain_piezo` 这类
 * 历史命名），别按英文习惯改。dashboard 返回的每个指标都是信封：
 *
 *     data.tempf           = { title, value, unit }
 *     data.tempf_increment = { value, unit, symbol }
 *     data.max_daily_tempf = { value, unit, time }   // time 是 'HH:mm' 字符串
 */

/**
 * 认卡片只有一条路：`item.id` → `componentOfId()` → 规则表的模板。
 *
 * 这里以前还有一张 `MODULE_TITLE_SOURCE` 锚点表，用来在「id 认不出」时靠信封猜模块。
 * 逐卡实例之后那条路走不通了 —— 认不出模板就没有字段表、没有读数声明，猜出来也画不了。
 * 于是整块删掉：新组件往 `componentIds` 加一行，那是唯一事实源。
 */

/** 空快照：形状固定，别让调用方到处判 undefined */
function blank() {
	return { reading: null, history: {}, units: { ...DEFAULT_UNITS }, connected: false }
}

/**
 * dashboard 响应 → 构建器入参。
 *
 * `reading` 就是 `projectDashboard()` 的产出（信封袋 + 模块名 / 顺序 / 采样时刻），
 * 只多一个 `stationName`：设置页和 payload 都读它，而它是 dashboard 顶层的
 * `device_name`，不在任何卡片里。
 *
 * @param {object} data  `res.data`，需要 `list` / `last_update` / `device_name`
 * @param {object} [opts]
 * @param {number} [opts.now]            当前毫秒（测试注入）
 * @param {string} [opts.fallbackStation] 设备名为空时的兜底
 * @returns {{ reading: object|null, history: object, units: object, connected: boolean }}
 */
export function snapshotFromDashboard(data, opts = {}) {
	if (!data) return blank()
	const now = opts.now || Date.now()
	const projected = projectDashboard(data, { now })
	// 一个信封都没有 = 这份 dashboard 没有任何可渲染的读数，上层要走「未连接」
	if (!Object.keys(projected.envelopes).length) return blank()
	return {
		reading: {
			...projected,
			stationName: data.device_name || opts.fallbackStation || 'Weather Station'
		},
		// 历史要等知道「主角是谁」之后才按需拉，这里先给空
		history: {},
		units: projected.units,
		connected: projected.connected
	}
}

// ---------------------------------------------------------------------------
// 历史序列：复用 graph 页那条现成的接口（GET /graph/data，mode=5 = 最近 24 小时）
// ---------------------------------------------------------------------------

const STAMP_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/

/**
 * `'2026-02-19 14:30:00'` → 毫秒。
 * 不交给 `new Date(str)`：JSCore 不认这种带空格的写法，会解析成 Invalid Date。
 */
function stampOf(text) {
	const m = STAMP_RE.exec(String(text == null ? '' : text))
	if (!m) return null
	return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime()
}

/** 一张 list 项里最长的值数组长度（各序列长度应当一致，取最大以免截断） */
function longestSeries(list) {
	let n = 0
	Object.keys(list || {}).forEach((key) => {
		const arr = list[key]
		if (Array.isArray(arr) && arr.length > n) n = arr.length
	})
	return n
}

/**
 * 横轴时间戳。
 *
 * graph 接口只给 `times`（`'14:30'` 这种人看的字符串）和 `dates`（完整日期时间），
 * 而 payload 的窗口过滤全按 epoch 毫秒算，所以这里必须以 `dates` 为准。
 * `dates` 缺失或解析失败时退回「末点 = now，往前等距铺」——mode=5 就是最近 24 小时，
 * 这条退路至少能画出形状，而不是整块空图。
 */
function stampsOf(data, now) {
	const length = longestSeries(data.list)
	if (!length) return []
	const dates = Array.isArray(data.dates) ? data.dates : []
	if (dates.length >= length) {
		const parsed = []
		for (let i = 0; i < length; i++) parsed.push(stampOf(dates[i]))
		if (parsed.every((v) => v != null)) return parsed
	}
	const end = now
	const step = length > 1 ? (24 * 3600 * 1000) / (length - 1) : 0
	const out = []
	for (let i = 0; i < length; i++) out.push(Math.round(end - step * (length - 1 - i)))
	return out
}

/**
 * `/graph/data` 的 `res.data` → 历史序列，**键就是 dashboard 字段名**。
 *
 * graph 接口的 `list` 键本来就是 dashboard 的 key（`tempf` / `rain_piezo`…），
 * 以前靠 DASH_UIDS 转成 `outdoor.temperature` 这种 uid，现在原样当键 ——
 * 规则表里的 `series` 写的也是这个 key，两边直接对上。
 *
 * 一个 graph 里可能有多条序列（室外图 = 温度 + 湿度），全部收下：
 * 用不上的会被构建器忽略，多收不花钱。
 *
 * @param {object} data `res.data`
 * @param {object} [opts]
 * @param {number} [opts.now] 当前毫秒（测试注入）
 * @returns {object} `{ tempf: { points: [[ts, v], ...] }, ... }`
 */
export function historyFromGraph(data, opts = {}) {
	const out = {}
	if (!data || !data.list) return out
	const now = opts.now || Date.now()
	const stamps = stampsOf(data, now)
	if (!stamps.length) return out

	Object.keys(data.list).forEach((key) => {
		const values = data.list[key]
		if (!Array.isArray(values) || !values.length) return
		const points = []
		for (let i = 0; i < values.length && i < stamps.length; i++) {
			const raw = values[i]
			// graph 用 null / '' 表示缺测：跳过这个点，不要把 0 画进曲线
			if (raw == null || raw === '') continue
			// 值可能是本地化字符串（`1.013,8`）；JSON 数字直接过
			const v = typeof raw === 'number' ? raw : parseNumberText(raw)
			if (v == null || !isFinite(v)) continue
			points.push([stamps[i], v])
		}
		if (points.length >= 2) out[key] = { points }
	})
	return out
}

/**
 * 找出承载某个 dashboard 字段的那张卡片，拿到它的 graph_id —— 用来发历史请求。
 * dashboard 的 list 项带 `graph_id`，一个 graph_id 对应 graph 页里的一个图表。
 *
 * @param {object|Array} list dashboard 的 `list`
 * @param {string} uid dashboard 字段名（`tempf` 这种），不是读数 uid
 * @returns {{ graphId: string, sourceKey: string } | null}
 */
export function graphTargetOf(list, uid) {
	if (!list || !uid) return null
	const sourceKey = String(uid)
	const items = cardList(list)
	for (let i = 0; i < items.length; i++) {
		const item = items[i]
		if (!item || !item.data || item.data[sourceKey] == null) continue
		if (item.graph_id == null || item.graph_id === '') return null
		return { graphId: String(item.graph_id), sourceKey }
	}
	return null
}

/**
 * 模块的曲线读哪条 dashboard 字段：规则表的 `series` 优先，没有就退到读数声明的字段。
 * `readingKey` 是用户选的主角读数（**出口形态，已经是字段名**），它的字段排第二 ——
 * 有的模块声明的系列可能这台设备没上报（co2Pm 只有 PM2.5 没有 AQI），换它的字段去试。
 *
 * 入参是**出口形态**的模块：`key` 就是卡片 id，槽位靠它查 `fieldsByCardId`。
 *
 * @param {object} module payload 里的模块
 * @param {string} [readingKey] 主角读数的出口 key（字段名）
 * @returns {string[]} dashboard 字段名，按优先级
 */
function curveFieldsOf(module, readingKey) {
	const entry = specEntryOf(semanticModuleKeyOf(module))
	if (!entry) return []
	const cardId = Number(module.key)
	const map = entry.fieldsByCardId && isFinite(cardId) ? entry.fieldsByCardId[String(cardId)] : null
	// 多通道字段（`soilmoisture{ch}` / `temp{ch}f`）要按卡片 id 展开成真实字段 ——
	// 少这一项拿到的是字面量 `soilmoisture{ch}`，graph 那边查不到这张图，
	// 于是「土壤多通道当首块时图表接口根本不会被调」
	const ctx = { fieldMap: map || null, channel: channelOfId(cardId) }
	const decls = (entry.readings || []).concat(
		...(entry.variants || []).map((variant) => variant.readings || [])
	)
	const out = []
	const push = (field) => {
		if (!field) return
		const text = String(field)
		if (out.indexOf(text) < 0) out.push(text)
	}
	push(seriesFieldOf(entry, ctx))
	if (readingKey) {
		decls.forEach((decl) => {
			if (decl.key === readingKey || fieldOf(decl, ctx) === readingKey) push(fieldOf(decl, ctx))
		})
	}
	for (let i = 0; i < decls.length; i++) {
		const field = fieldOf(decls[i], ctx)
		if (!field) continue
		push(field)
		break
	}
	return out
}

/**
 * 要拉哪张图：**只拉第一块模块的那一张**。
 *
 * 一次 /graph/data = 一次上游调用。以前 feature + hero 各拉一张（最多两次），
 * 而两者正常情况下本来就同源，白多一次请求。
 * 「第一个 main 模块」= `modules[0]`（大卡第一块，排序即首块）。
 *
 * 返回的是 **dashboard 字段名**（`tempf`），不是读数 uid —— graph 的 list 键、
 * 规则表的 `series`、`historyFromGraph` 的键都是同一套拼写。
 *
 * 注意「只拉一张」不等于「只有一个模块有曲线」：一张图里可能带多条序列
 * （室外卡 = 温度 + 湿度），historyFromGraph 会全部收下、各自归到对应模块。
 *
 * @param {object} payload `buildWidgetPayloadV4` 的产出（第一遍构建就够）
 * @returns {string[]} dashboard 字段名，按优先级
 */
export function historyUidsOf(payload) {
	const p = payload && typeof payload === 'object' ? payload : {}
	const modules = Array.isArray(p.modules) ? p.modules : []
	if (!modules.length) return []
	const selection = p.selection && typeof p.selection === 'object' ? p.selection : {}
	// 首块 = modules[0]（排序即首块）
	const target = modules[0]
	if (!target || !target.key) return []
	// 主角读数 = featured[hero]，没有就用这块的第一条（selection 里不再单独下发 feature）
	const featured = selection.featured && typeof selection.featured === 'object' ? selection.featured : {}
	const readingKey = String(featured[target.key] || (target.readings[0] && target.readings[0].key) || '')
	return curveFieldsOf(target, readingKey)
}


// ---------------------------------------------------------------------------
// 最近一次真实数据源：设置页预览 / 保存都拿它，避免用样例数据覆盖桌面
// ---------------------------------------------------------------------------

/** 缓存键。键名带版本：结构变了老缓存直接失效，不用写迁移 */
export const WIDGET_SOURCE_KEY = 'ecowitt_widget_source_v1'

/**
 * 首页写完小组件后，把「这次用的数据」留一份。
 *
 * 为什么要存：设置页保存时会重新构建一次 payload 推给桌面。它手上没有真实读数，
 * 以前用内置样例数据凑 —— 一保存，桌面上的数字就变成假值，等下次数据上报才改回来。
 * 表现就是数字在真实值和样例值之间跳。
 */
export function writeCachedSource(value) {
	try {
		uni.setStorageSync(WIDGET_SOURCE_KEY, value)
	} catch (e) {
		// 存不下（配额/序列化失败）就算了，设置页自然退回样例数据
	}
}

/** 读回上次的真实数据源；没有 / 已失效返回 null */
export function readCachedSource(opts = {}) {
	try {
		const hit = uni.getStorageSync(WIDGET_SOURCE_KEY)
		const value = typeof hit === 'string' ? JSON.parse(hit) : hit
		if (!value || !value.reading) return null
		// 超过半天的数据不再用于「预览」，否则设置页会显示过时数值
		const ttl = opts.ttl == null ? 12 * 3600 * 1000 : opts.ttl
		if (value.at && Date.now() - value.at > ttl) return null
		return value
	} catch (e) {
		return null
	}
}

/**
 * 已知缺口（等后端补字段，不要在前端编数据）：
 *   海平面气压   dashboard 的气压卡只给 baromrelin / baromabsin，没有海平面
 *   piezo 合计   只有 rrain_piezo / drain_piezo，周月年没有 piezo 版
 *   UV 等级文字  dashboard 不给等级文案，只有数值 → 该行不显示
 *   闪电三档     只有 lightning（距离）+ lightning_num / min_1h_ / min_daily_
 *   电池卡       卡里是「电池列表」而不是信封，模块整体还是 planned
 *   多通道       每通道是独立的 list 项（temp{n} / soilmoisture{n} / tf_ch{n}…），
 *                需要按通道生成 module key，等 MAX_MODULES 扩容方案定下来
 */

// ---------------------------------------------------------------------------
// 首页刚拉到的 dashboard：留一份给设置页，避免进页面就重复请求一次
// ---------------------------------------------------------------------------

/**
 * 只放内存（同一个 JS 运行时），不落 storage：
 * 用途是「刚从首页点进来」的那一下复用，不追求持久化。
 * 按设备分开存；TTL 内用掉就别再打 /dashboard/data。
 */
const RECENT_DASHBOARD_TTL = 2 * 60 * 1000
const recentDashboards = {}

/** 首页拿到 dashboard 后记一笔（同设备覆盖） */
export function rememberDashboard(deviceId, data, now = Date.now()) {
	const id = String(deviceId || '')
	if (!id || data == null) return
	recentDashboards[id] = { at: now, data }
}

/** 取这台设备最近的 dashboard；过期 / 没有返回 null */
export function recentDashboardOf(deviceId, maxAgeMs = RECENT_DASHBOARD_TTL, now = Date.now()) {
	const hit = recentDashboards[String(deviceId || '')]
	if (!hit || !hit.data) return null
	if (now - hit.at > maxAgeMs) return null
	return hit.data
}

// ---------------------------------------------------------------------------
// 曲线抽稀 —— 原 test/fixture.js 的 windowSeries，搬进来为了断开 build → fixture → build 的环
// ---------------------------------------------------------------------------
/** 按小时窗口抽点，桶内取偏离均值最远的那个（保留尖峰）；点形状 `{t, v}` */
export function windowSeries(points, hours, now = Date.now(), maxPoints = 28) {
	if (!points || points.length === 0) return []
	const start = now - hours * HOUR
	const inWindow = points.filter((p) => p.t >= start && p.t <= now)
	if (inWindow.length <= maxPoints) return inWindow

	const bucketSize = inWindow.length / maxPoints
	const result = []
	for (let i = 0; i < maxPoints; i++) {
		const from = Math.floor(i * bucketSize)
		const to = Math.max(from + 1, Math.floor((i + 1) * bucketSize))
		const bucket = inWindow.slice(from, to)
		if (bucket.length === 0) continue
		const avg = bucket.reduce((acc, p) => acc + p.v, 0) / bucket.length
		let pick = bucket[0]
		let best = -1
		bucket.forEach((p) => {
			const dev = Math.abs(p.v - avg)
			if (dev > best) {
				best = dev
				pick = p
			}
		})
		result.push(pick)
	}
	return result
}
