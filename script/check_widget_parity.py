#!/usr/bin/env python3
"""iOS / Android 小组件一致性检查。

约定：**iOS 是基准，Android 跟随**。改行为先改 iOS，再同步到 Android。
但"记得同步"靠人记不住，所以把能静态比对的东西都锁成检查项。

检查的都是两端必须一致的常量与能力集合：
  payload key / widget kind / schemaVersion 门禁 / 色位 / 视觉件 / 布局 / view id / 旋转语义

    uv run script/check_widget_parity.py
"""

import json
import re
import sys
from pathlib import Path

# 同目录的辅助模块（appex 源码指纹）
sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parent.parent


def resolve(*candidates: str) -> Path:
    """同一份脚本要在 uni-app 仓库和 CI 镜像仓库两种布局下都能跑。"""
    for rel in candidates:
        p = ROOT / rel
        if p.exists():
            return p
    return ROOT / candidates[0]


WIDGET_DIR = resolve("native/ios-widget", ".")
IOS_DIR = resolve("native/ios-widget/EcowittWidget", "EcowittWidget")
IOS_PAYLOAD = IOS_DIR / "WidgetPayload.swift"
IOS_VIEW = IOS_DIR / "EcowittWidget.swift"
IOS_VIEWS = IOS_DIR / "EcowittWidgetViews.swift"
IOS_PLAN = IOS_DIR / "WidgetPlan.swift"
IOS_FETCH = IOS_DIR / "WidgetFetcher.swift"
IOS_REFRESH_INTENT = IOS_DIR / "WidgetRefreshIntent.swift"
IOS_BRIDGE = resolve(
    "uni_modules/ecowitt-widget/utssdk/app-ios/WidgetDataBridge.swift", "app-ios/WidgetDataBridge.swift"
)
IOS_INDEX = resolve("uni_modules/ecowitt-widget/utssdk/app-ios/index.uts", "app-ios/index.uts")

AND_DIR = resolve("uni_modules/ecowitt-widget/utssdk/app-android", "app-android")
APPEX_DIR = resolve("uni_modules/ecowitt-widget/utssdk/app-ios/Plugins", "app-ios/Plugins")
AND_KT = AND_DIR / "hybrid.kt"
AND_INDEX = AND_DIR / "index.uts"

JS_SYNC = resolve("common/widget/runtime.js")
JS_DESIGN = resolve("common/widget/payload.js")
JS_PAYLOAD = resolve("common/widget/payload.js")
JS_PLAN = resolve("common/widget/payload.js")
JS_BUILD = resolve("common/widget/build.js")

AND_LAYOUT_DIR = AND_DIR / "res" / "layout"

# v4 的四个布局：三档 + 一个瓦片模板（large 用 addView 塞进去）
V4_LAYOUTS = {
    "small": "ecowitt_widget_v4_small",
    "medium": "ecowitt_widget_v4_medium",
    "large": "ecowitt_widget_v4_large",
    "tile": "ecowitt_widget_v4_tile",
}

# 14 个色位：主题基础色 5 + 模块身份色 5 + 语义状态色 4
THEME_KEYS = (
    "bg", "ink", "muted", "well", "border",
    "temp", "water", "wind", "pressure", "sun",
    "up", "down", "danger", "ok",
)

VISUAL_KINDS = ("glyph", "ring", "dial", "gauge", "uv", "bars", "sun", "battery")

# 纯结构容器：只负责撑开或分组，渲染器不需要按名字找它
STRUCTURAL_ID = re.compile(r"^w4_(?:.*_)?(?:spacer|meta_row|footer|zones|rows|axis|current)$")

# Kotlin 里靠字符串拼出来的 id（前缀 + 后缀 / 前缀 + 行列号），不可能以字面量出现
DYNAMIC_ID = re.compile(
    r"^w4_(?:"
    r"(?:small|medium|large_hero)_(?:delta|peak_max|peak_min|peak_max_ico|peak_min_ico)"
    r"|large_row\d|large_r\d c\d|large_r\dc\d"
    r"|large_hero_row\d(?:_label|_value)?"
    r"|tile_row\d(?:_label|_value)?"
    r")$"
)

ok = 0
fail = 0


def check(label: str, passed: bool, detail: str = "") -> None:
    global ok, fail
    if passed:
        ok += 1
        print(f"[PASS] {label}" + (f"  -> {detail}" if detail else ""))
    else:
        fail += 1
        print(f"[FAIL] {label}" + (f"  -> {detail}" if detail else ""))


def info(msg: str) -> None:
    """不计分的说明行：用于「平台限制、不是欠债」这类必须看到但不算失败的项。"""
    print(f"[INFO] {msg}")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


def one(text: str, pattern: str) -> str:
    m = re.search(pattern, text)
    return m.group(1) if m else ""


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

    print("=" * 62)
    print("ios / android widget parity")
    print("=" * 62)

    # 插件 off（日常热更的加速态，见 COMMANDS.md 二点五）时 utssdk 整块不在，
    # 两端比对无从谈起。这不是失败，是「这个状态下不做的事」—— 说明一句后退出 0。
    if not (ROOT / "uni_modules/ecowitt-widget/utssdk").is_dir():
        print("[INFO] 小组件插件处于 off 状态（utssdk/ 不在），跳过两端一致性检查")
        print("       要跑完整检查：npm run widget:plugin:on")
        return

    for p in (IOS_PAYLOAD, IOS_VIEW, IOS_VIEWS, IOS_PLAN, IOS_FETCH, IOS_BRIDGE, IOS_INDEX, AND_KT, AND_INDEX, JS_SYNC):
        check(f"source exists: {p.relative_to(ROOT) if p.is_relative_to(ROOT) else p}", p.exists())

    ios_payload = read(IOS_PAYLOAD)
    ios_view = read(IOS_VIEW)
    ios_views = read(IOS_VIEWS)
    ios_plan = read(IOS_PLAN)
    ios_fetch = read(IOS_FETCH)
    ios_intent = read(IOS_REFRESH_INTENT)
    ios_bridge = read(IOS_BRIDGE)
    ios_index = read(IOS_INDEX)
    and_kt = read(AND_KT)
    and_index = read(AND_INDEX)
    js = read(JS_SYNC)
    js_design = read(JS_DESIGN)
    js_payload = read(JS_PAYLOAD)
    js_plan = read(JS_PLAN)
    js_build = read(JS_BUILD)

    # 1. payload key 前缀：两端必须一致，否则同一个 App Group / SharedPreferences 里读不到对方的数据
    ios_prefix = one(ios_bridge, r'payloadKeyPrefix\s*=\s*"([^"]+)"')
    and_prefix = one(and_kt, r'(?:payloadKeyPrefix|PAYLOAD_KEY_PREFIX)\s*=\s*"([^"]+)"')
    check("payloadKeyPrefix", bool(ios_prefix) and ios_prefix == and_prefix,
          f"ios={ios_prefix or '<none>'} android={and_prefix or '<none>'}")

    # 2. widget kind：JS 传参、iOS 默认、Android 默认三处一致
    ios_kind = one(ios_payload, r'widgetKind\s*=\s*"([^"]+)"') or one(ios_index, r"DEFAULT_WIDGET_KIND\s*=\s*'([^']+)'")
    and_kind = one(and_index, r"DEFAULT_WIDGET_KIND\s*=\s*'([^']+)'")
    js_kind = one(js, r"WIDGET_KIND\s*=\s*'([^']+)'")
    check("widget kind", len({v for v in (ios_kind, and_kind, js_kind) if v}) == 1,
          f"ios={ios_kind} android={and_kind} js={js_kind}")

    # 3. v2 已完全退役：两端都不该再有插槽式 block 的结构
    check(
        "v2 render path removed",
        "LegacyBlocksView" not in ios_view and "EcowittWidgetV3" not in and_kt,
        f"ios.LegacyBlocksView={'LegacyBlocksView' in ios_view}",
    )

    # 4. schemaVersion 门禁：两端必须一样，否则同一份数据会出现
    #    「iOS 当 v4 渲染、Android 不渲染」的错位
    ios_gate = one(ios_payload, r'supportedSchemaVersion\s*=\s*(\d+)')
    and_gate = one(and_kt, r'const val SCHEMA\s*=\s*(\d+)')
    js_gate = one(js_payload, r'WIDGET_SCHEMA_V4\s*=\s*(\d+)')
    gates = {v for v in (ios_gate, and_gate, js_gate) if v}
    check("schemaVersion gate", len(gates) == 1 and "4" in gates,
          f"ios={ios_gate} android={and_gate} js={js_gate}")

    # 5. 14 个色位：少一个键就会有一端不上色
    ios_theme = {k for k in THEME_KEYS if "var " + k in ios_payload}
    and_theme = {k for k in THEME_KEYS if '"' + k + '"' in and_kt}
    js_theme = {k for k in THEME_KEYS if k + ":" in js_design}
    check("theme slots", ios_theme == and_theme == js_theme == set(THEME_KEYS),
          f"ios缺={sorted(set(THEME_KEYS) - ios_theme)} android缺={sorted(set(THEME_KEYS) - and_theme)}")

    # 6. 视觉件：8 种 kind 两端都要有分支，少一个就会出现「iOS 有图、安卓空白」
    ios_kinds = {k for k in VISUAL_KINDS if 'case "' + k + '"' in ios_views}
    and_kinds = {k for k in VISUAL_KINDS if '"' + k + '" ->' in and_kt}
    check("visual kinds", ios_kinds == and_kinds == set(VISUAL_KINDS),
          f"ios={sorted(ios_kinds)} android={sorted(and_kinds)}")

    # 7. 布局齐全：Android 少一个布局，那一档就不渲染
    and_layouts = {p.stem for p in AND_LAYOUT_DIR.glob("*.xml")} if AND_LAYOUT_DIR.is_dir() else set()
    missing_layouts = [name for name in V4_LAYOUTS.values() if name not in and_layouts]
    check("v4 layouts (android)", not missing_layouts,
          f"缺失={missing_layouts}" if missing_layouts else f"{len(V4_LAYOUTS)} 套齐全")

    # 8. 视觉件尺寸：两端都从 payload 的 shape.viz / shape.vizXs 取，不许写死
    check("viz size from payload (ios)", "shape.viz" in ios_payload and "vizXs" in ios_payload,
          "shape.viz / vizXs")
    check("viz size from payload (android)", "shape.viz" in and_kt and "vizXs" in and_kt,
          "shape.viz / vizXs")

    # 8.5 外边距：两端都从 shape.inset 取（iOS=0 用系统边距，Android=12 自己加）
    check("inset token from payload (ios)", "shape.inset" in ios_payload, "shape.inset.ios")
    check("inset token from payload (android)", "shape.inset" in and_kt, "shape.inset.android")

    # 8.7 medium 左栏宽度上限：**只有 Android 读**。
    #   RemoteViews 的 TextView 必须自己 setMaxWidth 兜底；iOS 一给自己套上限，
    #   HStack 的自动分配就变成「定宽框」→ 框宽了中间空一片、框窄了字被压小。
    #   large 的 hero 从来没这问题，就因为它左栏什么都不套。
    check("medium left max is android-only",
          "mediumLeftMax" in and_kt and "mediumLeftMax" not in ios_payload,
          "shape.mediumLeftMax 只在 Android 侧读")

    # 8.75 文案原样渲染：模块名 / 读数名现在都由后端给（dashboard 信封的 title），
    #   payload 里是什么就画什么。原生自己再 uppercased 一层，等于在契约外面
    #   偷偷改了文案 —— 中文看不出来，拉丁字母的后端名字会被改形。
    #   真要全大写，应该是 payload 发一个 token，不是原生写死。
    check("module label rendered as-is (ios)",
          "label.uppercased" not in ios_views,
          "不做大小写变换")
    check("module label rendered as-is (android)",
          "label.uppercase" not in and_kt,
          "不做大小写变换")

    # 8.8 全局字号系数：两端都要读 payload 的 fontScale    check("font scale from payload (ios)", "fontScale" in ios_payload, "fontScale")
    check("font scale from payload (android)", "fontScale" in and_kt, "fontScale")

    # 8.81 「半通字段」守卫：payload 下发了、某一端却写死 —— 改 token 只会改一端，而且没人会红。
    #   chipSize 就是这么漏的：payload 有、iOS 读、Android 零引用（值恰好相等，肉眼看不出来）。
    #   检查方式：**按词边界**匹配该端源码（`cardGap` 不能靠 `cardGapLarge` 蒙过去），
    #   先剥掉 // 注释 —— 注释里提到不算读到。
    and_code = "\n".join(line.split("//")[0] for line in and_kt.split("\n"))

    def read_by_both(key: str) -> tuple[bool, bool]:
        pattern = re.compile(rf"\b{re.escape(key)}\b")
        return bool(pattern.search(ios_payload) or pattern.search(ios_views)), bool(pattern.search(and_code))

    # RemoteViews 真的做不到的（不是欠债，是能力边界）：不静默放行，逐条打 INFO 说明，
    # 免得以后有人以为这些字段已经通了。
    REMOTEVIEWS_LOCKED = {
        "cardRadius": "drawable 里的圆角，运行时改不了（只能换预置的四套资源）",
        "wellRadius": "同上",
        "cardGap": "XML layout_margin，RemoteViews 不支持运行时改单边间距（cardGapLarge 已进 plan 预算，不算锁死）",
    }
    for key, why in REMOTEVIEWS_LOCKED.items():
        info(f"shape.{key} 受 RemoteViews 限制：{why}")

    SHARED_SHAPE_KEYS = (
        "cardPadding", "cardGapLarge", "chipSize", "chipRadius",
        "mainCap", "tileMin", "mainMin", "budget",
    )
    for key in SHARED_SHAPE_KEYS:
        ios_read, and_read = read_by_both(key)
        check(f"shape.{key} read by both ends", ios_read and and_read,
              f"iOS={ios_read} Android={and_read} —— 一端写死就是半通字段")

    # 8.82 曲线几何 / 字缩系数：可调项不许写死在原生（曲线是视觉主体，改 1pt 就重打基座不可接受）
    for key in ("chart", "textShrink", "gridRatios", "dotR", "padRatio", "minPoints"):
        ios_read, and_read = read_by_both(key)
        check(f"shape.{key} read by both ends", ios_read and and_read,
              f"iOS={ios_read} Android={and_read}")
    for key in ("tileValue",):
        check(f"shape.textShrink.{key} read by both ends",
              key in ios_views and key in and_code, "字缩系数")

    # 8.84 medium 左栏密度：挤的时候让谁让位（这是 medium 挤不挤的直接旋钮，必须两端都能热调）
    check("medium density switches read by both ends",
          "peaks" in ios_views and "peaks" in and_code, "shape.detail.medium.peaks")
    check("meta row shrinks instead of truncating (both ends)",
          "textShrink.meta" in ios_views and '"meta"' in and_code,
          "textShrink.meta —— 极值行先缩再截断")
    # 画布：iOS 由系统给尺寸，不需要；Android 与预览都必须读 payload 的那一份
    check("canvas from payload (android)", "canvas" in and_code, "canvas.{small,medium,large}")
    preview = read(resolve("components/ecowitt-widget-preview/ecowitt-widget-preview.vue"))
    check("canvas from payload (preview)", "canvas" in preview or "WIDGET_CANVAS" in preview,
          "预览的画布尺寸")
    # 预览的字号必须**逐节点**挂 inline：nvue 不继承样式，H5 下 <text> 里再嵌 <text>/纯文本时
    #   外层 style 也可能被丢 → 挂容器上实测无效（次要数据行就是这么「看着好大」的）。
    check("preview text nodes carry explicit font-size",
          ':style="{ opacity' not in preview,
          "每个 <text> 都走 textStyle()/valueStyle()，不许只给 opacity 靠继承")
    check("preview secondary rows are not nested texts",
          '<text v-if="module.compact">' not in preview and '<text v-if="reading.attach">' not in preview,
          "不要用外层 <text> 包内层 <text>，拆成并列的两个 <text>")

    # 8.82b 每模块主读数（selection.featured）：两端都必须读，否则只有一端认配置
    check("featured reading per module read by both ends",
          "featured" in ios_payload and "featured" in and_code,
          "selection.featured —— large 里每个模块显示哪条读数")

    # 8.83 孤儿字段守卫：payload 里发了但谁都不读（白养 + 误导后来的自己）
    #   zoneGap：两端实际都读 cardGapLarge，发两份就是两份真相
    #   只看**下发的那一段** shape.plan：设计侧的 LARGE_PLAN 里留着 zoneGap 是布局内部常量，
    #   合并成 payload.js 之后按全文搜会误报
    plan_emit = one(js_payload, r"plan:\s*\{([\s\S]*?)\}")
    check("no orphan field: plan.zoneGap", bool(plan_emit) and "zoneGap" not in plan_emit,
          "别把 zoneGap 派发进 payload")
    check("no orphan field: mediumLeftMode", "mediumLeftMode" not in js_payload, "左栏模式旋钮已删")

    # 8.9 SwiftUI 两栏布局：把已踩过的坑锁成静态规则
    #   medium 与 large·hero 是同一结构（左数值栏 + 右曲线栏），规则只有一条：
    #   左栏**什么都不套**，曲线栏显式 maxWidth: .infinity 吃剩余。
    #   给左栏套定宽框（frame(width:) / frame(maxWidth:) / fixedSize / 正的 layoutPriority）
    #   就等于「框宽了中间空一片、框窄了字被压小」——medium 在这上面栽过两次。
    # 只看代码，忽略 // 注释（注释里会提到这些写法）
    ios_code = "\n".join(line.split("//")[0] for line in ios_views.split("\n"))
    check(
        "no fixed-width frame in widget views",
        "frame(width: geo.size.width" not in ios_code,
        "两栏必须用 maxWidth 提议宽度，不能用 .frame(width:)",
    )
    # fixedSize 只允许用来「取自然宽度」（行尾写 `允许 fixedSize` 标注）：
    #   它曾和 frame(maxWidth:) 一起把左栏套成定宽框（框窄压字、框宽留白）。
    #   单独用在内容上是对的 —— 保证列宽 = 最宽那一行，不被别的行压窄。
    # 注意这里扫**原始文本**（含注释）：标注就写在行尾注释里
    bad_fixed = [
        line for line in ios_views.split("\n")
        if "fixedSize(horizontal: true" in line and "允许" not in line
    ]
    check(
        "no fixedSize on two-column rows",
        not bad_fixed,
        "取自然宽度要标 `允许 fixedSize`，其余一律交给 HStack 分配",
    )
    # 只禁「把优先级调高」的用法：负优先级（让某段文字先让位）是正当的
    check(
        "no layoutPriority on capped columns",
        re.search(r"layoutPriority\([^-)]", ios_code) is None,
        "不要用正的 layoutPriority 撑左栏",
    )
    check(
        "chart columns fill remaining width",
        ios_views.count(".frame(maxWidth: .infinity, alignment: .leading)") >= 2,
        "medium 与 hero 的曲线栏都要显式吃掉剩余宽度",
    )

    # 8.85 明细行策略：两端都要读 payload 的 shape.detail
    check("detail rows from payload (ios)", "shape.detail" in ios_payload, "shape.detail")
    check("detail rows from payload (android)", "shape.detail" in and_kt, "shape.detail")

    # 9. 布局预算：两端都要读 payload 的 shape.plan（iOS 实测后夹住，Android 直接用）
    check("plan budget from payload (ios)", "shape.plan" in ios_payload, "shape.plan")
    check("plan budget from payload (android)", "shape.plan" in and_kt, "shape.plan")
    check("plan algorithm has three implementations",
          "planLarge" in js_plan and "LargeLayout" in ios_plan and "planFor" in and_kt,
          "js / swift / kotlin")

    # 10. 图标：两端都从 payload 的 icons 取路径（不再各自查表）
    check("icons from payload (ios)", '"icons"' in ios_payload, 'icons')
    check("icons from payload (android)", '"icons"' in and_kt, 'icons')

    # 10.5 自拉取失败熔断：两端都按 payload 的 maxFailures 停手，计数写在 fetch.failures。
    #   不停手的话 token 过期 / 设备被删会变成无限重试：耗电、刷日志，用户还看不到提示。
    ios_fetch_code = "\n".join(line.split("//")[0] for line in ios_fetch.split("\n"))
    check("fetch circuit breaker (ios)",
          'fetch["maxFailures"]' in ios_fetch_code and 'fetch["failures"]' in ios_fetch_code,
          "读 maxFailures / failures")
    check("fetch circuit breaker (android)",
          'optInt("maxFailures"' in and_code and 'optInt("failures"' in and_code,
          "读 maxFailures / failures")
    check("fetch failure count reset on success (ios)",
          'f["failures"] = 0' in ios_fetch_code, "成功一次要清零")
    check("fetch failure count reset on success (android)",
          'put("failures", 0)' in and_code, "成功一次要清零")
    # 「设备没数据」是正常业务状态，不能算失败：否则离线一晚就把熔断额度耗光，
    # 设备恢复后组件也再不会去拉。两端都要有「有效空响应 → 清零计数」这条路
    check("empty response is not a failure (ios)",
          "clearFailures" in ios_fetch_code, "200 + 没有 modules 不算失败")
    check("empty response is not a failure (android)",
          "clearFailures(context)" in and_code, "200 + 没有 modules 不算失败")

    # 10.7 熔断后的占位态：读数全 `-`、头部一句提示、曲线清空。
    #   显示成什么样由 `payload.offline` 定（占位符 / 文案可热更，改它不重打基座），
    #   但**两端都得照做** —— 漏一端就是「安卓写着数据已过期，iOS 还在画昨天的曲线」。
    #   判据仍然只看 fetch 段，不在原生重复算熔断。
    check("offline template in payload (js)",
          "offline: {" in js_payload and "stalePayloadOf" in js_payload,
          "payload.offline + stalePayloadOf 参考实现")
    check("stale payload applied on render (ios)",
          "stalePayload(raw)" in ios_fetch_code and 'offline["value"]' in ios_fetch_code,
          "熔断分支要返回占位态，不能继续画旧数据")
    check("stale payload applied on render (android)",
          "readForRender(context)" in and_code and 'optJSONObject("offline")' in and_code,
          "渲染出口要换占位态，磁盘那份不动")
    check("stale payload blanks series (ios)",
          'm["series"] = [Any]()' in ios_fetch_code, "曲线要清空")
    check("stale payload blanks series (android)",
          'put("series", JSONObject.NULL)' in and_code, "曲线要清空")
    check("stale payload blanks delta / peak (ios)",
          'delta["value"] = ""' in ios_fetch_code and 'peak["max"]' in ios_fetch_code,
          "变化量 / 极值也是数据，要一起清")
    check("stale payload blanks delta / peak (android)",
          'optJSONObject("delta")?.put("value", "")' in and_code and 'optJSONObject("peak")' in and_code,
          "变化量 / 极值也是数据，要一起清")

    # 10.8 视觉件的 bearing 可推导，且「角度读哪条读数」由 payload 决定。
    #   数据段是「谁最后写的就归谁」（App 写 / 后端刷新写），只认它的 `bearing` =
    #   点一次刷新罗盘整批走 fallback，表现是「刷新后图标变了」。真后端也不算这个参数，
    #   客户端能从同一模块的 `bearingFrom` 那条读数推出来 —— 所以它必须是声明，不是硬编码：
    #   换一张卡的风向字段只改规则表，不重打基座。
    check("dial bearing derivable (ios)",
          "rawValueOf(" in ios_payload and "bearingFallback" in ios_payload,
          "数据段没给 bearing 要按声明的 bearingFrom 现算")
    check("dial bearing derivable (android)",
          "rawValueOf(" in and_code and "bearingFallback" in and_code,
          "数据段没给 bearing 要按声明的 bearingFrom 现算")
    check("dial bearing source from payload (ios)",
          'style?.bearingFrom' in ios_payload and '"winddir"' in ios_payload,
          "角度来源归规则表，缺省 winddir")
    check("dial bearing source from payload (android)",
          'optString("bearingFrom")' in and_code and '"winddir"' in and_code,
          "角度来源归规则表，缺省 winddir")
    check("dial bearing source from payload (js)",
          "bearingFrom" in js_payload and "bearingFrom" in js_build,
          "规则表声明 + payload 下发，两处都要有")

    # 10.6 语言头：服务端按 Accept-Language 回模块名 / 读数名（缺省 en）。
    #   payload 下发了一端不读 = 那一端的桌面永远英文，而 App 里是德语 / 波兰语。
    #   注意取值不能只判 zh/en：语言列表里 de / fr / pl 本来就是两字母。
    #   ⚠️ 只查「读没读 payload」不够 —— 曾经出现过读了字段、却没真的把它塞进请求头
    #   （httpGet 的定义没跟着改，编译直接报参数不匹配）。所以**头发出去**也要查。
    check("fetch accept-language emitted (js)", "acceptLanguage" in js, "fetch.acceptLanguage")
    check("fetch accept-language sent (ios)",
          'fetch["acceptLanguage"]' in ios_fetch_code and '"Accept-Language"' in ios_fetch_code,
          "读 fetch.acceptLanguage 并真的 setValue")
    check("fetch accept-language sent (android)",
          'optString("acceptLanguage"' in and_code and '"Accept-Language"' in and_code,
          "读 fetch.acceptLanguage 并真的 setRequestProperty")

    # 顶栏手动刷新按钮：两端都从 token 段的 fetch.refreshButton 读显隐/图标（热更）
    check("refresh button from payload (ios)",
          "fetch.refreshButton.show" in ios_payload and "fetch.refreshButton.icon" in ios_payload,
          "读 fetch.refreshButton")
    check("refresh button from payload (android)",
          'boolean("fetch.refreshButton.show"' in and_code, "读 fetch.refreshButton")
    # 「刷新中」的反馈：点了得有看得见的反应，不然不知道点没点中。
    #   Android：顶栏图标换成 ProgressBar 的 indeterminate 转圈（RemoteViews 不能给 ImageView 做旋转动画）
    #   iOS：WidgetKit 的视图是静态快照、SwiftUI 动画不跑 —— 只能把图标换成 busy 图标
    #   两端共用同一个共享区 key 后缀（截止时刻）：过期自愈，busySeconds 也由 payload 下发
    check("refresh busy feedback in layouts (android)",
          all("ProgressBar" in read(AND_LAYOUT_DIR / f"{V4_LAYOUTS[tier]}.xml")
              and "refresh_spin" in read(AND_LAYOUT_DIR / f"{V4_LAYOUTS[tier]}.xml")
              and 'android:indeterminate="true"' in read(AND_LAYOUT_DIR / f"{V4_LAYOUTS[tier]}.xml")
              for tier in ("small", "medium", "large")),
          "三档布局都要有转圈的 ProgressBar（ids：w4_*_refresh_spin_light / _dark）")
    check("refresh busy feedback (ios)",
          "fetch.refreshButton.busyIcon" in ios_payload
          and "fetch.refreshButton.busySeconds" in ios_payload
          and "__refresh_busy_until" in ios_payload
          and "markRefreshBusy" in ios_intent,
          "iOS：busyIcon / busySeconds + 共享区 __refresh_busy_until")
    check("refresh busy feedback (android)",
          "__refresh_busy_until" in and_code
          and 'optInt("busySeconds"' in and_code
          and "markRefreshing" in and_code
          and "isRefreshing" in and_code,
          "Android：busySeconds + __refresh_busy_until + mark/isRefreshing")
    check("refresh intent exists (ios)",
          "WidgetRefreshIntent" in ios_views, "iOS 17+ 的交互式按钮要有对应意图")
    # 手动刷新（用户点按钮）：以 Android 为模板，两端必须一模一样。
    #   ① 熔断和 minAge 两道闸门都不拦 —— 一次点击就是一次探针（熔断态下按钮不能是死的，
    #      否则桌面显示占位态、唯一能就地自愈的动作却没有任何反应）；
    #   ② 没有单独的冷却，10 秒并发去重就是唯一的速度限制（手动点击也走它）；
    #   ③ 熔断后手动重试仍失败：计数封顶在 maxFailures，不跟着点几下往上飘。
    check("manual refresh bypasses breaker + minAge (ios)",
          "force: Bool = false" in ios_fetch_code and "if !force {" in ios_fetch_code,
          'pull(force:) 的 !force 块要包住熔断和 minAge 两道闸')
    check("manual refresh wired as force (ios)",
          "pull(force: true)" in ios_intent, "WidgetRefreshIntent 要传 force: true")
    check("manual refresh bypasses breaker + minAge (android)",
          "if (!manual) {" in and_code, "manual 块要包住熔断和 minAge 两道闸")
    check("10s dedupe covers manual (android)",
          and_code.count("if (!manual)") == 1,
          "`if (!manual)` 只该出现一次（包住熔断 + minAge）；去重不许把它排除在外")
    check("10s dedupe covers manual (ios)",
          ios_fetch_code.count("if !force {") == 1,
          "`if !force {` 只该出现一次（包住熔断 + minAge）；去重不许把它排除在外")
    check("breaker counter capped (android)",
          "fetch.failures >= fetch.maxFailures) fetch.maxFailures else fetch.failures + 1" in and_code,
          "熔断后手动重试仍失败，计数封顶在 maxFailures")
    check("breaker counter capped (ios)",
          "min(failures + 1, maxFailures)" in ios_fetch_code,
          "熔断后手动重试仍失败，计数封顶在 maxFailures")
    check("no separate cooldown (android)",
          "manualCooldownSeconds" not in and_code, "30 秒冷却已下线，别再回来")

    # 本地化数字：读数的 value 是原样上屏的字符串（`1,013.8` / `1.013,8`），
    # 环形 / UV 这些按数值算范围的视觉件要能解析出来 —— 三处同一套 parseNumberText
    check("locale number parse (js)",
          "export function parseNumberText(" in js_build and js_payload.count("parseNumberText(") >= 3,
          "build.js 定义 + payload.js 视觉件 / delta 都用它")
    check("locale number parse (ios)",
          "func parseNumberText(" in ios_payload and ios_payload.count("parseNumberText(") >= 3,
          "WidgetPayload.swift 定义 + visualFromStyle / rawValueOf / delta 都用它")
    check("locale number parse (android)",
          "fun parseNumberText(" in and_code and and_code.count("parseNumberText(") >= 3,
          "hybrid.kt 定义 + visualFromStyle / rawValueOf / delta 都用它")

    # 曲线空档：三处（预览 / iOS / Android）都必须**整条连起来**。
    # Android 曾按「相邻点 > 2 小时」切段，同一份 payload 预览连着、桌面断开。
    # 空档靠时间轴留白表达（点按真实时间落位），不靠断线。
    check("series not split by gap (android)",
          "2 * 3600.0 * 1000.0" not in and_code and "monotonePath(points.indices" in and_code,
          "整条连起来，不按时间间隔断线")
    check("series not split by gap (ios)",
          "3600.0 * 1000.0" not in ios_views, "整条连起来，不按时间间隔断线")

    # 11. 风向：数据段给**原始风向**（winddir 原样），「来源 → 去向」那 180° 由两端各自旋转。
    #   放在 JS 里等于在数据段做翻译：bearing 就不再等于 winddir，后端也没法照抄。
    ios_code_views = "\n".join(line.split("//")[0] for line in ios_views.split("\n"))
    check("wind rotation used on ios", "rotationEffect" in ios_views, ".rotationEffect")
    check("wind bearing flipped in view (ios)", "bearing + 180" in ios_code_views,
          "iOS 旋转要 +180（bearing 是来源方位）")
    check("wind bearing flipped in view (android)", "+ 180f" in and_code,
          "Android 旋转要 +180f")
    check("bearing stays raw winddir in data (js)", "(deg + 180)" not in js_build,
          "数据段不许做角度换算")

    # 12. 时间范围：v4 砍掉了 1H/6H/24H/7D，两端都不该再有范围字段
    check("no range switching", "rangeHours" not in ios_views and "rangeHours" not in and_kt
          and "rangeHours" not in js_payload, "固定 24 小时窗口")

    # 12.5 插件对外能力：两端导出的函数集合要一致，少一个就是「某端没有这个能力」
    #   pullWidgetData 是「用户回 App 时催一次」的入口，只有一端有 = 一端永远不补拉。
    for fn in ("pushWidgetData", "reloadWidget", "readWidgetData", "pullWidgetData", "hasWidgets"):
        check(f"plugin api {fn}",
              f"export const {fn}" in ios_index and f"export const {fn}" in and_index,
              "两端都要导出")

    # 13. 模块 / 读数模型：两端都按 modules → readings 取值
    check("modules model (ios)", "modules" in ios_payload and "readings" in ios_payload, "modules/readings")
    check("modules model (android)", "modules" in and_kt and "readings" in and_kt, "modules/readings")

    # 13.1 摊平（parse）规则的决策点。
    #   「同一份 payload 进三端必须摊出同样结果」的最强证据是共用用例
    #   （native/shared/widget-parse-cases.json + tests/widget-parse.test.mjs 跑 JS 那份）。
    #   原生没法在 CI 里执行，这里退一步查**判断代码还在不在**：哪天有人删了兜底，
    #   这条会红。注意它只查存在性，行为等价还是得拿那份用例人工对照两端。
    ios_code = "\n".join(line.split("//")[0] for line in ios_payload.split("\n"))
    PARSE_RULES = [
        ("label 数据段优先 + 旧 payload 的 styles 兜底",
         ['dict["label"]', "style?.label"], ['optString("label")', "style?.label"]),
        ("icon / accent 查 token 段的 styles",
         ["style?.icon", "style?.accent"], ["style?.icon", "style?.accent"]),
        # 配色兜底 `temp` 保留；**图标不再兜底**（规则见下面两条）
        ("配色兜底值 temp", ['"temp"'], ['"temp"']),
        ("读数缺 key / value 整条丢",
         ["!readingKey.isEmpty", "!rawValue.isEmpty"],
         ['clean(r.optString("key")).isEmpty()', 'clean(r.optString("value")).isEmpty()']),
        ("读数声明查 readingStyles",
         [r'styles["\(moduleKey).\(r.key)"]'], ['readingStyles[moduleKey + "."']),
        ("small / stateSlot 有声明兜底",
         ["style?.small", "style?.stateSlot"],
         ['optBoolean("small"', 'optBoolean("stateSlot"']),
        ("delta 方向由 value 的符号判",
         ["parseNumberText(text)", 'hasPrefix("-")'], ["parseNumberText(deltaText)", 'removePrefix("-")']),
        ("dial 缺角度退回 fallback",
         ["fallbackVisual"], ["glyphFallback"]),
    ]
    for label, need_ios, need_and in PARSE_RULES:
        ok_ios = all(pat in ios_code for pat in need_ios)
        ok_and = all(pat in and_code for pat in need_and)
        detail = "两端都有" if ok_ios and ok_and else f"ios={ok_ios} android={ok_and}"
        check(f"parse: {label}", ok_ios and ok_and, detail)

    # 图标**不兜底**：名字找不到就空着（画个不相干的图形比不画更误导）。
    # 以前两端都往 `temperature` 上兜，结果空气 / 水位这类卡画出一个温度计。
    check("icon has no fallback (ios)",
          'icon:"temperature"' not in ios_code.replace(" ", "")
          and 'icon.isEmpty{icon="temperature"}' not in ios_code.replace(" ", "")
          and 'icons["temperature"]?.first??"M10' not in ios_code.replace(" ", ""),
          "图标缺失时不要拿 temperature 顶上")
    check("icon has no fallback (android)",
          '.ifEmpty{"temperature"}' not in and_code.replace(" ", "")
          and 'icons["temperature"]?:""' not in and_code.replace(" ", ""),
          "图标缺失时不要拿 temperature 顶上")

    # 数据段不许再有方向字段：方向只靠 `delta.value` 的符号表达（跟 bearing 一条规矩）
    check("parse: delta 没有 dir / symbol 字段 (ios)",
          'delta["dir"]' not in ios_code and 'delta["symbol"]' not in ios_code, "只认带符号的 value")
    check("parse: delta 没有 dir / symbol 字段 (android)",
          'has("dir")' not in and_code and 'has("symbol")' not in and_code, "只认带符号的 value")

    # 用例文件本身要能用：读不出来 / 被清空，上面那条等于失去意义
    cases_path = ROOT / "native" / "shared" / "widget-parse-cases.json"
    try:
        cases = json.loads(read(cases_path) or "{}").get("cases", [])
    except json.JSONDecodeError as e:
        cases = []
        info(f"widget-parse-cases.json 解析失败：{e}")
    check("parse: 共用用例文件可读", len(cases) > 0, f"{len(cases)} 条用例")

    # 10.9 渲染决策（主读数 / 第二行 / 视觉件）—— 共用用例表 + 两端决策点。
    #   这一层以前只有「字还在」的 grep，没有行为用例 —— 于是「第二行取哪条」两端各写各的：
    #   iOS 取「除主读数外的第一条」，Android 取「主读数之后的」，featured 不是第一条时
    #   两端画出来的不是同一条读数。JS 侧参考实现跑 tests/widget-render.test.mjs。
    render_cases_path = ROOT / "native" / "shared" / "widget-render-cases.json"
    try:
        render_cases = json.loads(read(render_cases_path) or "{}").get("cases", [])
    except json.JSONDecodeError as e:
        render_cases = []
        info(f"widget-render-cases.json 解析失败：{e}")
    check("render: 共用用例文件可读", len(render_cases) > 0, f"{len(render_cases)} 条用例")
    # 10.11 自拉取状态机：行为用例 + 两端闸门顺序
    fetch_cases_path = ROOT / "native" / "shared" / "widget-fetch-cases.json"
    try:
        fetch_cases = json.loads(read(fetch_cases_path) or "{}").get("cases", [])
    except json.JSONDecodeError as e:
        fetch_cases = []
        info(f"widget-fetch-cases.json 解析失败：{e}")
    check("fetch: 状态机用例文件可读", len(fetch_cases) > 0, f"{len(fetch_cases)} 条用例")
    # 闸门归组：熔断 + minAge 都在「非手动」块内、10 秒去重在块外 —— 顺序换了就抓不到
    ios_manual = ios_fetch_code.find("if !force {")
    ios_breaker = ios_fetch_code.find("if failures >= maxFailures {")
    ios_age = ios_fetch_code.find("if lastWrite > 0 {")
    ios_dedup = ios_fetch_code.find("sinceFetch < 10")
    check("fetch: 闸门归组 manual → (breaker, minAge) → dedup (ios)",
          -1 < ios_manual < ios_breaker < ios_age < ios_dedup,
          f"manual={ios_manual} breaker={ios_breaker} minAge={ios_age} dedup={ios_dedup}")
    # 锚点都从 `if (!manual) {` 之后开始找：isStale / 渲染出口也用同一个 `failures >= maxFailures` 判据
    and_manual = and_code.find("if (!manual) {")
    and_breaker = and_code.find("if (fetch.failures >= fetch.maxFailures) {", max(and_manual, 0))
    and_age = and_code.find("val lastWrite = EcowittWidgetStore.readUpdatedAt(context)", max(and_manual, 0))
    and_dedup = and_code.find("sinceFetch in 0 until 10", max(and_manual, 0))
    check("fetch: 闸门归组 manual → (breaker, minAge) → dedup (android)",
          -1 < and_manual < and_breaker < and_age < and_dedup,
          f"manual={and_manual} breaker={and_breaker} minAge={and_age} dedup={and_dedup}")

    check("render: 主读数入口在 (ios)", "func featuredReading(for" in ios_payload,
          "featuredReading(for:)")
    check("render: 主读数入口在 (android)", "fun featuredReading(module: V4Module)" in and_code,
          "featuredReading")
    # ⚠️ 「第二行取哪条」两端**故意不一样**（安卓特性，别对齐）：
    #   iOS 取「除主读数外的第一条」（只有 1 个槽位）
    #   安卓从主读数的下一条往后数，按 slots.<size> 能取多条
    # 所以这里各自钉住自己的规则，而不是要求两边写成一样。
    check("render: 第二行 (ios) = 除主读数外的第一条",
          "$0.key != featured.key" in ios_payload, "跳过主读数取剩下的第一条")
    check("render: 第二行 (android) = 主读数的下一条往后数",
          "indexOfFirst { it === primary } + 1" in and_code, "安卓特性，与 iOS 不同")

    # 10.10 布局决策（两端故意不一样，见 DESIGN-SPEC §5 与 widget-layout-cases.json）
    layout_path = ROOT / "native" / "shared" / "widget-layout-cases.json"
    try:
        layout = json.loads(read(layout_path) or "{}")
    except json.JSONDecodeError as e:
        layout = {}
        info(f"widget-layout-cases.json 解析失败：{e}")
    ios_cases = layout.get("ios") or []
    and_cases = layout.get("android") or {}
    check("layout: 共用用例文件可读",
          len(ios_cases) > 0 and bool(and_cases.get("sizeKey")) and bool(and_cases.get("plan")),
          f"ios {len(ios_cases)} / android {len(and_cases.get('plan', []))} 条")
    # JS 与 iOS 同构（DESIGN-SPEC §5）：常量必须一致
    check("layout: 明细行 13px (js / ios)",
          "DETAIL_LINE = 13" in js_payload and "detailLine: CGFloat = 13" in ios_plan,
          "两边都是 13")
    check("layout: 瓦片起始 88px (js / ios)",
          "TILE_START = 88" in js_payload and "tileStart: CGFloat = 88" in ios_plan,
          "两边都是 88")
    check("layout: 主模块先拉回 96 / 再接受 mainMin (js / ios)",
          "mainH < 96 && h > 58" in js_payload and "mainH < 96 && h > 58" in ios_plan,
          "96 / 58 两道闸门")
    # 安卓特性：按实测宽高连续适配（分档看形状、列数看宽度、缩放优先）
    check("layout: 安卓按形状分档 (ratio 1.3 / height 240)",
          "ratio >= 1.3f" in and_code and "heightDp >= 240" in and_code, "安卓特性")
    check("layout: 安卓列数看宽度 (每列 ≥ 96dp)",
          "usable / c >= 96" in and_code, "安卓特性")
    check("layout: 安卓 budget 用实测高度",
          "heightDp - 24 - 16 - gap" in and_code, "安卓整站盒子比设计画布矮")
    check("layout: 安卓先缩放再整行折叠 (MIN_FIT 0.95)",
          "MIN_FIT = 0.95" in and_code and "fit >= MIN_FIT" in and_code, "安卓特性")
    # 尺寸模型的根本差异：iOS 桌面三档固定 family（+ iOS 16 锁屏 / StandBy 的 accessory 三档）；
    # 安卓可横竖随意拖动 → 连续 dp 适配
    ios_families_ok = (
        ".systemSmall" in ios_view and ".systemMedium" in ios_view and ".systemLarge" in ios_view
        and ".accessoryCircular" in ios_view
        and ".accessoryRectangular" in ios_view
        and ".accessoryInline" in ios_view
    )
    check("layout: iOS 三档固定 family + 锁屏/StandBy accessory 三档",
          ios_families_ok,
          "WidgetKit 的 supportedFamilies：小 / 中 / 大 + accessoryCircular / Rectangular / Inline")
    # 安卓也改成固定三档入口（对齐 iOS 的 Small / Medium / Large）：三份 appwidget-provider，
    # 每份 minResize == maxResize + resizeMode="none"，三档各注册一个 receiver
    tiers = ("small", "medium", "large")
    info_ok = True
    for tier in tiers:
        info_xml = read(AND_DIR / "res" / "xml" / f"ecowitt_widget_{tier}_info.xml")
        info_ok = info_ok and 'resizeMode="none"' in info_xml and f"ecowitt_widget_preview_{tier}" in info_xml
    check("layout: 安卓固定三档入口（small/medium/large，resizeMode=none）", info_ok,
          "三份 info XML + previewLayout，尺寸锁死不可缩放")
    and_manifest = read(AND_DIR / "AndroidManifest.xml")
    check("layout: 安卓三档 receiver 都注册了",
          all(f"EcowittWidget{t.capitalize()}Provider" in and_manifest for t in tiers),
          "EcowittWidgetSmall/Medium/LargeProvider")
    check("layout: 安卓按实测 dp 分档 (sizeKey)",
          "private fun sizeKey(" in and_code and "measureDp(" in and_code,
          "档位可由 Provider 决定，实测宽高仍用于卡内缩放 / 兜底分档")

    # 14. 平台门控：JS 必须同时放行两端
    check("js allows both platforms",
          "isIosApp()" in js and "isAndroidApp()" in js and "isCanCallPlugin" not in js,
          "isIosApp / isAndroidApp")

    # 15. Android 的 id 是运行时 getIdentifier 取的，拼错既不会编译报错也不会资源报错，
    #     表现就是那一块永远空白。这里把布局里声明的 w4_* 和 Kotlin 里用到的对一遍。
    declared_ids = set()
    for path in sorted(AND_LAYOUT_DIR.glob("*.xml")):
        declared_ids |= set(re.findall(r"@\+id/([A-Za-z0-9_]+)", read(path)))
    referenced = {name for name in re.findall(r'"(w4_[a-z0-9_]+)"', and_kt)}
    # 拼接前缀本身不是 id（如 "w4_tile_row" + i）
    referenced = {n for n in referenced if not n.endswith("_")}
    unused = sorted(
        n for n in declared_ids
        if n.startswith("w4_") and n not in referenced
        and not DYNAMIC_ID.match(n) and not STRUCTURAL_ID.match(n)
    )
    check("v4 widget ids (android)", not unused,
          f"布局里有、Kotlin 没用到={unused}" if unused else f"{len(declared_ids)} 个 id 全部有着落")

    # 9. iOS appex 新鲜度：产物不是用当前源码编的 = 打基座用的还是上一版。
    #    这是真踩过的坑：改了 Swift 忘了重编，打出来的基座里 uppercased / 跳转全是旧的，
    #    表现就像「改完没生效」，排查半天才发现产物是两天前的。
    #    **按内容指纹判，不按 mtime**：git checkout / 切分支 / 重新克隆都会刷新文件时间，
    #    内容没变却要逼人重编一次（CI 2–4 分钟）。见 script/widget_appex_stamp.py。
    #    appex 不在 git 里（只有 README），新克隆没有产物时跳过。
    #    --skip-appex：只打 Android 时用，那一份产物跟 apk 没关系
    if "--skip-appex" in sys.argv:
        print("[INFO] --skip-appex：跳过 appex 新鲜度检查")
    elif (APPEX_DIR / "EcowittWidget.appex" / "EcowittWidget").exists():
        from widget_appex_stamp import appex_stale, describe

        stale = appex_stale()
        check("ios appex 比源码新", not stale,
              f"源码指纹对不上产物（{describe()}），先跑 npm run widget:build:test"
              if stale else "appex 已是最新")
    else:
        print("[INFO] 没有 appex 产物（未构建），跳过新鲜度检查 -> npm run widget:build:test")

    print("-" * 62)
    print(f"PASS {ok}  FAIL {fail}")
    if fail:
        print("两端不一致。按约定先改 iOS，再把同样的改动同步到 Android。")
        sys.exit(1)
    print("两端一致。")


if __name__ == "__main__":
    main()
