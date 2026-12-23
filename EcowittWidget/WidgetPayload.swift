//
//  WidgetPayload.swift
//  EcowittWidget
//
//  payload v4 数据契约：模块 / 读数驱动。
//
//  设计约束（重要，改动前先读 DESIGN-SPEC-v4.md 第 4 节）：
//  1. 字段全部可缺省，缺了就用兜底值，绝不 crash —— 旧 App + 新扩展也可能出现。
//  2. 不认识的 visual.kind 直接不画，不猜、不崩。
//  3. 文案、单位、数值、颜色、字号、图标路径**全部**来自 payload。
//     扩展只负责摆位，不做换算、不做翻译 —— 所以改这些不用重编 .appex。
//
//  唯一需要重编的是布局骨架（EcowittWidgetViews.swift）与 planLarge（WidgetPlan.swift）。
//

import Foundation
import SwiftUI
import WidgetKit  // WidgetFamily 定义在这里

enum WidgetStore {
    /// App Group 优先从扩展的 Info.plist 读（云打包时由 nativeResources/ios/ios-extension.json
    /// 的 plists 字段注入），读不到才退回下面的兜底值。
    static let fallbackAppGroup = "group.com.ost.ecowitt"

    static var appGroup: String {
        (Bundle.main.object(forInfoDictionaryKey: "EcowittAppGroup") as? String) ?? fallbackAppGroup
    }

    /// key 前缀，与 uts 插件 WidgetDataBridge.swift 中的同名常量必须一致。
    /// 真正的 key = 前缀 + 主 App Bundle ID 转义，所以两个环境共用 App Group 也不会串数据。
    static let payloadKeyPrefix = "widget_payload__"
    static let extensionSuffix = ".widget"

    static var mainAppBundleId: String {
        let id = Bundle.main.bundleIdentifier ?? ""
        guard id.hasSuffix(extensionSuffix) else { return id }
        return String(id.dropLast(extensionSuffix.count))
    }

    static var payloadKey: String {
        payloadKeyPrefix + mainAppBundleId.replacingOccurrences(of: ".", with: "_")
    }

    static let widgetKind = "EcowittWidget"

    /// 当前扩展能解析的最低契约版本。低于它的 payload 视为旧版，显示占位。
    static let supportedSchemaVersion = 4

    /// 顶栏刷新按钮的「正在刷新」截止时刻（epoch 秒）。跟其它 key 一样按主 App bundle 分，
    /// 与 Android 的 `REFRESH_BUSY_KEY_SUFFIX` 同名。
    ///
    /// 点击刷新 → `WidgetRefreshIntent` 写入，拉取结束清掉；存的是**截止时刻**，
    /// 进程被杀 / intent 没跑完时过期自动失效，不会永远停在「刷新中」。
    static var refreshBusyKey: String { payloadKey + "__refresh_busy_until" }

    static func markRefreshBusy(seconds: Int) {
        guard let d = UserDefaults(suiteName: appGroup) else { return }
        d.set(Date().timeIntervalSince1970 + Double(max(1, seconds)), forKey: refreshBusyKey)
    }

    static func clearRefreshBusy() {
        UserDefaults(suiteName: appGroup)?.removeObject(forKey: refreshBusyKey)
    }

    static func isRefreshBusy() -> Bool {
        guard let d = UserDefaults(suiteName: appGroup) else { return false }
        return d.double(forKey: refreshBusyKey) > Date().timeIntervalSince1970
    }
}

// MARK: - 本地化数字解析

/// 解析后端给的「本地化数字文本」（`1,013.8` / `1.013,8` / `1 013,8` …）。
///
/// 与 JS `parseNumberText`（common/widget/build.js）、Android `parseNumberText`
/// 逐条一致（parity 盯着）—— 读数的 value 是原样上屏的字符串，某些语言用逗号当
/// 小数点、句点当千分位，直接 `Double(value)` 得到 nil，环形 / UV 这些按数值算
/// 范围的视觉件就画不出来。
///   1. 去空白 / NBSP / 撇号（瑞士千分位）；U+2212 / U+2013 / U+2014 当 `-`
///   2. `.` `,` 都有 -> 后出现的是小数点，另一个是千分位
///   3. 只有一种分隔符：>=2 个 = 千分位；只有 1 个且后面正好 3 位、整数部分不是 0
///      -> 千分位（读数最多 2 位小数），否则当小数点
///   4. 收尾必须匹配 [-+]?数字(.数字)?，否则 nil（`-` / `--` 这类占位值）
func parseNumberText(_ raw: String?) -> Double? {
    guard let text = raw else { return nil }
    var cleaned = ""
    for scalar in text.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars {
        let code = scalar.value
        if code == 0x20 || code == 0xa0 || code == 0x202f || code == 0x27 || code == 0x2019 { continue }
        if code == 0x2212 || code == 0x2013 || code == 0x2014 { cleaned.append("-") }
        else { cleaned.unicodeScalars.append(scalar) }
    }
    var s = cleaned
    if s.isEmpty { return nil }
    let lastDot = s.lastIndex(of: ".")
    let lastComma = s.lastIndex(of: ",")
    if let d = lastDot, let c = lastComma {
        if d > c {
            s = s.replacingOccurrences(of: ",", with: "")
        } else {
            s = s.replacingOccurrences(of: ".", with: "").replacingOccurrences(of: ",", with: ".")
        }
    } else if s.contains(",") || s.contains(".") {
        let sep: Character = s.contains(",") ? "," : "."
        let parts = s.split(separator: sep, omittingEmptySubsequences: false)
        if parts.count > 2 {
            s = parts.joined()
        } else if parts.count == 2 {
            let before = String(parts[0])
            let after = String(parts[1])
            var intPart = before
            if intPart.hasPrefix("-") || intPart.hasPrefix("+") { intPart.removeFirst() }
            let allDigits = !after.isEmpty && after.allSatisfy { $0 >= "0" && $0 <= "9" }
            let thousands = after.count == 3 && allDigits && !intPart.isEmpty && intPart != "0"
            s = thousands ? before + after : before + "." + after
        }
    }
    guard s.range(of: "^[+-]?[0-9]+(\\.[0-9]+)?$", options: .regularExpression) != nil else { return nil }
    return Double(s)
}

// MARK: - 颜色

extension Color {
    /// 支持 "#RRGGBB" / "RRGGBB" / "#RRGGBBAA"
    init?(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6 || s.count == 8, let value = UInt64(s, radix: 16) else { return nil }
        let r, g, b, a: Double
        if s.count == 8 {
            r = Double((value >> 24) & 0xFF) / 255
            g = Double((value >> 16) & 0xFF) / 255
            b = Double((value >> 8) & 0xFF) / 255
            a = Double(value & 0xFF) / 255
        } else {
            r = Double((value >> 16) & 0xFF) / 255
            g = Double((value >> 8) & 0xFF) / 255
            b = Double(value & 0xFF) / 255
            a = 1
        }
        self.init(.sRGB, red: r, green: g, blue: b, opacity: a)
    }
}

// MARK: - token

/**
 颜色三类互不越界（DESIGN-SPEC-v4 第 2.4 节）：
   模块身份色 temp/water/wind/pressure/sun —— 块标题、块内图标、状态、曲线
   语义状态色 up/down/danger/ok —— 涨跌、极值、告警
   主题基础色 bg/ink/muted/well/border —— 卡底、正文、次级文字、well 块、分隔线
 */
struct WidgetPalette {
    var bg = Color(hex: "#141a23") ?? .black
    var ink = Color(hex: "#f1f5f9") ?? .white
    var muted = Color(hex: "#a3b1c3") ?? .gray
    var well = Color(hex: "#202a37") ?? .black
    var border = Color(hex: "#303e50") ?? .gray
    var temp = Color(hex: "#fb923c") ?? .orange
    var water = Color(hex: "#38bdf8") ?? .blue
    var wind = Color(hex: "#34d399") ?? .green
    var pressure = Color(hex: "#a78bfa") ?? .purple
    var sun = Color(hex: "#fbbf24") ?? .yellow
    var up = Color(hex: "#ed7839") ?? .orange
    var down = Color(hex: "#09a8e6") ?? .blue
    var danger = Color(hex: "#dd524d") ?? .red
    var ok = Color(hex: "#26d800") ?? .green

    /// 模块身份色槽位 → 颜色。认不出的槽位退回 water，绝不返回 nil。
    func accent(_ slot: String) -> Color {
        switch slot {
        case "temp": return temp
        case "water": return water
        case "wind": return wind
        case "pressure": return pressure
        case "sun": return sun
        default: return water
        }
    }
}

/**
 三档字号。payload 里是「已归一」的扁表（name/value/value-sm/unit/sub/foot/…），
 primitive 只认通用名，所以三档差异全部在 JS 侧收敛。
 */
struct WidgetTypeScale {
    var family: String = "small"
    var values: [String: CGFloat] = [:]

    func size(_ key: String, _ fallback: CGFloat) -> CGFloat {
        values[key] ?? fallback
    }

    // 通用名，兜底值按三档各自的默认
    var name: CGFloat { size("name", 10) }
    var value: CGFloat { size("value", 34) }
    var valueSmall: CGFloat { size("value-sm", 28) }
    var unit: CGFloat { size("unit", 10) }
    var sub: CGFloat { size("sub", 10) }
    var foot: CGFloat { size("foot", 8) }
    var caption: CGFloat { size("caption", 8) }
    var axis: CGFloat { size("axis", 8) }
    var state: CGFloat { size("state", 8) }
    // large 专属
    var brand: CGFloat { size("brand", 12) }
    var station: CGFloat { size("station", 10) }
    var title: CGFloat { size("title", 10) }
    var side: CGFloat { size("side", 14) }
    var wellValue: CGFloat { size("well", 22) }
    var baro: CGFloat { size("baro", 22) }
    var lower: CGFloat { size("lower", 16) }
    var detail: CGFloat { size("detail", 8) }
    var tick: CGFloat { size("tick", 6) }
}

/** 视觉件的两档尺寸：默认（small 卡 / 主模块）与 xs（瓦片 / medium 左栏） */
struct WidgetVizSize {
    var compass: CGFloat = 48
    var ring: CGFloat = 34
    var gauge: CGFloat = 58
    var uvbar: CGFloat = 64
    var barsH: CGFloat = 22
    var sun: CGFloat = 26
    var glyphW: CGFloat = 26
    var glyphH: CGFloat = 26
    var batteryH: CGFloat = 12
}

/**
 形状与布局。视觉件尺寸属于「形状」不属于字号；layout 是块内边距与视觉件内部几何。
 全部取偶 —— 奇数在 @2x/@3x 会落到半像素。
 */
struct WidgetShape {
    var cardRadius: CGFloat = 24
    var cardPadding: CGFloat = 12
    var cardGap: CGFloat = 4
    var cardGapLarge: CGFloat = 6
    var wellRadius: CGFloat = 14
    var chipSize: CGFloat = 22
    var chipRadius: CGFloat = 6
    var viz = WidgetVizSize()
    var vizXs = WidgetVizSize(compass: 26, ring: 20, gauge: 30, uvbar: 40, barsH: 14, sun: 16, glyphW: 14, glyphH: 14, batteryH: 10)
    // 布局类：块内边距 / 行间距 / 视觉件内部尺寸
    var tilePad: CGFloat = 8
    var tilePadTight: CGFloat = 6
    var lineGap: CGFloat = 2
    var blockGap: CGFloat = 4
    var ringInset: CGFloat = 4
    var cellW: CGFloat = 2
    var cellGap: CGFloat = 2
    var ringIco: CGFloat = 14
    var ringIcoXs: CGFloat = 8
    /// 卡片自己的外边距。iOS 交给系统的 16pt content margin，所以默认 0（payload 可覆盖）
    var insetIos: CGFloat = 0
    /// UV 光谱条是物理刻度色，不随主题变，属于形状常量
    var uvScale: [Color] = [
        Color(hex: "#19996f") ?? .green,
        Color(hex: "#d7a212") ?? .yellow,
        Color(hex: "#db7821") ?? .orange,
        Color(hex: "#d34a57") ?? .red,
        Color(hex: "#9751b7") ?? .purple
    ]
    // 间距刻度 --sp-1..6 = 2/4/6/8/10/12
    func sp(_ step: Int) -> CGFloat { CGFloat(min(6, max(1, step)) * 2) }
}

/**
 曲线几何（payload 的 shape.chart）。网格位置、线宽、圆点半径、采样区留白、
 值域取景、最少点数全部由 payload 决定 —— 这些都属于「能调的值」，原生只留画法。
 */
struct WidgetChart {
    /// 两条网格线的 y 位置，占可视高度的比例（0–1）
    var gridRatios: [CGFloat] = [20.0 / 76.0, 48.0 / 76.0]
    /// 曲线线宽
    var lineW: CGFloat = 2
    /// 网格线宽
    var gridW: CGFloat = 0.5
    /// 曲线末端圆点半径
    var dotR: CGFloat = 2.6
    /// 网格虚线节奏 [实, 虚]；空数组 = 实线
    var dash: [CGFloat] = [2, 4]
    /// 采样区左右留白（px）
    var padX: CGFloat = 4
    /// 采样区上下留白（px）
    var padY: CGFloat = 8
    /// 值域取景：上下各留 padRatio 的跨度
    var padRatio: CGFloat = 0.18
    /// 最少留 minPad 个单位，免得平线贴边
    var minPad: CGFloat = 0.6
    /// x 轴跨度（毫秒）。右端锚在 `payload.observedAt`，左端 = 锚点 - 这个值。
    /// 点按**时间**落位：还没数据的时段留白，跟底下刻度对得上。
    /// 不设这个值的话，x 范围只能取「数据自己的最早/最晚」—— 刚开机几小时的数据会被拉满整幅图。
    var domainMs: Double = 24 * 3600 * 1000
    /// 少于这么多点就走空图分支
    var minPoints: Int = 2
}

/// 字缩系数（payload 的 shape.textShrink），对应 SwiftUI 的 minimumScaleFactor，1 = 不缩
struct WidgetTextShrink {
    var value: CGFloat = 0.55
    var tileValue: CGFloat = 0.6
    var attach: CGFloat = 0.8
    var footer: CGFloat = 0.8
    /// 变化量 + 极值那行（medium 左栏最挤的一行）
    var meta: CGFloat = 0.8
}

/**
 每档尺寸从 `readings[]` 取几条（payload 的 slots，token 段下发）。

 语义是**条数上限**，不是「多加几块」：原生每个尺寸的绘制位置是固定的 ——
 上限 > 2 也不会多画一格，只会让「第二行」出现或不出现；上限 = 1 就是只画主读数。

 兜底值必须与 JS 契约一致（WIDGET_SPEC.output.slots）：2 / 2 / 1 / 1。
 */
struct WidgetSlots {
    var small = 2
    var medium = 2
    var main = 1
    var tile = 1
}

// MARK: - 数据模型

/** 一条明细读数：label 左、值右 */
struct WidgetRow {
    var label = ""
    var value = ""
    var unit = ""
}

/** 变化量：方向 + -1 / 0 / 1，值为已格式化字符串 */
struct WidgetDelta {
    var dir = 0
    var value = ""
}

/** 极值：只允许 max，或 max + min */
struct WidgetPeak {
    var maxValue = ""
    var maxTime = ""
    var minValue: String?
    var minTime = ""
}

/** 视觉签名，8 种 kind（DESIGN-SPEC-v4 第 6 节） */
struct WidgetVisual {
    var kind = ""
    var icon = ""
    /// ring 的填充比例 0–100
    var fill: Double = 0
    /// dial 的朝向（已 +180°，直接当旋转角用）
    var bearing: Double = 0
    /// gauge 的指针位置 0–1
    var ratio: Double = -1
    /// uv 的刻度位置 0–100
    var pos: Double = 0
    /// bars 的柱高（自动归一化）
    var values: [Double] = []
    /// battery 的满格数 0–5
    var level: Int = 0
    /// 小卡是否画签名。默认 false：小卡最紧、头部已有 chip，只有显式声明 true 才画
    var inSmall = false
    /// 瓦片里不画（长度不够）
    var inline = true
}

/** 一条可突出读数。变化量 / 极值 / 附带项都属于读数，不属于模块 */
struct WidgetReading {
    var key = ""
    var label = ""
    var value = "—"
    var unit = ""
    var accent = "water"
    /// 四位数值（气压、CO₂）降一档字
    var small = false
    var visual: WidgetVisual?
    var delta: WidgetDelta?
    var peak: WidgetPeak?
    /// 状态槽：有值时显示状态（Raining），没值就留空
    var stateSlot = false
    var state = ""
    /// 一整句替代「另一条读数」（风：From SW · Gust 26.3）
    var attachText = ""
}

/** 一个传感器模块 */
struct WidgetModule {
    var key = ""
    var label = ""
    /// 没有图标就是空串 —— 拿 temperature 兜底会在空气/水位这类卡上画个温度计出来
    var icon = ""
    var accent = "temp"
    /// 趋势 [[时间戳 ms, 数值], ...]，nil 走空图分支
    var series: [(t: Double, v: Double)] = []
    var readings: [WidgetReading] = []
}

/**
 一张卡的静态样式。

 只跟「这张卡是什么」有关（图标名 / 配色槽位），**不随数据变**，所以它在 payload 的
  token 段（App 写盘），不在数据段里。自拉取只覆盖数据段那 8 个键，刷不掉它。
  */
struct WidgetModuleStyle {
    /// 卡片名。跟图标 / 配色一样属于身份信息，不随数据变
    var label = ""
    var icon = ""
    var accent = ""
}

/**
 视觉件的静态声明。

 跟 `WidgetModuleStyle` 一样属于 token 段：只由规则表决定，不随数据变。
 参数里**没有算好的数值**（fill / ratio / pos / bearing / values）—— 那些由原生
 拿 `readings[].value` 现算，所以接口可以完全不返回 `visual`。
 只有两样算不出来，仍然要留在数据段：`bars` 的 `values[]`（靠历史）、
 `dial` 的 `bearing`（靠风向角度）。
  */
struct WidgetVisualStyle {
    var kind = ""
    var icon = ""
    var inSmall = false
    /// 读数级静态声明：配色 / 降档 / 挂不挂状态槽（都在规则表里，接口不用给）
    var accent = ""
    var small = false
    var stateSlot = false
    /// gauge 的值域
    var from: Double = 0
    var to: Double = 1
    /// uv 的满格刻度
    var scale: Double = 11
    /// bars 降级成哪个 glyph（'glyph:rainfall'），以及最少几个点
    var fallback = ""
    var minPoints: Int = 1
    /// dial 的角度读哪条读数（缺省 winddir）。声明归规则表，改它不用重打基座
    var bearingFrom = ""
}

// MARK: - payload

/**
 不走强类型 JSONDecoder，直接把原始字典留着按路径取值。

 原因：文案、单位、开关这类东西要能随时在 App 侧增删而不用改扩展，
 一旦写死成 struct，每加一个字段就得重编 .appex。路径取值 + 兜底值保证字段缺了也绝不 crash。
 */
struct WidgetPayloadV4 {
    let raw: [String: Any]

    /// 这一份 payload 是不是「刷新中」那一帧。**创建时就定死**，不现读共享区。
    ///
    /// 以前是 `WidgetStore.isRefreshBusy()` 现读的 —— 一条时间线里要放两条条目
    /// （现在 = 刷新中、+0.8s = 换回正常）时，两条拿到的会是同一个值，白做。
    let busy: Bool

    /// 解析结果缓存：body 一次渲染会多次读 modules / icons，别每帧重新解 JSON。
    /// 用引用类型做缓存，所以 `let` 的 payload 也能命中。
    private final class Cache {
        var modules: [WidgetModule]?
        var icons: [String: [String]]?
        var styles: [String: WidgetModuleStyle]?
        var readingStyles: [String: WidgetVisualStyle]?
    }
    private let cache = Cache()

    init(raw: [String: Any], busy: Bool? = nil) {
        self.raw = raw
        self.busy = busy ?? WidgetStore.isRefreshBusy()
    }

    /// 读 App Group；schemaVersion 不是 4 时返回 nil，显示占位卡片
    static func load() -> WidgetPayloadV4? {
        // 每一步都可能返回 nil，而界面上「没数据」是同一个样子。
        // 这里把原因打出来：Console.app / log stream 过滤 EcowittWidget 就能看到是哪一步断的。
        guard let defaults = UserDefaults(suiteName: WidgetStore.appGroup) else {
            NSLog("[EcowittWidget] App Group 不可用: %@", WidgetStore.appGroup)
            return nil
        }
        guard let json = defaults.string(forKey: WidgetStore.payloadKey) else {
            NSLog("[EcowittWidget] 共享区没有数据, key=%@", WidgetStore.payloadKey)
            return nil
        }
        guard
            let data = json.data(using: .utf8),
            let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else {
            NSLog("[EcowittWidget] JSON 解析失败, %d 字节（开头: %@）", json.count, String(json.prefix(80)))
            return nil
        }
        let version = raw["schemaVersion"] as? Int ?? -1
        guard version >= WidgetStore.supportedSchemaVersion else {
            NSLog("[EcowittWidget] schemaVersion=%d < %d，显示占位。App 侧发的还是旧契约",
                   version, WidgetStore.supportedSchemaVersion)
            return nil
        }
        let moduleCount = (raw["modules"] as? [Any])?.count ?? 0
        NSLog("[EcowittWidget] payload ok: v%d, %d 字节, %d 个模块, feature=%@",
               version, json.count, moduleCount, raw["selection"] == nil ? "-" : "有")
        return WidgetPayloadV4(raw: raw)
    }

    static let placeholder = WidgetPayloadV4(raw: Mock.placeholder)

    private enum Mock {
        static let readings: [[String: Any]] = [
            [
                "key": "temperature", "label": "Temperature", "value": "--", "unit": "°C",
                "accent": "temp", "visual": ["kind": "glyph", "icon": "temperature"]
            ],
            // 第二行从 readings[] 取（除主读数之外的第一条），所以占位卡要有两条
            ["key": "humidity", "label": "Humidity", "value": "--", "unit": "%"]
        ]
        static let module: [String: Any] = [
            "key": "outdoor", "label": "Outdoor", "icon": "temperature", "accent": "temp",
            "series": [], "readings": readings
        ]
        static let placeholder: [String: Any] = [
            "schemaVersion": 4,
            "appearance": "dark",
            "station": "Weather Station",
            "updated": "--",
            "updatedShort": "--:--",
            "status": ["text": "", "tone": "ok"],
            // 占位卡也要守现行契约：selection 只有 featured（feature / main 早就删了）
            "selection": ["featured": ["outdoor": "temperature"]],
            "slots": ["small": 2, "medium": 2, "main": 1, "tile": 1],
            "axis": ["", "", ""],
            "theme": [
                "bg": "#141a23", "ink": "#f1f5f9", "muted": "#a3b1c3",
                "well": "#202a37", "border": "#303e50",
                "temp": "#fb923c", "water": "#38bdf8", "wind": "#34d399",
                "pressure": "#a78bfa", "sun": "#fbbf24",
                "up": "#ed7839", "down": "#09a8e6", "danger": "#dd524d", "ok": "#26d800"
            ],
            "modules": [module]
        ]
    }

    // MARK: 路径取值

    private func node(_ path: String) -> Any? {
        var current: Any? = raw
        for part in path.split(separator: ".") {
            guard let dict = current as? [String: Any] else { return nil }
            current = dict[String(part)]
        }
        return current
    }

    func str(_ path: String, _ fallback: String = "") -> String {
        if let s = node(path) as? String, !s.isEmpty { return s }
        if let n = node(path) as? NSNumber { return n.stringValue }
        return fallback
    }

    func dbl(_ path: String, _ fallback: Double = 0) -> Double {
        if let d = node(path) as? Double { return d }
        if let i = node(path) as? Int { return Double(i) }
        if let n = node(path) as? NSNumber { return n.doubleValue }
        if let s = node(path) as? String, let d = Double(s) { return d }
        return fallback
    }

    func int(_ path: String, _ fallback: Int = 0) -> Int {
        let v = dbl(path, Double(fallback))
        // NaN / inf 直接转 Int 会 trap，和「字段缺了也绝不 crash」的契约冲突
        guard v.isFinite else { return fallback }
        return Int(v)
    }

    func bool(_ path: String, _ fallback: Bool = false) -> Bool {
        if let b = node(path) as? Bool { return b }
        if let n = node(path) as? NSNumber { return n.boolValue }
        return fallback
    }

    private func dict(_ path: String) -> [String: Any] {
        (node(path) as? [String: Any]) ?? [:]
    }

    private func array(_ path: String) -> [Any] {
        (node(path) as? [Any]) ?? []
    }

    // MARK: token

    var appearance: String { str("appearance", "dark") }

    var theme: WidgetPalette {
        let d = dict("theme")
        func color(_ key: String, _ fallback: String) -> Color {
            let hex = (d[key] as? String) ?? fallback
            return Color(hex: hex) ?? Color(hex: fallback) ?? .gray
        }
        return WidgetPalette(
            bg: color("bg", "#141a23"),
            ink: color("ink", "#f1f5f9"),
            muted: color("muted", "#a3b1c3"),
            well: color("well", "#202a37"),
            border: color("border", "#303e50"),
            temp: color("temp", "#fb923c"),
            water: color("water", "#38bdf8"),
            wind: color("wind", "#34d399"),
            pressure: color("pressure", "#a78bfa"),
            sun: color("sun", "#fbbf24"),
            up: color("up", "#ed7839"),
            down: color("down", "#09a8e6"),
            danger: color("danger", "#dd524d"),
            ok: color("ok", "#26d800")
        )
    }

    /// 全局字号系数（occupancy 紧张时整卡缩字），默认 1
    var fontScale: CGFloat {
        let v = dbl("fontScale", 1)
        return v > 0.5 && v <= 2 ? CGFloat(v) : 1
    }

    /// 三档归一后的字号表，按 WidgetFamily 取；统一乘上全局系数
    func type(_ family: String) -> WidgetTypeScale {
        let d = dict("typography.\(family)")
        let scale = fontScale
        var values: [String: CGFloat] = [:]
        d.forEach { key, value in
            if let n = value as? NSNumber { values[key] = CGFloat(n.doubleValue) * scale }
        }
        return WidgetTypeScale(family: family, values: values)
    }

    var shape: WidgetShape {
        var s = WidgetShape()
        let n = { (path: String, fallback: CGFloat) -> CGFloat in
            let v = self.dbl(path, Double(fallback))
            return v > 0 ? CGFloat(v) : fallback
        }
        s.cardRadius = n("shape.cardRadius", 24)
        s.cardPadding = n("shape.cardPadding", 12)
        s.cardGap = n("shape.cardGap", 4)
        s.cardGapLarge = n("shape.cardGapLarge", 6)
        s.wellRadius = n("shape.wellRadius", 14)
        s.chipSize = n("shape.chipSize", 22)
        s.chipRadius = n("shape.chipRadius", 6)
        s.viz = WidgetVizSize(
            compass: n("shape.viz.compass", 48),
            ring: n("shape.viz.ring", 34),
            gauge: n("shape.viz.gauge", 58),
            uvbar: n("shape.viz.uvbar", 64),
            barsH: n("shape.viz.barsH", 22),
            sun: n("shape.viz.sun", 26),
            glyphW: n("shape.viz.glyphW", 26),
            glyphH: n("shape.viz.glyphH", 26),
            batteryH: n("shape.viz.batteryH", 12)
        )
        s.vizXs = WidgetVizSize(
            compass: n("shape.vizXs.compass", 26),
            ring: n("shape.vizXs.ring", 20),
            gauge: n("shape.vizXs.gauge", 30),
            uvbar: n("shape.vizXs.uvbar", 40),
            barsH: n("shape.vizXs.barsH", 14),
            sun: n("shape.vizXs.sun", 16),
            glyphW: n("shape.vizXs.glyphW", 14),
            glyphH: n("shape.vizXs.glyphH", 14),
            batteryH: n("shape.vizXs.batteryH", 10)
        )
        s.tilePad = n("shape.layout.tilePad", 8)
        s.tilePadTight = n("shape.layout.tilePadTight", 6)
        s.lineGap = n("shape.layout.lineGap", 2)
        s.blockGap = n("shape.layout.blockGap", 4)
        s.ringInset = n("shape.layout.ringInset", 4)
        s.cellW = n("shape.layout.cellW", 2)
        s.cellGap = n("shape.layout.cellGap", 2)
        s.ringIco = n("shape.layout.ringIco", 14)
        s.ringIcoXs = n("shape.layout.ringIcoXs", 8)
        // medium 左栏不设宽度上限：交给 HStack 按内容分配（与 主模块 同一条规则），
        // payload 里那条上限只给 Android 用（RemoteViews 的 TextView 必须自己限宽）
        // 注意这里不能用 n()：它会跳过 0，而 iOS 的合法值就是 0
        let inset = dbl("shape.inset.ios", 0)
        s.insetIos = inset >= 0 ? CGFloat(inset) : 0
        if let scale = node("shape.uvScale") as? [Any], scale.count >= 2 {
            let colors = scale.compactMap { item -> Color? in
                guard let hex = item as? String else { return nil }
                return Color(hex: hex)
            }
            if colors.count >= 2 { s.uvScale = colors }
        }
        return s
    }

    // MARK: 曲线几何 / 字缩系数

    /// 必须为正的数值：非正数、NaN、inf 一律回落默认，否则会画出倒置网格或 NaN 坐标
    private func positive(_ dict: [String: Any], _ key: String, _ fallback: CGFloat, max cap: CGFloat = 512) -> CGFloat {
        guard let v = (dict[key] as? NSNumber)?.doubleValue, v.isFinite, v > 0 else { return fallback }
        return CGFloat(min(v, Double(cap)))
    }

    /// 允许 0 的数值：留白 / 比例 / 最小跨度这几类，0 是合法取值
    private func nonNegative(_ dict: [String: Any], _ key: String, _ fallback: CGFloat, max cap: CGFloat) -> CGFloat {
        guard let v = (dict[key] as? NSNumber)?.doubleValue, v.isFinite, v >= 0 else { return fallback }
        return CGFloat(min(v, Double(cap)))
    }

    var chart: WidgetChart {
        var c = WidgetChart()
        let d = dict("shape.chart")
        guard !d.isEmpty else { return c }
        c.lineW = positive(d, "lineW", c.lineW, max: 16)
        c.gridW = positive(d, "gridW", c.gridW, max: 16)
        c.dotR = positive(d, "dotR", c.dotR, max: 32)
        c.padX = nonNegative(d, "padX", c.padX, max: 64)
        c.padY = nonNegative(d, "padY", c.padY, max: 64)
        c.padRatio = nonNegative(d, "padRatio", c.padRatio, max: 0.5)
        c.minPad = nonNegative(d, "minPad", c.minPad, max: 64)
        // 网格线位置：长度 0–4，每条都得落在 0–1（空数组 = 不画网格线）
        if let raw = d["gridRatios"] as? [Any] {
            var ratios: [CGFloat] = []
            var ok = raw.count <= 4
            for item in raw {
                guard let v = (item as? NSNumber)?.doubleValue, v.isFinite, v >= 0, v <= 1 else { ok = false; break }
                ratios.append(CGFloat(v))
            }
            if ok { c.gridRatios = ratios }
        }
        // 虚线节奏：成对的正数（奇数长度会让 SwiftUI 把节奏错位，空数组 = 实线）
        if let raw = d["dash"] as? [Any] {
            var dash: [CGFloat] = []
            var ok = raw.count % 2 == 0
            for item in raw {
                guard let v = (item as? NSNumber)?.doubleValue, v.isFinite, v > 0 else { ok = false; break }
                dash.append(CGFloat(v))
            }
            if ok { c.dash = dash }
        }
        let points = int("shape.chart.minPoints", c.minPoints)
        c.minPoints = (points >= 1 && points <= 20) ? points : c.minPoints
        // x 轴跨度：只认正数，缺了就用 24 小时（跟 WIDGET_RANGE_HOURS 一致）
        if let v = (d["domainMs"] as? NSNumber)?.doubleValue, v.isFinite, v > 0 {
            c.domainMs = v
        }
        return c
    }

    var textShrink: WidgetTextShrink {
        var t = WidgetTextShrink()
        let d = dict("shape.textShrink")
        guard !d.isEmpty else { return t }
        // minimumScaleFactor 的合法域是 (0, 1]，越界回落默认
        func factor(_ key: String, _ fallback: CGFloat) -> CGFloat {
            guard let v = (d[key] as? NSNumber)?.doubleValue, v.isFinite, v > 0, v <= 1 else { return fallback }
            return CGFloat(v)
        }
        t.value = factor("value", t.value)
        t.tileValue = factor("tileValue", t.tileValue)
        t.attach = factor("attach", t.attach)
        t.footer = factor("footer", t.footer)
        t.meta = factor("meta", t.meta)
        return t
    }

    /// large 的布局预算常量（规范第 5 节），Android 用同一份
    var planBudget: CGFloat { CGFloat(dbl("shape.plan.budget", 328)) }
    var mainCap: CGFloat { CGFloat(dbl("shape.plan.mainCap", 164)) }
    var tileMin: CGFloat { CGFloat(dbl("shape.plan.tileMin", 48)) }
    var mainMin: CGFloat { CGFloat(dbl("shape.plan.mainMin", 88)) }

    /// 图标路径表：name → 若干 SVG path 的 d 字符串
    var icons: [String: [String]] {
        if let cached = cache.icons { return cached }
        var out: [String: [String]] = [:]
        dict("icons").forEach { name, value in
            if let d = value as? String, !d.isEmpty { out[name] = [d] }
        }
        cache.icons = out
        return out
    }

    /// 静态样式表：卡片 id → 图标 / 配色。
    ///
    /// 它在 token 段，数据段刷新冲不掉，所以接口可以完全不给 `icon` / `accent`：
    /// 解析模块时按 `key` 来这里查（见 WIDGET-BACKEND.md §4）。
    var moduleStyles: [String: WidgetModuleStyle] {
        if let cached = cache.styles { return cached }
        var out: [String: WidgetModuleStyle] = [:]
        dict("styles").forEach { key, value in
            guard let d = value as? [String: Any] else { return }
            out[key] = WidgetModuleStyle(
                label: (d["label"] as? String) ?? "",
                icon: (d["icon"] as? String) ?? "",
                accent: (d["accent"] as? String) ?? ""
            )
        }
        cache.styles = out
        return out
    }

    /// 读数静态声明表：`模块key.读数key` → 配色 / 降档 / 状态槽 + 视觉件声明。
    /// 数据段不给 `visual` 时，原生按这张表 + 读数自己的 value 现算。
    var readingStyleTable: [String: WidgetVisualStyle] {
        if let cached = cache.readingStyles { return cached }
        var out: [String: WidgetVisualStyle] = [:]
        dict("readingStyles").forEach { key, value in
            guard let d = value as? [String: Any] else { return }
            // 没有视觉件的读数（露点、VPD…）也在这张表里：只带 accent / small
            let kind = (d["kind"] as? String) ?? ""
            out[key] = WidgetVisualStyle(
                kind: kind,
                icon: (d["icon"] as? String) ?? "",
                inSmall: (d["inSmall"] as? NSNumber)?.boolValue ?? false,
                accent: (d["accent"] as? String) ?? "",
                small: (d["small"] as? NSNumber)?.boolValue ?? false,
                stateSlot: (d["stateSlot"] as? NSNumber)?.boolValue ?? false,
                from: (d["from"] as? NSNumber)?.doubleValue ?? 0,
                to: (d["to"] as? NSNumber)?.doubleValue ?? 1,
                scale: (d["scale"] as? NSNumber)?.doubleValue ?? 11,
                fallback: (d["fallback"] as? String) ?? "",
                minPoints: (d["minPoints"] as? NSNumber)?.intValue ?? 1,
                bearingFrom: (d["bearingFrom"] as? String) ?? ""
            )
        }
        cache.readingStyles = out
        return out
    }

    // MARK: 顶层字段

    /// 明细行策略（shape.detail）：主模块 / 瓦片各显示几行、瓦片是否带同行摘要
    /// 兜底值必须与 JS 契约 DETAIL 一致（默认全关）—— 否则预览干净、真机多画明细行
    var detailMainRows: Int { max(0, min(6, int("shape.detail.mainRows", 0))) }
    var detailTileRows: Int { max(0, min(4, int("shape.detail.tileRows", 0))) }
    var detailInline: Bool { bool("shape.detail.inline", false) }

    /// medium 左栏密度策略（shape.detail.medium）
    /// 默认全显示 = 设计稿原样；塞不下时由 payload 逐个关掉让位
    var detailMediumMeta: Bool { bool("shape.detail.medium.meta", true) }
    var detailMediumAttach: Bool { bool("shape.detail.medium.attach", true) }
    /// 极值留几个：'both' 最大+最小 | 'max' 只留最大 | 'none' 不留；非法值回落 'both'
    var detailMediumPeaks: String {
        let v = str("shape.detail.medium.peaks", "both")
        return ["both", "max", "none"].contains(v) ? v : "both"
    }

    var station: String { str("station", "Weather Station") }
    /// 这份数据属于哪台设备；点组件时用来拼「回首页并切设备」的链接
    var deviceId: String { str("deviceId", "") }
    var updatedFull: String { str("updated", "--") }
    var updatedShort: String { str("updatedShort", "--:--") }
    /// 顶栏手动刷新按钮：显隐 + 图标名都在 token 段（`fetch.refreshButton`），热更
    var refreshButtonShow: Bool { bool("fetch.refreshButton.show", false) }
    var refreshButtonIcon: String { str("fetch.refreshButton.icon", "refresh") }
    /// 「刷新中」用的图标名（`fetch.refreshButton.busyIcon`）。
    /// WidgetKit 的视图是静态快照、动画不跑 —— iOS 只能换个图标表达「正在刷新」，
    /// 不像 Android 那边换成会转的 ProgressBar
    var refreshButtonBusyIcon: String { str("fetch.refreshButton.busyIcon", "spinner") }
    /// 「刷新中」的兜底秒数（`fetch.refreshButton.busySeconds`）：到点自动失效
    var refreshButtonBusySeconds: Int { min(120, max(1, int("fetch.refreshButton.busySeconds", 20))) }

    /// 这一帧是不是「刷新中」。**不是 payload 字段** —— 值在创建 payload 时就定好了
    /// （见 `busy` 与 `WidgetPayloadV4.load()`），时间线条目各拿各的那份
    var refreshing: Bool { busy }

    var statusText: String { str("status.text") }
    var statusTone: String { str("status.tone", "ok") }
    /// 主角读数的 uid：`模块key.读数key`。
    ///
    /// 大卡首块恒为 `modules[0]`（排序即首块，没有单独的首块概念）；
    /// 读数取 `featured[首块]`，没给就用这块的第一条读数。
    var featureUid: String {
        guard let module = modules.first else { return "" }
        let key = featuredReading(for: module)?.key ?? module.readings.first?.key ?? ""
        return key.isEmpty ? module.key : module.key + "." + key
    }

    /**
     每档尺寸最多取几条读数（payload 的 slots）。缺字段 / 非法值一律回落契约默认 2/2/1/1。

     只当上限用：绘制位置固定，所以它决定「第二行画不画」，不动任何块的几何。
     */
    var slots: WidgetSlots {
        let d = dict("slots")
        guard !d.isEmpty else { return WidgetSlots() }
        var out = WidgetSlots()
        // 1 是下限（主读数自己），6 是上限（再多也没有画的位置）。
        // 先在 Double 上夹住再转 Int —— 超大值直接 Int() 会 trap
        func cap(_ key: String, _ fallback: Int) -> Int {
            guard let v = (d[key] as? NSNumber)?.doubleValue, v.isFinite else { return fallback }
            return Int(min(6, max(1, v.rounded(.down))))
        }
        out.small = cap("small", out.small)
        out.medium = cap("medium", out.medium)
        out.main = cap("main", out.main)
        out.tile = cap("tile", out.tile)
        return out
    }

    var axisLabels: [String] {
        array("axis").map { "\($0)" }
    }

    /// 数据观测时刻（毫秒）。曲线的 x 轴右端锚在它上面，跟 `axis` 的三段刻度同一个锚点。
    /// 0 = 没有这个字段（老 payload / 数据段没合并过），调用方回落到「数据自己的最晚时间」。
    var observedAtMs: Double {
        let v = dbl("observedAt", 0)
        return v.isFinite && v > 0 ? v : 0
    }

    var footerLeft: String { str("footer.left") }
    var footerRight: String { str("footer.right") }
    var emptyTitle: String { str("labels.noHistory", "Insufficient history") }
    var emptyBody: String { str("labels.noTrend", "No generated trend") }
    /// 「刷新中」的文案（`labels.refreshing`）：点了顶栏刷新后，头部时间位换成这句 ——
    /// 只换个 12pt 的 busy 图标不够看得出来
    var refreshingLabel: String { str("labels.refreshing", "Refreshing…") }

    // MARK: 模块

    var modules: [WidgetModule] {
        if let cached = cache.modules { return cached }
        let parsed: [WidgetModule] = array("modules").compactMap { item -> WidgetModule? in
            guard let dict = item as? [String: Any] else { return nil }
            // key 是卡片 id 的字符串形式；哪天后端给成数字也照样认（NSNumber 兜底）
            let key = (dict["key"] as? String) ?? ((dict["key"] as? NSNumber)?.stringValue ?? "")
            // 图标 / 配色：模块自己给的 → token 段的静态表 → 最后兜底值
            let style = moduleStyles[key]
            var icon = (dict["icon"] as? String) ?? ""
            if icon.isEmpty { icon = style?.icon ?? "" }
            var accent = (dict["accent"] as? String) ?? ""
            if accent.isEmpty { accent = style?.accent ?? "" }
            if accent.isEmpty { accent = "temp" }
            var label = (dict["label"] as? String) ?? ""
            if label.isEmpty { label = style?.label ?? "" }
            // 没有 key、或者一条读数都没有 → 这块不渲染（缺数据不做空壳）
            guard !key.isEmpty else { return nil }
            let readings = Self.parseReadings(dict["readings"], moduleKey: key, styles: readingStyleTable)
            guard !readings.isEmpty else { return nil }
            return WidgetModule(
                key: key,
                label: label,
                icon: icon,
                accent: accent,
                series: Self.parseSeries(dict["series"]),
                readings: readings
            )
        }
        cache.modules = parsed
        return parsed
    }

    /// 突出项：先按 uid 找，找不到退回第一个模块的第一条读数
    func feature(in modules: [WidgetModule]) -> (module: WidgetModule, reading: WidgetReading)? {
        let uid = featureUid
        for module in modules {
            for reading in module.readings where module.key + "." + reading.key == uid {
                return (module, reading)
            }
        }
        guard let module = modules.first, let reading = module.readings.first else { return nil }
        return (module, reading)
    }

    /// selection.featured：moduleKey → readingKey。只收非空字符串对，缺字段 = 空字典
    var featuredKeys: [String: String] {
        var out: [String: String] = [:]
        dict("selection.featured").forEach { key, value in
            let s = (value as? String) ?? (value as? NSNumber)?.stringValue
            guard let s = s else { return }
            let v = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if !key.isEmpty && !v.isEmpty { out[key] = v }
        }
        return out
    }

    /**
     large 卡里某个模块该展示哪条读数 —— 渲染处唯一入口。
     1. featured[module.key] 命中，且该模块确实有这条 reading → 用它
     2. 该模块就是 feature 所属模块 → 用 feature 那条
     3. 再否则 → module.readings[0]

     2/3 就是 feature(in:) 对单个模块的语义，所以这里只补第 1 条。
     与 Android 的 EcowittWidgetV4.featuredReading 逐字一致。
     */
    func featuredReading(for module: WidgetModule) -> WidgetReading? {
        guard !module.readings.isEmpty else { return nil }
        if let key = featuredKeys[module.key],
           let reading = module.readings.first(where: { $0.key == key }) {
            return reading
        }
        return feature(in: [module])?.reading
    }

    /**
     第二行数据：该模块 `readings[]` 里**除主读数之外的第一条**。

     主读数由 featuredReading(for:) 决定（selection.featured → selection.feature → readings[0]），
     所以这里跳过它，取剩下的第一条 —— 数组顺序就是主次。
     没有第二条就返回 nil，调用处那一行整行不画（与旧契约 attach 为 nil 时一致）。
     */
    func secondaryReading(for module: WidgetModule, featured: WidgetReading?) -> WidgetReading? {
        guard let featured = featured else { return nil }
        return module.readings.first { $0.key != featured.key }
    }

    // MARK: 反序列化（全部容错）

    private static func parseSeries(_ value: Any?) -> [(t: Double, v: Double)] {
        guard let items = value as? [Any] else { return [] }
        return items.compactMap { item -> (t: Double, v: Double)? in
            guard let pair = item as? [Any], pair.count >= 2 else { return nil }
            let t = (pair[0] as? NSNumber)?.doubleValue ?? Double(pair[0] as? String ?? "") ?? 0
            let v = (pair[1] as? NSNumber)?.doubleValue ?? Double(pair[1] as? String ?? "") ?? 0
            return (t, v)
        }
    }

    private static func parseVisual(_ value: Any?) -> WidgetVisual? {
        guard let d = value as? [String: Any], let kind = d["kind"] as? String, !kind.isEmpty else { return nil }
        var v = WidgetVisual(kind: kind)
        v.icon = (d["icon"] as? String) ?? ""
        v.fill = (d["fill"] as? NSNumber)?.doubleValue ?? 0
        v.bearing = (d["bearing"] as? NSNumber)?.doubleValue ?? 0
        v.ratio = (d["ratio"] as? NSNumber)?.doubleValue ?? -1
        v.pos = (d["pos"] as? NSNumber)?.doubleValue ?? 0
        v.level = (d["level"] as? NSNumber)?.intValue ?? 0
        if let bars = d["values"] as? [Any] {
            v.values = bars.compactMap { ($0 as? NSNumber)?.doubleValue }
        }
        if let flag = d["inSmall"] as? NSNumber { v.inSmall = flag.boolValue }
        if let flag = d["inline"] as? NSNumber { v.inline = flag.boolValue }
        return v
    }

    /// 没有现成 visual 时，按声明 + 读数自己的 value 现算。
    ///
    /// 接口因此可以完全不返回 `visual` —— 只剩两样算不出来的留在数据里：
    /// bars 的 `values[]`（靠历史曲线）、dial 的 `bearing`（靠风向角度）。
    private static func visualFromStyle(_ style: WidgetVisualStyle?, value: String, extra: [String: Any]?,
                                        bearingFallback: Double?) -> WidgetVisual? {
        guard let style = style, !style.kind.isEmpty else { return nil }
        let num = parseNumberText(value)
        var v = WidgetVisual(kind: style.kind)
        v.icon = style.icon
        v.inSmall = style.inSmall
        switch style.kind {
        case "glyph", "sun":
            break
        case "ring":
            guard let n = num else { return nil }
            v.fill = n.rounded()
        case "gauge":
            guard let n = num else { return nil }
            let span = style.to - style.from
            v.ratio = span == 0 ? 0 : min(1, max(0, (n - style.from) / span))
        case "uv":
            guard let n = num, style.scale > 0 else { return nil }
            v.pos = (min(1, n / style.scale) * 100).rounded()
        case "dial":
            // 角度两条来源：数据段给的 bearing 优先，没有就用声明 `bearingFrom` 指的那条读数
            // （调用方传进来）。真后端不算这个参数，只认数据段的话刷新一次罗盘就降级成 glyph。
            let fromData = (extra?["bearing"] as? NSNumber)?.doubleValue
            guard let b = fromData ?? bearingFallback else {
                return fallbackVisual(style.fallback, icon: style.icon)
            }
            v.bearing = b
        case "bars":
            guard let arr = extra?["values"] as? [Any] else {
                return fallbackVisual(style.fallback, icon: style.icon)
            }
            let values = arr.compactMap { ($0 as? NSNumber)?.doubleValue }
            guard values.count >= max(1, style.minPoints) else {
                return fallbackVisual(style.fallback, icon: style.icon)
            }
            v.values = values
        default:
            return nil
        }
        return v
    }

    /// `"glyph:rainfall"` → 一个 glyph；写坏了退回原图标
    private static func fallbackVisual(_ text: String, icon: String) -> WidgetVisual? {
        let parts = text.split(separator: ":")
        if parts.count == 2 {
            var v = WidgetVisual(kind: String(parts[0]))
            v.icon = String(parts[1])
            return v
        }
        guard !icon.isEmpty else { return nil }
        var v = WidgetVisual(kind: "glyph")
        v.icon = icon
        return v
    }

    /// 一张卡里某条读数的原始值（`dial` 的角度来源就是它）。没有这条读数 / 值不是数字 → nil。
    ///
    /// 读哪条由声明里的 `bearingFrom` 指定（缺省 `winddir`），原生不写死 ——
    /// 换一张卡的风向字段只改规则表，不用重打基座。
    private static func rawValueOf(_ value: Any?, field: String) -> Double? {
        guard !field.isEmpty, let items = value as? [Any] else { return nil }
        for item in items {
            guard let d = item as? [String: Any] else { continue }
            let key = (d["key"] as? String) ?? ((d["key"] as? NSNumber)?.stringValue ?? "")
            guard key == field else { continue }
            return parseNumberText(d["value"] as? String)
        }
        return nil
    }

    private static func parseReadings(_ value: Any?, moduleKey: String, styles: [String: WidgetVisualStyle]) -> [WidgetReading] {
        guard let items = value as? [Any] else { return [] }
        return items.compactMap { item in
            guard let d = item as? [String: Any] else { return nil }
            // key 和 value 缺一个 / 是空串 → 这条读数**不渲染**（缺数据不编数，别给个空壳）
            let readingKey = (d["key"] as? String) ?? ((d["key"] as? NSNumber)?.stringValue ?? "")
            let rawValue = (d["value"] as? String) ?? ""
            guard !readingKey.isEmpty, !rawValue.isEmpty else { return nil }
            var r = WidgetReading()
            r.key = readingKey
            // 名字 / 单位可以是空串：视图那边见到空就不画
            r.label = (d["label"] as? String) ?? ""
            r.value = rawValue
            r.unit = (d["unit"] as? String) ?? ""
            // 这三样都是**声明**，接口可以不给：按 key 查 token 段的静态表
            let style = styles["\(moduleKey).\(r.key)"]
            let ownAccent = (d["accent"] as? String) ?? ""
            if ownAccent.isEmpty, let styleAccent = style?.accent, !styleAccent.isEmpty {
                r.accent = styleAccent
            } else {
                r.accent = ownAccent.isEmpty ? "water" : ownAccent
            }
            r.small = (d["small"] as? NSNumber)?.boolValue ?? style?.small ?? false
            // 数据给了完整 visual 就用它（契约：visual-given-wins-over-declaration）；
            // 没给就按 token 段的声明现算 —— dial 的角度数据段不给也能按 bearingFrom 推
            let bearingFrom = (style?.bearingFrom).flatMap { $0.isEmpty ? nil : $0 } ?? "winddir"
            r.visual = parseVisual(d["visual"]) ?? visualFromStyle(style, value: r.value,
                                                                   extra: d["visual"] as? [String: Any],
                                                                   bearingFallback: Self.rawValueOf(value, field: bearingFrom))
            if let delta = d["delta"] as? [String: Any] {
                // payload 只给数据：`value` 是**带符号**的数值原文（"-0.2" / "0.3"）。
                // 方向就是符号本身，这里判一次存进模型（dir 是视图字段，不出 JSON）；
                // 显示的文本去掉符号 —— 箭头已经在表达方向，`▼ -0.2` 是同一件事说两遍。
                let text = (delta["value"] as? String) ?? ""
                let num = parseNumberText(text) ?? 0
                let sign = num > 0 ? 1 : (num < 0 ? -1 : 0)
                var shown = text
                if shown.hasPrefix("-") || shown.hasPrefix("+") { shown.removeFirst() }
                r.delta = WidgetDelta(
                    dir: sign,
                    value: sign == 0 ? "" : shown
                )
            }
            if let peak = d["peak"] as? [String: Any] {
                var p = WidgetPeak()
                if let max = peak["max"] as? [String: Any] {
                    p.maxValue = (max["value"] as? String) ?? ""
                    p.maxTime = (max["time"] as? String) ?? ""
                }
                if let min = peak["min"] as? [String: Any] {
                    p.minValue = (min["value"] as? String)
                    p.minTime = (min["time"] as? String) ?? ""
                }
                if !p.maxValue.isEmpty { r.peak = p }
            }
            r.stateSlot = (d["stateSlot"] as? NSNumber)?.boolValue ?? style?.stateSlot ?? false
            r.state = (d["state"] as? String) ?? ""
            r.attachText = (d["attachText"] as? String) ?? ""
            return r
        }
    }
}
