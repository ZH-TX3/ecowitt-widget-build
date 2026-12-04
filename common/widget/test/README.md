# `common/widget/test/` —— 只用于调试与联调，不进生产路径

这目录里的东西是给**人和联调**用的：预览兜底、测试的对拍数据、后端参考实现。
生产链路只借了 `fixture.js` 里一个通用工具函数（见下一节），其余一律不加载。

| 文件 | 是什么 | 谁在用 |
|---|---|---|
| `fixture.js` | 确定性的假数据（固定种子）：一份假 dashboard → `projectDashboard()` → 信封袋。预览页没登录 / 没连设备时靠它把视觉定死 | `pages/widgetDemo`、`pages/index/widgetSetting`、`ecowitt-widget-preview` 的兜底数据；`tests/*`、`script/gen-widget-fixtures.mjs` 的样例来源 |
| `demo-server.mjs` | 自拉取的后端**参考实现**：把「App 自己算的那份 payload」搬到服务端算，只回数据段。走真实 dashboard / graph 接口，跑的是仓库里同一份构建器 | 本地联调：`node common/widget/test/demo-server.mjs`（默认 8787，打测试服） |

## 为什么 fixture 在 test/ 却有一条生产依赖

`fixture.js` 导出的 `windowSeries()`（按小时窗口抽点）被 `common/widget/build.js` 直接用了 ——
它是个通用工具函数，只是当初写在 fixture 文件里。这是当前唯一的例外，
其它导出（`DEMO_READING` / `MISSING_READING` / `buildHistory` …）都只在预览、设置页、测试里出现。

## demo-server 的运行产物

`.demo-build/`（拷成 .mjs 的源码）、`widget-demo-dashboard.html`（抓下来的仪表盘）留在本目录，已在 `.gitignore` 里；
请求日志仍然默认落 `docx/.demo-requests.jsonl`（整个 `docx/` 都不进版本库），要换位置用 `--log`。
后端 `/widget/data` 上线后这个服务就该删掉，替换清单见 `native/ios-widget/WIDGET-BACKEND.md` §11、§12。
