//
//  EcowittWidgetViews.swift
//  EcowittWidget
//
//  payload v4 的三套布局 + primitive 层 + 8 种视觉件。
//
//  分工（DESIGN-SPEC-v4 第 1 节）：
//  - L1 primitive：.head / .chip / .value / .unit / .row-line / .well / .foot / .axis
//    只读 token，零魔法数字。
//  - L2 layout：small / medium / large(主模块 + tiles)，只有结构没有具体尺寸。
//  - 数据全部来自 payload，这里不换算、不翻译。
//
//  改这个文件要重编 .appex；改颜色字号图标文案不用。
//

import SwiftUI
import WidgetKit

// MARK: - 一次渲染要用的全部 token

struct WidgetStyle {
    let palette: WidgetPalette
    let shape: WidgetShape
    let type: WidgetTypeScale
    let icons: [String: [String]]
    /// 曲线几何与字缩系数：同样是 payload 决定的可调值，只是不属于「形状」
    let chart: WidgetChart
    let textShrink: WidgetTextShrink

    init(p: WidgetPayloadV4, family: String) {
        palette = p.theme
        shape = p.shape
        type = p.type(family)
        icons = p.icons
        chart = p.chart
        textShrink = p.textShrink
    }

    /// 画一个 24 网格线描图标。线宽按尺寸等比缩放，任何档位都与设计稿同粗细。
    @ViewBuilder
    func icon(_ name: String, size: CGFloat, color: Color, weight: CGFloat = 1.6) -> some View {
        // **找不到就空着**：不拿别的图标顶上，画个不相干的图形比不画更误导
        let d = icons[name]?.first ?? ""
        SVGShape(d: d)
            .stroke(color, style: StrokeStyle(
                lineWidth: max(0.6, weight * size / 24),
                lineCap: .round,
                lineJoin: .round
            ))
            .frame(width: size, height: size)
    }
}

// MARK: - 卡片容器

struct WidgetCard<Content: View>: View {
    let s: WidgetStyle
    let content: Content

    init(s: WidgetStyle, @ViewBuilder content: () -> Content) {
        self.s = s
        self.content = content()
    }

    var body: some View {
        content
            // 外面距读 payload 的 shape.inset.ios（默认 0）：WidgetKit 已经给了 16pt content margin，
            // 再叠设计稿的 cardPadding(12) 等于两边各缩 28pt，medium 那种扁盒子直接放不下数据。
            .padding(s.shape.insetIos)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        // 背景**只由 containerBackground 提供**（见 EcowittWidget.swift 的 widgetBackground）。
        // 自己再画一层就是两层：系统那层在深色下会被轻微调色，交界处就是一圈色差。
        // 想换底色改 payload 的 theme.bg，不用重打基座。
    }
}

// MARK: - L1 primitive

/// 模块头只有一种：chip + 模块名 + 时间/图标。四个形态共用。
struct CardHead: View {
    let s: WidgetStyle
    let icon: String
    let name: String
    let meta: String
    let accent: Color
    var nameUppercased = false
    /// 顶栏手动刷新：显隐/图标来自 payload 的 `fetch.refreshButton`（token 段，热更）
    var refreshShow = false
    var refreshIcon = "refresh"
    /// 正在刷新（点了刷新、结果还没回来）：图标换成 busy 图标、颜色换成模块色，
    /// 右边的时间也换成「刷新中…」—— WidgetKit 跑不了动画，这几样一起变才看得出来
    var refreshBusy = false
    var refreshBusyIcon = "spinner"
    /// 「刷新中」的文案（`labels.refreshing`），空串就不换文案
    var refreshingLabel = ""

    /// 图标位上现在该画哪个 glyph
    private var refreshGlyph: String { refreshBusy ? refreshBusyIcon : refreshIcon }
    /// 刷新时整组（图标 + 文案）换成模块色，平时是 muted
    private var busyTint: Color { accent }
    private var isBusyLabel: Bool { refreshBusy && !refreshingLabel.isEmpty }
    /// 顶栏右侧文案：刷新中换成「刷新中…」，平时是时间
    private var metaText: String { isBusyLabel ? refreshingLabel : meta }
    private var metaColor: Color { isBusyLabel ? busyTint : s.palette.muted }
    /// 模块名最多几行：small 给 2 行（长名字换行 + 省略号，别把刷新/时间挤掉）；
    /// medium 盒子矮，仍只留 1 行（跟 Android 的 small 两行 / medium 一行对齐）
    var nameLines = 1

    var body: some View {
        HStack(spacing: s.shape.cardGap) {
            ZStack {
                RoundedRectangle(cornerRadius: s.shape.chipRadius, style: .continuous)
                    .fill(accent.opacity(0.11))
                s.icon(icon, size: s.shape.chipSize * 0.6, color: accent)
            }
            .frame(width: s.shape.chipSize, height: s.shape.chipSize)

            Text(nameUppercased ? name.uppercased() : name)
                .font(.system(size: s.type.name, weight: .semibold))
                .foregroundColor(s.palette.ink)
                .lineLimit(nameLines)
                .truncationMode(.tail)

            Spacer(minLength: 2)

            if refreshShow {
                if #available(iOS 17.0, *) {
                    // 17+：原地刷新，不跳 App
                    Button(intent: WidgetRefreshIntent()) {
                        // 只扩左右：图标 12pt，点击区 28×12（跟安卓的 26×14 一个思路 ——
                        // 高度不涨，不占顶栏的垂直空间；contentShape 让透明区也算可点）
                        s.icon(refreshGlyph, size: 12,
                               color: refreshBusy ? busyTint : s.palette.muted,
                               weight: refreshBusy ? 2.2 : 1.6)
                            .frame(width: 28, height: 12)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                } else {
                    // 15/16：没有交互式 widget，画个图标当提示，点卡片照旧走 widgetURL 进 App
                    s.icon(refreshGlyph, size: 12, color: s.palette.muted)
                }
            }

            Text(metaText)
                .font(.system(size: s.type.caption))
                .foregroundColor(metaColor)
                .lineLimit(1)
        }
        .frame(minHeight: s.shape.chipSize, alignment: .leading)
    }
}

/// 数值行只有一种：数值 + 单位（单位贴基线）
struct ValueLine: View {
    let s: WidgetStyle
    let value: String
    let unit: String
    /// 正常档字号；small = true 时改用四位数值那一档
    let size: CGFloat
    var small = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: s.shape.sp(1)) {
            Text(value)
                .font(.system(size: small ? s.type.valueSmall : size, weight: .semibold).monospacedDigit())
                .foregroundColor(s.palette.ink)
                .lineLimit(1)
                .minimumScaleFactor(s.textShrink.value)
            if !unit.isEmpty {
                Text(unit)
                    .font(.system(size: s.type.unit, weight: .medium))
                    .foregroundColor(s.palette.muted)
                    .lineLimit(1)
            }
        }
    }
}

/// 极值留几个：both = 最大 + 最小（设计稿原样）、maxOnly = 只留最大、none = 都不留
enum PeakMode: Equatable {
    case both
    case maxOnly
    case none
}

/// 变化量 + 极值同一行，极值不重复印单位
struct MetaRow: View {
    let s: WidgetStyle
    let reading: WidgetReading
    var size: CGFloat?
    /// 默认 both：small / 主模块 / 瓦片不传就是原行为，只有 medium 由 payload 决定
    var peaks: PeakMode = .both

    var body: some View {
        let fs = size ?? s.type.foot
        HStack(spacing: s.shape.sp(4)) {
            // 值是空串就不画：只剩一个 ▲ 没有意义
            if let delta = reading.delta, delta.dir != 0, !delta.value.isEmpty {
                HStack(spacing: s.shape.sp(1)) {
                    Text(delta.dir > 0 ? "▲" : "▼")
                    Text(delta.value)
                }
                .font(.system(size: fs).monospacedDigit())
                .foregroundColor(delta.dir > 0 ? s.palette.up : s.palette.down)
            }
            // 极值可能只有一边：max 为空就整个不画，min 为空就只留 max
            if let peak = reading.peak, peaks != .none, !peak.maxValue.isEmpty {
                HStack(spacing: s.shape.sp(1)) {
                    s.icon("maxOut", size: 8, color: s.palette.up, weight: 2.6)
                    Text(peak.maxValue)
                }
                .font(.system(size: fs).monospacedDigit())
                .foregroundColor(s.palette.up)
                if let min = peak.minValue, !min.isEmpty, peaks == .both {
                    HStack(spacing: s.shape.sp(1)) {
                        s.icon("minOut", size: 8, color: s.palette.down, weight: 2.6)
                        Text(min)
                    }
                    .font(.system(size: fs).monospacedDigit())
                    .foregroundColor(s.palette.down)
                }
            }
        }
        .lineLimit(1)
        // 放不下先缩字，别直接截断（medium 左栏最挤的就是这一行）
        .minimumScaleFactor(s.textShrink.meta)
        // 这一行必须按**自然宽度**报尺寸：lineLimit(1) 只会报「塞进提议宽度的宽度」，
        // 于是左栏宽度被主数值那行定死 —— 温度 21.4（81pt）窄于极值行（95pt）就被压成 …，
        // 气压 1013.8（124pt）刚好更宽所以看不出问题。实测：把温度补两位后就正常了。
        .fixedSize(horizontal: true, vertical: false) // 允许 fixedSize：取自然宽度
    }
}

/// 次要读数只有一种：label 左、值右。
/// 目前没有尺寸用到「一坨多行明细」（主模块 / tile 的 slots 都是 1），先留着这个 primitive。
struct RowLineView: View {
    let s: WidgetStyle
    let row: WidgetRow
    var compact = true

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: s.shape.sp(3)) {
            Text(row.label)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 2)
            HStack(spacing: s.shape.sp(1)) {
                Text(row.value)
                    .fontWeight(.semibold)
                    .foregroundColor(s.palette.ink)
                if !row.unit.isEmpty {
                    Text(row.unit)
                        .foregroundColor(s.palette.muted)
                }
            }
            .lineLimit(1)
        }
        .font(.system(size: compact ? s.type.detail : s.type.sub))
        .foregroundColor(s.palette.muted)
    }
}

/// 第二行只有一种：整句（From SW · Gust 26.3）优先，否则「另一条读数」label 左、值右
struct AttachLine: View {
    let s: WidgetStyle
    /// 读数里的 attachText（普通字段，JS 还在下发）；有它就整句显示
    let text: String
    /// readings[] 里除主读数之外的第一条，见 WidgetPayloadV4.secondaryReading
    let second: WidgetReading?
    var size: CGFloat?

    var body: some View {
        Group {
            if !text.isEmpty {
                Text(text)
                    .foregroundColor(s.palette.muted)
            } else if let second = second {
                HStack(spacing: s.shape.sp(1)) {
                    Text(second.label)
                        .foregroundColor(s.palette.muted.opacity(0.85))
                    Text(second.value + (second.unit.isEmpty ? "" : " " + second.unit))
                        .foregroundColor(s.palette.muted)
                }
            }
        }
        .font(.system(size: size ?? s.type.sub))
        .lineLimit(1)
        .minimumScaleFactor(s.textShrink.attach)
    }
}

/// 曲线下方的时间轴：三段刻度（起点 / 中点 / 终点）。medium 与 主模块 共用。
struct AxisRow: View {
    let s: WidgetStyle
    let labels: [String]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(labels.indices, id: \.self) { index in
                Text(labels[index])
                    .font(.system(size: s.type.axis))
                    .foregroundColor(s.palette.muted)
                    .lineLimit(1)
                if index < labels.count - 1 { Spacer(minLength: 4) }
            }
        }
    }
}

// MARK: - 8 种视觉件

struct VisualView: View {
    let s: WidgetStyle
    let visual: WidgetVisual
    let accent: Color
    /// 紧凑档（瓦片 / medium 左栏）
    var xs = false

    private var viz: WidgetVizSize { xs ? s.shape.vizXs : s.shape.viz }

    var body: some View {
        switch visual.kind {
        case "glyph": glyph
        case "ring": ring
        case "dial": dial
        case "gauge": gauge
        case "uv": uvBar
        case "bars": bars
        case "sun": sun
        case "battery": battery
        default: EmptyView()
        }
    }

    // 线描图标
    private var glyph: some View {
        s.icon(visual.icon,
               size: viz.glyphW,
               color: accent)
            .frame(width: viz.glyphW, height: viz.glyphH)
    }

    // 环形填充：湿度 / 土壤
    private var ring: some View {
        let side = viz.ring
        let thickness = xs ? 2 : s.shape.ringInset
        let ico = xs ? s.shape.ringIcoXs : s.shape.ringIco
        return ZStack {
            Circle().strokeBorder(s.palette.well, lineWidth: thickness)
            Circle()
                .trim(from: 0, to: min(1, max(0, visual.fill / 100)))
                .stroke(accent, style: StrokeStyle(lineWidth: thickness, lineCap: .butt))
                .rotationEffect(.degrees(-90))
            s.icon(visual.icon.isEmpty ? "humidity" : visual.icon, size: ico, color: accent)
        }
        .frame(width: side, height: side)
    }

    // 风向罗盘
    private var dial: some View {
        let side = viz.compass
        return ZStack {
            Circle().stroke(accent.opacity(0.34), lineWidth: 1)
            if !xs {
                Text("N").font(.system(size: s.type.tick)).foregroundColor(s.palette.muted).offset(y: -side / 2 + 4)
                Text("S").font(.system(size: s.type.tick)).foregroundColor(s.palette.muted).offset(y: side / 2 - 4)
                Text("W").font(.system(size: s.type.tick)).foregroundColor(s.palette.muted).offset(x: -side / 2 + 4)
                Text("E").font(.system(size: s.type.tick)).foregroundColor(s.palette.muted).offset(x: side / 2 - 4)
            }
            // 紧凑档不画 N/S/W/E（设计稿只有默认档有刻度），箭头也放大到 70%：
            // 26dp 的罗盘里 56% 只有 14dp，实机上几乎看不清
            // 气象惯例：`bearing` 是风的**来源**方位（payload 里就是 winddir 原样），
            // 箭头要指向气流**去向**，所以这里加 180。角度换算是画的事，不进数据段。
            s.icon("arrow", size: side * (xs ? 0.70 : 0.56), color: accent)
                .rotationEffect(.degrees(visual.bearing + 180))
        }
        .frame(width: side, height: side)
    }

    // 半圆刻度 + 指针：气压 / CO₂
    private var gauge: some View {
        let w = viz.gauge
        let h = w / 2 + 2
        let ratio = min(1, max(0, visual.ratio < 0 ? 0 : visual.ratio))
        return Canvas { context, size in
            let scale = size.width / 100
            let center = CGPoint(x: 50 * scale, y: 50 * scale)
            let radius = 46 * scale
            func arcPath(to: Double) -> Path {
                var p = Path()
                // SwiftUI 的 y 轴朝下：角度 180° → 360° 走的是上半圆
                p.addArc(center: center, radius: radius,
                         startAngle: .degrees(180),
                         endAngle: .degrees(180 + 180 * to),
                         clockwise: false)
                return p
            }
            context.stroke(arcPath(to: 1), with: .color(accent.opacity(0.34)),
                           style: StrokeStyle(lineWidth: 4 * scale, lineCap: .butt))
            context.stroke(arcPath(to: ratio), with: .color(accent),
                           style: StrokeStyle(lineWidth: 4 * scale, lineCap: .round))
            let angle = Double.pi - Double.pi * ratio
            var needle = Path()
            needle.move(to: center)
            needle.addLine(to: CGPoint(
                x: (50 + 32 * cos(angle)) * scale,
                y: (50 - 32 * sin(angle)) * scale
            ))
            context.stroke(needle, with: .color(s.palette.ink),
                           style: StrokeStyle(lineWidth: max(0.8, 1.6 * scale), lineCap: .round))
        }
        .frame(width: w, height: h)
    }

    // 渐变色标：UV
    private var uvBar: some View {
        let w = viz.uvbar
        let h: CGFloat = 6
        return ZStack(alignment: .leading) {
            RoundedRectangle(cornerRadius: 3, style: .continuous)
                .fill(LinearGradient(colors: s.shape.uvScale,
                                     startPoint: .leading, endPoint: .trailing))
            Rectangle()
                .fill(s.palette.ink)
                .frame(width: 4, height: xs ? 6 : 12)
                .overlay(Rectangle().stroke(s.palette.bg, lineWidth: 1))
                .offset(x: max(0, min(w - 4, w * visual.pos / 100 - 2)))
        }
        .frame(width: w, height: h)
    }

    // 柱状：雨强 / PM
    private var bars: some View {
        let h = viz.barsH
        let mx = max(visual.values.max() ?? 1, 0.001)
        return HStack(alignment: .bottom, spacing: s.shape.sp(1)) {
            ForEach(visual.values.indices, id: \.self) { index in
                let ratio = max(0.08, visual.values[index] / mx)
                let lit = index >= visual.values.count - 2
                RoundedRectangle(cornerRadius: 1)
                    .fill(accent.opacity(lit ? 1 : 0.5))
                    .frame(width: 4, height: h * CGFloat(ratio))
            }
        }
        .frame(height: h, alignment: .bottom)
    }

    // 光圈：光照
    private var sun: some View {
        let side = viz.sun
        return ZStack {
            Circle().stroke(accent.opacity(0.42), lineWidth: 1)
            s.icon(visual.icon.isEmpty ? "sun" : visual.icon, size: side * 0.6, color: accent)
        }
        .frame(width: side, height: side)
    }

    // 电池：外框 + 5 格 + 电极，≤1 格转告警红
    private var battery: some View {
        let h = viz.batteryH
        let cells = 5
        let level = min(cells, max(0, visual.level))
        let low = level <= 1
        return HStack(spacing: s.shape.sp(1)) {
            HStack(spacing: s.shape.cellGap) {
                ForEach(Array(0..<cells), id: \.self) { index in
                    RoundedRectangle(cornerRadius: 1)
                        .fill(index < level
                              ? (low ? s.palette.danger : s.palette.ok)
                              : s.palette.ink.opacity(0.14))
                        .frame(width: s.shape.cellW)
                }
            }
            .padding(s.shape.sp(1))
            .frame(height: h)
            .overlay(
                RoundedRectangle(cornerRadius: 2)
                    .stroke(s.palette.ink.opacity(0.42), lineWidth: 1)
            )
            RoundedRectangle(cornerRadius: 1)
                .fill(s.palette.ink.opacity(0.42))
                .frame(width: 2, height: h * 0.44)
        }
        .frame(height: h)
    }
}

// MARK: - 趋势图（medium 与 主模块 共用；只有它们有曲线）

struct TrendChart: View {
    let points: [(t: Double, v: Double)]
    /// x 轴右端（毫秒）＝ `payload.observedAt`；0 = 没有锚点，退回按数据跨度铺满
    let anchor: Double
    let accent: Color
    let border: Color
    /// 网格位置 / 线宽 / 圆点半径 / 虚线 / 留白 / 取景 / x 轴跨度 / 最少点数，全部来自 payload
    let chart: WidgetChart

    var body: some View {
        Canvas { context, size in
            guard points.count >= chart.minPoints, size.width > 1, size.height > 1 else { return }
            // 网格：y 位置是「占可视高度的比例」，不是绝对坐标
            for ratio in chart.gridRatios {
                let y = size.height * ratio
                var grid = Path()
                grid.move(to: CGPoint(x: 0, y: y))
                grid.addLine(to: CGPoint(x: size.width, y: y))
                context.stroke(grid, with: .color(border),
                               style: StrokeStyle(lineWidth: chart.gridW, dash: chart.dash))
            }
            let geometry = ChartGeometry(points: points, size: size, chart: chart, anchor: anchor)
            context.stroke(geometry.line, with: .color(accent),
                           style: StrokeStyle(lineWidth: chart.lineW, lineCap: .round, lineJoin: .round))
            let last = geometry.last
            let dot = Path(ellipseIn: CGRect(x: last.x - chart.dotR,
                                             y: last.y - chart.dotR,
                                             width: chart.dotR * 2,
                                             height: chart.dotR * 2))
            context.fill(dot, with: .color(accent))
        }
    }
}

/// 单调三次插值：压掉锯齿又不至于过冲（与 HTML 的 path() 同一套算法）
private struct ChartGeometry {
    let line: Path
    let last: CGPoint

    init(points: [(t: Double, v: Double)], size: CGSize, chart: WidgetChart, anchor: Double) {
        let rawValues = points.map { $0.v }
        var minV = rawValues.min() ?? 0
        var maxV = rawValues.max() ?? 1
        // 值域取景：上下各留 padRatio 的跨度，最少 minPad 个单位
        let pad = max((maxV - minV) * Double(chart.padRatio), Double(chart.minPad))
        minV -= pad
        maxV += pad
        let spanV = max(maxV - minV, 0.0001)

        // x 轴 = **固定窗口**（右端锚在 observedAt，宽度取 chart.domainMs），不是数据自己的跨度。
        // 按数据最早/最晚取范围的话，设备刚开机只传了几小时时，那几小时会被拉满整幅图，
        // 底下刻度却写着 24 小时 —— 数据和坐标轴对不上。没有锚点（老 payload）才退回旧算法。
        let xs = points.map { $0.t }
        let dataFirst = xs.min() ?? 0
        let dataLast = xs.max() ?? 1
        let useAnchor = anchor > 0 && chart.domainMs > 0
        let x1 = useAnchor ? anchor : dataLast
        let x0 = useAnchor ? anchor - chart.domainMs : dataFirst
        let spanX = max(x1 - x0, 0.0001)

        // 采样区留白；画布比留白还窄时不能出现负宽度，否则曲线会镜像翻转
        let padX = Double(chart.padX)
        let padY = Double(chart.padY)
        let innerW = max(0, Double(size.width) - padX * 2)
        let innerH = max(0, Double(size.height) - padY * 2)

        let pts = points.map { point -> CGPoint in
            // 落到窗口外的点（后端给了窗口边界之外的采样）夹到边线，不许跑到画布外
            let ratio = min(1, max(0, (point.t - x0) / spanX))
            let x = padX + ratio * innerW
            let y = Double(size.height) - padY - (point.v - minV) / spanV * innerH
            return CGPoint(x: x, y: y)
        }

        var path = Path()
        if pts.count >= 2 {
            var slopes: [CGFloat] = []
            for index in 1..<pts.count {
                let dx = pts[index].x - pts[index - 1].x
                slopes.append(dx == 0 ? 0 : (pts[index].y - pts[index - 1].y) / dx)
            }
            var tangents = [CGFloat](repeating: 0, count: pts.count)
            tangents[0] = slopes[0]
            tangents[pts.count - 1] = slopes[slopes.count - 1]
            if pts.count > 2 {
                for index in 1..<(pts.count - 1) {
                    let a = slopes[index - 1]
                    let b = slopes[index]
                    tangents[index] = (a * b <= 0 || a == 0 || b == 0) ? 0 : 2 / (1 / a + 1 / b)
                }
            }
            path.move(to: pts[0])
            for index in 0..<(pts.count - 1) {
                let a = pts[index]
                let b = pts[index + 1]
                let dx = (b.x - a.x) / 3
                path.addCurve(
                    to: b,
                    control1: CGPoint(x: a.x + dx, y: a.y + tangents[index] * dx),
                    control2: CGPoint(x: b.x - dx, y: b.y - tangents[index + 1] * dx)
                )
            }
        }
        line = path
        last = pts.last ?? .zero
    }
}

// MARK: - small：一条突出读数 + 一个附带项

struct SmallCardView: View {
    let p: WidgetPayloadV4
    private var s: WidgetStyle { WidgetStyle(p: p, family: "small") }

    var body: some View {
        let entry = p.feature(in: p.modules)
        let module = entry?.module
        let reading = entry?.reading
        let accent = s.palette.accent(module?.accent ?? "temp")

        return WidgetCard(s: s) {
            VStack(alignment: .leading, spacing: s.shape.cardGap) {
                CardHead(s: s,
                         icon: module?.icon ?? "",
                         name: module?.label ?? "",
                         meta: p.updatedShort,
                         accent: accent,
                         refreshShow: p.refreshButtonShow,
                         refreshIcon: p.refreshButtonIcon,
                         refreshBusy: p.refreshing,
                         refreshBusyIcon: p.refreshButtonBusyIcon,
                         refreshingLabel: p.refreshingLabel,
                         nameLines: 2)
                HStack(alignment: .center, spacing: s.shape.sp(2)) {
                    VStack(alignment: .leading, spacing: s.shape.sp(1)) {
                        ValueLine(s: s,
                                  value: reading?.value ?? "—",
                                  unit: reading?.unit ?? "",
                                  size: s.type.value,
                                  small: reading?.small ?? false)
                        if let reading = reading {
                            MetaRow(s: s, reading: reading, size: s.type.foot)
                        }
                    }
                    Spacer(minLength: 2)
                    rightSlot(module: module, reading: reading, accent: accent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                foot(module: module, reading: reading)
            }
        }
    }

    /// 右侧槽位：状态文案优先；小卡默认不画签名，只有显式声明 inSmall 的才画
    @ViewBuilder
    private func rightSlot(module: WidgetModule?, reading: WidgetReading?, accent: Color) -> some View {
        let state = reading?.state ?? ""
        let visual = reading?.visual
        let hidden = (reading?.stateSlot ?? false) || !(visual?.inSmall ?? false)
        if !state.isEmpty {
            Text(state)
                .font(.system(size: s.type.sub, weight: .semibold))
                .foregroundColor(accent)
                .lineLimit(1)
        } else if !hidden, let visual = visual {
            VisualView(s: s, visual: visual, accent: accent)
        } else {
            EmptyView()
        }
    }

    /// 第二行：attachText 那句优先，否则 readings[] 里除主读数之外的第一条。
    /// 条数上限来自 payload 的 slots.small（默认 2）；只有一条读数时整行不画。
    @ViewBuilder
    private func foot(module: WidgetModule?, reading: WidgetReading?) -> some View {
        HStack(spacing: 0) {
            if let module = module, p.slots.small >= 2 {
                AttachLine(s: s,
                           text: reading?.attachText ?? "",
                           second: p.secondaryReading(for: module, featured: reading),
                           size: s.type.foot)
            }
            Spacer(minLength: 2)
        }
    }
}

// MARK: - medium：同一条读数 + 它的趋势

struct MediumCardView: View {
    let p: WidgetPayloadV4
    private var s: WidgetStyle { WidgetStyle(p: p, family: "medium") }

    var body: some View {
        let entry = p.feature(in: p.modules)
        let module = entry?.module
        let reading = entry?.reading
        let accent = s.palette.accent(module?.accent ?? "temp")

        return WidgetCard(s: s) {
            VStack(alignment: .leading, spacing: s.shape.cardGap) {
                CardHead(s: s,
                         icon: module?.icon ?? "",
                         name: module?.label ?? "",
                         meta: p.updatedShort,
                         accent: accent,
                         refreshShow: p.refreshButtonShow,
                         refreshIcon: p.refreshButtonIcon,
                         refreshBusy: p.refreshing,
                         refreshBusyIcon: p.refreshButtonBusyIcon,
                         refreshingLabel: p.refreshingLabel)
                // 左栏**不加任何宽度约束** —— 与 large 的 主模块 同一条规则：
                // HStack 先把不灵活的文字栏按理想宽度摆好，剩下的全给显式 maxWidth: .infinity 的曲线栏。
                // 一旦给左栏套 frame(width:) / frame(maxWidth:) / fixedSize，它就成了「定宽框」：
                // 框比内容宽 → 内容到曲线之间空一片；框比内容窄 → 字被 minimumScaleFactor 压小。
                HStack(alignment: .center, spacing: s.shape.sp(5)) {
                    // 与 small 的 main / foot 同构：数值+变化量在剩余空间里居中，附带项压列底
                    VStack(alignment: .leading, spacing: s.shape.sp(2)) {
                        VStack(alignment: .leading, spacing: s.shape.sp(1)) {
                            ValueLine(s: s,
                                      value: reading?.value ?? "—",
                                      unit: reading?.unit ?? "",
                                      size: s.type.value,
                                      small: reading?.small ?? false)
                            if let reading = reading, p.detailMediumMeta {
                                MetaRow(s: s, reading: reading, size: s.type.state, peaks: metaPeaks)
                            }
                        }
                        .frame(maxHeight: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: .infinity, alignment: .topLeading)
                    // 左栏取「最宽那一行」的自然宽度，别的行不许把它压窄。
                    // 不取的话列宽会被主数值那一行决定：温度主数值 81pt < 极值行 95pt，
                    // 极值行就被压到 81 并砍成 …（气压反过来，主数值更宽所以没这问题）。
                    .fixedSize(horizontal: true, vertical: false) // 允许 fixedSize：只为取自然宽度

                    VStack(alignment: .leading, spacing: s.shape.sp(1)) {
                        if let module = module, module.series.count >= s.chart.minPoints {
                            TrendChart(points: module.series,
                                       anchor: p.observedAtMs,
                                       accent: accent,
                                       border: s.palette.border,
                                       chart: s.chart)
                        } else {
                            emptyChart
                        }
                        axis
                    }
                    // 曲线栏必须显式吃掉剩余宽度：Canvas / AxisRow 的理想宽度都很小，
                    // 不给 maxWidth 的话整行会按内容居中，中间就是一大片空白
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                footer(module: module, reading: reading)
            }
        }
    }

    /// 极值格数，来自 payload 的 shape.detail.medium.peaks（解析层已把非法值落到 'both'）
    private var metaPeaks: PeakMode {
        switch p.detailMediumPeaks {
        case "max": return .maxOnly
        case "none": return .none
        default: return .both
        }
    }

    private var emptyChart: some View {
        VStack(spacing: s.shape.sp(2)) {
            s.icon("chart", size: 22, color: s.palette.muted.opacity(0.7))
            Text(p.emptyTitle)
                .font(.system(size: s.type.state, weight: .semibold))
                .foregroundColor(s.palette.muted)
            Text(p.emptyBody)
                .font(.system(size: s.type.state))
                .foregroundColor(s.palette.muted.opacity(0.8))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RoundedRectangle(cornerRadius: s.shape.wellRadius, style: .continuous).fill(s.palette.well))
    }

    private var axis: some View {
        AxisRow(s: s, labels: p.axisLabels)
    }

    /// 底栏与小卡同一套展示：attachText 那句优先，否则 readings[] 里除主读数之外的第一条。
    /// 一条次要数据只出现在一个位置（左栏不再放）；payload 关掉 attach 或 slots.medium 不够就只留右侧。
    @ViewBuilder
    private func footer(module: WidgetModule?, reading: WidgetReading?) -> some View {
        HStack(spacing: 0) {
            if let module = module, p.detailMediumAttach, p.slots.medium >= 2 {
                AttachLine(s: s,
                           text: reading?.attachText ?? "",
                           second: p.secondaryReading(for: module, featured: reading),
                           size: s.type.foot)
            }
            Spacer(minLength: 4)
            Text(p.footerLeft)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .font(.system(size: s.type.foot))
        .foregroundColor(s.palette.muted)
        .minimumScaleFactor(s.textShrink.footer)
    }
}

// MARK: - large：主模块 + 瓦片

struct LargeDashboardView: View {
    let p: WidgetPayloadV4
    private var s: WidgetStyle { WidgetStyle(p: p, family: "large") }

    var body: some View {
        // 首块就是 modules[0]（排序即首块），不用再搬位置
        let ordered = p.modules
        return WidgetCard(s: s) {
            VStack(alignment: .leading, spacing: s.shape.cardGapLarge) {
                station
                GeometryReader { geo in
                    let plan = LargeLayout.plan(
                        count: ordered.count,
                        budget: geo.size.height,
                        zoneGap: s.shape.cardGapLarge,
                        mainCap: p.mainCap,
                        tileMin: p.tileMin,
                        mainMin: p.mainMin
                    )
                    blocks(modules: ordered, plan: plan)
                        // 同样用 maxWidth 提议：子块自带 maxWidth，定宽框只会让它们各自按内容宽
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }
    }

    /// 顶栏：站名 + 更新时间。brand（ecowitt 字样）JS 已不再下发，只留 station。
    private var station: some View {
        // 刷新中：图标换成 busy 图标 + 加粗 + 用强调色，时间位换成「刷新中…」——
        // WidgetKit 跑不了动画，几样一起变才明显
        let busy = p.refreshing
        let busyTint = s.palette.water
        return HStack(spacing: s.shape.sp(3)) {
            Text(p.station)
                .font(.system(size: s.type.station))
                .foregroundColor(s.palette.ink)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 2)
            if p.refreshButtonShow {
                if #available(iOS 17.0, *) {
                    Button(intent: WidgetRefreshIntent()) {
                        // 同上：只扩左右，高度保持 12pt。刷新中换 busy 图标（WidgetKit 不能转圈）
                        s.icon(busy ? p.refreshButtonBusyIcon : p.refreshButtonIcon,
                               size: 12,
                               color: busy ? busyTint : s.palette.muted,
                               weight: busy ? 2.2 : 1.6)
                            .frame(width: 28, height: 12)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                } else {
                    s.icon(busy ? p.refreshButtonBusyIcon : p.refreshButtonIcon,
                           size: 12, color: s.palette.muted)
                }
            }
            Text(busy ? p.refreshingLabel : p.updatedShort)
                .font(.system(size: s.type.state))
                .foregroundColor(busy ? busyTint : s.palette.muted)
                .lineLimit(1)
        }
    }

    @ViewBuilder
    private func blocks(modules: [WidgetModule], plan: LargePlan) -> some View {
        let shown = Array(modules.prefix(max(1, plan.shown)))
        if plan.mode == .pair {
            VStack(spacing: s.shape.cardGapLarge) {
                ForEach(shown.indices, id: \.self) { index in
                    heroBlock(module: shown[index], height: plan.mainH, tight: plan.mainH < 120)
                }
            }
        } else {
            VStack(spacing: s.shape.cardGapLarge) {
                if let 主模块 = shown.first {
                    heroBlock(module: 主模块, height: plan.mainH, tight: plan.mainH < 120)
                }
                tilesGrid(Array(shown.dropFirst()), plan: plan)
            }
        }
    }

    /// 瓦片网格：列数由高度预算决定，行高固定，块级覆盖自己的 accent
    @ViewBuilder
    private func tilesGrid(_ tiles: [WidgetModule], plan: LargePlan) -> some View {
        if !tiles.isEmpty {
            let cols = max(1, plan.tileCols)
            let rows = stride(from: 0, to: tiles.count, by: cols).map {
                Array(tiles[$0..<min($0 + cols, tiles.count)])
            }
            VStack(spacing: s.shape.cardGapLarge) {
                ForEach(rows.indices, id: \.self) { rowIndex in
                    let row = rows[rowIndex]
                    HStack(spacing: s.shape.cardGapLarge) {
                        ForEach(row.indices, id: \.self) { cellIndex in
                            tileBlock(module: row[cellIndex], height: plan.tileH)
                        }
                        // 最后一行不满时补空位，保证格子宽度一致
                        if row.count < cols {
                            ForEach(Array(row.count..<cols), id: \.self) { _ in
                                Color.clear.frame(maxWidth: .infinity)
                            }
                        }
                    }
                    .frame(height: plan.tileH)
                }
            }
        }
    }

    /// 主模块 = medium 的结构（头 + 趋势）。只有主读数：payload 的 slots.main 默认 1，
    /// 明细区（旧的 readings[].lines）JS 已不下发，这里不再画。
    private func heroBlock(module: WidgetModule, height: CGFloat, tight: Bool) -> some View {
        // 取哪条读数：规则在 WidgetPayloadV4.featuredReading（含 selection.featured）
        let reading = p.featuredReading(for: module) ?? WidgetReading()
        let accent = s.palette.accent(reading.accent)
        let padH: CGFloat = tight ? s.shape.sp(5) : s.shape.sp(6)
        let padV: CGFloat = tight ? s.shape.sp(4) : s.shape.sp(5)

        return VStack(alignment: .leading, spacing: s.shape.sp(2)) {
            HStack(spacing: s.shape.cardGap) {
                ZStack {
                    RoundedRectangle(cornerRadius: s.shape.chipRadius, style: .continuous)
                        .fill(accent.opacity(0.11))
                    s.icon(module.icon, size: s.shape.chipSize * 0.6, color: accent)
                }
                .frame(width: s.shape.chipSize, height: s.shape.chipSize)
                Text(module.label)
                    .font(.system(size: s.type.name, weight: .semibold))
                    .foregroundColor(s.palette.ink)
                    .lineLimit(1)
                heroState(reading: reading, accent: accent)
                Spacer(minLength: 2)
                Text(p.updatedShort)
                    .font(.system(size: s.type.caption))
                    .foregroundColor(s.palette.muted)
                    .lineLimit(1)
            }
            .frame(minHeight: s.shape.chipSize, alignment: .leading)

            HStack(alignment: .center, spacing: s.shape.sp(5)) {
                VStack(alignment: .leading, spacing: s.shape.sp(1)) {
                    ValueLine(s: s,
                              value: reading.value,
                              unit: reading.unit,
                              size: s.type.value,
                              small: reading.small || height < 140)
                    MetaRow(s: s, reading: reading, size: s.type.detail)
                }
                VStack(alignment: .leading, spacing: s.shape.sp(1)) {
                    if module.series.count >= s.chart.minPoints {
                        TrendChart(points: module.series,
                                       anchor: p.observedAtMs,
                                       accent: accent,
                                       border: s.palette.border,
                                       chart: s.chart)
                    } else {
                        emptyChart
                    }
                    AxisRow(s: s, labels: p.axisLabels)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxHeight: .infinity)
        }
        .padding(.horizontal, padH)
        .padding(.vertical, padV)
        .frame(maxWidth: .infinity, minHeight: height, maxHeight: height, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: s.shape.wellRadius, style: .continuous).fill(s.palette.well))
    }

    /// 2-up 中等瓦片：头（模块名 + 状态/签名）+ 数值行。
    /// 只有主读数：payload 的 slots.tile 默认 1，同行摘要与明细行（旧的 compact / readings[].lines）已下线。
    private func tileBlock(module: WidgetModule, height: CGFloat) -> some View {
        let reading = p.featuredReading(for: module) ?? WidgetReading()
        let accent = s.palette.accent(reading.accent)
        let tight = height < 70
        let pad: CGFloat = tight ? s.shape.tilePadTight : s.shape.tilePad

        return VStack(alignment: .leading, spacing: tight ? s.shape.lineGap : s.shape.blockGap) {
            HStack(spacing: s.shape.sp(1)) {
                Text(module.label)
                    .font(.system(size: s.type.title))
                    .foregroundColor(accent)
                    .lineLimit(1)
                Spacer(minLength: 1)
                stateSlot(reading: reading, accent: accent, xs: true)
            }
            HStack(alignment: .firstTextBaseline, spacing: s.shape.sp(1)) {
                Text(reading.value)
                    .font(.system(size: s.type.lower, weight: .semibold).monospacedDigit())
                    .foregroundColor(s.palette.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(s.textShrink.tileValue)
                if !reading.unit.isEmpty {
                    Text(reading.unit)
                        .font(.system(size: s.type.detail))
                        .foregroundColor(s.palette.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, pad)
        .padding(.vertical, pad)
        .frame(maxWidth: .infinity, minHeight: height, maxHeight: height, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: s.shape.wellRadius, style: .continuous).fill(s.palette.well))
    }

    /// 主模块 头部右侧：有雨画水滴、无雨留空；否则状态文案。
    /// **不画签名** —— 头部已经有 chip，再画一个是重复，还会把曲线挤窄（时间轴都被挤没了）。
    @ViewBuilder
    private func heroState(reading: WidgetReading, accent: Color) -> some View {
        if reading.stateSlot {
            if !reading.state.isEmpty {
                s.icon("rainfall", size: s.shape.viz.glyphW, color: accent)
            }
        } else if !reading.state.isEmpty {
            Text(reading.state)
                .font(.system(size: s.type.state, weight: .semibold))
                .foregroundColor(accent)
                .lineLimit(1)
        }
    }

    /// 瓦片右侧：状态槽有雨画水滴、无雨留空；否则状态文案；再否则签名（xs）
    @ViewBuilder
    private func stateSlot(reading: WidgetReading, accent: Color, xs: Bool) -> some View {
        if reading.stateSlot {
            if !reading.state.isEmpty {
                s.icon("rainfall", size: xs ? s.shape.vizXs.glyphW : s.shape.viz.glyphW, color: accent)
            }
        } else if !reading.state.isEmpty {
            Text(reading.state)
                .font(.system(size: s.type.state, weight: .semibold))
                .foregroundColor(accent)
                .lineLimit(1)
        } else if let visual = reading.visual, visual.inline {
            // 只看 inline：inSmall 是「小卡右侧」的规则（那里已经有 chip 了），
            // 瓦片里没有 chip，solar 这类 inSmall=false 的签名照样要画。
            VisualView(s: s, visual: visual, accent: accent, xs: xs)
        }
    }

    private var emptyChart: some View {
        VStack(spacing: s.shape.sp(1)) {
            s.icon("chart", size: 16, color: s.palette.muted.opacity(0.7))
            Text(p.emptyTitle)
                .font(.system(size: s.type.detail))
                .foregroundColor(s.palette.muted)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RoundedRectangle(cornerRadius: s.shape.wellRadius, style: .continuous).fill(s.palette.well.opacity(0.6)))
    }
}

// MARK: - iOS 16+ 锁屏 / iOS 17 StandBy（accessory families）

/// 这三档由系统着色（vibrant / accented）：不画卡片底色和配色，只用 `.primary` / `.secondary`
/// + `.widgetAccentable()` 交给系统决定高亮。内容只取「主角读数」—— 锁屏空间极小，一条读数比塞两块更像样。
/// 数据 / 文案照旧全部来自 payload（`feature(in:)` 跟首页三档同一个入口）。

@available(iOSApplicationExtension 16.0, *)
struct AccessoryInlineView: View {
    let p: WidgetPayloadV4

    var body: some View {
        if let f = p.feature(in: p.modules) {
            Text("\(f.module.label) \(f.reading.value)\(f.reading.unit)")
        } else {
            Text(p.station)
        }
    }
}

@available(iOSApplicationExtension 16.0, *)
struct AccessoryCircularView: View {
    let p: WidgetPayloadV4

    var body: some View {
        if let f = p.feature(in: p.modules) {
            VStack(spacing: 1) {
                Text(f.reading.value)
                    .font(.system(size: 17, weight: .semibold))
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .widgetAccentable()
                Text(f.reading.unit.isEmpty ? f.module.label : f.reading.unit)
                    .font(.system(size: 9, weight: .medium))
                    .foregroundColor(.secondary)
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
            }
        } else {
            Image(systemName: "thermometer.medium")
        }
    }
}

@available(iOSApplicationExtension 16.0, *)
struct AccessoryRectangularView: View {
    let p: WidgetPayloadV4

    var body: some View {
        if let f = p.feature(in: p.modules) {
            VStack(alignment: .leading, spacing: 1) {
                Text(f.module.label)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.secondary)
                    .lineLimit(1)

                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Text(f.reading.value)
                        .font(.system(size: 20, weight: .semibold))
                        .minimumScaleFactor(0.6)
                        .lineLimit(1)
                        .widgetAccentable()
                    Text(f.reading.unit)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }

                Text(metaLine)
                    .font(.system(size: 10))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Text(p.station).lineLimit(1)
        }
    }

    /// 第三行：站名 · 更新时间（空的那段不拼）
    private var metaLine: String {
        [p.station, p.updatedShort].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
