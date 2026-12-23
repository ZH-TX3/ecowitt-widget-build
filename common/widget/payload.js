/**
 * 组装侧 —— 设计 token + 兜底格式化 + 布局决策 + 整份 payload
 *
 * 合并自 `design.js` + `format.js` + `plan.js` + `payload.js`，自下而上四段：
 *
 *   1. 视觉规格  TOKENS / TYPE / SHAPE / GEOMETRY / ICONS / WIDGET_CANVAS
 *               对应 `native/docs/DESIGN-SPEC-v4.md`，改数字等于改设计稿
 *   2. 格式化    DEFAULT_UNITS / numberText / timeText / axisText —— 只留兜底：
 *               生产链路的数值与单位是 dashboard 直通的，这里只服务派生值、样例和时间
 *   3. 布局      planLarge()：large 几列、每块多高、每块几行明细
 *               三处实现必须同构（设计稿原型 / 本文件 / Swift + Kotlin）
 *   4. 组装      buildWidgetPayloadV4()：modules + token 段 → 一份 JSON（含 status / axis / footer）
 *
 * 契约：文案 / 单位 / 数字都是**格式化好的字符串**，原生不做换算、不做翻译；布局骨架
 * 画死在原生里。所以「改色改字不发版，改结构才重打基座」。文案本身在应用语言包
 *
 * 找东西：颜色 / 字号 / 图标 → 第 1 段；数值格式 → 第 2 段；铺格子 → 第 3 段；
 * buildWidgetPayloadV4 / modulesOf / 状态位 → 第 4 段。
 */

import {
	WIDGET_SPEC,
	channelOfId
} from './spec/widget-spec.js'
import {
	buildModules,
	rewriteIdentity,
	dashboardModuleKey,
	dashboardReadingKey,
	semanticModuleKeyOf,
	specEntryOf,
	expandChannel,
	seriesOfField,
	parseNumberText
} from './build.js'

// ---------------------------------------------------------------------------
// 原 design.js —— 视觉规格：token / 图标 / 形状预算
// ---------------------------------------------------------------------------
/**
 * 小组件视觉规格 v4 —— 唯一事实来源
 *
 * 对应 `native/docs/DESIGN-SPEC-v4.md`，可运行原型是 `docx/Ecowitt-Widgets-v4.html`。
 * 改这里的数字等于改设计稿；改完跑 `npm test`，其中一条会校验规范文档与本文件是否同步。
 *
 * 三层，谁都不许越界：
 *   1. token    —— 本文件（颜色 / 字号 / 形状 / 图标路径）
 *   2. primitive —— 原生各自实现（.head / .value / .row-line / .well）
 *   3. layout   —— 原生各自实现（small / medium / large 的骨架）
 *
 * payload 只带 token 与数据，骨架画死在原生里。所以「改色改字不发版，改结构才重打基座」。
 */

/** 三档几何（pt），HTML 的 Geometry 下拉。仅预览与文档用，真机尺寸由系统给 */
export const GEOMETRY = {
	compact: {
		small: 155,
		wide: 329,
		large: 345
	},
	standard: {
		small: 170,
		wide: 364,
		large: 382
	},
	roomy: {
		small: 180,
		wide: 382,
		large: 402
	}
}

/**
 * 颜色三类，互不越界：
 *   模块身份色  temp / water / wind / pressure / sun —— 块标题、块内图标、状态、曲线
 *   语义状态色  up / down / danger / ok —— 涨跌、极值、告警
 *   主题基础色  bg / ink / muted / well / border —— 卡底、正文、次级文字、well 块、分隔线
 *
 * light 的 temp/water 等值来自设计稿；up/down 取自 App 的 .orange-color / .blue-color，
 * 且深浅色下**不变**（语义色不随主题漂移）。
 */
export const TOKENS = {
	light: {
		bg: '#ffffff',
		ink: '#0f172a',
		muted: '#526276',
		well: '#eef2f7',
		border: '#dce3eb',
		temp: '#c2570a',
		water: '#0875a4',
		wind: '#08775a',
		pressure: '#7044b7',
		sun: '#95600a',
		up: '#ed7839',
		down: '#09a8e6',
		danger: '#dd524d',
		ok: '#26d800'
	},
	dark: {
		bg: '#141a23',
		ink: '#f1f5f9',
		muted: '#a3b1c3',
		well: '#202a37',
		border: '#303e50',
		temp: '#fb923c',
		water: '#38bdf8',
		wind: '#34d399',
		pressure: '#a78bfa',
		sun: '#fbbf24',
		up: '#ed7839',
		down: '#09a8e6',
		danger: '#dd524d',
		ok: '#26d800'
	}
}

/** 模块身份色槽位。payload 里模块/读数只带槽位名，不带宽色值 */
export const ACCENT_SLOTS = ['temp', 'water', 'wind', 'pressure', 'sun']

/** 语义状态色槽位 */
export const SEMANTIC_SLOTS = ['up', 'down', 'danger', 'ok']

/**
 * 间距刻度，唯一一套。
 * 卡片内部所有 gap / padding / margin 只用这六档或 SHAPE.layout，写死 px 即违规。
 * 例外：边框 1px、视觉件描边、刻度偏移这类「几何」，它们跟视觉件尺寸走。
 */
export const SPACING = {
	1: 2,
	2: 4,
	3: 6,
	4: 8,
	5: 10,
	6: 12
}

/**
 * 字号表（pt / dp），**全部偶数** —— 奇数在 @2x / @3x 会落到半像素，字重和描边发虚。
 * valuePressure 用于四位数值（气压、CO₂），小卡与 主模块 自动降档。
 */
export const TYPE = {
	small: {
		name: 10,
		value: 34,
		valuePressure: 28,
		unit: 10,
		support: 10,
		footer: 8
	},
	medium: {
		name: 10,
		value: 32,
		valuePressure: 26,
		unit: 10,
		state: 8,
		caption: 8,
		axis: 8,
		footer: 8
	},
	large: {
		brand: 12,
		station: 10,
		state: 8,
		metricTitle: 10,
		outdoorValue: 38,
		sideValue: 14,
		wellValue: 22,
		barometerValue: 22,
		lowerValue: 16,
		detail: 8,
		footer: 8,
		compassTick: 6
	}
}

/**
 * 形状。视觉件尺寸属于「形状」不属于字号，两档：
 *   viz   默认档（small 卡、主模块）
 *   vizXs 紧凑档（瓦片、medium 左栏）
 * layout 是块内边距与视觉件内部几何，一并取偶。
 */
export const SHAPE = {
	cardRadius: 24,
	cardPadding: 12,
	cardGap: 4,
	cardGapLarge: 6,
	wellRadius: 14,
	chipSize: 22,
	chipRadius: 6,
	viz: {
		compass: 48,
		ring: 34,
		gauge: 58,
		uvbar: 64,
		barsH: 22,
		sun: 26,
		glyphW: 26,
		glyphH: 26,
		batteryH: 12
	},
	vizXs: {
		// 瓦片签名档（large 的格子头右边那个小图）。这里是**整行头部的高度**，
		// 所以每个值都不能比标题行高（约 14px）大太多：`align-items: center` 会把
		// 模块名和数值整体往下顶。
		// compass 原本是 26（照搬 viz 档的比例），结果 wind 是唯一用 dial 的模块，
		// 它的格子头被撑到 26px，名字和数字都比别人低 12px —— 对齐到 sun 的 16。
		compass: 16,
		ring: 20,
		gauge: 30,
		uvbar: 40,
		barsH: 14,
		sun: 16,
		glyphW: 14,
		glyphH: 14,
		batteryH: 10
	},
	layout: {
		tilePad: 8,
		tilePadTight: 6,
		lineGap: 2,
		blockGap: 4,
		ringInset: 4,
		cellW: 2,
		cellGap: 2,
		ringIco: 14,
		/**
		 * 环内图标（紧凑档）。原本是 8 —— 环本身 20dp，8dp 的 `leaf` / `soil`
		 * 这种细线图形在实机上糊成一团，看着像「没画」。
		 * 12 是环内直径（20 − 2×2 描边 = 16）里还能留出 2dp 空隙的上限（token 段要求偶数）。
		 */
		ringIcoXs: 12
	},
	/**
	 * medium 左栏的宽度上限（百分比）。**只给 Android 用**：
	 * RemoteViews 的 TextView 必须自己 setMaxWidth 兜底，否则某条长文案能把曲线挤没。
	 * iOS 不读它 —— SwiftUI 的 HStack 会先给文字栏理想宽度、剩下的全给 maxWidth: .infinity 的曲线栏，
	 * 再套 maxWidth 反而变成「定宽框」：框窄了压字，框宽了中间空一片（主模块 从来没这问题，就是因为它不套）。
	 */
	mediumLeftMax: 50,
	/**
	 * 卡片自己的外边距，按平台分开 —— 这是「一条规则两个值」的唯一地方。
	 * iOS：WidgetKit 已经给了 16pt content margin，我们再加就把 medium 挤爆，所以是 0。
	 * Android：RemoteViews 没有系统边距，必须自己加，等于设计稿的 cardPadding。
	 * 调它只改 payload，不用重打基座。
	 */
	inset: {
		ios: 0,
		android: 12
	}
}

/**
 * 趋势窗口固定 24 小时。
 * v3 有「1H / 6H / 24H / 7D」切换，v4 把它砍了：卡片上没有时间范围筛选，
 * medium 与 主模块 的曲线永远画最近 24 小时，底栏写死 Last 24h。
 * 这样 payload 少一个可变维度，两端的布局预算也不用跟着范围变。
 *
 * **声明在 CHART 之前**：`chart.domainMs` 就是按它算的，模块级求值顺序不能颠倒。
 */
export const WIDGET_RANGE_HOURS = 24

/**
 * 曲线几何（medium / 主模块 共用）。三端同一套：网格按可视高度的比例定位，
 * 线宽 / 圆点 / 虚线 / 取景留白都是可调项 —— 改这里等于改 JSON，不用重打基座。
 */
export const CHART = {
	/** 两条网格线的 y 位置，占可视高度的比例（设计稿 20/76 与 48/76） */
	gridRatios: [20 / 76, 48 / 76],
	lineW: 2,
	gridW: 0.5,
	dotR: 2.6,
	dash: [2, 4],
	/** 采样区左右 / 上下留白（px） */
	padX: 4,
	padY: 8,
	/** 值域取景：上下各留 18% 的跨度，最少留 0.6 个单位，避免平线贴边 */
	padRatio: 0.18,
	minPad: 0.6,
	/**
	 * 曲线的 **x 轴跨度（毫秒）**：右端锚在 `payload.observedAt`，左端 = 锚点 - 这个值。
	 *
	 * 以前两端都拿「曲线自己的最早/最晚时间」当 x 范围 —— 设备刚开机只传了几小时数据时，
	 * 那几小时被拉满整个图宽，底下刻度却写着 24 小时，看着就是「数据跟时间轴不对应」。
	 * 有了这个值，点按**时间**落位：还没数据的时段就是空白，跟刻度对得上。
	 *
	 * 窗口长度归 payload（改窗口不用重打基座）；锚点用 `observedAt`，数据段合并时跟着刷新。
	 */
	domainMs: WIDGET_RANGE_HOURS * 3600 * 1000,
	/** 少于这么多点就不画曲线，走空图分支 */
	minPoints: 2
}

/**
 * 字缩系数（对应 iOS 的 minimumScaleFactor；1 = 不缩）。
 * 调小能让长文案挤进一行，代价是字变矮。Android 的自动字缩另算（shape.fontScale）。
 * meta 是「变化量 + 极值」那行：它没有字缩的话放不下就直接砍成 …，
 * 所以这档的意义是「先缩，缩到 0.8 还不行才截断」。
 */
export const TEXT_SHRINK = {
	value: 0.55,
	tileValue: 0.6,
	attach: 0.8,
	footer: 0.8,
	meta: 0.8
}

/**
 * 设计画布（px）。只表示三个尺寸之间的比例关系，**不是真机 pt**。
 * 容器给宽度，卡片按画布 1:1 画完再 scale —— 这是外壳与画布两个域之间唯一的接口。
 */
export const WIDGET_CANVAS = {
	small: {
		w: 170,
		h: 170
	},
	medium: {
		w: 364,
		h: 170
	},
	large: {
		w: 364,
		h: 382
	}
}

/**
 * large 的布局预算（实测标定，改动必须重新量，且要同步 DESIGN-SPEC-v4 第 5 节）。
 *   budget     large 内容区可用高度（382 − padding − 站名行 − 间隙）
 *   zoneGap    分区之间的间距 = SHAPE.cardGapLarge
 *   mainCap     主模块 最多占半个大卡
 *   tileMin    瓦片行高底线，再小就压字
 *   mainMin     2 列装不下时 主模块 的底线，低于它就换 3 列
 */
export const LARGE_PLAN = {
	budget: 328,
	zoneGap: 6,
	mainCap: 164,
	tileMin: 48,
	mainMin: 88
}


/**
 * 全局字号系数。占位紧张时整卡文字统一缩放（0.9 = 缩一成，1.0 = 设计稿原值）。
 * 两端都读：iOS 乘进 typography，Android 乘进 textScale。
 * 改这个只改 payload，不用重打基座。
 */
export const FONT_SCALE = 1

/**
 * 明细行与同行摘要的显示策略（两端都读）。默认全关 —— 大卡只留数值/变化量/曲线，
 * 需要时把下面的值调大即可（两端一起生效）。
 *   mainRows   主模块 左栏最多几行明细（0 = 不显示）
 *   tileRows   瓦片最多几行明细（0 = 不显示）
 *   inline     瓦片数值行里是否带同行短摘要（Piezo rain 0.4 mm/h 那种）
 * 布局能放几行由 plan 决定，这里是「用户要看几行」的上限，实际取两者的较小值。
 */
export const DETAIL = {
	mainRows: 0,
	tileRows: 0,
	inline: false,
	/**
	 * medium 左栏的密度策略。medium 高度最紧，左栏就三行
	 * （数值 / 变化量+极值 / 附带项），塞不下时靠这三个开关让位。
	 * 默认值 = 设计稿原样（全显示），所以不改这里不会 alter 任何现有观感。
	 *   meta    变化量 + 极值这行画不画
	 *   attach  附带项（Humidity 62% / Absolute 1009.2）画不画
	 *   peaks   极值留几个：'both' 最大+最小（设计稿）| 'max' 只留最大 | 'none' 不留
	 */
	medium: {
		meta: true,
		attach: true,
		peaks: 'both'
	}
}

/**
 * 图标表：24×24 线描，stroke 1.6，圆头圆角。
 * 路径进 payload，两端各自描边渲染 —— 这样「加一个图标」不用重编基座，
 * 也不会出现「iOS 用 SF Symbol、Android 用 drawable，形状对不上」的老问题。
 */
export const ICONS = {
	temperature: 'M10 3a2 2 0 0 1 4 0v10a4 4 0 1 1-4 0Z M12 8v9',
	humidity: 'M12 2C9 7 5 10 5 14a7 7 0 0 0 14 0c0-4-4-7-7-12Z M9 16l6-6',
	// 暑热指数 WBGT：球泡温度计 + 右侧两条热辐射弧。
	// 跟 temperature 要一眼分得开 —— 以前借 sun（圆 + 八条射线）看着像温度计被改过
	wbgt: 'M7 3a2 2 0 0 1 4 0v8a4 4 0 1 1-4 0Z M9 8v7 M15.4 6.6a3 3 0 0 1 0 5 M18.6 4.2a7 7 0 0 1 0 9.8',
	// 温湿度一体：温度计 + 水滴（tempHumiN 通道模块与温湿度组合卡用）
	tempHumi: 'M4 4.6a2 2 0 0 1 4 0v8.2a4 4 0 1 1-4 0Z M6 8v7 M17.4 7.6c-1 1.8 -3.5 3.9 -3.5 6.3a3.5 3.5 0 0 0 7 0c0-2.4 -2.5-4.5 -3.5-6.3Z',
	// 土壤：盆 + 温度计式探头 + 水滴（土壤湿度 / 土壤盐分）
	soil: 'M1.2 14.4h5.4a5.4 5.4 0 0 0 10.8 0h5.4v6.4a1.7 1.7 0 0 1-1.7 1.7H2.9a1.7 1.7 0 0 1-1.7-1.7Z M9.6 10.8V5.7a2.3 2.3 0 0 1 4.6 0v5.1a3 3 0 1 1-4.6 0Z M11.9 6.3v6.2 M19.4 3.6c-.9 1.7 -3.1 3.8 -3.1 6a2.8 2.8 0 0 0 5.6 0c0-2.2 -2.2-4.3 -3.1-6Z',
	// 叶面：叶片 + 主脉 + 水滴（叶面湿润）
	leaf: 'M9.8 5.2c3 3.2 4.6 6.3 4.6 9.4 0 3.1 -2.1 5.4 -4.6 5.4 -2.9 0 -5 -2.5 -5 -5.7 0-3.3 2.1-6.2 5-9.1Z M9.8 7v11 M9.8 16.2c-1.5-.7 -2.7-1.9 -3.3-3.5 M18 11.2c-.8 1.3 -2.2 2.6 -2.2 3.9a2.2 2.2 0 0 0 4.4 0c0-1.3 -1.4-2.6 -2.2-3.9Z',
	// 水位：罐体 + 三条刻度 + 内部水位水滴（ldsN）
	waterLevel: 'M3.9 3.9a7.75 2 0 1 0 15.5 0a7.75 2 0 1 0-15.5 0Z M3.9 3.9v17.2a7.75 1.7 0 0 0 15.5 0V3.9 M5.2 10.4h2.4 M5.2 13.4h2.4 M5.2 16.4h2.4 M13.7 10c-1.2 2.2 -2.8 4.4 -2.8 5.2a2.8 2.8 0 0 0 5.6 0c0-1.7 -1.6-3.9 -2.8-5.2Z',
	// 漏水：警告三角 + 大小两滴水（leakN）
	leak: 'M10.4 3.6L1.6 18.9A1.9 1.9 0 0 0 3.3 21.7H20.7A1.9 1.9 0 0 0 22.4 18.9L13.6 3.6A1.9 1.9 0 0 0 10.4 3.6Z M9.3 13.2c-1.25 2.1 -2.3 3.9 -2.3 3.9a2.3 2.3 0 0 0 4.6 0c0-1.1 -1.05-2.9 -2.3-3.9Z M13.9 9.4c-.95 1.5 -1.9 2.7 -1.9 3.4a1.9 1.9 0 0 0 3.8 0c0-.7 -.95-1.9 -1.9-3.4Z',
	pressure: 'M4 19a9 9 0 1 1 16 0 M12 13l5-5 M6 16h12',
	wind: 'M3 8h12a3 3 0 1 0-3-3 M3 12h16a3 3 0 1 1-3 3 M3 16h5',
	// 水质：水滴 + 内嵌对勾（WQT01 多参数水质传感器）。
	// 水滴沿用 rainfall 的轮廓，区别是中间那道对勾 —— 跟 rainfall（纯雨滴）和
	// waterLevel（罐体 + 水位）在 8~12dp 上一眼分得开
	waterQuality: 'M12 2C9 7 6 11 6 15a6 6 0 0 0 12 0c0-4-3-8-6-13Z M9.6 14.4l1.7 1.7 3.2-3.7',
	rainfall: 'M12 2C9 7 6 11 6 15a6 6 0 0 0 12 0c0-4-3-8-6-13Z',
	sun: 'M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
	house: 'M3 11l9-8 9 8 M5 10v11h14V10 M10 21v-7h4v7',
	/**
	 * 室外：门框 + 向外的箭头（indoor 用 house，这一对别拆开改）。
	 *
	 * 原稿是 1024×1024 的**填充**图形（`Pictures/AI/app/outdoor.svg`），这里按语义
	 * 重画成 24 网格线稿 —— 两端都是 stroke 渲染，填充路径缩进来会变成双轮廓。
	 * 原图的右上斜切在 8~12dp 上糊成一团，已省略；left 边留开口，箭头从那里出去。
	 */
	outdoor: 'M11.5 4H21V20H11.5 M2.5 12H11.5 M2.5 12L6.5 8 M2.5 12L6.5 16',
	arrow: 'M12 2L21 21L12 16L3 21Z',
	/**
	 * 刷新（顺时针箭头）：组件顶栏那个手动刷新按钮用。
	 * 两段子路径：外圈圆弧 + 箭头头，跟其它图标一样只描边。
	 */
	refresh: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8 M21 3v5h-5',
	/**
	 * 转圈（缺口的圆环）：顶栏刷新按钮的「刷新中」状态（`fetch.refreshButton.busyIcon`）。
	 *
	 * 这段弧从正上方逆时针画 270°（缺口在右上），静态看就是个加载圈。
	 * iOS 的 widget 不能跑动画，点了刷新只能换成这个图标表达「正在刷新」；
	 * Android 那边换成系统 ProgressBar 真转圈，不用这个。
	 */
	spinner: 'M12 3a9 9 0 1 0 9 9',
	chart: 'M3 3v18h18 M6 15l5-5 4 3 6-8',
	/**
	 * 空气质量（CO₂ / PM 这类气体与颗粒物）。
	 *
	 * 上方两道气流 + 下方三颗大小不一的悬浮颗粒。跟 `wind` 要一眼分得开 ——
	 * wind 是三条长气流、一个点都没有。以前这两类卡借的是 `pressure`（气压表盘）
	 * 和 `chart`（折线图），卡片上看不出是测什么的。
	 * 命令只用 M/L/H/V/C/A/Z：Android 的 SVG 解析器不认 S/Q/T。
	 */
	airQuality: 'M3 7h9a2.5 2.5 0 1 0-2.5-2.5 M3 11h5 M11 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M18.5 14.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M19 20a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0',
	bolt: 'M13 2 5 13h6l-1 9 8-11h-6l1-9Z',
	maxOut: 'M5 4h14 M12 20V8 M12 8l-4.5 4.5 M12 8l4.5 4.5',
	minOut: 'M5 20h14 M12 4v12 M12 16l-4.5-4.5 M12 16l4.5-4.5'
}

/** 图标名白名单（测试与两端兜底都读它） */
export const ICON_KEYS = Object.keys(ICONS)

/** UV 光谱条的刻度色：物理常量，不随主题变 */
export const UV_SCALE = ['#19996f', '#d7a212', '#db7821', '#d34a57', '#9751b7']

/** 七种视觉件，与 DESIGN-SPEC-v4 第 6 节一一对应（bars 已下线：雨量改用 glyph） */
export const VISUAL_KINDS = ['glyph', 'ring', 'dial', 'gauge', 'uv', 'sun', 'battery']

/**
 * 五种可突出的读数（客户在设置页选的那一个）。
 * key 是读数 uid 的简写，uid 形如 `outdoor.temperature`。
 * 保留这层是因为 v3 的配置与设置页都按 parameter 存，换 uid 会牵动全部页面。
 */
export const PARAMETERS = {
	temperature: {
		accent: 'temp',
		icon: 'temperature',
		uid: 'outdoor.temperature',
		en: 'Temperature',
		zh: '温度'
	},
	humidity: {
		accent: 'water',
		icon: 'humidity',
		uid: 'outdoor.humidity',
		en: 'Humidity',
		zh: '湿度'
	},
	pressure: {
		accent: 'pressure',
		icon: 'pressure',
		uid: 'pressure.relative',
		en: 'Pressure',
		zh: '气压'
	},
	wind: {
		accent: 'wind',
		icon: 'wind',
		uid: 'wind.speed',
		en: 'Wind',
		zh: '风速'
	},
	rainfall: {
		accent: 'water',
		icon: 'rainfall',
		// 模块 key 是 `rain`（模板名），不是 v3 的 parameter 名 `rainfall`
		uid: 'rain.rate',
		en: 'Rainfall',
		zh: '雨量'
	}
}

/** 小组件固定 5 个可选项；large 是整站仪表盘，不走参数 */
export const PARAMETER_KEYS = ['temperature', 'humidity', 'pressure', 'wind', 'rainfall']

/** parameter → 突出读数 uid；认不出就退回第一个 */
export function featureUidOf(parameter) {
	const meta = PARAMETERS[parameter]
	return meta ? meta.uid : PARAMETERS.temperature.uid
}

/** 取某主题的完整色表（不带 accent：accent 由模块/读数自己覆盖） */
export function resolveTheme(appearance) {
	return {
		...TOKENS[appearance === 'light' ? 'light' : 'dark']
	}
}

/**
 * 字号归一：三档差异全部收敛在这里，primitive 只认通用名。
 * 原生拿到的是这张扁表（payload.typography），不是 TYPE 的分组结构。
 */
export function normalizeType(family) {
	const t = TYPE[family]
	if (family === 'small') {
		return {
			name: t.name,
			value: t.value,
			'value-sm': t.valuePressure,
			unit: t.unit,
			sub: t.support,
			foot: t.footer,
			caption: t.support,
			axis: t.support,
			state: t.support
		}
	}
	if (family === 'medium') {
		return {
			name: t.name,
			value: t.value,
			'value-sm': t.valuePressure,
			unit: t.unit,
			sub: t.state,
			foot: t.footer,
			caption: t.caption,
			axis: t.axis,
			state: t.state
		}
	}
	return {
		name: t.metricTitle,
		value: t.outdoorValue,
		'value-sm': t.barometerValue,
		unit: t.detail,
		sub: t.sideValue,
		foot: t.footer,
		caption: t.detail,
		axis: t.detail,
		state: t.state,
		brand: t.brand,
		station: t.station,
		title: t.metricTitle,
		side: t.sideValue,
		well: t.wellValue,
		baro: t.barometerValue,
		lower: t.lowerValue,
		detail: t.detail,
		tick: t.compassTick
	}
}

/** 三档归一后的字号表，整包进 payload */
export function typographyPayload() {
	return {
		small: normalizeType('small'),
		medium: normalizeType('medium'),
		large: normalizeType('large')
	}
}

/**
 * 参数名的多语言兜底表。
 *
 * 本地只备了 zh / en 两套：`lang/index.js` 里的 `de` / `it` 也只是 `en` 的别名，
 * 其他语言的翻译来自服务端语言包（`LANG_DATA` 在线 merge），不在这个表里。
 * 所以这里按**前缀**判中文，别用 `=== 'zh'` —— 传进来的是 `zh-cn` / `zh-TW` 也一样。
 */
export function parameterLabel(parameter, lang) {
	const meta = PARAMETERS[parameter]
	if (!meta) return ''
	return String(lang || '').toLowerCase().indexOf('zh') === 0 ? meta.zh : meta.en
}

// ---------------------------------------------------------------------------
// 原 format.js —— 数值 / 单位 / 时间文本兜底格式化
// ---------------------------------------------------------------------------
/**
 * 小组件数值/单位/时间格式化
 *
 * 规则从 Ecowitt-Widgets-v2.1.html 的 EcowittData 模块一比一移植。
 * 之所以放在 JS 而不是 Swift：格式化结果直接进 payload，
 * 改精度、改单位、改文案都不用重编 .appex。
 *
 * 这里**只留兜底格式化**：生产链路的数值和单位都是 dashboard 直通的（见
 * `common/widget/build.js`），只有派生值、样例数据和纯时间文本走到这里。
 * 以前还有 `FIELDS` / `unitOf`（参数 → 旧读数字段 + 单位文案），随那层改名一起删了。
 */

/** 默认单位制 */
export const DEFAULT_UNITS = {
	temperature: 'C', // C | F
	wind: 'km/h', // km/h | mph | m/s
	rain: 'mm', // mm | in
	pressure: 'hPa' // hPa | inHg
}

/** 每参数的小数位：湿度 0 位，inHg / inch 雨量 2 位，其余 1 位 */
function precisionOf(parameter, units = DEFAULT_UNITS) {
	if (parameter === 'humidity') return 0
	if (parameter === 'pressure' && units.pressure === 'inHg') return 2
	if (parameter === 'rainfall' && units.rain === 'in') return 2
	return 1
}

/**
 * 按位格式化，缺值返回破折号。
 *
 * **不做任何换算**：dashboard 返回的值已经是用户设置的单位，适配层是「值/单位直通」。
 * `units` 只用来决定小数位（inHg / 英寸雨量两位，湿度零位，其余一位）。
 */
export function numberText(value, parameter, units = DEFAULT_UNITS) {
	if (value == null || !isFinite(value)) return '—'
	return Number(value).toFixed(precisionOf(parameter, units))
}

/** HH:mm */
export function timeText(timestamp) {
	if (!timestamp) return ''
	const d = new Date(timestamp)
	const p = (n) => String(n).padStart(2, '0')
	return p(d.getHours()) + ':' + p(d.getMinutes())
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Mon D, HH:mm */
export function timeFullText(timestamp) {
	if (!timestamp) return ''
	const d = new Date(timestamp)
	const p = (n) => String(n).padStart(2, '0')
	return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** 时间轴刻度标签：7D 用 M/D，其余用 HH:mm */
export function axisText(timestamp, hours) {
	const d = new Date(timestamp)
	const p = (n) => String(n).padStart(2, '0')
	if (hours === 168) return MONTHS[d.getMonth()] + ' ' + d.getDate()
	return p(d.getHours()) + ':' + p(d.getMinutes())
}

/**
 * 曲线刻度的三段文字（起 / 中 / 末），**锚在采样时刻**上。
 *
 * 为什么单独需要这个出口：`axis` 属于 token 段，`mergeDataSegment` 的白名单里没有它
 * —— 原生自拉取时两端都会自己重算（`WidgetFetcher.axisLabels` / `refreshAxis`），
 * 但 App 内走 remote 写盘时没有那一步，刻度会停在上班次构建的时刻。
 *
 * 锚点用 `observedAt` 而不是 `Date.now()`：跟原生那两份实现对齐，
 * 三端算出来的刻度才是同一个（两者差几分钟，不影响 HH:mm）。
 *
 * @param {number} observedAt 毫秒时间戳；<= 0 时退回当前时刻
 * @returns {string[]} `[HH:mm, HH:mm, HH:mm]`
 */
export function axisLabelsOf(observedAt) {
	const anchor = Number(observedAt) > 0 ? Number(observedAt) : Date.now()
	const span = WIDGET_RANGE_HOURS * 3600 * 1000
	return [anchor - span, anchor - span / 2, anchor].map((ms) => axisText(ms, WIDGET_RANGE_HOURS))
}

// ---------------------------------------------------------------------------
// 原 plan.js —— large 铺格子的布局决策
// ---------------------------------------------------------------------------
/**
 * large 的布局决策 —— 纯函数，只算「几列、每块多高、每块几行明细」。
 *
 * 三处实现必须同构（DESIGN-SPEC-v4 第 5 节）：
 *   docx/Ecowitt-Widgets-v4.html  planLarge()     设计稿原型
 *   common/widget/payload.js      planLarge()     预览 / 设置页
 *   EcowittWidget/WidgetPlan.swift iOS             budget 由 GeometryReader 实测
 *   hybric.kt (Kotlin)            Android         budget 取 payload 的 shape.plan
 *
 * 改这里要同时改 Swift 与 Kotlin，并把实测值写回规范第 5 节的表。
 */

/** 明细行高度（字号 8 + 行距 2 + 余量），实测标定 */
const DETAIL_LINE = 13

/** 瓦片起始行高，逐档 4px 往下压 */
const TILE_START = 88

/**
 * @param {number} count     模块数（主模块 也算在里面）
 * @param {object} [options]
 * @param {number} [options.budget]  内容区可用高度；不给就用标定值
 * @returns {{mode:string, shown:number, hidden:number, mainH:number, tileH:number, cols:number, mainRows:number, tileRows:number, total:number}}
 */
export function planLarge(count, options = {}) {
	const budget = Math.max(80, options.budget || LARGE_PLAN.budget)
	const zoneGap = options.zoneGap || LARGE_PLAN.zoneGap
	const mainCap = options.mainCap || Math.floor(budget / 2)
	const tileMin = options.tileMin || LARGE_PLAN.tileMin
	const mainMin = options.mainMin || LARGE_PLAN.mainMin

	const plan = {
		mode: 'main',
		shown: 0,
		hidden: 0,
		mainH: 0,
		tileH: 0,
		cols: 2,
		mainRows: 0,
		tileRows: 1,
		total: 0
	}
	if (count <= 0) return plan

	// 只有两个模块：不分 主模块 / 瓦片，两块等分
	if (count === 2) {
		const h = Math.floor((budget - zoneGap) / 2)
		const base = 20 + 22 + 34 + 13 + 8
		return {
			...plan,
			mode: 'pair',
			shown: 2,
			mainH: h,
			cols: 1,
			// 左栏 = 数值 + 极值 + 明细；这个高度只放得下 2 行
			mainRows: Math.max(1, Math.min(2, Math.floor((h - base - 4) / DETAIL_LINE))),
			total: h * 2 + zoneGap
		}
	}

	/** 试一种能放下的方案：2 列优先，不行换 3 列 */
	const layoutFor = (n) => {
		const tiles = Math.max(0, n - 1)
		const gaps = tiles > 0 ? zoneGap : 0
		for (const cols of [2, 3]) {
			const rows = tiles > 0 ? Math.ceil(tiles / cols) : 0
			const duoGaps = rows > 1 ? (rows - 1) * zoneGap : 0
			let h = TILE_START
			let mainH = budget - gaps - duoGaps - rows * h
			// 先把 主模块 拉回 96 以上（压瓦片），再不行就接受 mainMin
			while (mainH < 96 && h > 58) {
				h -= 4
				mainH = budget - gaps - duoGaps - rows * h
			}
			while (mainH < mainMin && h > Math.max(50, tileMin + 2)) {
				h -= 4
				mainH = budget - gaps - duoGaps - rows * h
			}
			if (mainH >= mainMin) return {
				ok: true,
				cols,
				rows,
				h,
				mainH,
				gaps,
				duoGaps
			}
		}
		return {
			ok: false,
			cols: 2,
			rows: Math.max(1, Math.ceil(Math.max(0, n - 1) / 2)),
			h: 60,
			mainH: mainMin,
			gaps: zoneGap,
			duoGaps: 0
		}
	}

	// 装不下就砍掉末尾一个（主模块 永远保留）
	let shown = count
	let best = layoutFor(shown)
	while (!best.ok && shown > 2) {
		shown -= 1
		best = layoutFor(shown)
	}

	// 主模块 超过一半就夹住，省下的高度平摊给瓦片
	const mainH = Math.min(best.mainH, mainCap)
	let tileH = best.h
	if (best.rows > 0 && best.mainH > mainCap) {
		const duoGaps = best.rows > 1 ? (best.rows - 1) * zoneGap : 0
		tileH = Math.floor((budget - best.gaps - duoGaps - mainH) / best.rows)
	}

	// 明细行数由高度反算
	const mainPad = mainH < 120 ? 16 : 20
	const mainValue = mainH < 140 ? 34 : 44
	const mainRows = Math.max(
		0,
		Math.min(6, Math.floor((mainH - (mainPad + 22 + mainValue + 13 + 8) - 4) / DETAIL_LINE))
	)
	const tileTop = tileH < 70 ? 10 : 14
	const tileRows =
		1 + Math.max(0, Math.min(4, Math.floor((tileH - (tileTop + 14 + 3 + 18) - 4) / DETAIL_LINE)))

	const rows = best.rows
	const duoGaps = rows > 1 ? (rows - 1) * zoneGap : 0
	return {
		mode: 'main',
		shown,
		hidden: count - shown,
		mainH,
		tileH,
		cols: best.cols,
		mainRows,
		tileRows,
		total: mainH + best.gaps + duoGaps + rows * tileH
	}
}

// ---------------------------------------------------------------------------
// 原 payload.js —— 模块 + token → 整份 payload
// ---------------------------------------------------------------------------
/**
 * 小组件 payload v4 —— 模块 / 读数驱动契约
 *
 * 与 v3 的区别：v3 一张卡 = 一个参数，large 是硬编码的七块格子。表达不了
 * 「一个传感器出两条读数」（室外温度 + 湿度）、「同量多维度」（气压相对/绝对/海平面）、
 * 「格子里哪些是明细」这些结构。v4 换成：
 *
 *   module  = 一个传感器（室外 / 室内 / 风 / 雨 / 气压 / 日照 / CO₂ / 雷电）
 *   reading = 这个传感器下可以被「突出」的一条读数（温度、湿度、风速、阵风…）
 *
 * small / medium 取「一条突出读数」，large 取「全部模块，每模块用自己的突出读数」。
 * 变化量、极值、附带项**都属于读数**，不属于模块 —— 室外温度与湿度各有各的极值。
 *
 * 分工仍然照旧：payload 只带数据与 token，布局骨架画死在原生里
 * （Swift: EcowittWidgetViews.swift，Android: hybric.kt + res/layout）。
 *
 * 契约里所有「文案 / 单位 / 数字」都是**格式化好的字符串**。原生不做换算、不做翻译。
 *
 * **模块从哪来**：`common/widget/build.js` 的 `buildModules()`（规则表驱动）。
 * 这个文件只负责「选择类入参 + token 段 + 状态位」，不再认识任何一条读数。
 */

export const WIDGET_SCHEMA_V4 = 4

// ---------------------------------------------------------------------------
// 读数
// ---------------------------------------------------------------------------

/**
 * 读数的形状。**就这些**，`readings[]` 是唯一数据源，原生直接按数组读：
 *   主维度 = 标志位指的那条 → 缺省第一条；其余按顺序取用。
 *
 * 没有 `attach` / `lines` / `rows` —— 以前的「第二次表达」已经去掉，
 * 同一条读数不该在一份 payload 里出现两遍。
 *
 * 现在读数由 `common/widget/build.js` 按规则表组装，这个函数只留作形状定义：
 * 想加字段先改这里，再同步 `spec/output.render` 与两端原生。
 */
function reading(spec) {
	return {
		key: spec.key,
		label: spec.label,
		value: spec.value,
		unit: spec.unit == null ? '' : spec.unit,
		accent: spec.accent,
		small: !!spec.small,
		visual: spec.visual || null,
		delta: spec.delta || null,
		peak: spec.peak || null,
		state: spec.state || null,
		stateSlot: !!spec.stateSlot,
		attachText: spec.attachText || null
	}
}

// ---------------------------------------------------------------------------
// 模块
// ---------------------------------------------------------------------------

/**
 * 模块 key 全集，顺序即规则表里组件的先后（也是内置默认展示顺序）。
 * 配置层（widgetConfig）的模块白名单也从这里取，不许在别处硬抄第二份。
 *
 * **是语义名**（`outdoor` / `wind`），配置层与 `availableModuleKeys` 都用它。
 * payload 出口那份换成卡片 id（`build.js` 的 `rewriteIdentity`），两套名字别混。
 */
export const MODULE_KEYS = []

Object.keys(WIDGET_SPEC.components).forEach((name) => {
	const entry = WIDGET_SPEC.components[name]
	// planned 的组件没有模块（电池卡是列表结构，见 spec 里的注释）
	if (!entry || entry.status !== 'ready') return
	const keys = entry.modules || (entry.module ? [entry.module] : [])
	keys.forEach((key) => {
		if (MODULE_KEYS.indexOf(key) < 0) MODULE_KEYS.push(key)
	})
})

/**
 * 大卡最多展示几个模块（主模块 + 瓦片总数）。
 * 上限来自布局：large 的瓦片网格是 5 行 × 3 列，扣掉 主模块 那一块，
 * 再多就是纯粹的挤压。这里是**契约级上限**，配置层与构建层各挡一次。
 * 数字只在规则表里写一份，别在这里写第二份。
 */
export const MAX_MODULES = WIDGET_SPEC.limits.maxModules

/**
 * 大卡最少放几块。
 *
 * large 的版式是「主模块 + 若干瓦片」，少于 3 块会摊成一条很空的横向带子，
 * 信息密度反而比 medium 还低 —— 所以设置页不允许勾到 3 个以下。
 */
export const MIN_MODULES = WIDGET_SPEC.limits.minModules

/**
 * 组装全部模块，去掉这台设备没有的 —— 实现在 `common/widget/build.js`。
 *
 * 参数口径没变（`reading` 是 `projectDashboard()` 的产出，`history` 的键是
 * dashboard 字段名），排序 / 筛选 / 截断规则也都由规则表定。
 */
export function modulesOf(options = {}) {
	const {
		reading = null,
			history = {},
			units,
			lang = 'en',
			now = Date.now(),
			moduleKeys = null,
			// 曲线跟着大卡首块走（渲染层画的就是 modules[0]），两者必须同一块
			feature = '',
			// i18n 的 t 函数：App 侧传进来才吃得到在线语言包，node 侧不传走本地兜底
			// 截断上限：默认按「大卡放得下几个」；availableModuleKeys 会传 Infinity，
			// 因为它回答的是「设备有哪些模块」，跟桌面容量无关
			limit = MAX_MODULES
	} = options
	return buildModules({
		projected: reading || {},
		history,
		// 没显式给单位制就让 buildModules 用投影里反推的那份（信封单位说了算）
		units,
		lang,
		now,
		moduleKeys,
		limit,
		feature
	})
}

/**
 * 这台设备真正有数据的模块 —— **不受用户勾选影响**。
 *
 * 设置页要用它决定「哪些模块可以勾」。别拿 `payload.modules` 当答案：
 * payload 已经被 moduleKeys 过滤过，叉掉的模块会从可选列表里消失，再也加不回来。
 *
 * 返回的是**卡片 id**（字符串），跟 `config.modules` 同一套词汇。
 * 多通道一个模板对应一串 id —— 每一路都是独立可选单元，不能压成模板名。
 */
export function availableModuleKeys(reading, options = {}) {
	const {
		history = {}, lang = 'en', now = Date.now()
	} = options
	// 不截断：这是「设备有哪些模块」，设置页靠它决定可添加列表。
	// 被 MAX_MODULES 截掉的话，排在后面的模块永远勾不上。
	const keys = []
	modulesOf({
		reading,
		history,
		units: options.units,
		lang,
		now,
		limit: Infinity
	}).forEach((m) => {
		if (!m) return
		// 出口的 `key` 就是卡片 id（多通道每一路一个），不用再看别的字段
		const key = m.key == null ? '' : String(m.key)
		if (key && keys.indexOf(key) < 0) keys.push(key)
	})
	return keys
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

/** 状态位：text 只放枚举，tone 给渲染层挑颜色 */
/**
 * 静态样式表：模块 key（卡片 id）→ 图标 / 配色。
 *
 * 放在**顶层**（token 段），不在 `modules[]` 里 —— 它只跟「这台设备有哪些卡」有关，
 * 不随每次数据上报变。自拉取时原生只覆盖数据段那 8 个键，所以这张表刷不掉。
 *
 * **这是卡片配色的唯一旋钮**（热更就能改，不用重编基座）。优先级：
 *
 *   modules[].accent（数据段，后端可覆盖）  >  styles[卡片id].accent（本表）  >  "temp"（原生兜底）
 *
 * `accent` 是槽位名，具体色值在 payload 的 `theme`（`temp` / `water` / `wind` /
 * `pressure` / `sun`），改 hex 同样不用重新打包。
 *
 * **怎么让一个模块只用一套色**：`readingStylesOf` 把这里模块的 accent 铺给这张卡的
 * 每一条读数（原生按读数色上色，铺完就等于按模块色）—— 一个模块一套色，不随
 * `selection.featured` 在两台手机 / 两次刷新之间跳，且原生一行不用改。
 *
 * **名字不在这张表里**：卡片名是接口返回的 `title`（用户在首页改的也是它），
 * 属于数据段 —— 塞进 token 段就得等 App 下次拉 dashboard 才更新，
 * 自拉取那条路更是永远刷不到。跟读数名同一个待遇。
 */
function moduleStylesOf(modules) {
	const out = {}
	;(modules || []).forEach((module) => {
		if (!module || !module.key) return
		out[String(module.key)] = {
			icon: module.icon || '',
			accent: module.accent || ''
		}
	})
	return out
}

/**
 * 一条读数的**静态声明**：`模块key.读数key` → 除数值以外的全部。
 *
 * 跟 `styles` 一样属于 token 段：只由规则表决定，不随数据变。三类东西：
 *
 *   外观    `accent`（配色）、`small`（降一档字）、`stateSlot`（挂不挂状态槽）
 *   视觉件  `kind` + 换算参数（`from/to` / `scale` / `fallback`…），**不含算好的数值**
 *   策略    `inSmall`（小卡画不画这个签名）
 *
 * 所以接口这几样都可以不返回，原生按 key 查这张表。只有两样算不出来、必须留在数据段：
 *   bars → `visual.values[]`（要靠历史曲线）
 *   dial → `visual.bearing`（要靠风向角度，不是本读数的 value）
 */
function readingStylesOf(modules) {
	const out = {}
	;(modules || []).forEach((module) => {
		if (!module || !module.key) return
		const semantic = semanticModuleKeyOf(module)
		const entry = specEntryOf(semantic)
		if (!entry) return
		const cardId = Number(module.key)
		const decls = (entry.readings || []).concat(
			...(entry.variants || []).map((variant) => variant.readings || [])
		)
		decls.forEach((decl) => {
			if (!decl || !decl.key) return
			const shape = decl.visual
			// 读数级的静态声明：配色 / 降档 / 状态槽 —— 这三样都属于规则表
			const style = {
				/**
				 * **配色统一取模块色**（`entry.accent`），不取读数自己的。
				 *
				 * 原生拿 `readingStyles[卡片id.字段名].accent` 给卡片上色，而「哪条读数算主读数」
				 * 由 `selection.featured` 决定 —— 一旦按读数取色，同一块模块在两台手机上、
				 * 甚至两次刷新之间（featured 换了）颜色都会跳。
				 * 铺成模块色之后，一个模块一套色，两台手机、两条数据源都一致。
				 *
				 * `decl.accent` 只剩兜底：模块没写 accent 的（理论上没有）。
				 */
				accent: entry.accent || decl.accent || '',
				small: !!decl.small,
				stateSlot: !!decl.stateSlot
			}
			if (shape && shape.kind) {
				// inSmall 也是策略（小卡画不画签名），跟在别的声明一起下发
				style.kind = shape.kind
				style.inSmall = false
				if (shape.icon) style.icon = shape.icon
				if (shape.ratio) {
					style.from = shape.ratio.from
					style.to = shape.ratio.to
				}
				if (shape.scale != null) style.scale = shape.scale
				if (shape.hours != null) style.hours = shape.hours
				if (shape.minPoints != null) style.minPoints = shape.minPoints
				// dial 的角度从哪条读数取：跟 kind 一起下发，原生不写死（改它不用重打基座）
				if (shape.bearingFrom) style.bearingFrom = shape.bearingFrom
				if (shape.fallback) style.fallback = shape.fallback
				// battery 的换算参数是个对象（base / step / min / max），一起摊平
				if (shape.scale && typeof shape.scale === 'object') {
					;['base', 'step', 'min', 'max'].forEach((k) => {
						if (shape.scale[k] != null) style[k] = shape.scale[k]
					})
				}
			}
			// 多通道：key 要按这张卡的通道展开（`soilmoisture1`），原生就是拿出口的
			// `模块key.读数key` 来查这张表的 —— 留着 `{ch}` 字面量等于整张表查不到，
			// 图标 / 配色 / 视觉件全部回落默认值
			const field = expandChannel(dashboardReadingKey(semantic, decl.key, cardId), channelOfId(cardId))
			out[module.key + '.' + field] = style
		})
	})
	return out
}

// ---------------------------------------------------------------------------
// 消费侧：token 段摊平
// ---------------------------------------------------------------------------

/**
 * 一条读数的视觉件：声明 + 读数自己的 value 现算。
 * 数据段只带得动算不出来的参数（`dial` 的 bearing），其余全是算术。
 */
function visualOfDecl(decl, reading, bearingFallback) {
	if (!decl || !decl.kind) return null
	const extra = (reading && reading.visual) || {}
	const num = parseNumberText(reading && reading.value)
	const base = {
		kind: decl.kind,
		icon: decl.icon || '',
		inSmall: decl.inSmall === true,
		inline: true
	}
	if (decl.kind === 'glyph' || decl.kind === 'sun') return base
	if (decl.kind === 'ring') {
		if (num == null) return null
		return {
			...base,
			fill: Math.round(num)
		}
	}
	if (decl.kind === 'gauge') {
		if (num == null) return null
		const from = decl.from == null ? 0 : Number(decl.from)
		const to = decl.to == null ? 1 : Number(decl.to)
		const span = to - from
		return {
			...base,
			ratio: span === 0 ? 0 : Math.min(1, Math.max(0, (num - from) / span))
		}
	}
	if (decl.kind === 'uv') {
		const scale = Number(decl.scale) || 11
		if (num == null || !scale) return null
		return {
			...base,
			pos: Math.round(Math.min(1, num / scale) * 100)
		}
	}
	if (decl.kind === 'dial') {
		/**
		 * 角度来源两条：
		 *   1. 数据段的 `visual.bearing`（后端算好了就给）
		 *   2. 声明的 `bearingFrom` 指的那条读数（缺省 `winddir`）—— 调用方传进来
		 *
		 * 第 2 条不是冗余：真后端不算 `bearing` 这个参数（它只是「算不出来的那个」，
		 * 契约里是可选）。只认数据段的话，**点一次刷新**、数据段换成后端那份，
		 * 罗盘就整批降级成 `fallback` 的 glyph —— 表现是「刷新后图标变了」。
		 */
		const bearing = extra.bearing == null ? bearingFallback : extra.bearing
		const deg = Number(bearing)
		if (bearing == null || !isFinite(deg)) return fallbackVisual(decl)
		return {
			...base,
			bearing: deg
		}
	}
	return null
}

/** `"glyph:rainfall"` → 一个 glyph；写坏了就用声明自己的图标 */
function fallbackVisual(decl) {
	const parts = String((decl && decl.fallback) || '').split(':')
	if (parts.length === 2 && parts[0]) {
		return {
			kind: parts[0],
			icon: parts[1],
			inSmall: decl.inSmall === true,
			inline: true
		}
	}
	if (!decl || !decl.icon) return null
	return {
		kind: 'glyph',
		icon: decl.icon,
		inSmall: decl.inSmall === true,
		inline: true
	}
}

/**
 * 摊平 `delta` → `{value, dir}`，**画不出来就返回 null**。
 *
 * 数据段只给 `{ value }`：带符号的数值原文，方向就是符号本身，没有第二个字段。
 * 方向在这一层判一次，视图按 `dir` 画 ▲▼ 和颜色 —— 跟 `bearing` 一样，
 * 「怎么画」不进数据段。
 *
 * 出去的 `value` **去掉符号**：箭头已经表达方向，`▼ -0.2` 是同一个信息说两遍。
 * 空值 / 持平 / 读不出数字，一律返回 null（「该不该画」也在这层定死）。
 */
function deltaOfReading(delta) {
	if (!delta) return null
	const text = delta.value == null ? '' : String(delta.value)
	if (!text) return null
	const num = parseNumberText(text)
	if (num == null || !num) return null
	return {
		value: text.replace(/^[-+−]/, ''),
		dir: num > 0 ? 1 : -1
	}
}

/**
 * 把 token 段（`styles` / `readingStyles`）摊平回 `modules[]`，得到**画得出来的形状**。
 *
 * 为什么要这一层：数据段为了不被每次拉取重复覆盖，只剩数据；卡片名 / 图标 / 配色 /
 * 视觉件声明都躺在 token 段。展示方（App 内预览、原生插件的 parse 阶段）不该在渲染里查表 ——
 * 所以统一在这里摊平一次，渲染层只读成品。
 *
 * 规则与 `WidgetPayload.swift` 的 `modules` / `parseReadings` 逐条对齐，改这里要同步两端。
 *
 * @param {object} payload 写盘口径的 payload（数据段 + token 段）
 * @returns {Array} 每块含 `key/label/icon/accent/series/readings`，
 *                  每条读数含 `key/label/value/unit/delta{value,dir}/peak/state/visual/accent/small/stateSlot`
 */
export function resolveWidgetModules(payload) {
	const raw = (payload && payload.modules) || []
	const cards = (payload && payload.styles) || {}
	const decls = (payload && payload.readingStyles) || {}
	return raw.map((module) => {
		// key 是卡片 id 的字符串形式；哪天后端给成数字也照样认
		const key = String(module.key == null ? '' : module.key)
		if (!key) return null
		const card = cards[key] || {}
		/**
		 * 读数 key → 原始 value。`dial` 的角度按声明的 `bearingFrom` 从这张表里取 ——
		 * 数据段给了 `visual.bearing` 就用它的，没给就自己推。
		 *
		 * 后端不必算这个参数（契约里是可选）。少这一层，刷新一次（数据段换后端那份）
		 * 罗盘就会走声明的 fallback，表现是「图标变了」。
		 */
		const values = {}
		;(module.readings || []).forEach((reading) => {
			if (reading && reading.key) values[String(reading.key)] = reading.value
		})
		const readings = (module.readings || [])
			// key / value 缺一个就整条丢（缺数据不编数）
			.filter((reading) => reading && reading.key && reading.value)
			.map((reading) => {
				const decl = decls[key + '.' + reading.key] || {}
				return {
					...reading,
					key: String(reading.key),
					// 三样都是**声明**：数据给了就用数据的，没给就用 token 段的
					accent: reading.accent || decl.accent || 'water',
					small: reading.small == null ? decl.small === true : !!reading.small,
					stateSlot: reading.stateSlot == null ? decl.stateSlot === true : !!reading.stateSlot,
					// 数据段带了完整 visual 就照用（契约：visual-given-wins-over-declaration），
					// 否则按声明现算（dial 的角度可推导，见 visualOfDecl）
					visual: reading.visual && reading.visual.kind
						? reading.visual
						: visualOfDecl(decl, reading, parseNumberText(values[decl.bearingFrom || 'winddir'])),
					delta: deltaOfReading(reading.delta)
				}
			})
		// 一条读数都不剩 → 这块不渲染（缺数据不做空壳）
		if (!readings.length) return null
		return {
			...module,
			key,
			// 名字是接口给的（数据段）；`card.label` 只是兼容改造前写盘的旧 payload
			label: module.label || card.label || '',
			icon: module.icon || card.icon || 'temperature',
			accent: module.accent || card.accent || 'temp',
			readings
		}
	}).filter(Boolean)
}

function buildStatus(reading, source, connected, observedMs, now) {
	if (source === 'fixture') return {
		text: 'fixture',
		tone: 'muted'
	}
	if (source === 'demo') return {
		text: 'demo',
		tone: 'ok'
	}
	if (!reading) return {
		text: 'notConnected',
		tone: 'muted'
	}
	if (!connected) return {
		text: 'offline',
		tone: 'warn'
	}
	if (now - observedMs > 15 * 60 * 1000) return {
		text: 'stale',
		tone: 'warn'
	}
	return {
		text: 'online',
		tone: 'ok'
	}
}

// ---------------------------------------------------------------------------
// 出口词汇：语义名 → dashboard 的 id + 字段名
// ---------------------------------------------------------------------------
/**
 * 调用方传进来的选择类入参一直是**语义名**（配置层 / 设置页 / runtime 都按语义名存）：
 *
 *   feature   'rain.rate'                → '4.rainratein'
 *   主模块      'rain'                     → '4'
 *   featured  {rain: 'rate'}             → {'4': 'rainratein'}
 *
 * 而出口的 `modules[]` 用的是卡片 id + 字段名（`build.js` 的 `rewriteIdentity`），
 * 所以入参在进 `pickFeature` / `normalizeFeatured` 之前翻一遍，`selection.*` 就自然
 * 是新形状。查不到（模块不在这份 payload 里 / 本来就是出口形态）就原样留着 ——
 * 翻不动最多走原生 fallback，不能因此崩。
 *
 * 槽位读数（rain 的 `rate`）要按**卡片 id** 才能收到具体字段：4 号卡是 `rainratein`、
 * 51 号卡是 `rrain_piezo`，所以这里先翻 id 再拿它查字段表。
 */
function outputFeatureKey(projected, uid) {
	const text = String(uid == null ? '' : uid)
	const dot = text.indexOf('.')
	if (dot < 0) return text
	const moduleKey = text.slice(0, dot)
	const cardId = dashboardModuleKey(projected, moduleKey)
	// 读数名一律按**模块名**查表（`souv → solar` 这类组件名和模块名不同），
	// 多通道再按这张卡的通道展开 —— 跟 `outputFeatured` 同一条路，
	// 否则 `temp-humi.humidity` 会拼成 `17.humidity{ch}`，`pickFeature` 匹配不上
	const semantic = semanticModuleKeyOf({ key: cardId })
	const field = expandChannel(
		dashboardReadingKey(semantic, text.slice(dot + 1), Number(cardId)),
		channelOfId(Number(cardId))
	)
	return cardId + '.' + field
}

function outputFeatured(projected, featured) {
	if (!featured || typeof featured !== 'object' || Array.isArray(featured)) return featured
	const out = {}
	Object.keys(featured).forEach((key) => {
		// 键已经是卡片 id 就原样用；还是语义名时换算一次（两种写法都收）
		const cardId = dashboardModuleKey(projected, key)
		const numericId = Number(cardId)
		// 读数 key 要按**模块名**查表 —— `souv → solar` 这类组件名和模块名不同
		const semantic = semanticModuleKeyOf({ key: cardId })
		// 多通道：`humidity{ch}` 查出来后还要按这张卡的通道展开成 `humidity3`
		const field = expandChannel(dashboardReadingKey(semantic, featured[key], numericId), channelOfId(numericId))
		if (field) out[cardId] = field
	})
	return out
}

/** 找一条读数：先按 uid，找不到退回第一个模块的第一条 */
function pickFeature(modules, uid) {
	for (const m of modules) {
		for (const r of m.readings) {
			if (m.key + '.' + r.key === uid) return {
				module: m,
				reading: r
			}
		}
	}
	const m = modules[0]
	if (!m || !m.readings.length) return null
	return {
		module: m,
		reading: m.readings[0]
	}
}

/**
 * featured 归一：只留「模块真的在 payload 里、读数真的挂在这个模块下」的组合。
 *
 * 为什么按构造好的 modules 过滤而不是按 MODULE_KEYS：这台设备没有的模块、
 * 用户没勾进大卡的模块，其 featured 项原生根本读不到，留着只是脏数据。
 * 丢掉的项在原生侧自动走 fallback（feature 所属读数 → readings[0]）。
 */
function normalizeFeatured(featured, modules) {
	const out = {}
	if (!featured || typeof featured !== 'object' || Array.isArray(featured)) return out
	const byKey = {}
	modules.forEach((m) => {
		byKey[m.key] = m
	})
	Object.keys(featured).forEach((moduleKey) => {
		const module = byKey[moduleKey]
		const readingKey = featured[moduleKey]
		if (!module || typeof readingKey !== 'string' || !readingKey) return
		if (!module.readings.some((r) => r.key === readingKey)) return
		out[moduleKey] = readingKey
	})
	return out
}

/**
 * 主入口。一次构造同时产出三档要用的全部数据。
 *
 * @param {object} options
 * @param {object|null} options.reading     投影后的读数（`projectDashboard` 的产出 + stationName）
 * @param {object} options.history          历史序列，键为 dashboard 字段名（`tempf` / `rainratein`…）
 * @param {string} options.parameter        突出项（5 个旧参数之一），与 feature 二选一
 * @param {string} options.feature          突出读数 uid（**语义名**，如 'outdoor.humidity'），优先；
 *                                          出口时变成 '1.humidity'
 * @param {string} options.main             large 的 主模块 模块 key（语义名），空则跟随突出项
 * @param {object} options.featured         large 里每个模块展示哪条读数（语义名）：
 *                                          {moduleKey: readingKey} → 出口 {id: field}
 * @param {Function} [options.t]            i18n 的 `t(key)`：桌面固定文案（空图提示 / 时间窗）
 *                                          全由它定稿，不传就用英文兜底
 */
export function buildWidgetPayloadV4(options = {}) {
	const {
		reading = null,
			history = {},
			parameter = 'temperature',
			feature = null,
				featured = null,
			moduleKeys = null,
			// true 才按 moduleKeys 的数组顺序排；否则顺序跟 reading.moduleOrder（dashboard 卡片先后）
			// i18n 的 t 函数（`this.$t` 或 `import { t } from '@/lang/index'`）。
			// 传了才吃得到「本地包 + 在线 merge」的结果；不传走本地包兜底（node 侧）
			t = null,
			appearance = 'dark',
			units = null,
			lang = 'en',
			now = Date.now(),
			source = 'demo',
			connected = true,
			// 数据属于哪台设备：原生拼「点组件回首页并切设备」的跳转链接要用
			deviceId = ''
	} = options

	const r = reading || {}
	// 单位制三档：调用方给的 → 投影从信封反推的 → 出厂默认
	const unitTable = units || r.units || DEFAULT_UNITS
	const observedMs = r.observedAt ? new Date(r.observedAt).getTime() : now
	/**
	 * 桌面上的固定文案（空图提示 / 曲线时间窗）。
	 *
	 * 一律走调用方给的 `t`，**不在本地拼语言包** —— 多语言是 App 那一层的事（本地包 + 在线
	 * merge 都在那边），这里再抄一份就是第二来源。没传 / 缺键才回落英文兜底，
	 * 保证 node 侧（测试、demo 服务）产出跟以前一样。
	 */
	const text = (key, fallback) => {
		if (typeof t !== 'function') return fallback
		let hit = ''
		try {
			hit = t(key)
		} catch (e) {
			return fallback
		}
		return hit == null || hit === '' ? fallback : String(hit)
	}
	// 模块全部来自规则表构建器；这里只做出口处的三件事：改名（语义名 → id + 字段名）、
	// 签名可见性、状态位文案。series / 主模块 的判定已经在构建器里按语义名做完，顺序不能动。
	// 出口只做一件事：把语义名换成卡片 id + 字段名。
	// 视觉件的可见性（inSmall）等静态声明已经整体进了 readingStyles，读数上不再加工。
	const modules = rewriteIdentity(modulesOf({
		reading,
		history,
		units,
		lang,
		now,
		moduleKeys,
		feature
	}))
	// feature 显式给了（含空串）就不再回头看 parameter：
	// 空串 = 用户没选读数 → pickFeature 落到 modules[0] 的第一条。
	// 只有调用方压根没传 feature（老调用方 / 画廊）才走 parameter 那条路。
	// 无论哪条路给的都是语义名，出口这边翻成 `模块 id.字段名`。
	const uid = outputFeatureKey(r, feature == null ? featureUidOf(parameter) : feature)
	const picked = pickFeature(modules, uid)
	const status = buildStatus(reading, source, connected, observedMs, now)

	// 主模块：显式指定优先；没有明确 主模块 就兜底第一块。
	// 曲线由 buildModules 按同一条规则分配 —— 两者必须指向同一块，否则首块永远空图。
	// 大卡首块恒为 modules[0]：排序即首块，没有「单独选首块」这个概念
	const firstKey = modules.length ? modules[0].key : ''

	/**
	 * `selection` 就两个键：`主模块` + `featured`。
	 *
	 * 以前的 `feature`（`"1.tempf"`）是**推得出来的**：主角读数 = `featured[主模块]`，
	 * 没有就用 主模块 那块的第一条读数。所以这里直接把 主模块 那块的读数补进 `featured`，
	 * 原生只需要一条规则 —— 小卡 / 中卡 / 大卡首块读的都是 `featured[主模块]`。
	 *
	 * 补的时候只填空位，不覆盖用户给 主模块 那块单独挑的读数。
	 */
	const selectionFeatured = normalizeFeatured(outputFeatured(r, featured), modules)
	if (firstKey && selectionFeatured[firstKey] == null) {
		const firstModule = modules.filter((m) => m.key === firstKey)[0]
		// 主角读数落在首块时就用它（`feature` 指定过的那条），否则用这块的第一条
		const pickedHere = picked && picked.module.key === firstKey ? picked.reading.key : ''
		const fallbackKey = pickedHere || (firstModule && firstModule.readings[0] ? firstModule.readings[0].key : '')
		if (fallbackKey) selectionFeatured[firstKey] = fallbackKey
	}

	/**
	 * 大卡曲线跟主角读数走：雨量选了「天雨量」，曲线就该画天雨量的 24h，不能还画「雨强」。
	 *
	 * 换的是 `modules[0].series`（曲线只给首块）。主角读数自己那条字段没有历史
	 * （派生读数 / 接口没给序列）就沿用构建器按 spec.series 选好的那条，不动。
	 */
	if (firstKey && modules[0]) {
		const featuredSeries = seriesOfField(history, selectionFeatured[firstKey], now)
		if (featuredSeries) modules[0].series = featuredSeries
	}

	// 时间轴三段：固定 24 小时窗口的起点 / 中点 / 终点
	const span = WIDGET_RANGE_HOURS * 3600 * 1000
	const ticks = [now - span, now - span / 2, now]

	return {
		schemaVersion: WIDGET_SCHEMA_V4,
		appearance: appearance === 'light' ? 'light' : 'dark',
		lang,
		units: unitTable,
		deviceId: String(deviceId || ''),
		station: r.stationName || '',
		brand: '',
		updated: r.observedAt ? timeFullText(observedMs) : '',
		updatedShort: r.observedAt ? timeText(observedMs) : '--:--',
		status,
		observedAt: r.observedAt ? observedMs : null,
		// token：颜色 / 字号 / 形状 / 布局预算 / 图标路径，全部下发，改这些不发版
		theme: resolveTheme(appearance),
		typography: typographyPayload(),
		// 全局字号系数：占位不够时整卡缩字，改这里不用重打基座
		fontScale: FONT_SCALE,
		shape: {
			cardRadius: SHAPE.cardRadius,
			cardPadding: SHAPE.cardPadding,
			cardGap: SHAPE.cardGap,
			cardGapLarge: SHAPE.cardGapLarge,
			wellRadius: SHAPE.wellRadius,
			chipSize: SHAPE.chipSize,
			chipRadius: SHAPE.chipRadius,
			// 明细策略：large 的 主模块/瓦片行数 + medium 左栏密度。
			// 嵌套对象要显式拷一层，浅展开会把同一个 medium 对象共享给每次构建
			detail: {
				...DETAIL,
				medium: {
					...DETAIL.medium
				}
			},
			// medium 左栏宽度上限（百分比）：只有 Android 读（TextView 必须自己限宽）
			mediumLeftMax: SHAPE.mediumLeftMax,
			// 曲线几何：网格 / 线宽 / 圆点 / 虚线 / 取景留白 / 最少点数
			chart: {
				...CHART,
				dash: [...CHART.dash],
				gridRatios: [...CHART.gridRatios]
			},
			// 字缩系数：长文案挤一行时允许缩到多少
			textShrink: {
				...TEXT_SHRINK
			},
			viz: {
				...SHAPE.viz
			},
			vizXs: {
				...SHAPE.vizXs
			},
			layout: {
				...SHAPE.layout
			},
			// 各平台自己的外边距：iOS 0（系统给了 content margin）、Android 12
			inset: {
				...SHAPE.inset
			},
			// UV 光谱条是物理刻度色，不随主题变
			uvScale: [...UV_SCALE],
			// 布局预算。zoneGap 不单独下发：两端的分区间距实际都读 shape.cardGapLarge
			// （测试锁着这两个值相等），发两份就是两份真相
			plan: {
				budget: LARGE_PLAN.budget,
				mainCap: LARGE_PLAN.mainCap,
				tileMin: LARGE_PLAN.tileMin,
				mainMin: LARGE_PLAN.mainMin
			}
		},
		// 设计画布：容器给宽度、卡片按画布 1:1 画完再 scale，三端都用这份，不许各自写死
		canvas: {
			small: {
				...WIDGET_CANVAS.small
			},
			medium: {
				...WIDGET_CANVAS.medium
			},
			large: {
				...WIDGET_CANVAS.large
			}
		},
		icons: {
			...ICONS
		},
		// 哪条读数当主角 / 哪个模块当 主模块 / 大卡每块显示哪条读数 —— 用户配置决定，原生只照做。
		// featured 只影响 large；缺省是空对象，small / medium 仍只看 feature。
		// 三处都是出口词汇：`模块 id 的字符串` + `dashboard 字段名`。
		/**
		 * 就一个键：每块显示哪条读数。
		 *
		 * 「谁是大卡首块」= `modules[0]`，不用下发；「主角读数」= `featured[modules[0]]`，
		 * 也不单独下发。`selection` 里没有 `主模块`：首块恒为 `modules[0]`。
		 */
		selection: {
			featured: selectionFeatured
		},
		// 空图文案：桌面语言跟 App 语言不一定一样，所以由调用方按 `t` 定稿，原生只画
		labels: {
			noHistory: text('widgetSetting.noHistory', 'Insufficient history'),
			noTrend: text('widgetSetting.noTrend', 'No generated trend'),
			// 点了顶栏刷新之后、结果回来之前，头部时间位换成这句（iOS 用它做「刷新中」的反馈）。
			// WidgetKit 跑不了动画，只换 12pt 小图标太容易被当成没点中
			refreshing: text('widgetSetting.refreshing', 'Refreshing…')
		},
		/**
		 * 熔断后的占位态模板。
		 *
		 * 原生自拉取连续失败到 `fetch.maxFailures` 之后，桌面不再显示上一份数据（那会让人
		 * 以为传感器还在正常上报），改成「读数全 `-` + 头部一句提示」。**在哪渲染由原生定，
		 * 显示成什么样由这里定** —— 占位符和文案是产品取值，改它们不该重打基座。
		 *
		 * 谁算熔断仍然只看 `fetch` 段（`failures >= maxFailures`），这里不重复判断。
		 */
		offline: {
			value: '-',
			note: text('widgetSetting.offlineNote', 'Data out of date')
		},
		/**
		 * 每档尺寸从 `readings[]` 取几条（从前往后截，中间不跳）。
		 * 原生读的是 payload，所以规则表里的值必须下发到这里才生效 ——
		 * 改它 + 发版 JS 就够，不用重打基座。
		 */
		slots: {
			...WIDGET_SPEC.output.slots
		},
		axis: ticks.map((ms) => axisText(ms, WIDGET_RANGE_HOURS)),
		footer: {
			// 左栏是曲线的窗口标签（最近 24 小时），同样归调用方的 `t`
			left: text('widgetSetting.footer24h', 'Last 24h'),
			right: ''
		},
		/**
		 * 每块：key（卡片 id）+ **label（卡片 title，接口给的）** + series + readings。
		 *
		 * `label` 留在数据段，因为它是接口的东西：用户在首页改卡片名、后端按账号语言换文案，
		 * 都要在下一次拉取里立刻生效。塞进 token 段就只能等 App 重写 payload，
		 * 自拉取（原生直连 `/widget/data`）那条路更是永远拿不到新名字。
		 */
		modules: modules.map((m) => ({ key: m.key, label: m.label || '', series: m.series, readings: m.readings })),
		// 样子（卡片 id → 图标 / 配色）：规则表的本地映射，接口一个都不用给，原生按 key 查这张表
		styles: moduleStylesOf(modules),
		// 视觉件声明（卡片 id.字段名 → kind + 换算参数）：接口可以不给 visual，原生按 value 现算
		readingStyles: readingStylesOf(modules)
	}
}
// ---------------------------------------------------------------------------
// 熔断占位态
// ---------------------------------------------------------------------------
/**
 * 熔断后的占位 payload —— **渲染出口**的变换，不动磁盘上那份真数据。
 *
 * 触发条件是 `fetch.failures >= fetch.maxFailures`（原生自拉取连不上、且 App 也没写回）。
 * 桌面这时候显示上一份数据等于骗人：时间戳是旧的、数值是旧的、曲线还是旧的。
 * 所以整份换成「读数全 `-` + 头部一句提示 + 曲线清空」，模板取自 `payload.offline`。
 *
 * 规则（Swift / Kotlin 各抄一份，键名由 parity 盯着）：
 *   1. 没熔断 / 老 payload 没有 `offline` 模板 → 原样返回，一个字都不动
 *   2. 读数 `value` → `offline.value`
 *   3. `delta.value` / `peak.max.value` / `peak.min.value` / `state` → 空串
 *      （变化量、极值、状态文案也都是数据，留着就成了「- 旁边写着 +0.3」）
 *   4. `modules[*].series` → null，`labels.noHistory` → `offline.note`
 *      （不能一边全是 `-` 一边画一条看着正常的曲线）
 *   5. `updatedShort` → `offline.note`（头部时间位改成提示；站名 / 模块名是身份，留着）
 *
 * 为什么放在出口而不是写盘：写盘就得存一份旧值才能还原；出口变换天然自愈 ——
 * 计数一归零，下一帧读到的就是真数据。
 *
 * @param {object} payload 完整 payload（含 `fetch` / `offline` 段）
 * @returns {object} 占位版 payload；不该动时原样返回同一个对象
 */
export function stalePayloadOf(payload) {
	const p = payload && typeof payload === 'object' ? payload : null
	if (!p) return payload
	const fetch = p.fetch && typeof p.fetch === 'object' ? p.fetch : null
	if (!fetch) return payload
	const max = Number(fetch.maxFailures) > 0 ? Number(fetch.maxFailures) : 3
	const failures = Number(fetch.failures) > 0 ? Number(fetch.failures) : 0
	if (failures < max) return payload
	const offline = p.offline && typeof p.offline === 'object' ? p.offline : null
	if (!offline) return payload

	const value = offline.value == null ? '-' : String(offline.value)
	const note = offline.note == null ? '' : String(offline.note)
	const blank = (obj) => (obj && typeof obj === 'object' ? { ...obj, value: '' } : obj)

	return {
		...p,
		updatedShort: note,
		labels: { ...(p.labels || {}), noHistory: note },
		modules: (Array.isArray(p.modules) ? p.modules : []).map((m) => ({
			...(m || {}),
			series: null,
			readings: (Array.isArray(m && m.readings) ? m.readings : []).map((r) => ({
				...(r || {}),
				value,
				delta: blank(r && r.delta),
				peak: r && r.peak ? {
					...r.peak,
					max: blank(r.peak.max),
					min: blank(r.peak.min)
				} : r && r.peak,
				state: ''
			}))
		}))
	}
}
