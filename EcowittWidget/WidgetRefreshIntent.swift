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
        // 复用自拉取那条路，但带上 `force`（= Android 的 `ignoreAge`）：
        // 用户手点的就是「现在去问一次」，`minAge` 那档不拦。
        // `enabled` / 连续失败熔断 / 10 秒去重照样生效 —— 两端以 Android 为模板对齐。
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            WidgetFetch.pull(force: true) { _ in continuation.resume() }
        }
        // 拉到新数据后让系统重算一次时间线，界面立刻跟着变
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetStore.widgetKind)
        return .result()
    }
}
