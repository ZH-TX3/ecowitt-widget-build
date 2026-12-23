//
//  EcowittWidget.swift
//  EcowittWidget
//
//  入口与分发。
//
//  只有一套契约：payload v4（modules → readings）。v3 及更早的 payload 一律显示占位，
//  不再保留旧渲染路径 —— 扩展和 App 一起发版，留两套渲染只会让升级用户先看到一版旧样式。
//
//  三种尺寸的实现都在 EcowittWidgetViews.swift；
//  布局算法在 WidgetPlan.swift；SVG 图标解析在 WidgetSvg.swift。
//

import SwiftUI
import WidgetKit

struct EcowittEntry: TimelineEntry {
    let date: Date
    let payload: WidgetPayloadV4
}

struct EcowittProvider: TimelineProvider {

    private func makeEntry() -> EcowittEntry {
        EcowittEntry(date: Date(), payload: WidgetPayloadV4.load() ?? .placeholder)
    }

    func placeholder(in context: Context) -> EcowittEntry {
        EcowittEntry(date: Date(), payload: .placeholder)
    }

    func getSnapshot(in context: Context, completion: @escaping (EcowittEntry) -> Void) {
        completion(makeEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<EcowittEntry>) -> Void) {
        // 先拿本地那份：拉取失败 / 没开自拉取时就用它出图，
        // **绝不能返回空时间线** —— 那会让卡片白屏
        let fallback = makeEntry()
        /**
         * 点了顶栏刷新之后的收尾帧。
         *
         * intent 在 perform() 里 reloadTimelines 会被 WidgetKit 攒到 intent 结束才处理，
         * 中途刷出来的 busy 帧根本没机会渲染（真机实测：数据确实刷新了，图标和
         * 「刷新中…」一次都没出现）。所以 intent 拉完**不清标记**，留到这里消费：
         *
         *   现在       → busy 帧（图标换 spinner + 「刷新中…」）
         *   0.8 秒后   → 正常帧（同一份新数据）
         *
         * 换回来不靠第二次 reload，靠 WidgetKit 到点切时间线条目。
         */
        if WidgetStore.isRefreshBusy() {
            WidgetStore.clearRefreshBusy()
            let now = Date()
            let busyPayload = WidgetPayloadV4(raw: fallback.payload.raw, busy: true)
            let idlePayload = WidgetPayloadV4(raw: fallback.payload.raw, busy: false)
            let entries = [
                EcowittEntry(date: now, payload: busyPayload),
                EcowittEntry(date: now.addingTimeInterval(0.8), payload: idlePayload)
            ]
            // 下一轮按 payload 的间隔排；busySeconds 只是超时兜底，不当节拍用
            let fetch = fallback.payload.raw["fetch"] as? [String: Any] ?? [:]
            let minutes = min(240, max(15, (fetch["intervalMinutes"] as? NSNumber)?.intValue ?? 30))
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(TimeInterval(minutes * 60)))))
            return
        }
        WidgetFetch.pull { outcome in
            let payload = outcome.flatMap { WidgetPayloadV4(raw: $0.payload) } ?? fallback.payload
            let entry = EcowittEntry(date: Date(), payload: payload)
            // 间隔 / 失败重试 / 抖动全在 payload 的 fetch 段里算好了（WidgetFetcher.Outcome），
            // 这里只兜「连 payload 都读不出来」这一种情况
            let next = Date().addingTimeInterval(outcome?.nextSeconds ?? 900)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }
}

struct EcowittWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var entry: EcowittEntry

    var body: some View {
        if #available(iOSApplicationExtension 16.0, *), isAccessoryFamily {
            // iOS 16+ 锁屏 / iOS 17 StandBy：系统着色的极简视图（见 EcowittWidgetViews）
            accessoryBody(entry.payload)
        } else {
            // 只用 widgetURL：实测 Button(intent:) 在扩展里没注册成功时是死区，点了连 App 都不打开。
            // 目标页通过 scheme 传给 App（e-cowitt://pages/index/widgetSetting），
            // App 侧用它自己的通道解析（见 App.vue / widgetSync）。
            parameterBody(entry.payload)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .contentShape(Rectangle())          // 整卡可点，空白处也命中
                .widgetURL(tapURL(entry.payload))
                .widgetBackground(entry.payload.theme.bg)
        }
    }

    /// 锁屏 / StandBy 的三档 accessory family（iOS 16+）
    @available(iOSApplicationExtension 16.0, *)
    private var isAccessoryFamily: Bool {
        family == .accessoryCircular || family == .accessoryRectangular || family == .accessoryInline
    }

    @available(iOSApplicationExtension 16.0, *)
    @ViewBuilder
    private func accessoryBody(_ payload: WidgetPayloadV4) -> some View {
        Group {
            switch family {
            case .accessoryCircular:
                AccessoryCircularView(p: payload)
            case .accessoryRectangular:
                AccessoryRectangularView(p: payload)
            default:
                AccessoryInlineView(p: payload)
            }
        }
        .widgetURL(tapURL(payload))
        .widgetBackground(Color.clear)
    }

    /// 点击落到首页，并带上这台设备的 id：App 侧据此切设备（见 App.vue applyWidgetNav）
    private func tapURL(_ payload: WidgetPayloadV4) -> URL? {
        let id = payload.deviceId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        return URL(string: "ecowitt://pages/index/index?deviceId=" + id)
    }

    @ViewBuilder
    private func parameterBody(_ payload: WidgetPayloadV4) -> some View {
        switch family {
        case .systemSmall:
            SmallCardView(p: payload)
        case .systemMedium:
            MediumCardView(p: payload)
        default:
            LargeDashboardView(p: payload)
        }
    }
}

extension View {
    /// iOS 17 起必须用 containerBackground 设背景，否则系统只显示一条提示条
    @ViewBuilder
    func widgetBackground(_ color: Color) -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            self.containerBackground(for: .widget) { color }
        } else {
            self.background(color)
        }
    }
}

/// 类型名不要和 module（EcowittWidget）同名，否则 Swift 会报符号歧义
@main
struct EcowittHomeWidget: Widget {

    /// 桌面三档 + iOS 16+ 锁屏 / StandBy 的 accessory 三档。
    /// 15 上只声明前三个：`accessory*` 是 iOS 16 才有的 family。
    private var widgetFamilies: [WidgetFamily] {
        var list: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
        if #available(iOSApplicationExtension 16.0, *) {
            list.append(contentsOf: [.accessoryCircular, .accessoryRectangular, .accessoryInline])
        }
        return list
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetStore.widgetKind, provider: EcowittProvider()) { entry in
            EcowittWidgetView(entry: entry)
        }
        .configurationDisplayName("Ecowitt")
        .description("Outdoor weather and indoor climate at a glance")
        .supportedFamilies(widgetFamilies)
    }
}
