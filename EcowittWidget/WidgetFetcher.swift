//
//  WidgetFetcher.swift
//  EcowittWidget
//
//  原生自拉取：App 不在前台 / 已被杀掉时，组件自己取一份数据段。
//
//  分工（WIDGET-BACKEND.md §3 数据段白名单 / §8 和前台的关系）：
//    JS（前台） 写整份 payload：token 段 + 一次数据段 + fetch 段
//    原生（这里）只替换**数据段**，token 段原样不动
//    服务端      只返回数据段
//
//  三条铁律：
//    1. 地址、认证、间隔、超时全部从 payload.fetch 读，写死在 Swift 里等于要重打基座
//    2. 拉取失败必须用旧数据出图，绝不能返回空时间线（那会白屏）
//    3. 只覆盖 WidgetFetch.dataKeys 里的键，其它一个都不许动
//

import Foundation

enum WidgetFetch {

    /// 与 common/js/widgetFetch.js 的 WIDGET_DATA_KEYS 必须完全一致，
    /// script/check_widget_parity.py 会红着脸告诉你哪个少了一个。
    static let dataKeys = [
        "deviceId",
        "station",
        "updated",
        "updatedShort",
        "status",
        "observedAt",
        "selection",
        "modules"
    ]

    /// 拉取结果：payload 一律是「可以画的那份」（拉失败就是原来那份，绝不返回空）
    struct Outcome {
        let payload: [String: Any]
        /// 下次什么时候再来（秒，已含抖动）
        let nextSeconds: Double
    }

    private static func nextDelay(minutes: Int, fetch: [String: Any]) -> Double {
        // 抖动上限也由 JS 下发：所有组件同一分钟醒来对服务端不友好，系统也更容易限流
        let cap = clamp(intOf(fetch["jitterSeconds"], fallback: 120), 0, 600)
        return Double(clamp(minutes, 1, 240) * 60) + Double(Int.random(in: 0...cap))
    }

    /// 上次写盘时间（epoch 秒）。与 WidgetDataBridge.swift 的 updatedAtKey 同一命名，
    /// 主 App 写 payload 时也会更新它 —— 这就是「前台还在喂数据」的信号。
    private static var lastWriteKey: String {
        WidgetStore.payloadKey + "__updated_at"
    }

    /// 上次**发起网络请求**的时间（epoch 秒），用来给多实例去重。
    private static var lastFetchKey: String {
        WidgetStore.payloadKey + "__last_fetch_at"
    }

    /// 从共享区读 payload → 按 fetch 段拉一次 → 合并数据段 → 写回共享区
    ///
    /// - Parameter force: 用户手动点了顶栏的刷新按钮（与 Android 的 `manual` 同一含义）。
    ///   **熔断和 `minAge` 这两道「后台别白费电」的闸门都不拦他**：用户要的就是「现在去问一次」。
    ///   一次点击就是一次探针 —— 通了 `failures` 自然归零、自动拉取复活；不通只记一次（计数封顶）。
    ///   `enabled` / 10 秒去重**照样生效** —— 两端行为必须一模一样
    ///   （Android 是模板，见 `EcowittWidgetFetch.pull(manual)`）。
    static func pull(force: Bool = false, completion: @escaping (Outcome?) -> Void) {
        guard let defaults = UserDefaults(suiteName: WidgetStore.appGroup) else {
            NSLog("[EcowittWidget][fetch] App Group 不可用: %@", WidgetStore.appGroup)
            completion(nil)
            return
        }
        guard
            let json = defaults.string(forKey: WidgetStore.payloadKey),
            let data = json.data(using: .utf8),
            let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else {
            NSLog("[EcowittWidget][fetch] 共享区没有可解析的 payload")
            completion(nil)
            return
        }
        // 与 WidgetPayloadV4.load() 同一道版本闸：旧契约的 payload 不动它，
        // 否则合并完写回去反而把 App 的写盘污染了
        let version = (raw["schemaVersion"] as? NSNumber)?.intValue ?? -1
        guard version >= WidgetStore.supportedSchemaVersion else {
            NSLog("[EcowittWidget][fetch] schemaVersion=%d 太旧，跳过", version)
            completion(nil)
            return
        }
        guard let fetch = raw["fetch"] as? [String: Any] else {
            // 老版本 App 写进来的 payload：没有 fetch 段，什么都不做
            completion(nil)
            return
        }
        let enabled = (fetch["enabled"] as? Bool) ?? false
        let interval = clamp(intOf(fetch["intervalMinutes"], fallback: 30), 15, 240)
        guard enabled else {
            NSLog("[EcowittWidget][fetch] 已关闭")
            completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
            return
        }

        let maxFailures = clamp(intOf(fetch["maxFailures"], fallback: 3), 1, 99)
        let failures = clamp(intOf(fetch["failures"], fallback: 0), 0, 99)

        // 这两道闸门只管「后台自己在跑」，手动点刷新（force）两条都不看。
        // 一次点击就是一次探针：通了 failures 自然归零、自动拉取复活；不通只记一次（计数封顶）。
        //
        // 熔断：连续失败就停手。网络挂了 / token 过期 / 设备被删，再试多少次都不会好，
        // 只是白耗电、白刷日志（用户还看不到任何提示）。
        // 计数写在 `fetch.failures` 里 —— App 每次写整份 payload 会把 fetch 段整个换掉，
        // 计数自然归零，所以 App 一进前台就自愈，不用额外做「恢复」逻辑。
        //
        // 兜底：前台刚写过盘就别拉。App 在跑的时候它自己会喂数据，
        // 这时候再拉一次纯属抢活 —— 多一次请求、多一次重绘，数据还是一样的。
        if !force {
            if failures >= maxFailures {
                NSLog("[EcowittWidget][fetch] 已连续失败 %d 次（上限 %d），停止自拉取，等 App 写回新 payload",
                      failures, maxFailures)
                // 熔断之后桌面显示上一份数据等于骗人：这一帧起换成占位态（读数全 `-` + 头部提示）
                completion(Outcome(payload: stalePayload(raw), nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
                return
            }
            // 缺省 = 间隔 - 5（与 JS 侧一致）：老 payload 没有这个字段时行为也一样
            let minAge = clamp(intOf(fetch["minAgeMinutes"], fallback: max(1, interval - 5)), 1, 240)
            let lastWrite = defaults.double(forKey: lastWriteKey)
            if lastWrite > 0 {
                let age = Date().timeIntervalSince1970 - lastWrite
                if age < Double(minAge * 60) {
                    NSLog("[EcowittWidget][fetch] 跳过：%d 秒前刚写过（阈值 %d 分钟）", Int(age), minAge)
                    completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
                    return
                }
            }
        }
        // 失败后多久再来一次：也由 JS 下发，方便不发版就调
        let retry = clamp(intOf(fetch["retryMinutes"], fallback: 15), 1, 240)
        // 多实例去重：reloadTimelines 会把整个 kind 的**所有实例**都叫起来，
        // 每个实例的 getTimeline 都跑一次 pull()。不去重的话桌面放两个组件就是两倍请求
        // （实测同一秒两条、耗时 229ms / 486ms 并发）。
        // **手动点击也走这条**（Android 一样）：连点三下的后两下会被吃掉，
        // 这是手动刷新唯一的速度限制 —— 没有另外一道 30 秒冷却。
        // getTimeline 是主线程串行回调，所以「先写时间戳再发请求」兄弟实例就能看到。
        let sinceFetch = Date().timeIntervalSince1970 - defaults.double(forKey: lastFetchKey)
        if sinceFetch < 10 {
            NSLog("[EcowittWidget][fetch] 跳过：%.0f 秒前别的实例刚拉过", sinceFetch)
            completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
            return
        }

        guard let url = requestURL(fetch) else {
            NSLog("[EcowittWidget][fetch] 地址无效: %@", String(describing: fetch["url"]))
            completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: retry, fetch: fetch)))
            return
        }
        // 时间戳在**发请求之前**写：并发的兄弟实例进来时才有东西可比
        defaults.set(Date().timeIntervalSince1970, forKey: lastFetchKey)

        var request = URLRequest(url: url)
        request.timeoutInterval = clampTimeout(fetch["timeoutMs"])
        request.httpMethod = "GET"
        if let header = fetch["authHeader"] as? String, !header.isEmpty,
           let value = fetch["authValue"] as? String, !value.isEmpty {
            request.setValue(value, forHTTPHeaderField: header)
        }
        // 语言：服务端按 Accept-Language 返回模块名与读数名（缺省 en）。
        // 值由 payload 下发（`fetch.acceptLanguage`），改它不用重打基座
        if let lang = fetch["acceptLanguage"] as? String, !lang.isEmpty {
            request.setValue(lang, forHTTPHeaderField: "Accept-Language")
        }

        let started = Date()
        // 失败一律回旧 payload + 按 retry 排下一次：绝不让时间线空手而归（白屏）
        // 顺带记账：连续 maxFailures 次之后上面的闸门会直接把请求停掉
        let failed = { (why: String) in
            // 熔断后用户手动重试仍失败：封顶在 maxFailures，计数不跟着点几下往上飘
            let nextFailures = min(failures + 1, maxFailures)
            NSLog("[EcowittWidget][fetch] 失败(%@)，本次第 %d 次（上限 %d）",
                  why, nextFailures, maxFailures)
            noteFailure(nextFailures, raw: raw, fetch: fetch, defaults: defaults)
            // 这一次刚好触顶：**这一帧**就换成占位态，否则要等到下一次时间线重算才变，
            // 中间那一帧还挂着旧数据。计数只在这一帧的副本上推进，共享区由 noteFailure 管。
            var shown = raw
            var fetchShown = fetch
            fetchShown["failures"] = nextFailures
            shown["fetch"] = fetchShown
            completion(Outcome(payload: stalePayload(shown), nextSeconds: nextDelay(minutes: retry, fetch: fetch)))
        }
        URLSession.shared.dataTask(with: request) { body, response, error in
            let ms = Int(Date().timeIntervalSince(started) * 1000)
            if let error = error {
                NSLog("[EcowittWidget][fetch] %dms: %@", ms, error.localizedDescription)
                failed("network")
                return
            }
            guard let http = response as? HTTPURLResponse else {
                failed("no-http")
                return
            }
            guard http.statusCode == 200, let body = body else {
                failed("http-\(http.statusCode)")
                return
            }
            // 统一外壳 { code, msg, time, data }：code == 0 才是成功。
            // 没有 code 字段的响应按成功处理 —— 联调用的适配服务会直接回数据段。
            if let root = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
               let code = root["code"] as? Int, code != 0 {
                if code == 40012 {
                    // 空态：算不出任何可渲染模块（设备还没上报 / 传感器全离线）。
                    // 不是错误 —— 不该耗熔断额度，否则设备恢复上报也不会再拉
                    NSLog("[EcowittWidget][fetch] 空态 code=40012，保留旧数据，失败计数清零")
                    clearFailures(raw: raw, fetch: fetch, defaults: defaults)
                    completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
                    return
                }
                // 设备不存在 / 无权限 / 登录态失效：重试不会变好，照常记账
                failed("code-\(code)")
                return
            }
            guard let segment = segmentOf(body) else {
                // 200 + 合法 JSON 但没有 modules：这是「设备没有数据」的空态，
                // 属于正常业务状态，**不算失败**。
                // 算进去的话，一个离线一晚上的气象站就能把熔断额度耗光 ——
                // 设备第二天恢复上报了，组件也再不会去拉，直到 App 进前台。
                if (try? JSONSerialization.jsonObject(with: body)) is [String: Any] {
                    NSLog("[EcowittWidget][fetch] 有效空响应（设备无数据），保留旧数据，失败计数清零")
                    clearFailures(raw: raw, fetch: fetch, defaults: defaults)
                    completion(Outcome(payload: raw, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
                    return
                }
                failed("bad-json-\(body.count)B")
                return
            }
            // 合并前**重读**共享区：App 可能刚写过 token 段（换 token / 改设置），
            // 用开头读的那份写回去会把新内容盖掉。Kotlin 的 merge() 一直是重读的，这里对齐。
            var latest = raw
            if let text = defaults.string(forKey: WidgetStore.payloadKey),
               let data2 = text.data(using: .utf8),
               let fresh = (try? JSONSerialization.jsonObject(with: data2)) as? [String: Any] {
                latest = fresh
            }
            var merged = merge(raw: latest, segment: segment)
            // 成功就把失败计数清零（跟数据一起写，不额外多一次写盘）
            if failures > 0, var f = merged["fetch"] as? [String: Any] {
                f["failures"] = 0
                merged["fetch"] = f
            }
            writeBack(merged, defaults: defaults)
            NSLog("[EcowittWidget][fetch] ok %dms, modules=%d",
                  ms, (segment["modules"] as? [Any])?.count ?? 0)
            completion(Outcome(payload: merged, nextSeconds: nextDelay(minutes: interval, fetch: fetch)))
        }.resume()
    }

    // MARK: - 内部

    /// `{id}` 由原生替换。设备走 query 参数（`?device_id=`），所以按 URL 查询串的规则转义
    private static func requestURL(_ fetch: [String: Any]) -> URL? {
        guard var text = fetch["url"] as? String, !text.isEmpty else { return nil }
        let deviceId = fetch["deviceId"] as? String ?? ""
        let safe = deviceId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        text = text.replacingOccurrences(of: "{id}", with: safe)
        return URL(string: text)
    }

    /// 超时必须有上限：时间线里挂太久会被系统当卡死，卡片直接白屏
    private static func clampTimeout(_ value: Any?) -> TimeInterval {
        return TimeInterval(clamp(intOf(value, fallback: 5000), 2000, 20000)) / 1000
    }

    /// JSONSerialization 的数字统一是 NSNumber，直接 `as? Int` 会踩到桥接细节
    private static func intOf(_ value: Any?, fallback: Int) -> Int {
        if let n = value as? NSNumber { return n.intValue }
        if let d = value as? Double { return Int(d) }
        if let s = value as? String, let d = Double(s) { return Int(d) }
        return fallback
    }

    private static func clamp(_ value: Int, _ low: Int, _ high: Int) -> Int {
        return min(max(value, low), high)
    }

    /// 后端可能直接回数据段，也可能套一层 `{code, data}` —— 两种都认
    private static func segmentOf(_ body: Data) -> [String: Any]? {
        guard let root = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
            return nil
        }
        if let nested = root["data"] as? [String: Any], hasModules(nested) {
            return nested
        }
        return hasModules(root) ? root : nil
    }

    /// `modules` 必须是非空数组。
    ///
    /// 空数组**不算成功**：那是「后端算不出东西」，合并进去会把桌面刷成空白。
    /// 保留旧数据永远比变空白好 —— 这条和 Android 必须一致。
    private static func hasModules(_ dict: [String: Any]) -> Bool {
        guard let list = dict["modules"] as? [Any] else { return false }
        return !list.isEmpty
    }

    /// 只覆盖白名单，不做深合并 —— 深合并是 bug 温床（§6.3）
    private static func merge(raw: [String: Any], segment: [String: Any]) -> [String: Any] {
        var out = raw
        for key in dataKeys {
            if let value = segment[key] {
                out[key] = value
            }
        }
        // 刻度跟着新数据走（axis 不在白名单里，见 axisLabels 的注释）
        out["axis"] = axisLabels(for: out)
        return out
    }

    /// 曲线刻度的三段文字（起 / 中 / 末）。
    ///
    /// `axis` 是 JS 算好的 token 段、不在数据白名单里，所以合并完不会动它 ——
    /// 结果是「头部时间更新了、曲线刻度还停在 App 上次写盘的时刻」，看着像曲线卡住。
    /// 这里用**设备本地时区**重算，和 JS 的 axisText 一致：24 小时固定窗口，HH:mm。
    private static func axisLabels(for payload: [String: Any]) -> [String] {
        let observed = (payload["observedAt"] as? NSNumber)?.doubleValue ?? 0
        // observedAt 是毫秒
        let anchor = observed > 0 ? Date(timeIntervalSince1970: observed / 1000) : Date()
        let fmt = DateFormatter()
        fmt.dateFormat = "HH:mm"
        fmt.locale = Locale.current
        let span: TimeInterval = 24 * 3600
        return [
            fmt.string(from: anchor.addingTimeInterval(-span)),
            fmt.string(from: anchor.addingTimeInterval(-span / 2)),
            fmt.string(from: anchor)
        ]
    }

    /// 熔断后的占位 payload：读数全 `-` + 头部一句提示 + 曲线清空。
    ///
    /// 只作用在**返回给时间线的那份**，共享区里的真数据一个字都不动 —— 计数一归零
    /// （App 写回 / 某次拉取成功）下一帧读到的就是真数据，不需要「恢复」逻辑。
    ///
    /// 规则与 `common/widget/payload.js` 的 `stalePayloadOf`、Kotlin 的 `readForRender`
    /// 一一对应，键名由 parity 盯着。文案和占位符来自 `payload.offline`，不在原生写死。
    private static func stalePayload(_ raw: [String: Any]) -> [String: Any] {
        guard let fetch = raw["fetch"] as? [String: Any] else { return raw }
        let maxFailures = clamp(intOf(fetch["maxFailures"], fallback: 3), 1, 99)
        let failures = clamp(intOf(fetch["failures"], fallback: 0), 0, 99)
        guard failures >= maxFailures else { return raw }
        // 老 App 写的 payload 没有 offline 模板：不动它，宁可按老样子画
        guard let offline = raw["offline"] as? [String: Any] else { return raw }
        let value = (offline["value"] as? String) ?? "-"
        let note = (offline["note"] as? String) ?? ""

        var out = raw
        // 头部时间位改成提示（站名 / 模块名是身份，留着）
        out["updatedShort"] = note
        // 图区：曲线清空了，别让「历史数据不足」冒充原因
        if var labels = out["labels"] as? [String: Any] {
            labels["noHistory"] = note
            out["labels"] = labels
        }
        let modules = (out["modules"] as? [[String: Any]]) ?? []
        out["modules"] = modules.map { module -> [String: Any] in
            var m = module
            m["series"] = [Any]()
            let readings = (m["readings"] as? [[String: Any]]) ?? []
            m["readings"] = readings.map { reading -> [String: Any] in
                var r = reading
                r["value"] = value
                // 变化量 / 极值 / 状态文案也是数据：留着就成了「- 旁边写着 +0.3」
                if var delta = r["delta"] as? [String: Any] {
                    delta["value"] = ""
                    r["delta"] = delta
                }
                if var peak = r["peak"] as? [String: Any] {
                    if var top = peak["max"] as? [String: Any] {
                        top["value"] = ""
                        peak["max"] = top
                    }
                    if var bottom = peak["min"] as? [String: Any] {
                        bottom["value"] = ""
                        peak["min"] = bottom
                    }
                    r["peak"] = peak
                }
                r["state"] = ""
                return r
            }
            return m
        }
        return out
    }

    /// 把失败计数清零（只动 `fetch.failures`，不碰 `lastWriteKey`）。
    private static func clearFailures(raw: [String: Any], fetch: [String: Any], defaults: UserDefaults) {
        guard intOf(fetch["failures"], fallback: 0) != 0 else { return }
        noteFailure(0, raw: raw, fetch: fetch, defaults: defaults)
    }

    /// 只把失败计数记进共享区。
    ///
    /// 两条约束：
    ///   1. **不碰 `lastWriteKey`** —— 那是「App 刚喂过数据」的信号，改它等于自己骗自己的
    ///      minAge 门控（下次就会以为前台刚写过而不拉）
    ///   2. **写之前重读** —— 只改 `fetch.failures`，绝不能把 App 刚写的 token 段盖回旧值
    private static func noteFailure(_ count: Int, raw: [String: Any],
                                    fetch: [String: Any], defaults: UserDefaults) {
        var next = raw
        var fetchNext = fetch
        if let text = defaults.string(forKey: WidgetStore.payloadKey),
           let data = text.data(using: .utf8),
           let fresh = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let freshFetch = fresh["fetch"] as? [String: Any] {
            next = fresh
            fetchNext = freshFetch
        }
        fetchNext["failures"] = count
        next["fetch"] = fetchNext
        guard let data = try? JSONSerialization.data(withJSONObject: next),
              let json = String(data: data, encoding: .utf8) else { return }
        defaults.set(json, forKey: WidgetStore.payloadKey)
    }

    private static func writeBack(_ payload: [String: Any], defaults: UserDefaults) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            NSLog("[EcowittWidget][fetch] 合并结果无法序列化，放弃写回")
            return
        }
        defaults.set(json, forKey: WidgetStore.payloadKey)
        // 自己写盘也要盖时间戳：否则下一次周期会觉得自己「刚被 App 写过」而不动，
        // 或者反过来每次都想拉 —— 两条路都不对
        defaults.set(Date().timeIntervalSince1970, forKey: lastWriteKey)
    }
}
