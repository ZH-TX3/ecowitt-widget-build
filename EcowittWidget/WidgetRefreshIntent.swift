//
//  WidgetRefreshIntent.swift
//  EcowittWidget
//
//  顶栏那个「手动刷新」按钮的意图（iOS 17+ 的交互式 widget）。
//
//  为什么单独一个文件：交互式 widget 要求意图类型能被系统发现，
//  放在扩展自己的 target 里最稳（XcodeGen 按目录 glob，不用改 project.yml）。
//
//  iOS 15 / 16 没有交互式 widget，`Button(intent:)` 也不会被调用 ——
//  那两个版本上顶栏只画图标，点卡片照旧走整卡的 `widgetURL` 进 App。
//

import AppIntents
import WidgetKit

@available(iOS 17.0, *)
struct WidgetRefreshIntent: AppIntent {

    static var title: LocalizedStringResource = "Refresh widget"

    /// 不打开 App：用户点的是「刷新」，要的是原地更新。
    /// 真要进 App，点卡片别的位置就行（整卡有 widgetURL）。
    static var openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult {
        // 写「刷新中」标记（共享区截止时刻）。兜底意义：intent 中途被杀，过期自动失效，
        // 不会一直卡在「刷新中」。
        let busySeconds = WidgetPayloadV4.load()?.refreshButtonBusySeconds ?? 20
        WidgetStore.markRefreshBusy(seconds: busySeconds)

        // 复用自拉取那条路，但带上 `force`（= Android 的 `manual`）：
        // 用户手点的就是「现在去问一次」，熔断和 `minAge` 这两道闸门都不拦
        // （熔断态下按钮原来是死的，只能开 App 才自愈）。`enabled` / 10 秒去重照样生效
        // —— 两端以 Android 为模板对齐。
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            WidgetFetch.pull(force: true) { _ in continuation.resume() }
        }
        /**
         * 拉完**不清标记**，也不在这里 sleep + reload：
         *
         * WidgetKit 会把 intent 里的 reloadTimelines 攒到 perform() 返回之后才处理，
         * 中途 reload 出来的 busy 帧没机会渲染（真机实测：数据确实刷新了，图标和
         * 「刷新中…」一次都没出现）。所以把标记留给 getTimeline —— 它把标记消费成
         * 一条两段时间线（现在 busy / +0.8 秒正常），换回来靠系统切条目。
         */
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetStore.widgetKind)
        return .result()
    }
}
