/**
 * 小组件规则表 —— **唯一事实源**
 *
 * ============================ 铁律 ============================
 *
 * 1. **dashboard 是唯一事实源**。卡片 `id` 决定组件类型，卡片 `data` 里的每个信封
 *    就是一条读数。我们只做投影，不发明字段 —— dashboard 没有的，payload 里不许编。
 * 2. **读数是并列的**。一张卡片下的各维度平铺成 `readings[]`，**没有主从**。
 *    主维度 = 标志位（用户设置）→ 缺省 `readings[0]`。不要再造 primary/secondary
 *    之类的第二个说法。
 * 3. **一个键只能有一个来源**。能从别的键推出来的东西不进 payload
 *    （`attach` / `lines` / `主模块` 都属于这一类）。
 * 4. **一份数据，三档渲染**。small / medium / large 读同一份，差异全在渲染层。
 *    payload 和参数里都没有「某个尺寸要什么」。
 * 5. **图表只给第一块**。`series` / `rows` / `compact` 只出现在 `modules[0]`。
 * 6. **可调即 payload**。判据只有一条：改它要不要重打基座。要 → 写进这张表由 JS 下发；
 *    不要 → 才可以写进原生。原生的默认值一律由 payload 显式给出，不许自己定。
 * 7. **契约先定，实现对齐**。原生和契约不一致时改原生，不改契约。
 *    过渡期允许有桥（比如 `common/widget/payload.js` 的 `LEGACY_RENDER_SLOTS`），
 *    但桥必须带删除判据。
 *
 * =============================================================
 *
 * 三层结构，从 dashboard 逐级收到桌面上的一格：
 *
 *   ① 组件目录    dash id / id 区间 / IOT 型号  →  组件类型（全量，照抄首页的 componentList）
 *   ② 组件→模块   组件类型  →  模块 key（可以是多个，也可以还没有模块）
 *   ③ 模块→读数   平铺的读数数组 + 卡片自带的补充明细 rows
 *
 * 为什么是 .js 而不是 .json：
 *   1. 这张表靠注释才能维护（id 区间、为什么两个模块共用一张卡），JSON 放不下注释；
 *   2. 内容是纯字面量，给后端时用 `node script/gen-widget-spec.mjs` 导出成 .json，
 *      导出是自动的，不会和这边分叉。
 *
 * 改动规则：
 *   - 加字段 / 加模块 / 把 planned 填成 ready → 不用动 `v`
 *   - 改**语义**（id 换了指向、锚点表换了、上下限改了）→ `v` 加一，见 spec/CHANGELOG.md
 */

/** 规则版本。绑语义，不绑数值。 */
export const WIDGET_SPEC_VERSION = 2

/**
 * dash-rain 的读数声明模板。
 *
 * **一个模板，两种实例**：翻斗（id 4）和压电（id 51）在 dashboard 上是同一个
 * `dash-rain.vue`，只差「槽位查哪个字段」。所以这里声明的是**槽位**
 * （`slot`），真实字段由卡片的 id 在 `fieldsByCardId` 里查 —— 跟
 * `components/dash-rain/dash-rain.vue` 的 `setDataKey()` 同一个查法。
 */
function rainTemplate() {
	return {
		icon: 'rainfall',
		accent: 'water',
		// 曲线跟主读数走：`rate` 也是槽位，下面按 fieldsByCardId 解出真实字段
		series: 'rate',
		readings: [
			{
				key: 'rate',
				slot: 'rate',
				label: 'rate',
				accent: 'water',
				// 状态槽只挂在主读数上；没状态就留空，不回落成别的 visual
				stateSlot: true,
				// 雨量不画柱状图：跟其它读数一样一个图标，靠数值和状态槽说话
				visual: { kind: 'glyph', icon: 'rainfall' },
				delta: { hours: 1 }
			},
			{
				key: 'daily',
				slot: 'daily',
				label: 'daily',
				accent: 'water',
				visual: { kind: 'glyph', icon: 'rainfall' }
			},
			// 下面三条不是 dashboard 信封，是从曲线累加出来的（点数 ÷ 4 ≈ 小时数）。
			// 以前放在 rows 里没地方画，现在作为并列读数存着。
			// （dashboard 其实也给了 hourlyrainin 这类信封，但只有翻斗有，压电那套字段
			//  历史不全 —— 曲线求和两边一致，先留这条路。）
			{
				key: 'hourly',
				derived: 'sum',
				slot: 'rate',
				// 值用 rate 曲线求和，**名字**用这张卡自己的 hourly 字段标题（hourlyrainin / hrain_piezo）；
				// 不写 labelSlot 的话名字跟 rate 撞成同一个（雨强），设置页下拉就是三个重复项
				labelSlot: 'hourly',
				hours: 1,
				label: 'hourly',
				unit: 'rain'
			},
			{
				key: 'day24',
				derived: 'sum',
				slot: 'rate',
				labelSlot: 'day24',
				hours: 24,
				label: 'day24',
				unit: 'rain'
			},
			{
				key: 'week',
				derived: 'sum',
				slot: 'rate',
				labelSlot: 'week',
				hours: 168,
				label: 'week',
				unit: 'rain'
			}
		]
	}
}

export const WIDGET_SPEC = {
	v: WIDGET_SPEC_VERSION,

	/** 版式上下限。大卡瓦片网格 5 行 × 3 列，扣掉 主模块 那块就是 10；少于 3 会摊成一条空带子 */
	limits: {
		maxModules: 10,
		minModules: 3,
		/** 曲线窗口（小时） */
		rangeHours: 24,
		/**
		 * 曲线抽稀上限（点数）。
		 * payload 体积的第一大旋钮：10 个模块 × 28 点 ≈ 大部分字节。
		 * 少到 12 点以下曲线就开始棱角化。
		 */
		seriesPoints: 28
	},

	// -----------------------------------------------------------------------
	// 信封命名约定：极值 / 变化量不用声明，按字段名推
	// -----------------------------------------------------------------------
	//
	// 核对过 dashboard 的每一对极值信封和每一个变化量信封，**100% 符合**：
	//   极值    max_daily_<field>  /  min_daily_<field>
	//   变化量  <field>_increment
	//
	// 所以读数声明里只写 `field` 就够了。找不到对应的极值信封 = 这个量没有极值
	// （单向语义，比如当日最大风速、当日最大 UV），不是错误。
	// 例外才在读数里显式写 `delta.envelope` / `peak.envelopes` 覆盖。
	conventions: {
		peak: { max: 'max_daily_{field}', min: 'min_daily_{field}' },
		delta: { envelope: '{field}_increment' },
		/**
		 * 曲线：模块的 `series` 写 dashboard 字段名，一张卡发一次 /graph/data。
		 * 返回里叫 `series` 的点是 `[毫秒, 数值]`，抽稀到 `limits.seriesPoints`。
		 */
		series: { points: '[ms, value]', window: 'limits.rangeHours' }
	},

	// -----------------------------------------------------------------------
	// P0-1 视觉件：8 种 kind 各自的参数语义
	// -----------------------------------------------------------------------
	//
	// 后端要独立实现就必须知道这些 —— 它们以前只活在 12 个构建器的代码里。
	// 声明里写 `visual: { kind: 'ring', icon: 'humidity', fill: 'raw' }`，
	// 参数怎么算看下面对应的一条。
	visuals: {
		glyph: {
			params: ['icon'],
			note: '静态图标，不随数值变化'
		},
		ring: {
			params: ['icon', 'fill'],
			note: '环形填充。fill = 原始数值本身（0~100 的百分量，如湿度），超出范围夹到 0~1'
		},
		dial: {
			params: ['icon', 'bearing', 'bearingFrom'],
			note: '罗盘指针。bearing = windDegrees 原样（原始方位角），指向气流去向的 +180 由各端自己的旋转做；' +
				'`bearingFrom` 指定角度读哪条读数（缺省 `winddir`），由规则表下发，改它不用重打基座；' +
				'角度取不到时退回 glyph'
		},
		gauge: {
			params: ['ratio'],
			note: '半圆表盘。ratio = {from, to}，把数值线性映射到 0~1 再夹住。' +
				'压力 960~1050、CO2 400~1200、AQI 0~150'
		},
		uv: {
			params: ['scale'],
			note: 'UV 进度条。pos = min(1, 数值 / scale) × 100'
		},
		sun: {
			params: [],
			note: '固定太阳图形，不随数值变化'
		},
		battery: {
			params: ['scale'],
			note: '电池格数。level = clamp(round((值 - base) / step), min, max)，电池是 base 2.8 / step 0.2 / 0~5 格'
		}
	},

	// -----------------------------------------------------------------------
	// P0-2 值域清单：写错就是静默不画，所以必须列举
	// -----------------------------------------------------------------------

	enums: {
		/**
		 * `icon` 只能取这些，不认识的图标原生直接不画。
		 *
		 * ⚠️ 加图标要改两处：这里 + `payload.js` 的 `ICONS` 路径表。不能合成一处 ——
		 * spec 被 payload 引用，反过来 import 会成环。
		 */
		icons: [
			'temperature',
			'wbgt',
			'airQuality',
			'refresh',
			'spinner',
			'humidity',
			'tempHumi',
			'soil',
			'leaf',
			'waterLevel',
			'waterQuality',
			'leak',
			'pressure',
			'wind',
			'rainfall',
			'sun',
			'house',
			'outdoor',
			'arrow',
			'chart',
			'bolt',
			'maxOut',
			'minOut'
		],
		/** 配色槽位 */
		accents: ['temp', 'water', 'wind', 'pressure', 'sun'],
		/**
		 * 读数上的特殊状态（雨量主读数的状态槽）。
		 *
		 * 只有 `raining` 一个值 —— **无雨是 null，不是 `dry`**。设计稿的口径是
		 * 「有雨画水滴、无雨留空」，而两端原生只判「state 是否为空」、不看内容，
		 * 给个 `dry` 它们照样画一个水滴出来。
		 */
		states: ['raining'],
		/** 顶部在线状态位的语气 */
		tones: ['ok', 'warn', 'muted'],
		/** 变化量方向 */
		/** 变化量只有 `{ value }`（带符号），没有方向枚举 —— 方向由符号表达 */
	},

	// -----------------------------------------------------------------------
	// P0-3 单位：一律用 dashboard 给的，客户端不判断
	// -----------------------------------------------------------------------
	//
	// dashboard 返回的每个信封都自带 `{ value, unit }`，而且**已经是用户设置的单位**。
	// 所以单位和数值文本都是直通：`21.4` + `°F` 原样上屏，不做换算，也不重新格式化。
	//
	// 下面两张表只是**兜底**，只在两种情况下用得上：
	//   1. 派生值 —— 雨量累计（曲线求和）、电池格数，它们没有信封
	//   2. 内置样例数据（fixture / 设置页预览拿不到真数据时）

	units: {
		/** 单位来源：信封里的 `unit` 优先 */
		source: 'envelope',
		/** 信封没给单位时才查槽位 */
		fallbackTo: 'slots',

		/** 用户单位制的出厂值，`{x}` 用它替换。一般不用动 */
		defaults: {
			temperature: 'C', // C | F
			wind: 'km/h', // km/h | mph | m/s
			rain: 'mm', // mm | in
			pressure: 'hPa' // hPa | inHg
		},

		/**
		 * 单位槽位：声明里的 `unit: 'temperature'` 在**信封没给单位**时输出什么。
		 * `{x}` 用 `defaults` 里对应项替换。
		 */
		slots: {
			temperature: { text: '°{temperature}', digits: 1 },
			humidity: { text: '%', digits: 0 },
			wind: { text: '{wind}', digits: 1 },
			pressure: { text: '{pressure}', digits: 1, digitsByUnit: { inHg: 2 } },
			/** 雨量速率带 /h；累计（history=true）不带 */
			rain: { text: '{rain}/h', historyText: '{rain}', digits: 1, digitsByUnit: { in: 2 } }
		}
	},

	/**
	 * 输出规则：哪些字段只给第一个模块、主读数怎么选。
	 *
	 * 小卡 / 瓦片**不画图**（原生只有 medium 主卡和 large 主模块 画曲线），
	 * 所以图表相关字段只给 `modules[0]`：10 个模块的体积从 ~18KB 降到 ~6KB，
	 * iOS 时间线的内存预算也跟着松。
	 */
	output: {
		/** 只有曲线要区分模块：其余模块不画图 */
		firstModuleOnly: ['series'],
		/**
		 * 主维度（主角读数）：**标志位优先于位置**。
		 * 用户设了就用他设的，没设才退回第一条 —— 构建时会让两者永远一致
		 * （选了哪条就把哪条排到 readings[0]），所以渲染层看哪个都对。
		 */
		primarySource: ['selection.featured[modules[0]]', 'readings[0]'],
		/** 瓦片显示哪条读数，同一套优先级 */
		tileReadingSource: ['selection.featured', 'readings[0]'],
		/**
		 * 标志位指向的读数**没有值**时怎么办：按顺序取第一个有值的那条。
		 *
		 * 不整块消失 —— 传感器掉一个不该让整张卡没了。
		 * 所以 `present` 只看「这个模块有任何一个读数有值」，不看哪一条。
		 */
		primaryFallbackWhenMissing: 'first-with-value',
		/**
		 * 文案归后端：模块名取 dashboard 卡片的 `title`，读数名取信封的 `title`。
		 * 声明里的 `label` 只是后端没给时的兜底 i18n key，不是要展示的文案。
		 */
		labelSource: 'dashboard',
		/** 多通道：模块 key 用「模板名 + 通道号」，通道号从 1 开始（dashboard 的 id 也是 1 起） */
		channelKeyFormat: '{module}{channel}',
		channelStart: 1,
		/**
		 * 读数怎么用 —— 就一条规则，没有第二层结构。
		 *
		 * `readings[]` 是唯一数据源：原生直接按数组读。
		 *   主维度 = 标志位（selection.feature / featured）指的那条 → 缺省 readings[0]
		 *   其余   = readings[1..]，原生按可用空间取用（布局的事，不是数据的事）
		 *
		 * 没有 attach / lines / rows 这类「第二次表达」的容器。以前有，是历史包袱，
		 * 已从契约里去掉；原生后续统一改成直接读 readings。
		 */
		render: {
			primary: 'selection.feature → readings[0]',
			rest: 'readings[1..]，按顺序取用',
			/** 明细区能画几条由布局定：主模块 可伸缩，small / medium 一行 */
			detailGrows: ['main']
		},
		/**
		 * 每档尺寸从 `readings[]` 里取几条 —— **从前往后截，中间不跳**。
		 *
		 * 现在原生还按老结构（一条主读数 + attach/lines）画，看不见这个数；
		 * 等原生改成直接读 `readings[]` 之后，它就是这个数的唯一来源：
		 * 想让某档多显示一条，改这里 + 发一版 JS 就够，不用重打动基座。
		 *
		 * 也就是说：**这个数是给新原生实现的契约，不是当前就生效的旋钮**。
		 */
		slots: {
			small: 2,
			medium: 2,
			main: 1,
			tile: 1
		}
	},

	// -----------------------------------------------------------------------
	// ① 组件目录：dashboard 的 id / 区间 / IOT 型号 → 组件类型
	// -----------------------------------------------------------------------

	/**
	 * 照抄 `pages/index/config.js` 的 `componentList()`（首页渲染就靠它判断用哪个组件）。
	 * id 由后端给，是接口契约的一部分，不是我们编的。
	 *
	 * 测试会盯着这张表：首页表里的每个 id 在这里都必须有归属，一个都不许漏。
	 */
	componentIds: {
		1: 'outdoor', // dash-outdoor
		2: 'indoor', // dash-indoor
		3: 'souv', // dash-souv（日照 / UV）
		4: 'rain', // dash-rain（翻斗）
		5: 'wind', // dash-wind
		6: 'pressure', // dash-pressure
		7: 'lightning', // dash-lightning
		8: 'co2', // dash-co2
		9: 'co2-pm', // dash-co2-pm
		10: 'co2-pm',
		11: 'co2-temp-humi', // dash-co2-temp-humi
		12: 'leak', // dash-leak
		49: 'battery', // dash-battery
		50: 'co2', // dash-co2（另一版：**室内** CO₂，字段是 co2in 系列）
		51: 'rain', // dash-rain（压电）
		52: 'co2-pm',
		53: 'co2-pm',
		74: 'status', // dash-status
		75: 'bgt', // dash-bgt
		92: 'wqt', // dash-wqt
		93: 'wb64' // dash-wb64
	},

	/**
	 * 成区间的 id：多通道传感器按通道号连续分配。
	 * `channels` = 区间长度，也是这个组件最多几个通道。
	 * `firstChannel` = 这一段从第几通道起算，不给就是 1。
	 * 只有 soil 需要它：一个模板占两段 id（25–32 + 62–69），
	 * 第二段接着第一段排 —— `dash-soil.vue` 的手写表就是 62→9 … 69→16。
	 */
	componentRanges: [
		{ from: 13, to: 16, component: 'co2-pm', channels: 4 }, // 4 路 CO2+PM
		{ from: 17, to: 24, component: 'temp-humi', channels: 8 }, // 8 路温湿度
		{ from: 25, to: 32, component: 'soil', channels: 8 }, // 8 路土壤（旧）1–8
		{ from: 33, to: 40, component: 'temp-ch', channels: 8 }, // 8 路温度通道
		{ from: 41, to: 48, component: 'leaf-ch', channels: 8 }, // 8 路叶面湿度
		{ from: 62, to: 69, component: 'soil', channels: 8, firstChannel: 9 }, // 8 路土壤（新增）9–16
		{ from: 70, to: 73, component: 'lds', channels: 4 }, // 4 路漏水
		{ from: 76, to: 91, component: 'soilEC', channels: 16 } // 16 路土壤 EC
	],

	/**
	 * IOT 设备不走 id，走 `title_type`（见 config.js 的 componentConfig）。
	 * 这类组件还没有对应的小组件模块，登记在这里免得扩展时重新查一遍。
	 */
	iotTypes: {
		WFC01: 'water-controller',
		WFC02: 'water-controller',
		AC1100: 'switch-controller'
	},

	// -----------------------------------------------------------------------
	// ②③ 组件类型 → 模块 → 读数
	// -----------------------------------------------------------------------
	//
	// 字段口径：
	//   module     这个组件出哪个模块 key；null = 还没做
	//   icon       模块图标名（enums.icons 之一）。**本地映射**：接口可以不返回，
	//              构建器缺了就借首条读数的 visual.icon
	//   accent     模块配色槽位（enums.accents 之一）。同上，缺了借首条读数的
	//   status     ready = 构建器已实现；planned = 只登记，没有读数声明
	//   channels   多通道组件的通道数（module key 展开成 soil1..soil8 是后续步骤）
	//   present    这些字段任一有值，模块才出现（缺数据宁可不显示，也不要空壳）
	//   series     模块曲线的参考字段；null = 没有曲线
	//   fieldsByCardId  槽位 → 字段，按卡片 id 分开（同一个模板被多个 id 实例化时）
	//   readings[] 读数声明，见下
	//   rows[]     大卡底部明细行
	//   logic[]    没法纯数据化的行为，留给代码（后端照这份清单实现同样的分支）
	//
	// **一个组件 = 一个模板，list 里每张卡 = 一个实例**。所以模块身份是卡片 id，
	// 不是语义名：`dash-rain` 被 4 / 51 两个 id 实例化，就是两块模块，各自查自己的字段表。
	// 只有「这张卡的 id 认不出」时才退回语义名当 key（出口的 `rewriteIdentity` 负责）。
	//
	// 读数声明字段：
	//   key / label / accent / small(可选，强制降档)
	//   取值来源三选一：
	//     field      dashboard 信封字段名
	//     slot       槽位名，走组件的 `fieldsByCardId[卡片 id]` 解成真实字段
	//     derived    从曲线/读数算出来的（sum / batteryLevel…）
	//     constant   写死的提示值（co2 的 1000 ppm 阈值）
	//   格式化（**都是兜底**：dashboard 信封自带的 `value` 文本和 `unit` 优先）：
	//     unit       单位槽位（temperature / wind / rain / pressure），见 units.slots
	//     unitText   固定单位文本（'kPa' / 'ppm' / 'km'），原样上屏
	//     digits     小数位；raw: true 表示值本身是字符串，不做数值格式化
	//     textField  值取节点里的哪个子字段（wb64 的 `rain_level.direction`）；
	//                写了就走文本，不做数值格式化。信封本身缺值（`-` / 空）照样算缺测
	//   visual     { kind, icon, ...参数 }，kind ∈ glyph|ring|dial|gauge|uv|sun|battery
	//   delta      { hours } 变化量窗口；参考序列默认是本读数的 uid
	//   peak       { hours, min } 当日极值；min=false 表示单向语义（只显示最大）
	//   optional   这个 `slot` **不是每张卡都有**。机制保留（当前规则表没用到）：
	//              解不出字段就跳过这条读数，不算配置错误；不写这一位则默认每张卡都必须有
	//   stateSlot  小卡右侧状态槽。值域只有 `'raining'`，无雨一律 null
	//   stateWhen  没有全局雨状态时，读数自己的原始值命中这些值也算「有雨」
	//              （wb64 的 `rain_level=1`）
	//
	// **顺序就是主次**：第一项是用户没设标志位时的主维度；往后依次流进
	// 规则见 output.render。

	components: {
		outdoor: {
			module: 'outdoor',
			status: 'ready',
			// 门框 + 向外箭头（indoor 是 house）。原先是 temperature，跟读数视觉件撞了
			icon: 'outdoor',
			accent: 'temp',
			present: ['tempf', 'humidity'],
			series: 'tempf',
			readings: [
				{
					key: 'temperature',
					field: 'tempf',
					label: 'temperature',
					accent: 'temp',
					visual: { kind: 'glyph', icon: 'temperature' },
					delta: { hours: 1 },
					peak: { hours: 24, min: true }
				},
				{
					key: 'humidity',
					field: 'humidity',
					label: 'humidity',
					accent: 'water',
					visual: { kind: 'ring', icon: 'humidity', fill: 'raw' },
					peak: { hours: 24, min: true }
				},
				// dashboard 也给了露点 / 体感 / VPD：它们是**并列读数**，不是温度的属性。
				// 排在湿度后面 —— small / medium 只画前两条，这些存着不画，
				// 用户把它设成主维度时才用得上。**VPD 排最后**（派生味最重的一条）。
				{
					key: 'dewPoint',
					field: 'drew_temp',
					label: 'dewPoint',
					unit: 'temperature'
				},
				// 体感温度：dashboard 这张卡下面那行也画它们（`sendible_temp` / `apparent_temp`）。
				// 之前规则表漏了这两条 —— 设置页的「选主读数」里就选不到。`sendible_temp` 是接口的
				// 拼写（不是笔误），字段名照抄。
				{
					key: 'sensibleTemp',
					field: 'sendible_temp',
					label: 'sensibleTemp',
					unit: 'temperature'
				},
				{
					key: 'apparentTemp',
					field: 'apparent_temp',
					label: 'apparentTemp',
					unit: 'temperature'
				},
				{
					key: 'vpd',
					field: 'vpd',
					label: 'vpd',
					unitText: 'kPa',
					digits: 2
				}
			]
		},

		indoor: {
			module: 'indoor',
			status: 'ready',
			icon: 'house',
			accent: 'temp',
			present: ['tempinf', 'humidityin'],
			series: 'tempinf',
			readings: [
				{
					key: 'temperature',
					field: 'tempinf',
					label: 'temperature',
					accent: 'temp',
					// 跟室外同一条读数用同一个视觉件：温湿度是一对，切换时必须是
					// 「温度计 ↔ 水滴」。先前这里写的是 house，读起来变成「房子 ↔ 水滴」，
					// 同一个数在两台设备上形状不同反而不利于辨认。house 留给卡片主图标。
					visual: { kind: 'glyph', icon: 'temperature' },
					delta: { hours: 1 },
					peak: { hours: 24, min: true }
				},
				{
					key: 'humidity',
					field: 'humidityin',
					label: 'humidity',
					accent: 'water',
					visual: { kind: 'ring', icon: 'humidity', fill: 'raw' },
					peak: { hours: 24, min: true }
				},
				{
					key: 'dewPoint',
					field: 'drew_tempin',
					label: 'dewPoint',
					unit: 'temperature'
				},
				// 体感温度（室内同室外）：`sendible_tempin` / `apparent_tempin`
				{
					key: 'sensibleTemp',
					field: 'sendible_tempin',
					label: 'sensibleTemp',
					unit: 'temperature'
				},
				{
					key: 'apparentTemp',
					field: 'apparent_tempin',
					label: 'apparentTemp',
					unit: 'temperature'
				}
			]
		},

		wind: {
			module: 'wind',
			status: 'ready',
			icon: 'wind',
			accent: 'wind',
			present: ['windspeedmph', 'windgustmph'],
			series: 'windspeedmph',
			readings: [
				{
					key: 'speed',
					field: 'windspeedmph',
					label: 'speed',
					accent: 'wind',
					// 有风向角度才画指针，没有就退回 glyph（二选一在代码里做）
					visual: { kind: 'dial', icon: 'arrow', bearingFrom: 'winddir', fallback: 'glyph:wind' },
					delta: { hours: 1 },
					// peak 三段式：自带极值 → 当日最大阵风 → 序列算；只有最后一段是声明里的
					peak: { hours: 24, min: false, prefer: ['max_daily_windgustmph'] }
				},
				{
					key: 'gust',
					field: 'windgustmph',
					label: 'gust',
					accent: 'wind',
					visual: { kind: 'dial', icon: 'arrow', bearingFrom: 'winddir', fallback: 'glyph:wind' },
					// dashboard 只给当日最大阵风，没有最小 —— 单向语义
					peak: { hours: 24, min: false }
				},
				{
					key: 'direction',
					field: 'winddir',
					label: 'direction',
					raw: true,
					/**
					 * 罗盘：指针角度**就是这条读数自己的值**（`bearingFrom: 'winddir'`，
					 * 而这条读数的字段就是 winddir），所以它跟 speed / gust 共用同一套 dial。
					 *
					 * 以前这里没写 visual —— 用户把瓦片读数换成「风向」时，大卡右上角
					 * 是空的（`reading.visual` 为 null，两端都走「没东西就不画」那条）。
					 */
					visual: { kind: 'dial', icon: 'arrow', bearingFrom: 'winddir', fallback: 'glyph:wind' }
				},
				// { key: 'maxGust', field: 'max_daily_windgustmph', label: 'maxGust', unit: 'wind' }
			],
			logic: [
				'指针角度 = windDegrees 原样（数据段不做换算，+180 在原生旋转里）；没有角度就别画 dial',
				'speed 的 peak：prefer 到 max_daily_windgustmph，命中的话 time 给空串',
				'读数上只有 key / label / value / unit / delta / peak / state —— 没有 attachText'
			]
		},

		rain: {
			module: 'rain',
			status: 'ready',
			present: ['rainratein', 'dailyrainin', 'rrain_piezo', 'drain_piezo'],
			/**
			 * 槽位 → 真实字段，**按卡片 id 分开**。
			 *
			 * 4 / 51 是同一个 `dash-rain` 被实例化两次（`:key="item.id"`），
			 * 组件内部按 id 选字段表 —— 这里照抄 `dash-rain.vue` 的 `setDataKey()`，
			 * 一张表就是一个 id 的槽位全集，一个字都别改。
			 *
			 * 卡片的 id 认不出（或不在表里）→ 没有 fieldMap → 槽位解不出字段 →
			 * 这个实例的读数全空 → 整块丢掉。宁可不显示，也不猜。
			 */
			fieldsByCardId: {
				'4': {
					rate: 'rainratein',
					daily: 'dailyrainin',
					event: 'eventrainin',
					hourly: 'hourlyrainin',
					day24: 'last24hrainin',
					week: 'weeklyrainin',
					month: 'monthlyrainin',
					year: 'yearlyrainin',
					state: 'srain_piezo'
				},
				'51': {
					rate: 'rrain_piezo',
					daily: 'drain_piezo',
					event: 'erain_piezo',
					hourly: 'hrain_piezo',
					day24: 'last24hrain_piezo',
					week: 'wrain_piezo',
					month: 'mrain_piezo',
					year: 'yrain_piezo',
					state: 'srain_piezo'
				}
			},
			...rainTemplate(),
			logic: [
				'rainState 只在 raining 时给文字，否则 null（不是「停」）',
				'rate 的 stateSlot 无状态时留空，不回落成别的 visual',
				'hourly / day24 / week 由曲线求和（点数 ÷ 4，假设 15 分钟粒度）'
			]
		},

		pressure: {
			module: 'pressure',
			status: 'ready',
			icon: 'pressure',
			accent: 'pressure',
			present: ['baromrelin', 'baromabsin'],
			series: 'baromrelin',
			readings: [
				{
					key: 'relative',
					field: 'baromrelin',
					label: 'relative',
					accent: 'pressure',
					small: true,
					visual: { kind: 'glyph', icon: 'pressure' },
					// 唯一一个 3 小时窗口的变化量
					delta: { hours: 3 },
					peak: { hours: 24, min: true }
				},
				{
					key: 'absolute',
					field: 'baromabsin',
					label: 'absolute',
					accent: 'pressure',
					small: true,
					visual: { kind: 'glyph', icon: 'pressure' },
					// dashboard 的绝对气压卡也画当日最高最低（`max/min_daily_baromabsin`）
					peak: { hours: 24, min: true }
				}
				// 没有 sealevel：dashboard 的气压卡只给相对 / 绝对两个，没有海平面气压
			]
		},

		souv: {
			module: 'solar',
			status: 'ready',
			icon: 'sun',
			accent: 'sun',
			present: ['solarradiation', 'uv'],
			// 辐射优先；没有辐射才拿 UV 的曲线
			series: 'solarradiation',
			readings: [
				{
					key: 'radiation',
					field: 'solarradiation',
					label: 'radiation',
					accent: 'sun',
					digits: 0,
					visual: { kind: 'sun', icon: 'sun' },
					peak: { hours: 24, min: false }
				},
				{
					key: 'index',
					field: 'uv',
					label: 'level',
					accent: 'sun',
					digits: 1,
					unitText: '',
					// 11 封顶的进度条
					visual: { kind: 'uv', scale: 11 },
					// dashboard 只有 `max_daily_uv`，没有最小 —— 单向语义
					peak: { hours: 24, min: false }
				},
				// 日出的日落不上（sunrise / sunset 已去掉，接口字段还在，暂时不做成读数）
				// { key: 'maxToday', field: 'max_daily_uv', label: 'maxToday', raw: true }
				// 没有 UV 等级文字：dashboard 只给 `uv` 数值和 `warning_crescent`，没有等级文案
			]
		},

		co2: {
			module: 'co2',
			status: 'ready',
			// 以前借 pressure（气压表盘），卡片上看不出是测什么的
			icon: 'airQuality',
			accent: 'pressure',
			/**
			 * `dash-co2` 也是**一个模板两个实例**：8 = 室外 CO₂，50 = **室内** CO₂。
			 * 两张卡的字段名完全不同，照抄 `dash-co2.vue` 的 `setDataKey()`：
			 *   8  → co2 / co2_24h / max_daily_co2 / min_daily_co2
			 *   50 → co2in / co2in_24h / max_daily_co2in / min_daily_co2in
			 *
			 * 少了这张表，50 号卡查不到 `co2` 信封 → `present` 不命中 → **整块消失**
			 * （真机现象：设置页 config.modules 有 50，界面上只有另外两块）。
			 * 极值不用写：`conventions.peak` 按解出来的字段拼 `max_daily_<field>`，
			 * 50 号自然落到 `max_daily_co2in` / `min_daily_co2in`。
			 */
			present: ['co2', 'co2in'],
			series: 'level',
			fieldsByCardId: {
				'8': { level: 'co2', avg24: 'co2_24h' },
				'50': { level: 'co2in', avg24: 'co2in_24h' }
			},
			readings: [
				{
					key: 'level',
					slot: 'level',
					label: 'level',
					accent: 'pressure',
					digits: 0,
					unitText: 'ppm',
					visual: { kind: 'glyph', icon: 'airQuality' },
					peak: { hours: 24, min: true }
				},
				{ key: 'avg24', slot: 'avg24', label: 'avg24', digits: 0, unitText: 'ppm' }
			]
		},

		'co2-pm': {
			module: 'co2Pm',
			status: 'ready',
			icon: 'airQuality',
			accent: 'sun',
			/**
			 * `present` / `variants.when` 写的是**槽位名**（`aqi` / `current`），
			 * 按卡片 id 在 `fieldsByCardId` 里解成真实字段 —— 逐卡实例的组件只能这么写，
			 * 写死字段名等于只支持第一张卡。
			 */
			present: ['aqi', 'current'],
			series: 'aqi',
			/**
			 * `dash-co2-pm` 一个模板被**八张**卡实例化，每张测的粒径不同，字段名也不一样。
			 * 照抄 `dash-co2-pm.vue` 的 `setDataKey()`：
			 *
			 *   9 → pm25_*   10 → pm10_*   52 → pm1_*   53 → pm4_*
			 *   13 → ch1 … 16 → ch4（多通道 PM2.5，字段带通道后缀，四张手写表）
			 *
			 * 每张卡只有**一个粒径**：AQI / 24h 均值 / 当前值 / 1h 极值 / 当日极值全挂在这一个上。
			 * 以前这里硬写 `pm25_*`，除 9 号以外的卡 `present` 一条都不命中 → **整块消失**
			 * （真机的 52 / 10 就是这样没的）。
			 *
			 * 9 号组合卡有些响应里还带一个 `pm10_co2`，但 `dash-co2-pm.vue` 的 9 号分支
			 * （`pm25Key`）**不画 PM10**：dashboard 上这张卡没有这条读数，小组件也不该有。
			 * （以前这里多挂了一条 optional 的 `pm10` 读数，设置页就凭空多出个 "PM10" 选项）
			 */
			fieldsByCardId: {
				'9': {
					aqi: 'pm25_real_time_aqi_co2',
					aqi24: 'pm25_aqi_co2',
					current: 'pm25_co2',
					max1h: 'max_1h_pm25_co2',
					maxDay: 'max_daily_pm25_co2'
				},
				'10': {
					aqi: 'pm10_real_time_aqi_co2',
					aqi24: 'pm10_aqi_co2',
					current: 'pm10_co2',
					max1h: 'max_1h_pm10_co2',
					maxDay: 'max_daily_pm10_co2'
				},
				'52': {
					aqi: 'pm1_real_time_aqi_co2',
					aqi24: 'pm1_aqi_co2',
					current: 'pm1_co2',
					max1h: 'max_1h_pm1_co2',
					maxDay: 'max_daily_pm1_co2'
				},
				'53': {
					aqi: 'pm4_real_time_aqi_co2',
					aqi24: 'pm4_aqi_co2',
					current: 'pm4_co2',
					max1h: 'max_1h_pm4_co2',
					maxDay: 'max_daily_pm4_co2'
				},
				'13': {
					aqi: 'real_time_aqi_ch1',
					aqi24: 'aqi_ch1',
					current: 'pm25_ch1',
					max1h: 'max_1h_pm25_ch1',
					maxDay: 'max_daily_pm25_ch1'
				},
				'14': {
					aqi: 'real_time_aqi_ch2',
					aqi24: 'aqi_ch2',
					current: 'pm25_ch2',
					max1h: 'max_1h_pm25_ch2',
					maxDay: 'max_daily_pm25_ch2'
				},
				'15': {
					aqi: 'real_time_aqi_ch3',
					aqi24: 'aqi_ch3',
					current: 'pm25_ch3',
					max1h: 'max_1h_pm25_ch3',
					maxDay: 'max_daily_pm25_ch3'
				},
				'16': {
					aqi: 'real_time_aqi_ch4',
					aqi24: 'aqi_ch4',
					current: 'pm25_ch4',
					max1h: 'max_1h_pm25_ch4',
					maxDay: 'max_daily_pm25_ch4'
				}
			},
			/**
			 * 二选一：有 AQI 就出 AQI 打头，没有才用 PM 当前值打头。
			 * 两条读数的 key 不一样，所以用 variants 表达；极值都取
			 * `max_daily_<field>`（dashboard 没给最小），所以都是单向语义。
			 *
			 * **两条读数都用同一个图标（glyph airQuality）**：以前 AQI 用 gauge（仪表盘）、
			 * PM2.5 用 glyph airQuality，AQI 值时有时无（后端这段没给 / 还没算出来），
			 * 主读数在两条间来回切，瓦片右上角的图标就跟着「仪表盘 ↔ 空气质量」反复跳。
			 * 图标是模块的身份，不该随数据在不在变。
			 */
			variants: [
				{
					when: ['aqi'],
					readings: [
						{
							key: 'aqi',
							slot: 'aqi',
							label: 'aqi',
							accent: 'sun',
							digits: 0,
							unitText: 'AQI',
							visual: { kind: 'glyph', icon: 'airQuality' },
							peak: { hours: 24, min: false }
						},
						{ key: 'pm25', slot: 'current', label: 'pm25', digits: 0, unitText: 'µg/m³', peak: { hours: 24, min: false } }
					]
				},
				{
					when: ['current'],
					readings: [
						{
							key: 'pm25',
							slot: 'current',
							label: 'pm25',
							accent: 'sun',
							digits: 0,
							unitText: 'µg/m³',
							visual: { kind: 'glyph', icon: 'airQuality' },
							peak: { hours: 24, min: false }
						}
					]
				}
			]
		},

		'co2-temp-humi': {
			module: 'co2TempHumi',
			status: 'ready',
			icon: 'temperature',
			accent: 'temp',
			present: ['tf_co2', 'humi_co2'],
			series: 'tf_co2',
			readings: [
				{
					key: 'temperature',
					field: 'tf_co2',
					label: 'temperature',
					accent: 'temp',
					visual: { kind: 'glyph', icon: 'temperature' },
					delta: { hours: 1 },
					peak: { hours: 24, min: true }
				},
				{
					key: 'humidity',
					field: 'humi_co2',
					label: 'humidity',
					accent: 'water',
					visual: { kind: 'ring', icon: 'humidity', fill: 'raw' },
					peak: { hours: 24, min: true }
				}
			]
		},

		lightning: {
			module: 'lightning',
			status: 'ready',
			icon: 'bolt',
			accent: 'sun',
			present: ['lightning_num'],
			series: null,
			readings: [
				{
					key: 'strikes',
					field: 'lightning_num', // 次数（不是距离）
					label: 'strikes',
					accent: 'sun',
					digits: 0,
					unitText: '',
					visual: { kind: 'glyph', icon: 'bolt' }
				},
				// 距离带 time，是闪电卡左栏的主角
				{ key: 'closest', field: 'lightning', label: 'closest', digits: 0, unitText: 'km' },
				// { key: 'last1h', field: 'min_1h_lightning', label: 'last1h', digits: 0 },
				// { key: 'today', field: 'min_daily_lightning', label: 'today', digits: 0 }
			]
		},

		battery: {
			/**
			 * **不展示，后续再拓展。**
			 *
			 * 别的卡是 `data = { 信封key: {value, unit, title} }`，电池卡是
			 * `data = { low_des_key, normal_des_key, offline_des_key, data: [ ... ] }` ——
			 * 一个**电池列表**，每项 `{ title, batt_type: Normal|Low|Offline, value, unit, value_type }`，
			 * 组件按状态分三组渲染（见 `components/dash-battery`）。
			 *
			 * 一张卡可能是 N 块电池，「一块电池一条读数」讲不通，所以先不做：
			 * `module: null` → 这张卡对小组件来说等于「认不出」，过滤时原样保留但不渲染。
			 * 将来要拓展时定两件事：桌面上显示哪块（最差的一块 / 第一块 / 展开成 battery1..N），
			 * 以及能不能复用多通道那套 `{module}{channel}` 命名。
			 */
			module: null,
			status: 'planned',
			shape: 'list'
		},

		// -------------------------------------------------------------------
		// 多通道：一个模板 = 一串 id，读数声明里字段写 `{ch}`，构建时按卡片通道展开。
		// 通道号来自 `componentRanges`（见顶部），一个模板占多段 id 时用 `firstChannel`
		// 接着排 —— soil 的 62–69 就是 9–16。接入步骤见
		// `native/docs/WIDGET-MULTICHANNEL.md`。
		// -------------------------------------------------------------------

		leak: { module: null, status: 'planned', channels: 1 },
		/**
		 * 多通道温湿度（id 17–24，一卡一路）。
		 *
		 * 字段名带通道号：`temp{ch}f` / `humidity{ch}`。`{ch}` 由构建器按卡片 id 展开
		 * （`channelOfId`，1-based），规则表这一份就能套所有通道。
		 *
		 * 极值不用另写：`peak` 的约定是 `max_daily_<field>` / `min_daily_<field>`，
		 * 展开后正好是 `max_daily_temp3f` / `max_daily_humidity3`，跟 dashboard 一致。
		 */
		'temp-humi': {
			module: 'temp-humi',
			status: 'ready',
			icon: 'tempHumi',
			accent: 'temp',
			present: ['temp{ch}f', 'humidity{ch}'],
			series: 'temp{ch}f',
			readings: [
				{
					key: 'temperature',
					field: 'temp{ch}f',
					label: 'temperature',
					accent: 'temp',
					visual: { kind: 'glyph', icon: 'temperature' },
					peak: { hours: 24, min: true }
				},
				{
					key: 'humidity',
					field: 'humidity{ch}',
					label: 'humidity',
					accent: 'water',
					visual: { kind: 'ring', icon: 'humidity', fill: 'raw' },
					peak: { hours: 24, min: true }
				}
			]
		},
		/**
		 * 多通道土壤（id 25–32 = 通道 1–8，62–69 = 通道 9–16）。
		 *
		 * 主读数土壤含水率（0~100 → ring），副读数 `soilad{ch}`（盐分/肥力，dashboard 带 des_key）。
		 * 极值只有含水率有；`soilad` 是辅助量，没有日极值信封。
		 */
		soil: {
			module: 'soil',
			status: 'ready',
			icon: 'soil',
			accent: 'water',
			present: ['soilmoisture{ch}'],
			series: 'soilmoisture{ch}',
			readings: [
				{
					key: 'moisture',
					field: 'soilmoisture{ch}',
					label: 'moisture',
					accent: 'water',
					unit: 'humidity',
					visual: { kind: 'ring', icon: 'soil', fill: 'raw' },
					peak: { hours: 24, min: true }
				},
				{ key: 'soilad', field: 'soilad{ch}', label: 'soilad', accent: 'water' }
			]
		},

		/** 多通道温度（id 33–40）：一条读数，同温度模块的待遇 */
		'temp-ch': {
			module: 'temp-ch',
			status: 'ready',
			icon: 'temperature',
			accent: 'temp',
			present: ['tf_ch{ch}'],
			series: 'tf_ch{ch}',
			readings: [
				{
					key: 'temperature',
					field: 'tf_ch{ch}',
					label: 'temperature',
					accent: 'temp',
					unit: 'temperature',
					visual: { kind: 'glyph', icon: 'temperature' },
					peak: { hours: 24, min: true }
				}
			]
		},

		/** 多通道叶面湿度（id 41–48）：0~100 的百分量，走 ring */
		'leaf-ch': {
			module: 'leaf-ch',
			status: 'ready',
			icon: 'leaf',
			accent: 'water',
			present: ['leafwetness_ch{ch}'],
			series: 'leafwetness_ch{ch}',
			readings: [
				{
					key: 'leafwetness',
					field: 'leafwetness_ch{ch}',
					label: 'leafwetness',
					accent: 'water',
					unit: 'humidity',
					visual: { kind: 'ring', icon: 'leaf', fill: 'raw' },
					peak: { hours: 24, min: true }
				}
			]
		},

		/**
		 * 多通道漏水（id 70–73），一卡四路里的第 N 路。
		 *
		 * 四条读数都带 `{ch}`：`depth_ch{ch}` 漏水深度（**主读数**）、`air_ch{ch}` **空气高度**（mm，
		 * 水位到探头之间的空气层，不是空气温度）、`ldsheat_ch{ch}` 加热状态、
		 * `peak_ch{ch}` 峰值状态（dashboard 按 `color` 分级上色，值是一段文本）。
		 *
		 * **顺序就是主次**：这块卡的身份是「漏水」，所以深度打头 —— 瓦片右上角画的是
		 * 主读数的图标，把空气温度放第一位会让漏水模块挂一个温度计图标。
		 * 极值只有空气温度有（`max/min_daily_air_ch`），深度没有日极值信封。
		 *
		 * `depth` 节点里还带一个后端算好的 `ratio`，`lds-img` 拿它画水位图 ——
		 * 那是「画的事」，小组件的 visual 只认声明 + value，这里用线描图标代替。
		 */
		lds: {
			module: 'lds',
			status: 'ready',
			icon: 'waterLevel',
			accent: 'water',
			present: ['air_ch{ch}', 'depth_ch{ch}'],
			series: 'depth_ch{ch}',
			readings: [
				{
					key: 'depth',
					field: 'depth_ch{ch}',
					label: 'depth',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterLevel' }
				},
				{
					key: 'air',
					field: 'air_ch{ch}',
					label: 'air',
					accent: 'water',
					// 空气高度（mm）：跟深度是同一种量纲，所以也用同一枚图标 ——
					// 这条一旦顶成主读数，瓦片右上角仍然是「水位」而不是温度计
					visual: { kind: 'glyph', icon: 'waterLevel' },
					peak: { hours: 24, min: true }
				},
				// { key: 'ldsheat', field: 'ldsheat_ch{ch}', label: 'ldsheat', accent: 'water' },
				{ key: 'peak', field: 'peak_ch{ch}', label: 'peak', accent: 'water' }
			]
		},

		/**
		 * 多通道土壤 EC（id 76–91，16 路）：湿度 / 电导率 / 温度三条并列。
		 *
		 * dashboard 上还有 `soil_ec_ad{ch}` / `soil_ec_hum_ad{ch}`，但模板里是注释掉的
		 * （不显示），所以不接 —— 别把看不见的字段搬进 payload。
		 */
		soilEC: {
			module: 'soilEC',
			status: 'ready',
			icon: 'soil',
			accent: 'water',
			present: ['soil_ec_hum{ch}', 'soil_ec{ch}'],
			series: 'soil_ec_hum{ch}',
			readings: [
				{
					key: 'humidity',
					field: 'soil_ec_hum{ch}',
					label: 'humidity',
					accent: 'water',
					unit: 'humidity',
					visual: { kind: 'ring', icon: 'soil', fill: 'raw' },
					peak: { hours: 24, min: true }
				},
				{
					key: 'ec',
					field: 'soil_ec{ch}',
					label: 'ec',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'soil' },
					peak: { hours: 24, min: true }
				},
				{
					key: 'temperature',
					field: 'soil_ec_temp{ch}',
					label: 'temperature',
					accent: 'temp',
					unit: 'temperature',
					visual: { kind: 'glyph', icon: 'temperature' },
					peak: { hours: 24, min: true }
				}
			]
		},

		/**
		 * 暑热指数卡（id 75）：`wbgt` 主读数、`bgt` 黑球温度并列。
		 *
		 * 两个都有当日极值（`max/min_daily_wbgt`、`max/min_daily_bgt`）；
		 * `bgt` 还有 `<field>_increment`，走 `delta` 的约定直接对上。
		 * dashboard 上的 `wbgt.pic` / `color` / `direction`（危险等级）不进小组件：
		 * 那是分级配色，规则表里没有「按等级换色」这一层，等 `state` 槽扩了再说。
		 */
		bgt: {
			module: 'bgt',
			status: 'ready',
			icon: 'wbgt',
			accent: 'temp',
			present: ['wbgt', 'bgt'],
			series: 'bgt',
			readings: [
				{
					key: 'wbgt',
					field: 'wbgt',
					label: 'wbgt',
					accent: 'temp',
					unit: 'temperature',
					digits: 1,
					// 专用图标：球泡温度计 + 热辐射弧。以前借 sun，看着像温度计被改过
					visual: { kind: 'glyph', icon: 'wbgt' },
					peak: { hours: 24, min: true }
				},
				{
					key: 'bgt',
					field: 'bgt',
					label: 'bgt',
					accent: 'temp',
					unit: 'temperature',
					digits: 1,
					visual: { kind: 'glyph', icon: 'temperature' },
					delta: { hours: 1 },
					peak: { hours: 24, min: true }
				}
			]
		},

		/**
		 * 水质卡（id 92，WQT01）：八条并列读数。
		 *
		 * 字段和顺序照抄 `components/dash-wqt/dash-wqt.vue` 的渲染顺序 —— 状态行
		 * `wqt_st` 打头，然后 EC / TDS、COD / TOC 两对，再是浊度、CO₂、温度。
		 * 读数名（信封的 `title`）和单位（信封的 `unit`）都由接口给，规则表不编文案。
		 *
		 * `wqt_st` 是状态节点（`{ title, value, des_key }`），值可能是文本 —— 跟 wb64
		 * 的 `rain_level` 一样直通 `value`，不做数值格式化；它没有单位，`unit` 留空。
		 *
		 * 曲线取 EC（`wqt_ec`）：这张卡里最像趋势的量。没上报历史时构建器自己会按读数
		 * 顺序往下找有序列的那条（`seriesOfModule` 的既有行为）。
		 * 极值 / 变化量不声明：dashboard 这张卡不画它们，别把看不见的字段搬进 payload。
		 */
		wqt: {
			module: 'wqt',
			status: 'ready',
			icon: 'waterQuality',
			accent: 'water',
			present: ['wqt_st', 'wqt_ec', 'wqt_tds', 'wqt_cod', 'wqt_toc', 'wqt_turb', 'wqt_co2', 'wqt_temp'],
			series: 'wqt_ec',
			readings: [
				{
					key: 'st',
					field: 'wqt_st',
					label: 'status',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterQuality' }
				},
				{
					key: 'ec',
					field: 'wqt_ec',
					label: 'ec',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterLevel' }
				},
				{
					key: 'tds',
					field: 'wqt_tds',
					label: 'tds',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterLevel' }
				},
				{
					key: 'cod',
					field: 'wqt_cod',
					label: 'cod',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterQuality' }
				},
				{
					key: 'toc',
					field: 'wqt_toc',
					label: 'toc',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterQuality' }
				},
				{
					key: 'turb',
					field: 'wqt_turb',
					label: 'turbidity',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'waterQuality' }
				},
				{
					key: 'co2',
					field: 'wqt_co2',
					label: 'co2',
					accent: 'water',
					visual: { kind: 'glyph', icon: 'airQuality' }
				},
				{
					key: 'temp',
					field: 'wqt_temp',
					label: 'temperature',
					accent: 'temp',
					visual: { kind: 'glyph', icon: 'temperature' }
				}
			]
		},

		/**
		 * 干湿状态卡（id 93）：`rain_level.value` 是 0 / 1，`-` 表示离线。
		 *
		 * 上屏的**不是那个数字**，而是同一个节点里的 `direction`（后端已经按用户语言
		 * 写成 Dry / Wet）—— 所以这条读数用 `textField` 取子字段，走文本。
		 * 数值是 `-` 时也照收（`cellOf` 只把空串当缺测），照旧上屏 `direction` 文本。
		 *
		 * 右上角的水滴「有雨才画」：`stateSlot` + `stateWhen: ['1']`（1 = 正在下雨）。
		 * 干燥时 state 为 null，两端留空 —— 跟雨量主读数同一条规则。
		 */
		wb64: {
			module: 'rainLevel',
			status: 'ready',
			icon: 'rainfall',
			accent: 'water',
			present: ['rain_level'],
			series: null,
			readings: [
				{
					key: 'rain_level',
					field: 'rain_level',
					label: 'rain_level',
					accent: 'water',
					textField: 'direction',
					stateSlot: true,
					stateWhen: ['1'],
					visual: { kind: 'glyph', icon: 'rainfall' }
				}
			]
		},

		/**
		 * 系统状态卡（id 74，`heap` / `runt`）。
		 *
		 * **不做。** 这两个是 App 自己的调试指标（堆内存、运行时长），不是气象读数；
		 * 放到桌面小组件上没有意义，也不该出现在「可添加的模块」里。
		 * 登记在这里是为了让 `filterDashboard` 认得这张卡、原样保留（认不出也不误杀），
		 * 但它永远不出模块。
		 */
		status: { module: null, status: 'planned' },
		'water-controller': { module: null, status: 'planned', iot: true },
		'switch-controller': { module: null, status: 'planned', iot: true }
	}
}

// ---------------------------------------------------------------------------
// 查询：id → 组件 → 模块
// ---------------------------------------------------------------------------

/**
 * dashboard 组件 id → 组件类型。
 * 认不出返回空串（新组件 / 没 id），调用方应当**保留**那张卡片。
 * @returns {string}
 */
export function componentOfId(id) {
	const key = String(id == null ? '' : id)
	if (!key) return ''
	if (WIDGET_SPEC.componentIds[key]) return WIDGET_SPEC.componentIds[key]
	const n = Number(key)
	if (!isFinite(n)) return ''
	for (let i = 0; i < WIDGET_SPEC.componentRanges.length; i++) {
		const range = WIDGET_SPEC.componentRanges[i]
		if (n >= range.from && n <= range.to) return range.component
	}
	return ''
}

/**
 * 多通道卡片 → 通道号（**1-based**）。
 *
 * 只在 `componentRanges` 的区间里生效：17–24 → 1..8，76–91 → 1..16。
 * 不在任何区间（单通道组件）返回 1 —— 规则表里不带 `{ch}` 的字段不受影响。
 *
 * `firstChannel` 让一个模板能占两段 id 还接着编号：soil 的 62–69 是 9–16。
 * 段内起算点只有这一个来源，别再在别处硬抄一张 `{17:1, 62:9}` 的表。
 */
export function channelOfId(id) {
	const n = Number(id)
	if (!isFinite(n)) return 1
	for (let i = 0; i < WIDGET_SPEC.componentRanges.length; i++) {
		const range = WIDGET_SPEC.componentRanges[i]
		if (n >= range.from && n <= range.to) return n - range.from + (range.firstChannel || 1)
	}
	return 1
}

/** 这个 id 认得模板、而且模板是 `ready` —— 也就是「能出模块」。配置校验只认这一条 */
export function isReadyComponentId(id) {
	const entry = WIDGET_SPEC.components[componentOfId(id)]
	return !!(entry && entry.status === 'ready')
}

/**
 * 所有能出模块的**卡片 id**（不是语义名）。
 *
 * 多通道一个模板对应一串 id，所以这里要展开 `componentRanges`。
 * 用途：`normalizeModules` 校验、设置页「可添加」的全集。
 */
export function readyComponentIds() {
	const out = []
	const push = (id) => {
		const key = String(id)
		if (out.indexOf(key) < 0) out.push(key)
	}
	Object.keys(WIDGET_SPEC.componentIds).forEach((id) => {
		if (isReadyComponentId(id)) push(id)
	})
	WIDGET_SPEC.componentRanges.forEach((range) => {
		const entry = WIDGET_SPEC.components[range.component]
		if (!entry || entry.status !== 'ready') return
		for (let n = range.from; n <= range.to; n++) push(n)
	})
	return out
}

/**
 * 组件类型 → 模块 key 列表。
 * 空数组 = 这个组件还没有对应的小组件模块（`status: 'planned'`），或者压根不认识。
 * @returns {string[]}
 */
export function modulesOfComponent(component) {
	const entry = WIDGET_SPEC.components[component]
	if (!entry) return []
	if (entry.modules) return entry.modules.slice()
	return entry.module ? [entry.module] : []
}

/**
 * dashboard 组件 id → 模块 key 列表。
 * @returns {string[]} 空数组 = 认不出，调用方应当保留卡片
 */
export function modulesOfDashId(id) {
	return modulesOfComponent(componentOfId(id))
}