# 规则表变更记录

`widget-spec.js` 的 `v` 绑**语义**，不绑数值。改数值（多一个 id、调一个上限）不用加版本；
改语义（id 换了指向、锚点表换了、判定规则变了）必须加一，并在这里写清楚：

- 后端按 `v` 决定用哪套规则解析，客户端按 `v` 决定发什么形状的参数
- 加版本时同步跑 `node script/gen-widget-spec.mjs` 重新导出 json

---

## v2

**一张卡 = 一块模块**（跟 dashboard 的渲染逻辑对齐）。

- 删掉 `modules: [...]` / `readingsByModule`：一个组件只有一个 `module`，
  `list[]` 里每张卡是一个实例，模块 key 是**卡片 id**
- 新增 `fieldsByCardId`：槽位 → 真实字段，按卡片 id 分开。`dash-rain` 的 4 号卡
  （翻斗）和 51 号卡（压电）就是同一个模板的两个实例，抄 `dash-rain.vue` 的 `setDataKey()`
- 读数声明可以用 `slot` 代替 `field`（走上面那张表）；`series` 也可以是槽位名
- `present` / `variants.when` 也可以写**槽位名**：先按这张卡的字段表解，解不到再当字段名用。
  v2 的逐卡实例只做到了「读数字段按卡解」，判定清单还是写死字段名 —— 一个模板两张卡
  （co2 的 8 室外 / 50 室内、co2-pm 的 9 pm25 / 10 pm10 / 52 pm1 / 53 pm4 / 13–16 通道）
  就只有第一张卡能出现，其余**静默整块消失**。这是补完 v2 的机制，不是新的契约
- 读数的槽位可以标 `optional`：`co2-pm` 的 `pm10` 只有 9 号组合卡有，别的卡解不出就跳过，
  不算配置错误（不标的话字段表测试会要求每张卡都得有这个槽位）
- **删掉 `anchors` 锚点表**：认卡片只认 id。逐卡实例之后，「id 认不出靠信封猜」
  这条路走不通了 —— 猜出模板也没有字段表、没有读数声明
- 模块数量从「模板数」变成「卡片数」：`rainfall` / `rainfallPiezo` 合并成 `rain`

---

## v1

初始版本。

- **三层规则**：① 组件目录（dashboard id / 区间 / IOT 型号 → 组件类型）
  ② 组件 → 模块 ③ 模块 → 读数（`role: primary | secondary`）
- ① 全量覆盖首页 `componentList()` 的每一个 id；组件名与 `dash-*` 只差前缀
- 判定顺序：id → 锚点信封 → 认不出保留
- 12 个 ready 模块：outdoor / indoor / wind / rainfall / rainfallPiezo / pressure /
  solar / co2 / co2Pm / co2TempHumi / lightning / battery
- 14 个 planned 组件占位（soil / temp-humi / leaf-ch / lds / soilEC / bgt / wqt /
  wb64 / leak / status / IOT 控制器…）
- 版式上下限：模块 3~10 个，曲线窗口 24 小时
- 参数七项：`v` / `deviceId` / `modules` / `featured` / `feature` / `order` / `lang`
