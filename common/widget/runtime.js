/**
 * 运行时 —— 配置、自拉取、写盘。业务侧只需要认这一个文件
 *
 * 合并自 `config.js` + `fetch.js` + `sync.js`，按「谁被谁调」排：
 *
 *   1. 配置    getWidgetConfig / normalizeConfig / toPayloadOptions
 *              用户自选的指标、主数值、条数、主题怎么存，以及配置 → 构建参数的翻译
 *   2. 自拉取  buildFetchSegment / mergeDataSegment / WIDGET_DATA_KEYS
 *              App 不在前台时组件自己按 fetch 段拉数据段写回共享区，token 段原样保留；
 *              数据段白名单是唯一实现（Swift / Kotlin 各抄一份，parity 脚本盯着）
 *   3. 写盘    syncWidget / isWidgetInstalled / syncWidgetFetchIfChanged
 *              拼 payload → 调原生插件 → 失败兜底
 *
 * 条件编译：插件 import 与所有条件编译块保持原样 —— 非 App 平台整块被剥掉，
 * `canCallPlugin()` 兜住，demo 页在任意环境都不崩。
 *
 * ⚠️ 写文档提到条件编译指令时，**行注释 + 指令名连着写就是真指令**。uni-app 逐行扫，
 * 不区分它是不是出现在注释正文里 —— 一旦出现就会报「指令与结束标记必须配对」。
 * 这条踩过一次：本文件头部的注释里写过一次，编译直接失败。
 *
 * 业务侧唯一需要调的入口是 `syncWidget()`；其余都是它的零件，或设置页要读的配置。
 */

import {
	DEFAULT_UNITS,
	PARAMETER_KEYS,
	MAX_MODULES,
	MIN_MODULES,
	// 默认模块 = 「这台设备有数据的卡片」—— 算这个只有一份实现，别在这里另写
	availableModuleKeys
} from './payload.js'
// 配置层校验只认「这个 id 能不能出模块」—— id 是唯一标识，多通道才不会压成一行
import { isReadyComponentId, readyComponentIds, channelOfId } from './spec/widget-spec.js'
// 配置存语义读数 key，出口要 dashboard 字段名：换算只有 build.js 那一份，别在这里另写
import { dashboardReadingKey, semanticModuleKeyOf, expandChannel } from './build.js'
// payload 出口是「卡片 id + dashboard 字段名」，cfg 一直是语义名，这里要翻回去
// 用 APP-PLUS 而不是 APP-IOS：旧版 HBuilderX 不认 APP-IOS 条件编译，会把整块连同 import
// 一起剥掉，表现就是「当前平台不支持桌面小组件」。平台差异放到运行时判断
// （isIosApp / isAndroidApp）。两端插件都有实现，import 安全。
// #ifdef APP-PLUS
import {
	pushWidgetData,
	pullWidgetData,
	readWidgetData,
	takePendingNav,
	hasWidgets as pluginHasWidgets
} from '@/uni_modules/ecowitt-widget'
// #endif

// ---------------------------------------------------------------------------
// 原 config.js —— 用户配置归一 + 配置 → 构建参数
// ---------------------------------------------------------------------------
/**
 * 小组件用户配置（v4）
 *
 * 参数驱动的配置模型。v2「勾选指标 + 挑主数值」、v3「一张卡 = 一个参数」都已退役。
 *
 * v4 语义：**一张卡 = 一块模块**。
 *   `modules[]`   用户勾了哪些卡片、什么顺序（`[0]` 就是首块，也是主角读数所在的块）
 *   `featured{}`  每块显示哪条读数（卡片 id → dashboard 字段名），没设就用这块第一条
 *   `appearance` / `lang` / `units` / 刷新间隔   外观、语言、单位制、自拉取节奏
 *
 * 能调的都不写在原生里 —— 判据见 `WIDGET-FILTER.md` 铁律 6：改它要不要重打基座。
 */

const STORAGE_KEY = 'ecowitt_widget_config'

/** 外观三档 */
export const APPEARANCES = ['auto', 'light', 'dark']

/** 组件语言三档：auto = 跟随 App 当前语言 */
export const LANG_MODES = ['auto', 'en', 'zh']

/** 刷新间隔三档（分钟）：既是后台补数据的节奏，也是原生自拉取的间隔 */
export const REFRESH_OPTIONS = [15, 30, 60]

/** 单位白名单：脏值绝不能进 payload，否则格式化会出错 */
const UNIT_WHITELIST = {
	temperature: ['C', 'F'],
	wind: ['km/h', 'mph', 'm/s'],
	rain: ['mm', 'in'],
	pressure: ['hPa', 'inHg']
}

/** `modules` 的来源只有两个，见 `DEFAULT_CONFIG_.modulesSource` */
const MODULE_SOURCES = ['default', 'remote']

export const DEFAULT_CONFIG_ = {
	/**
	 * 桌面显示哪台设备；空串 = 跟随首页当前设备。
	 * 非空时这个 id 必须校验（切账号 / 设备被删后会失效），见设置页的 resolveDeviceId。
	 */
	deviceId: '',
	/** 兜底参数：`feature` 推不出来时用（正常路径由 modules[0] + featured 决定） */
	parameter: 'temperature',
	/** 单位制，与 widgetFormat 的 DEFAULT_UNITS 同结构 */
	units: { ...DEFAULT_UNITS },
	/** auto = 跟随系统，light / dark = 强制 */
	appearance: 'auto',
	/** auto = 跟随 App 当前语言，en / zh = 强制 */
	lang: 'auto',
	/**
	 * **每台设备**上次与后端对齐时看到的配置版本（`GET /widget/config` 的 `version`）。
	 *
	 * 只用来判断「后端那份比本地新吗」，**不上报**（`WIRE_PARAM_KEYS` 里没有它）。
	 * 必须是 per-device：后端配置是按 `device_id` 存的，本地一个标量会让「切到另一台设备」
	 * 时拿 A 的版本号去比 B 的，只要 A 存过几次，B 那份就永远比不过 → 配置拉不回来。
	 *
	 * 出厂是空表（本地版本 0，后端说了算）。**版本号完全归后端**：这里只记 `GET` 返回的值，
	 * 本地保存时从不自增 —— 自增过就分不清「后端还没落库」和「后端压根没收到」，
	 * 后者会让本地版本永远领先、后端永远追不上。那一段用 `configDirty` 挡。
	 */
	configVersions: {},
	/** 快照可接受的最大年龄（分钟） */
	refreshMinutes: 15,
	/** 静默刷新开关，对应 payload 的 fetch.enabled；关掉后只靠 App 前台写入 */
	fetchEnabled: true,
	/**
	 * 大卡展示哪些模块；**数组顺序 = 展示顺序**。
	 *
	 * 元素是**卡片 id**（字符串，不是语义名）：多通道一个模板对应一串 id，
	 * 只有 id 才能一对一地选、单独排序。
	 *
	 * **这不再当产品默认值用**：真正默认值是「这台设备上有数据的前 `MAX_MODULES` 个」
	 * （`defaultModulesOf`，由调用方把设备有的卡片 id 传进来）。这张表只剩一个用途 ——
	 * 连设备都不知道的场合（`normalizeConfig(null)`、还没拉过 dashboard）兜个底，
	 * 免得配置层给出空数组让下游以为「一块都不要」。
	 * 硬抄一张出厂 id 表当默认值的后果：co2 是 50 号室内机、雨量只有 51 号压电、
	 * 新固件多出 soil / leaf 的设备上，默认配置里全是设备上不存在的号 ——
	 * 大卡凭空少几块，用户完全看不出是配置的锅。
	 */
	modules: ['1', '2', '5', '4', '6', '3', '8'],
	/**
	 * 这份 `modules` 是谁定的 —— 决定「拿到 dashboard 后要不要重算」。
	 *
	 *   `default`  还没有权威配置（出厂 / 后端没给 / 刚换了设备）→ 按**设备前 10 个**重算
	 *   `remote`   后端有这份配置 → 只做「设备上没有的丢掉」，不补齐
	 *
	 * 只有这两源。用户在设置页勾的、拖的，保存后就是**后端配置**（POST 成功那一刻起
	 * 这份清单归后端）；「保存了但还没确认上报成功」那一段用 `configDirty` 挡着，
	 * 同样不许被重算 —— 那是临时状态，不是第三种来源。
	 */
	modulesSource: 'default',
	/**
	 * 哪些设备的配置「本地改过、但还没确认上报成功」。
	 *
	 * 版本号完全归后端（本地只记后端返回的值，从不自增），所以「刚点完保存、POST 还没
	 * 确认」那一小段只能靠这一位挡住远端覆盖 —— 否则用户刚改的配置会被后端的旧数据盖回去。
	 * POST 成功后清掉；一直失败就一直留着，下次进设置页补推。
	 */
	configDirty: {},
	/**
	 * large 里每个模块展示哪条读数：{moduleKey: readingKey}。
	 * 没写 / 写了但模块与读数对不上 = 走原生 fallback（feature 所属读数 → readings[0]）。
	 * 配置层拿不到模块与读数的完整清单，这里只做形状归一，真伪留给 payload 层。
	 */
	featured: {}
}

/**
 * 出厂默认模块：**这台设备上有数据的前 `MAX_MODULES` 个**。
 *
 * 顺序就是 dashboard 卡片的先后（`availableModuleKeys` 的产出顺序），
 * 所以「前十个」= 这台设备最靠前的十块卡，不需要再维护一张偏好表。
 *
 * @param {string[]} [available] 设备上真正有数据的卡片 id
 * @returns {string[]} 空数组 = 不知道这台设备有什么
 */
function defaultModulesOf(available) {
	if (!Array.isArray(available) || !available.length) return []
	// 去重 + 丢空值再截断：`available` 是调用方传进来的（多通道 / 卡片顺序算出来的），
	// 万一带重复或非字符串，铺进配置就是「同一块卡出两块」——设备上根本渲染不出来
	const out = []
	for (let i = 0; i < available.length && out.length < MAX_MODULES; i++) {
		const id = String(available[i] == null ? '' : available[i])
		if (!id) continue
		if (out.indexOf(id) < 0) out.push(id)
	}
	return out
}

/**
 * 模块列表归一：只留**这台设备上真有数据的 id**、去重、**保留用户给的顺序**；
 * 一个都不剩才用默认值。顺序就是大卡的展示顺序，所以这里绝不能顺手排序。
 *
 * 一条硬规则：`modules` 里的每一项都必须对应 dashboard 上真实存在的卡片。
 * 后端存下来的账号配置可能是照着**别的机型**写的 —— 真机上那张卡根本不存在
 * （真机踩过：配置里写 co2 = 50 室内机，设备上只有 8）。
 * 那种 id **只丢它自己**，其余照旧：整份重排会把用户勾的东西全冲掉，
 * 表现就是「设置页拉完配置，选项全回到默认」。
 *
 * @param {Array} list 配置里的 `modules`
 * @param {string[]} [available] 这台设备有数据的卡片 id；给了就按它筛 + 算默认值
 */
function normalizeModules(list, available, resetModules) {
	const known = Array.isArray(available) && available.length ? available.map(String) : null
	const out = []
	// resetModules：这份列表没人认领（出厂 / 后端没给 / 刚换设备）→ 直接按设备重算，
	// 不再拿旧列表去过滤（那会把上一台设备的清单带到这台上来）
	if (!resetModules && Array.isArray(list)) {
		list.forEach((key) => {
			// 认卡片 id：能出模块的模板才算合法（多通道的每一路都是独立 id）
			const id = String(key == null ? '' : key)
			if (!isReadyComponentId(id)) return
			// 设备上没这张卡 = 这条配置对这台设备无效，丢掉（只丢这一条）
			if (known && known.indexOf(id) < 0) return
			if (out.indexOf(id) < 0) out.push(id)
		})
	}
	const fromDevice = defaultModulesOf(available)
	// 不知道设备有什么才回落到出厂表；知道就按设备的来
	const picked = out.length ? out : (fromDevice.length ? fromDevice : [...DEFAULT_CONFIG_.modules])
	// 大卡布局上限：多出来的截断（用户勾再多，大卡也放不下）
	const filled = picked.slice(0, MAX_MODULES)
	// 大卡下限：少于 3 块会摊成一条很空的带子，从**这台设备有的模块**里补齐。
	// 设备未知才退回「出厂表 + 全部合法 id」—— 那条路会补上设备根本没有的卡，
	// 能补出来纯属运气，只为不让 `modules` 落到空数组。
	const candidates = fromDevice.length ? fromDevice : [...DEFAULT_CONFIG_.modules, ...readyComponentIds()]
	for (let i = 0; i < candidates.length && filled.length < MIN_MODULES; i++) {
		if (filled.indexOf(candidates[i]) < 0) filled.push(candidates[i])
	}
	return filled
}

/**
 * featured 归一：只做形状校验 —— {string: string}，两侧都非空，值里不许带 `.`
 * （reading key 是裸 key，不是 `module.reading` 这种 uid）。
 * 「模块 / 读数到底存不存在」配置层认不出来，交给 payload 层按真实数据过滤。
 */
function normalizeFeatured(value) {
	const out = {}
	if (!value || typeof value !== 'object' || Array.isArray(value)) return out
	Object.keys(value).forEach((moduleKey) => {
		const readingKey = value[moduleKey]
		if (!moduleKey) return
		if (typeof readingKey !== 'string' || !readingKey || readingKey.indexOf('.') >= 0) return
		out[moduleKey] = readingKey
	})
	return out
}

/**
 * 把任意输入收敛成合法配置，坏值一律退回默认。
 *
 * @param {object} [config]
 * @param {object} [extra]
 * @param {string[]} [extra.available] 这台设备有数据的卡片 id。
 *   给了就用它算默认模块（前 `MAX_MODULES` 个）；不给才回落到出厂表。
 */
export function normalizeConfig(config, extra) {
	const more = extra || {}
	const raw = config || {}
	const merged = {
		...DEFAULT_CONFIG_,
		...raw,
		units: { ...DEFAULT_UNITS, ...(raw.units || {}) }
	}

	if (PARAMETER_KEYS.indexOf(merged.parameter) < 0) merged.parameter = DEFAULT_CONFIG_.parameter
	if (APPEARANCES.indexOf(merged.appearance) < 0) merged.appearance = DEFAULT_CONFIG_.appearance
	if (LANG_MODES.indexOf(merged.lang) < 0) merged.lang = DEFAULT_CONFIG_.lang
	if (REFRESH_OPTIONS.indexOf(merged.refreshMinutes) < 0) {
		merged.refreshMinutes = DEFAULT_CONFIG_.refreshMinutes
	}

	// `hero`（大卡首块）这个概念已经去掉：首块恒为 modules[0]，老配置里的残留键直接丢掉
	delete merged.hero

	// 归一的是**用户给的**那份，不是已经铺过出厂表的 `merged` ——
	// 否则 `DEFAULT_CONFIG_.modules` 永远算「用户配过」，设备默认值就轮不上了
	merged.modules = normalizeModules(raw.modules, more.available, more.resetModules === true)
	// 谁定的这份 modules：认不出就按 default（下一轮拿到 dashboard 会重算）
	merged.modulesSource = MODULE_SOURCES.indexOf(merged.modulesSource) >= 0 ? merged.modulesSource : 'default'
	// 脏位：只留真正为 true 的设备，别的键（false / 脏值）一律丢掉
	const dirty = {}
	const rawDirty = merged.configDirty && typeof merged.configDirty === 'object' &&
		!Array.isArray(merged.configDirty) ? merged.configDirty : {}
	Object.keys(rawDirty).forEach((id) => {
		// 只认真正的 true：我们自己只写 true，别的值一律当「不脏」
		if (rawDirty[id] === true) dirty[id] = true
	})
	merged.configDirty = dirty
	merged.featured = normalizeFeatured(merged.featured)

	Object.keys(UNIT_WHITELIST).forEach((key) => {
		if (UNIT_WHITELIST[key].indexOf(merged.units[key]) < 0) {
			merged.units[key] = DEFAULT_UNITS[key]
		}
	})

	merged.fetchEnabled = !!merged.fetchEnabled
	merged.deviceId = merged.deviceId == null ? '' : String(merged.deviceId)
	/**
	 * 版本号按设备存（见 `DEFAULT_CONFIG_.configVersions` 的注释）。
	 *
	 * 迁移：老版本存的是一个标量 `configVersion`，它只属于当时那台设备 ——
	 * 挂到 `deviceId` 名下，然后把这个键删掉，别让它继续以第二来源的形式留着。
	 * 脏值（非数字 / ≤0）一律丢掉：那种值当 0 用，后端那份就是新的。
	 */
	const versions = {}
	const rawVersions = raw.configVersions && typeof raw.configVersions === 'object' &&
		!Array.isArray(raw.configVersions) ? raw.configVersions : {}
	Object.keys(rawVersions).forEach((id) => {
		const v = Math.floor(Number(rawVersions[id]) || 0)
		if (v > 0) versions[id] = v
	})
	const legacy = Math.floor(Number(raw.configVersion) || 0)
	if (legacy > 0 && merged.deviceId && versions[merged.deviceId] == null) {
		versions[merged.deviceId] = legacy
	}
	merged.configVersions = versions
	delete merged.configVersion
	return merged
}

export function getWidgetConfig() {
	try {
		const raw = uni.getStorageSync(STORAGE_KEY)
		return normalizeConfig(raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null)
	} catch (e) {
		console.warn('[widget] 读取 v3 配置失败，使用默认值', e)
		return normalizeConfig(null)
	}
}

export function saveWidgetConfig(patch) {
	const next = normalizeConfig({ ...getWidgetConfig(), ...(patch || {}) })
	try {
		uni.setStorageSync(STORAGE_KEY, next)
	} catch (e) {
		console.warn('[widget] 保存 v3 配置失败', e)
	}
	return next
}

export function resetWidgetConfig() {
	try {
		uni.removeStorageSync(STORAGE_KEY)
	} catch (e) {
		// ignore
	}
	return normalizeConfig(null)
}

/**
 * 外观解析：auto 时按系统深浅色，其余强制。
 * 返回 'light' | 'dark'，直接喂给 buildWidgetPayload 的 appearance。
 */
export function resolveAppearance(appearance, systemDark) {
	if (appearance === 'light' || appearance === 'dark') return appearance
	return systemDark ? 'dark' : 'light'
}

/**
 * 组件语言解析：把「配置里的 lang（auto / en / zh）」+ 「App 当前语言」归一成
 * **一个真实语言码**（`en-us` / `zh-cn` / `de` / `pt` …）。
 *
 * 为什么不再压成 en / zh：App 支持十种语言（`/setting/getLanguageList`：
 * `en-us zh-cn de it nl es cs fr pt pl`），而这个值要跟 `fetch.acceptLanguage`
 * 同源 —— 压成两值等于把德语用户按成英文（这个坑已经踩过一次）。
 *
 * ⚠️ 这个返回值**只管一件事**：这份 payload 是什么语言的。真正的文案来源是另外两处：
 *   - 组件自己的固定文案 → 构建时注入的 `t()`（App i18n + 服务端语言包 merge）
 *   - 模块名 / 读数名     → 服务端按 `Accept-Language` 返回
 * 所以别指望调这里能改桌面上的字，它只影响兜底与排查。
 */
export function resolveWidgetLang(lang, appLang) {
	// 配置里显式选了 en / zh：按服务端口径给完整码
	if (lang === 'en' || lang === 'zh') return acceptLanguageOf(lang)
	// auto：跟 App 走，十种语言原样保留
	return acceptLanguageOf(appLang)
}

/**
 * 主角读数：第一个模块 + 它选中的读数；没选就空串，走构建器的兜底（readings[0]）。
 *
 * 这条规则**只能有一份实现**。首页运行时算一遍、设置页预览再算一遍，一旦算法不同，
 * 两条写入路径就会互相覆盖 —— 表现就是桌面上的主读数在两套之间来回跳。
 */
export function featureUidOfConfig(config) {
	const cfg = normalizeConfig(config)
	const first = cfg.modules[0]
	if (!first) return ''
	const reading = cfg.featured[first]
	if (!reading) return ''
	/**
	 * 配置层存的是**语义读数 key**（`humidity`），而出口词汇是
	 * `卡片id.dashboard字段名`（`19.humidity3`）—— 这里换算一次，
	 * 否则 `pickFeature` 拿 `19.humidity` 去比 `19.humidity3` 永远匹配不上。
	 */
	const cardId = Number(first)
	const field = expandChannel(
		dashboardReadingKey(semanticModuleKeyOf({ key: first }), reading, cardId),
		channelOfId(cardId)
	)
	return field ? first + '.' + field : ''
}

/**
 * 配置 → buildWidgetPayload 的入参。
 * 只做翻译，不掺业务逻辑。
 *
 * 模块默认值要「这台设备上讲得通」，所以这里顺带把设备有的卡片算出来：
 * 调用方给了 `availableModules` 就用（设置页已经算过一遍，别重复算），
 * 否则拿 `reading` 现场算。两样都没有 = 不知道设备，回落出厂表。
 */
export function toPayloadOptions(config, extra) {
	const more = extra || {}
	const available = Array.isArray(more.availableModules) && more.availableModules.length
		? more.availableModules
		: (more.reading ? availableModuleKeys(more.reading, { units: more.units, now: more.now }) : null)
	// 这个键只用来算默认值，不进 payload
	const { availableModules, ...rest } = more
	const cfg = normalizeConfig(config, { available })
	return {
		...rest,
		parameter: cfg.parameter,
		// 主角：从 modules[0] + featured 派生；大卡首块恒为 modules[0]，没有单独的首块设置
		feature: featureUidOfConfig(cfg),
		// 数据源带了单位制（接口返回的）就用它的 —— 单位归后端，这是既定的分工
		units: more.units ? { ...more.units } : { ...cfg.units },
		appearance: resolveAppearance(cfg.appearance, !!more.systemDark),
		lang: resolveWidgetLang(cfg.lang, more.appLang),
		moduleKeys: [...cfg.modules],
		// 拖过才照搬配置顺序；没拖过（默认）顺序跟着数据源返回的走
		featured: { ...cfg.featured }
	}
}

// ---------------------------------------------------------------------------
// 原 fetch.js —— 原生自拉取：fetch 段 + 数据段白名单
// ---------------------------------------------------------------------------
/**
 * 原生自拉取：payload 的 `fetch` 段 + 数据段的合并规则
 *
 * 背景见 native/docs/WIDGET-BACKEND.md §1、§3。一句话：
 *   App 不在前台时，组件自己按 fetch 段里的地址拉一份「数据段」写回共享区，
 *   token 段（配色/字号/图标/文案）原样保留。
 *
 * 这里有两个只能有一份实现的东西：
 *   1. `fetch` 段怎么拼（地址、认证、间隔、超时）
 *   2. 数据段是哪几个键（WIDGET_DATA_KEYS）
 * 原生两端各抄一份合并逻辑（Swift / Kotlin 没法 import JS），
 * 键名是否一致由 script/check_widget_parity.py 守着。
 */

/** 用户有没有自己排过模块顺序 —— 决定自拉取回来的模块按谁的顺序走 */

/** 接口路径。改它只需要发一版 JS，不用重打基座。
 *
 * 设备不进路径、走 `?device_id=`：和 /dashboard/data、/graph/data 一个风格，
 * 后端换路由也不用动原生。值里的 `{id}` 由原生替换成 payload.deviceId。
 *
 * TODO(接正式接口) 路径待后端定；定了只改这一行 —— 原生不认识路径，它只认 fetch.url。
 */
export const WIDGET_FETCH_PATH = '/widget/data'

/** 请求超时（毫秒）。原生侧必须严格遵守，否则 iOS 时间线会被系统判超时 */
export const WIDGET_FETCH_TIMEOUT = 5000

/**
 * 连续失败几次后停止自拉取（原生两端都认这个数，改它发版 JS 即可生效）。
 *
 * 3 次是「明显坏了」的经验值：一次失败多半是抖动，两次可能是切换网络，
 * 三次还没成功基本就是登录态或设备本身出了问题。
 */
export const WIDGET_FETCH_MAX_FAILURES = 3

/**
 * 组件顶栏那个「手动刷新」按钮：**默认打开**。
 *
 * 它不走系统调度预算（用户点击是主动行为，不进 iOS 的 timeline 池、也不占 Android 的
 * 周期 job）。每点一次就是一次真实请求，所以有一道**10 秒并发去重**兜着
 * （`fetch` 段的去重是原生写死的，不是这里配的）—— 连点三下的后两下会被吃掉。
 *
 * **没有另外一道 30 秒冷却**：以前有，加上去重之后纯属多余，而且两端对不齐。
 * 现在两端的行为一模一样，以 Android 为模板：
 *   手动点击 = 不看 `minAge`（用户要的就是现在），其余（`enabled` / 失败熔断 / 10 秒去重）照旧。
 *
 * 要收掉这个按钮就改这一个字段（发版 JS 即可，不用重打基座）；
 * 万一 iOS 17+ 上那一下点不动（`Button(intent:)` 注册失败会变成死区），也是改回 false。
 */
export const WIDGET_REFRESH_BUTTON_SHOW = true

/**
 * 点了刷新按钮之后，「刷新中」反馈最多亮多久（秒）。
 *
 * 点击 → 原生立刻切到「刷新中」状态（Android 顶栏换成转圈；iOS 换成 busy 图标），
 * 拉取结束（成功 / 失败 / 被去重跳过）就撤掉、换回原图标。
 * 这个数只是**兜底超时**：进程被杀、job 没跑起来时别让转圈一直转下去。
 */
export const WIDGET_REFRESH_BUSY_SECONDS = 20

/**
 * 兜底阈值下限（分钟）。
 *
 * 「前台还在喂数据就别去拉」—— 判据是共享区上一次写盘的时间。
 * 阈值太小学不到东西还费电，所以给个下限。
 */
export const WIDGET_FETCH_MIN_AGE = 5

/** 拉取失败后多久再试（分钟）。iOS 时间线用它排下一次；Android 由周期任务自己兜 */
export const WIDGET_FETCH_RETRY_MINUTES = 15

/** 时间线抖动上限（秒）。iOS 用：避免所有组件在同一分钟醒来 */
export const WIDGET_FETCH_JITTER_SECONDS = 120

/**
 * 数据段 = 原生允许覆盖的键。
 *
 * 白名单**不是**「数据相关的键」，而是「后端能独立算出、且与 token 段无关的键」。
 * 加新键之前先问：JS 写的和原生写的会不会打架？会打架的键不许进来。
 */
export const WIDGET_DATA_KEYS = [
	'deviceId',
	'station',
	'updated',
	'updatedShort',
	'status',
	'observedAt',
	'selection',
	'modules'
]

/**
 * 联调用的地址覆盖键（uni storage）。
 *
 * 本地 demo 服务、临时域名、灰度环境都靠它切，不用改代码重新发版。
 * 生产环境留空 = 用 setWidgetFetchBase 注入的正式地址。
 */
export const WIDGET_FETCH_BASE_KEY = 'widgetFetchBase'

/**
 * 联调用：把兜底阈值临时压小（分钟）。
 *
 * 门控默认是 interval−5，最少 10 分钟 —— 想立刻验一次「组件会不会自己拉」要等太久。
 * iOS 尤其难受（没有 adb，只能删组件重加来触发）。
 * 联调时 `uni.setStorageSync('widgetFetchMinAge', 1)`，重启 App 就生效，不用重打基座。
 * **上线前记得 removeStorageSync 掉**。
 */
export const WIDGET_FETCH_MINAGE_KEY = 'widgetFetchMinAge'

/** 正式基址，由 App 启动时从 unit/config.js 注入（见 App.vue） */
let fetchBase = ''

/**
 * ===== 联调开关（默认全部关闭）=====
 *
 * DEBUG_FETCH_BASE 非空时，App 启动直接用它当基址，**盖掉 config.requestUrl**：
 * 自拉取会打到本机 demo 适配服务（`common/widget/test/demo-server.mjs` + ngrok）。
 * 正式接口已上线，平时保持空串。
 *
 * DEBUG_FETCH_MIN_AGE 非空时，App 启动会把它写进 storage（等同于手动设 WIDGET_FETCH_MINAGE_KEY），
 * 兜底阈值直接用它，不用等 interval−5。
 *
 * ⚠️ DEBUG_FETCH_BASE 非空期间，设置页的「恢复正式地址」也回不到线上。
 */
export const DEBUG_FETCH_BASE = ''
export const DEBUG_FETCH_MIN_AGE = 1
// ===== 联调开关结束 =====

/** 注入正式基址。widgetSync 在 H5 / 小程序下不会调用，留空即可 */
export function setWidgetFetchBase(url) {
	fetchBase = String(url || '')
		.replace(/\/+$/, '')
}

/**
 * 真正下发给原生的地址。
 *
 * URL 里只有两样：哪台设备、哪个用户。原生只做一件事 —— 把 `{id}` 换成
 * `payload.deviceId` 然后 GET。
 *
 * 「要渲染哪些模块」不在 URL 里，由 `POST /widget/config` 存在后端。
 * 塞进 query 而不是让原生读 payload 的一部分，是为了让原生不用理解 payload 结构 ——
 * 它只认 fetch 段，token 段里再多字段都和它无关。
 */
export function resolveFetchUrl(options = {}) {
	const fromEnv = String(readStorage(WIDGET_FETCH_BASE_KEY) || '').replace(/\/+$/, '')
	const base = fromEnv || fetchBase
	if (!base) return ''
	const query = ['device_id={id}']
	if (options.userId) query.push('user_id=' + encodeURIComponent(options.userId))
	/**
	 * **不传 `cfg`**：桌面要哪些模块由 `POST /widget/config` 存在后端，
	 * 自拉取只报「哪台设备」。理由：URL 里再带一份配置，两份一旦不同步，
	 * 桌面就会按 URL 那份渲染，而后端存的配置形同虚设。
	 * 接口文档 §2.2 也写了 `cfg` 缺省会回退到保存过的配置。
	 */
	return base + WIDGET_FETCH_PATH + (query.length ? '?' + query.join('&') : '')
}

function readStorage(key) {
	try {
		return uni.getStorageSync(key)
	} catch (e) {
		return ''
	}
}

/**
 * 自拉取要带的 `Accept-Language`。
 *
 * 服务端靠这个头决定 `module.label` / `readings[].label` 的语言（实测：不带就按 `en` 回；
 * cookie `lang_var` 也认，原生发不了 cookie）。App 侧那条路 `requestEvent` 一直带着它，
 * 原生这条路以前没带 —— 结果就是「桌面上的模块名是英文，App 里是德语」。
 *
 * **不能只判 zh / en**：`/setting/getLanguageList` 给的口径是
 * `en-us / zh-cn / de / it / nl / es / cs / fr / pt / pl` 十个，其中 `de`、`fr`、`pl`
 * 这些本来就只有主语言码。所以除了「缺省英文」和「两字母补全」之外一律**原样透传**，
 * 后端将来加语言也不用改这里。
 */
export function acceptLanguageOf(lang) {
	// 也容忍完整的头上写法（`en-US,en;q=0.9`）：只取第一个 tag
	const first = String(lang || '')
		.split(',')[0]
		.split(';')[0]
		.trim()
		.toLowerCase()
		.replace(/_/g, '-')
	if (!first) return 'en-us'
	/**
	 * 中文 / 英文的所有变体都归到服务端那唯一一档：
	 * 语言列表里只有 `zh-cn` 和 `en-us`，`zh-TW` / `zh-hans` / `en-GB` 这些服务端没有，
	 * 原样透传只会换回缺省 en。
	 */
	if (first.indexOf('zh') === 0) return 'zh-cn'
	if (first.indexOf('en') === 0) return 'en-us'
	// 其余原样透传：de / it / nl / es / cs / fr / pt / pl …
	// 认不出的脏值才退英文，别让一个奇怪的字符串把桌面语言打乱
	return /^[a-z]{2}(-[a-z]{2})?$/.test(first) ? first : 'en-us'
}

/**
 * App 当前语言，归一成服务端口径的真实语言码。
 *
 * 所有「跟 App 走」的语言判断都应该走这里。各自的调用点再写一遍
 * `indexOf('zh') === 0 ? 'zh' : 'en'` 就是把十种语言压成两种 —— 德语 / 法语 / 波兰语
 * 用户会被静默降级成英文（这个坑踩过两次：`resolveWidgetLang` 和 `widgetAppLang`）。
 */
export function appLanguage() {
	return acceptLanguageOf(readStorage('CURRENT_LANG'))
}

/**
 * 兜底阈值：默认 `interval − 5`（下限 5），联调可用 storage 压到 1 分钟。
 * 覆盖值只在 1~240 之间生效，脏值一律忽略 —— 0 / 空串 / 乱填都会走默认。
 */
function minAgeOf(interval) {
	const override = Number(readStorage(WIDGET_FETCH_MINAGE_KEY))
	if (isFinite(override) && override >= 1 && override <= 240) return Math.floor(override)
	return Math.max(WIDGET_FETCH_MIN_AGE, interval - 5)
}

/**
 * 拼 `fetch` 段。
 *
 * 没有登录态时 `enabled = false`：登出后共享区里还留着 token 段是既定事实，
 * 但绝不能让组件带着旧 token 继续打接口。
 */
export function buildFetchSegment(options = {}) {
	const enabled = options.enabled !== false
	const token = options.token == null ? '' : String(options.token)
	const userId = options.userId == null ? '' : String(options.userId)
	const deviceId = options.deviceId == null ? '' : String(options.deviceId)
	const url = enabled ? resolveFetchUrl(options) : ''
	const interval = Number(options.intervalMinutes) > 0 ? Number(options.intervalMinutes) : 30
	return {
		// 四个维度缺一不可：地址、设备、用户、登录态。
		// 少一个就让原生别动 —— 带病请求只会换来一堆 401，还费电
		enabled: !!(enabled && url && token && userId && deviceId),
		url,
		// 原生拼请求时替换 {id}；也是「点组件切设备」用的那个 id
		deviceId,
		intervalMinutes: interval,
		/**
		 * 兜底阈值：共享区超过这么久没被写过，才轮到原生去拉。
		 *
		 * 取 `interval - 5` 而不是等于 interval：周期任务的唤醒本来就有几秒到几分钟的抖动，
		 * 阈值卡在正好的位置会让「拉不拉」在边界上来回摇。留 5 分钟余量，行为就稳定了。
		 * 联调可以用 storage 覆盖（见 WIDGET_FETCH_MINAGE_KEY）。
		 */
		minAgeMinutes: minAgeOf(interval),
		// 失败后的重试间隔（iOS 时间线用）
		retryMinutes: WIDGET_FETCH_RETRY_MINUTES,
		// 时间线抖动上限（iOS 用；Android 的抖动由 JobScheduler 自己加）
		jitterSeconds: WIDGET_FETCH_JITTER_SECONDS,
		authHeader: 'Token',
		authValue: token,
		/**
		 * 第二个头：模块名 / 读数名的语言。
		 *
		 * 服务端按 `Accept-Language` 返回 label（实测：不带就一律按 `en` 回；
		 * cookie `lang_var` 也认，但原生发不了 cookie，所以只走这个头）。
		 * 值本身是热更的：改语言只改 payload，不用重打基座。
		 */
		acceptLanguage: acceptLanguageOf(options.lang),
		timeoutMs: WIDGET_FETCH_TIMEOUT,
		/**
		 * 连续失败几次就不再请求（原生自己记数，写在这个字段里）。
		 *
		 * 为什么要停：网络挂了 / token 过期 / 设备被删，重试再多次都不会好，
		 * 只是耗电 + 刷日志，而用户看不到任何提示（`status` 还是构盘那一刻的值）。
		 * 计数归零不用额外逻辑 —— App 每次写整份 payload 都会重建 `fetch` 段，这里永远是 0。
		 */
		maxFailures: WIDGET_FETCH_MAX_FAILURES,
		failures: 0,
		/**
		 * 顶栏的手动刷新按钮。`show` 是唯一开关（热更），图标名也在 token 段。
		 * 尺寸 / 位置属于布局，改它们要重打基座 —— 别指望这里能调。
		 *
		 * 「刷新中」的反馈（`busyIcon` / `busySeconds`）也是 token 段：
		 *   - Android 换成会转的 ProgressBar（系统控件自带 indeterminate 动画），
		 *     `busyIcon` 只在 iOS 用得上 —— WidgetKit 的视图是静态快照、动画不跑，
		 *     只能把图标**换成另一个 glyph** 表达「正在刷新」
		 *   - `busySeconds` 是兜底超时（拉取结束会立刻撤掉，等不到它自然过期）
		 */
		refreshButton: {
			show: WIDGET_REFRESH_BUTTON_SHOW,
			icon: 'refresh',
			busyIcon: 'spinner',
			busySeconds: WIDGET_REFRESH_BUSY_SECONDS
		}
		// TODO(接正式接口) 认证方式定下来后，这里可能是 Bearer / 签名参数；
		//   改这里就行，原生只按 authHeader/authValue 照做
	}
}

/**
 * 写盘前的最后一步：给 payload 挂上 `fetch` 段。
 *
 * 只依赖入参和 storage，不 import 任何业务模块 —— 这样三条写盘路径
 * （首页 mixin / 设置页 / 调试页）都能用同一个函数，不会各拼一套。
 */
export function attachWidgetFetch(payload, config) {
	const cfg = config || {}
	const base = payload && typeof payload === 'object' ? payload : {}
	return {
		...base,
		fetch: buildFetchSegment({
			enabled: cfg.fetchEnabled !== false,
			deviceId: base.deviceId,
			intervalMinutes: cfg.refreshMinutes,
			payload: base,
			config: cfg,
			// 没有登录态时 enabled=false：登出后共享区里还留着旧 token 是既定事实，
			// 但绝不能让组件带着它继续打接口
			token: readStorage('token'),
			userId: readStorage('user_id'),
			/**
			 * 语言只有一个来源：payload 的 `lang`。
			 *
			 * 它已经是真实语言码（`resolveWidgetLang` 归一过：组件显式选过就听组件的，
			 * `auto` 就跟 App 走，de / pt / pl 原样保留）。这里再判一次等于第二份真相。
			 * 老 payload 没有 `lang` 时才退回 App 当前语言。
			 */
			lang: base.lang || readStorage('CURRENT_LANG')
		})
	}
}

/** 从整份 payload 里摘出数据段（demo 服务、测试、后端都按这个口径） */export function dataSegmentOf(payload) {
	const out = {}
	if (!payload || typeof payload !== 'object') return out
	WIDGET_DATA_KEYS.forEach((key) => {
		if (payload[key] !== undefined) out[key] = payload[key]
	})
	return out
}

/**
 * 数据段体检：把**读数为空的模块**剔掉。
 *
 * 后端会照着账号里那份配置回模块 —— 哪怕那张卡这台设备根本没有，给出来的就是一串
 * 没有 `readings` 的空壳。原生排版会为它留一格（真机现场：payload 三块、桌面只画出
 * 两块，`large plan: shown=2/2`），用户看到的就是「少一块」却看不出为什么。
 * 数据归后端，但「空壳不要」是渲染层的决定。
 *
 * 单独抽出来是为了能测：合并逻辑在 `remoteSource`，纯函数放这里。
 *
 * @param {object} segment `/widget/data` 的 `data`
 * @returns {object|null} 剔完之后的段；`null` = 一个能画的模块都没有
 */
export function sanitizeDataSegment(segment) {
	if (!segment || typeof segment !== 'object') return null
	const modules = (Array.isArray(segment.modules) ? segment.modules : []).filter(
		(m) => m && Array.isArray(m.readings) && m.readings.length
	)
	if (!modules.length) return null
	return { ...segment, modules }
}

/**
 * 合并数据段。原生两端是这段逻辑的翻译版，行为必须一致：
 * 只覆盖白名单里的键，其余原样；数据段里缺的键不删也不要设成 undefined。
 *
 * 数据段进这里之前先过 `sanitizeDataSegment`（空壳模块在那儿被剔掉）。
 */
export function mergeDataSegment(payload, segment) {
	const out = { ...(payload || {}) }
	if (!segment || typeof segment !== 'object') return out
	WIDGET_DATA_KEYS.forEach((key) => {
		if (segment[key] !== undefined) out[key] = segment[key]
	})
	return out
}

// ---------------------------------------------------------------------------
// 原 sync.js —— 写盘 / 插件调用 / 自拉取接线
// ---------------------------------------------------------------------------
/**
 * 桌面小组件数据同步
 *
 * 数据契约 v2（插槽式）：App 侧决定「显示哪些指标、什么顺序、每种尺寸几条、什么颜色」，
 * 扩展侧只负责按块渲染。所以下面这些变化都不需要重编 .appex：
 *   - 加减指标、调顺序、改文案/单位
 *   - 换主数值、改每尺寸条数
 *   - 改配色
 *
 * 真正需要重编的只有：卡片布局结构、刷新策略、新增 block 类型。
 *
 * 真实接入点：在拿到设备实时数据的地方（首页 / dashboard）调用 syncWidget，
 * 把 6 个指标的值映射进 values 即可。
 *
 * 说明：标准基座里不含 uts 插件，调用会被抛错拦截在原生层，
 * 所以这里全部包了 try/catch，保证 demo 页在任意环境都不会崩。
 *
 * 平台：iOS 走 WidgetKit，Android 走 AppWidgetProvider，两端共用同一份 payload。
 * 差异（App Group / 刷新预算 / 图标体系）由原生侧吸收，JS 层保持一致。
 */

/** 与 nativeResources/ios、WidgetPayload.swift 中的 App Group 必须完全一致 */
export const WIDGET_APP_GROUP = 'group.com.ost.ecowitt'
export const WIDGET_KIND = 'EcowittWidget'

/** 运行时是否为 Android App */
export function isAndroidApp() {
	// #ifdef APP-PLUS
	try {
		return uni.getSystemInfoSync().platform === 'android'
	} catch (e) {
		return false
	}
	// #endif
	return false
}

/** 运行时是否为 iOS App（不依赖条件编译，旧版 HBuilderX 也能正确判断） */
export function isIosApp() {
	// #ifdef APP-PLUS
	try {
		return uni.getSystemInfoSync().platform === 'ios'
	} catch (e) {
		return false
	}
	// #endif
	return false
}

/** 当前环境是否可能真的写出数据（只做平台判断，不保证原生产物已打进包） */
export function isWidgetPlatform() {
	return isIosApp() || isAndroidApp()
}

/** 能否调用原插件（两端都走同一套 uts 插件 API） */
function canCallPlugin() {
	return isIosApp() || isAndroidApp()
}

/**
 * 设备端诊断：把「编译进了哪条分支、平台是什么、插件模块能不能拿到」一次说清。
 * 用于排查「提示当前平台不支持桌面小组件」这类问题，不需要连电脑看日志。
 */
export function getPlatformInfo() {
	const info = {
		builtWithAppPlus: false, // APP-PLUS 条件编译是否生效
		platform: 'unknown',
		isIos: false,
		isAndroid: false,
		pluginAvailable: false,
		pluginError: ''
	}

	// #ifdef APP-PLUS
	info.builtWithAppPlus = true
	try {
		info.platform = uni.getSystemInfoSync().platform
		info.isIos = info.platform === 'ios'
		info.isAndroid = info.platform === 'android'
	} catch (e) {
		info.platform = 'getSystemInfoSync failed: ' + (e && e.message)
	}
	try {
		// 真正调一次插件，能拿到（哪怕是空串）就说明 native 侧在
		readWidgetData(WIDGET_APP_GROUP)
		info.pluginAvailable = true
	} catch (e) {
		info.pluginError = (e && e.message) ? e.message : String(e)
	}
	// #endif

	return info
}

/** 失败时给一句能直接定位的话 */
function unsupportedMessage() {
	// #ifdef APP-PLUS
	try {
		const p = uni.getSystemInfoSync().platform
		if (p !== 'ios' && p !== 'android') {
			return '当前平台是 ' + p + '，桌面小组件仅支持 iOS / Android'
		}
		if (p === 'android') {
			return 'Android 端未生效（请确认自定义基座里包含 ecowitt-widget 插件）'
		}
	} catch (e) {
		// ignore
	}
	// #endif
	return '当前平台不支持桌面小组件（请确认是自定义基座，且已包含 ecowitt-widget 插件）'
}

/**
 * 桌面上是否真的放着这个组件。
 *
 * 只有真的放了，才值得去请求数据、写盘、reload —— 否则纯属白烧电和流量。
 * 结果缓存 60 秒（用户加/删组件不会通知我们，只能粗粒度轮询）。
 *
 * 拿不到结果时一律返回 true：老基座没有这个 API 时保持原有行为，
 * 也不因为一次查询失败就永久停更。
 */
let presenceCache = { at: 0, value: true }

export function isWidgetInstalled() {
	if (!isWidgetPlatform()) return false
	const now = Date.now()
	if (presenceCache.at && now - presenceCache.at < 60 * 1000) return presenceCache.value
	let value = true
	// #ifdef APP-PLUS
	if (canCallPlugin()) {
		try {
			value = pluginHasWidgets() === true
		} catch (e) {
			value = true
		}
	}
	// #endif
	presenceCache = { at: now, value }
	return value
}

/** 用户可能在设置页刚加 / 刚删组件，需要强制重新查一次 */
export function invalidateWidgetPresence() {
	presenceCache = { at: 0, value: true }
}

/**
 * 写盘前挂上 `fetch` 段（原生自拉取的地址 / 认证 / 间隔）。
 *
 * 放在这里而不是各个调用点：写盘只有这一个出口，谁漏了都会变成
 * 「桌面更新一开始好用、后来不动了」这种要连电脑才查得出来的问题。
 */
function withFetch(payload) {
	if (!payload || typeof payload !== 'object') return payload
	try {
		return attachWidgetFetch(payload, getWidgetConfig())
	} catch (e) {
		// 配置读失败也要能发：发一份关掉自拉取的 payload，总比什么都写不了强
		return attachWidgetFetch(payload, { fetchEnabled: false })
	}
}

export function syncWidgetPayload(payload) {
	return pushJson(withFetch(payload))
}

/** 真正落盘的那一步：不掺杂任何「补字段」的逻辑，登出时也要用它 */
function pushJson(payload) {
	const json = JSON.stringify(payload)
	let result = {
		success: false,
		message: unsupportedMessage()
	}

	// #ifdef APP-PLUS
	if (canCallPlugin()) {
		try {
			result = pushWidgetData(json, WIDGET_APP_GROUP, WIDGET_KIND)
		} catch (e) {
			result = {
				success: false,
				message: '调用失败：' + (e && e.message ? e.message : '基座未包含 ecowitt-widget 插件')
			}
		}
	}
	// #endif

	return result
}

/** 数据超过这么久没更新，「用户回到 App」时就催原生拉一次（15 分钟，跟 status 的 stale 阈值同源） */
export const WIDGET_ACTIVE_PULL_MS = 15 * 60 * 1000

/**
 * 「用户回来了」时的补拉：共享区数据老到位就请原生去拉一次。
 *
 * 为什么需要它：**手机休眠期间系统不会唤醒组件** —— iOS 的 timeline 和 Android 的
 * JobScheduler 都会被推迟，一觉醒来桌面还挂着几小时前的数字。用户一活跃就是最好的
 * 触发点，比死等系统调度靠谱得多。
 *
 * 两端语义不同，别把返回值当成「数据已经拉到了」：
 *   Android  排一次性 JobScheduler（`setOverrideDeadline(0)`），有网就马上跑
 *   iOS      只是 `reloadTimelines`，系统决定什么时候真跑；跑起来之后 extension 里的
 *            pull() 自己判 minAge（App 刚写过盘就跳过）
 *
 * @param {number} [maxAgeMs] 数据超过这么久才算「老」
 * @returns {{pulled:boolean, reason:string}}
 */
export function pullWidgetDataIfStale(maxAgeMs = WIDGET_ACTIVE_PULL_MS) {
	const json = readWidgetDataJson()
	if (!json) return { pulled: false, reason: '共享区没有数据' }
	let payload
	try {
		payload = JSON.parse(json)
	} catch (e) {
		return { pulled: false, reason: '共享区数据不是合法 JSON' }
	}
	const observedAt = Number(payload && payload.observedAt)
	// 有 observedAt 才谈「新不新」；没有 = 设备一次都没上报过，那也是该去拉的理由
	const fresh = isFinite(observedAt) && observedAt > 0 && Date.now() - observedAt <= maxAgeMs
	if (fresh) {
		return { pulled: false, reason: '数据还新' }
	}
	// 插件函数在 H5 / 未装基座时不存在，裸调会 ReferenceError —— 兜住，别让它冒到页面里
	let res = null
	try {
		res = pullWidgetData(true)
	} catch (e) {
		return { pulled: false, reason: '调用原生失败：' + (e && e.message ? e.message : 'unknown') }
	}
	return { pulled: !!(res && res.success), reason: res && res.message ? res.message : '' }
}

/** 读回共享区当前数据，调试用 */
export function readWidgetDataJson() {
	let json = ''
	// #ifdef APP-PLUS
	if (canCallPlugin()) {
		try {
			json = readWidgetData(WIDGET_APP_GROUP)
		} catch (e) {
			json = ''
		}
	}
	// #endif
	return json
}

export function syncWidgetFetchIfChanged() {
	const json = readWidgetDataJson()
	if (!json) return { applied: false, reason: '共享区没有数据' }
	let payload
	try {
		payload = JSON.parse(json)
	} catch (e) {
		return { applied: false, reason: '共享区数据不是合法 JSON' }
	}
	let next
	try {
		next = attachWidgetFetch(payload, getWidgetConfig())
	} catch (e) {
		return { applied: false, reason: '读取组件配置失败' }
	}
	const before = JSON.stringify((payload && payload.fetch) || {})
	if (JSON.stringify(next.fetch) === before) return { applied: false, reason: 'fetch 段没变' }
	return { applied: true, result: pushJson(next) }
}

/**
 * 登录态 → 共享区的 `fetch` 段。
 *
 * 服务端**每次响应都可能换一个新 token**（`Set-Cookie`），而桌面自拉取只带共享区里那一份。
 * 不跟着更新，组件就会拿过期 token 去打接口 —— 表现是「数据一直不更新」，不报错也没有提示，
 * 比 401 难查得多。
 *
 * 注意：写盘会**顺带触发一次原生刷新** —— `pushWidgetData` → `savePayloadJson`，两端各自调
 * `reloadTimelines` / `refreshAll`。App 在前台时这次 reload 不计 iOS 刷新预算，但也没必要
 * 每次响应都写一遍，所以节流 60 秒；切后台 / 启动时用 `force = true` 对齐最后一次。
 *
 * @param {boolean} [force] 跳过节流（进后台、冷启动、设置页手动对齐时用）
 */
let lastAuthSyncAt = 0
const AUTH_SYNC_MIN_MS = 60 * 1000

export function syncWidgetFetchAuth(force = false) {
	const now = Date.now()
	if (!force && now - lastAuthSyncAt < AUTH_SYNC_MIN_MS) {
		return { applied: false, reason: '节流中（60s 内已同步过）' }
	}
	lastAuthSyncAt = now

	// 共享区那份 payload 属于**哪个账号**，URL 的 `user_id` 就是凭证。
	// 跟当前登录态对不上（换了账号 / 已经登出）时绝不能把新 token 写进去 ——
	// 那等于拿新账号的凭证去要旧账号的设备。直接关掉自拉取，等 App 重写整份 payload 再开。
	const json = readWidgetDataJson()
	if (!json) return { applied: false, reason: '共享区没有数据' }
	let payload
	try {
		payload = JSON.parse(json)
	} catch (e) {
		return { applied: false, reason: '共享区数据不是合法 JSON' }
	}
	const currentUid = String(readStorage('user_id') || '')
	const payloadUid = queryParamOf(payload && payload.fetch && payload.fetch.url, 'user_id')
	if (currentUid !== payloadUid) {
		const res = disableWidgetFetch()
		return { applied: !!res.success, reason: '登录态与共享区不一致，已关闭自拉取', result: res }
	}
	return syncWidgetFetchIfChanged()
}

/** 取 URL 查询串里的一个参数（不依赖 `URL` 类，JSCore 里不一定有） */
function queryParamOf(url, key) {
	const m = new RegExp('[?&]' + key + '=([^&]*)').exec(String(url || ''))
	if (!m) return ''
	try {
		return decodeURIComponent(m[1])
	} catch (e) {
		return m[1]
	}
}

/**
 * 共享区里的 payload 属于哪个账号（URL 的 `user_id`）。空串 = 不知道 / 已关闭。
 * 设置页和调用方用它判断「这份数据还认不认」
 */
export function widgetPayloadUserId(payload) {
	return queryParamOf(payload && payload.fetch && payload.fetch.url, 'user_id')
}

/**
 * 登出：把共享区里那份 payload 的自拉取关掉。
 *
 * 共享区里的 token 段是所有扩展进程都能读的（WIDGET-BACKEND.md §3 的既定取舍），
 * 登出后不清掉，组件就会一直带着上一个账号的 token 去打接口。
 * 不清整份数据 —— 那会让桌面变空白，比「数据停在最后一刻」更糟。
 */
export function disableWidgetFetch() {
	const json = readWidgetDataJson()
	if (!json) return { success: false, message: '共享区没有数据' }
	try {
		const payload = JSON.parse(json)
		return pushJson(attachWidgetFetch(payload, { fetchEnabled: false }))
	} catch (e) {
		return { success: false, message: '读取共享区失败：' + (e && e.message ? e.message : 'unknown') }
	}
}

/**
 * 读取「小组件被点击后要跳转的页面」，读完即清空。
 * iOS：appex 的 AppIntent 把目标路径写进 App Group（因为 DCloud 运行时拿不到 scheme 参数）
 * Android：点击走启动 Intent 的 data，走 plus.runtime.arguments，这里返回空串
 */
export function takeWidgetPendingNav() {
	if (!isIosApp()) return ''
	try {
		return String(takePendingNav('') || '')
	} catch (e) {
		return ''
	}
}
