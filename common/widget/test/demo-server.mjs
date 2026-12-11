#!/usr/bin/env node
/**
 * 组件自拉取 —— demo 适配服务
 *
 * 它是什么：把「App 现在自己算的那份 payload」搬到服务端算，只回**数据段**。
 * 组件原生每 N 分钟来取一次，取回去只覆盖数据键，配色/字号/图标/文案一律不动。
 *
 * 它不是 mock：走的是真实 dashboard / graph 接口，用的是用户自己的 token，
 * 跑的是仓库里同一份构建器（common/widget/*）。所以这里的产物就是 App 写盘的内容，
 * 不存在「服务端一套、前端一套」。
 *
 * 跑法：
 *   node common/widget/test/demo-server.mjs                # 默认 8787，打测试服
 *   node common/widget/test/demo-server.mjs --port 8788 --api https://api.ecowitt.net
 *   node common/widget/test/demo-server.mjs --fixture common/widget/test/xx.json  # 离线
 *
 * 联调（App / 桌面组件指向这里）：
 *   局域网 + Android 直连：http://<电脑IP>:8787
 *   iOS 必须 HTTPS（ATS）：ngrok http 8787  → 把 https 地址填进去
 *   切地址：uni.setStorageSync('widgetFetchBase', 'https://xxx.ngrok-free.app')
 *
 * 接口：GET /widget/data?device_id=&user_id=&cfg={json}   header: Token
 *       cfg 由 App 侧 toWireParams() 生成（只有 modules / featured）
 *
 * 观察触发情况（挂一晚上回来看这个）：
 *   GET /                状态页：最近 24 小时的每小时成功/失败、最长间隔
 *   GET /_log?hours=12   明细，可加 &device=D1&limit=200
 *   落盘在 docx/.demo-requests.jsonl，重启不丢；一行一次请求。
 *   maxGapMinutes 和配置的 intervalMinutes 差多少，就是被系统延后了多少。
 *
 * 注意：docx/ 不进版本库。这个服务是临时的，后端接手后删掉。
 *
 * TODO(接正式接口) 后端 `/widget/data` 上线后：
 *   1. 删掉本文件 + widget-demo-dashboard.html + .demo-requests.jsonl
 *   2. 清空 common/widget/runtime.js 里 DEBUG_FETCH_BASE / DEBUG_FETCH_MIN_AGE 那一段
 *   3. 确认 WIDGET_FETCH_PATH 与后端路径一致（只改一行，原生不用动）
 *   替换清单见 native/ios-widget/WIDGET-BACKEND.md §11、§12
 */

import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..', '..')
const buildDir = path.join(here, '.demo-build')

/** 构建器依赖链：common/widget 下这几个 + 规则表、样例数据、语言包 */
const FILES = [
	['lang', 'en'],
	['lang', 'zh'],
	['common/widget/test', 'fixture'],
	['common/widget', 'payload'],
	['common/widget', 'runtime'],
	['common/widget/spec', 'widget-spec'],
	['common/widget', 'build']
]

/** 相对 import 一律拍平到同一目录：'./x.js' / '../js/x.js' / './spec/x.js' → './x.mjs' */
const FLATTEN = /from '(?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g

const require = createRequire(import.meta.url)
const md5 = require(path.join(root, 'common/js/md5.min.js')).md5

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function parseArgs(argv) {
	const out = {}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (!a.startsWith('--')) continue
		const key = a.slice(2)
		const next = argv[i + 1]
		if (next && !next.startsWith('--')) {
			out[key] = next
			i++
		} else {
			out[key] = true
		}
	}
	return out
}

const args = parseArgs(process.argv.slice(2))
const PORT = Number(args.port || 8787)
const FIXTURE = args.fixture ? path.resolve(root, args.fixture) : ''

/** 两个上游环境。选哪个由**请求里的 `env` 参数**决定（JS 按 unit/config.js 判定后带上来） */
const API_PROD = 'https://api.ecowitt.net'
const API_TEST = 'https://apitest.ecowitt.net'
const API_OVERRIDE = String(args.api || '').replace(/\/+$/, '')

function baseOf(env) {
	if (API_OVERRIDE) return API_OVERRIDE // 命令行显式指定优先（运维意图）
	return env === 'test' ? API_TEST : API_PROD
}

function altOf(base) {
	return base === API_PROD ? API_TEST : API_PROD
}

// ---------------------------------------------------------------------------
// 加载构建器（uni-app 的 ESM 源码要转成 node 能直接 import 的 .mjs）
// ---------------------------------------------------------------------------

let build = {}

/** node 里没有原生插件：App-only 块（插件 import 就在里面）整块剥掉 */
const stripAppOnly = (text) => text.replace(/^\s*\/\/ #ifdef APP-PLUS[\s\S]*?\/\/ #endif\r?\n/gm, '')

async function prepare() {
	await mkdir(buildDir, { recursive: true })
	for (const [dir, name] of FILES) {
		const source = await readFile(path.join(root, dir, `${name}.js`), 'utf8')
		const out = stripAppOnly(source).replace(FLATTEN, "from './$1.mjs'")
		await writeFile(path.join(buildDir, `${name}.mjs`), out, 'utf8')
	}
	const url = (n) => 'file://' + path.join(buildDir, n).split(path.sep).join('/')
	build = {
		payload: await import(url('payload.mjs')),
		source: await import(url('build.mjs')),
		fetch: await import(url('runtime.mjs'))
	}
}

// ---------------------------------------------------------------------------
// 签名（与 unit/eco.js 同一个算法，签名只在服务端做，端上不用管）
// ---------------------------------------------------------------------------

function encodeValue(v) {
	return encodeURIComponent(String(v)).replace(/[!~'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

function signOf(params) {
	const strs = Object.keys(params)
		.map((k) => k + '=' + encodeValue(params[k]).replace(/%20/g, '+'))
		.sort()
	return md5(strs.join('&') + '@ecowittnet').toUpperCase()
}

// ---------------------------------------------------------------------------
// 上游：dashboard / graph
// ---------------------------------------------------------------------------

const activeUpstream = []

async function upstreamOnce(base, pathname, data, token, lang) {
	const params = { ...data, time: Math.floor(Date.now() / 1000) }
	params.sign = signOf(params)
	const qs = Object.keys(params)
		.map((k) => k + '=' + encodeValue(params[k]))
		.join('&')
	const url = base + '/api/app/v2' + pathname + '?' + qs
	const started = Date.now()
	const res = await fetch(url, {
		headers: {
			Token: token,
			'Accept-Language': lang || 'en',
			Version: '1',
			'Time-Zone': '8'
		},
		signal: AbortSignal.timeout(10000)
	})
	activeUpstream.push({
		path: pathname,
		status: res.status,
		ms: Date.now() - started
	})
	const text = await res.text()
	let body
	try {
		body = JSON.parse(text)
	} catch (e) {
		throw new Error(pathname + ' 返回的不是 JSON（' + res.status + '）：' + text.slice(0, 120))
	}
	return body
}

async function upstream(base, pathname, data, token, lang) {
	const body = await upstreamOnce(base, pathname, data, token, lang)
	// token 是按环境签发的：环境传错时报错和「token 过期」一模一样
	// （实测踩过：正式服 token 打测试服 → 401 Please login first）。
	// 所以 401 时换另一个环境补一次，成了就用它 —— 只对 demo 工具这么宽容。
	if (body.code === 401) {
		const alt = altOf(base)
		const retry = await upstreamOnce(alt, pathname, data, token, lang)
		if (retry.code === 0) {
			console.log('[demo] ' + base + ' 拒绝了这个 token，' + alt + ' 通过 —— 按 ' + alt + ' 处理')
			return retry.data
		}
	}
	if (body.code !== 0) {
		throw new Error(pathname + ' code=' + body.code + ' ' + (body.msg || ''))
	}
	return body.data
}

/** 离线模式：一个文件里给 {dashboard, graph}，不请求上游 */
let fixtureCache = null
async function fixtureData() {
	if (!fixtureCache) fixtureCache = JSON.parse(await readFile(FIXTURE, 'utf8'))
	return fixtureCache
}

// ---------------------------------------------------------------------------
// 核心：dashboard → payload → 数据段
// ---------------------------------------------------------------------------

function optionsOf(cfg, deviceId) {
	// 上传参数只有 2 个键（modules / featured）：
	// 主角读数和首块都由它们推出来，和客户端 build.js 里那条规则一致
	const modules = Array.isArray(cfg.modules) ? cfg.modules : []
	const first = modules[0] || ''
	const featured = cfg.featured && typeof cfg.featured === 'object' ? cfg.featured : {}
	// 主角读数：featured[modules[0]]，没有就是 modules[0] 的第一条（空串交给构建器兜底）
	const feature = first && featured[first] ? first + '.' + featured[first] : ''

	return {
		reading: null,
		history: {},
		parameter: cfg.parameter || 'temperature',
		feature,
		featured,
		moduleKeys: modules.length ? modules : null,
		// modules 数组的顺序就是最终展示顺序（客户端已排好），不再有 order 标志
		appearance: 'dark',
		// 请求里不再带 lang：服务端按账号语言出文案（和 /dashboard/data 一致）
		lang: 'en',
		now: Date.now(),
		source: 'station',
		connected: true,
		deviceId
	}
}

/**
 * 纯函数版：**已经在内存里的** dashboard + graph → `{ segment, payload }`。
 *
 * 不碰上游、不碰 fixture —— 给 `/widget/preview` 用，也让 `buildDataSegment` 少一段重复。
 * 跑的是 App 侧同一份构建器，所以出来的就是接口该返回的形状。
 */
function segmentOfData({ dash, graph, deviceId, cfg }) {
	const snapshot = build.source.snapshotFromDashboard(dash, {})
	if (!snapshot.reading) {
		const err = new Error('dashboard 里没有可渲染的读数')
		err.status = 404
		throw err
	}
	const options = {
		...optionsOf(cfg || {}, deviceId || ''),
		reading: snapshot.reading,
		units: snapshot.units,
		connected: snapshot.connected
	}
	// 曲线：有 graph 就直接吃（一份里可以带多条序列），没有就空图
	options.history = graph ? build.source.historyFromGraph(graph) : {}
	const payload = build.payload.buildWidgetPayloadV4(options)
	return { segment: build.fetch.dataSegmentOf(payload), payload }
}

/** 读请求体（POST /widget/preview 用） */
function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = []
		req.on('data', (c) => chunks.push(c))
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
		req.on('error', reject)
	})
}

async function buildDataSegment({ deviceId, userId, cfg, token, base }) {
	const useFixture = !!FIXTURE
	const dash = useFixture ?
		(await fixtureData()).dashboard :
		await upstream(base, '/dashboard/data', {
			user_id: userId,
			device_id: deviceId
		}, token, cfg.lang)

	const snapshot = build.source.snapshotFromDashboard(dash, {})
	if (!snapshot.reading) {
		const err = new Error('dashboard 里没有可渲染的读数')
		err.status = 404
		throw err
	}

	const options = {
		...optionsOf(cfg, deviceId),
		reading: snapshot.reading,
		units: snapshot.units,
		connected: snapshot.connected
	}

	// 第一遍只为知道「主角是谁」，才知道要给哪几张图要曲线（与 App 侧同一套逻辑）
	const probe = build.payload.buildWidgetPayloadV4(options)
	const history = {}
	for (const uid of build.source.historyUidsOf(probe)) {
		const target = build.source.graphTargetOf(dash.list, uid)
		if (!target) continue
		try {
			const graph = useFixture ?
				(await fixtureData()).graph :
				await upstream(base, '/graph/data', {
					user_id: userId,
					device_id: deviceId,
					graph_id: target.graphId,
					mode: 5,
					page: 0
				}, token, cfg.lang)
			Object.assign(history, build.source.historyFromGraph(graph))
		} catch (e) {
			// 曲线拿不到不该挡读数：空图总比整块不显示强
			console.log('[graph] 跳过', uid, e.message)
		}
	}
	options.history = history

	const payload = build.payload.buildWidgetPayloadV4(options)
	return { segment: build.fetch.dataSegmentOf(payload), payload }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const stats = { started: Date.now() }

/**
 * 每次拉取的落盘记录（JSONL）。
 *
 * 为什么要落盘：验证「挂一晚上会不会按时触发」不能只看内存里那 20 条 ——
 * 重启一次就没了。服务起来时把它读回内存，状态页和 /_log 都基于它算。
 */
const LOG_FILE = path.resolve(root, args.log || 'docx/.demo-requests.jsonl')
const LOG_MAX = 5000

/**
 * 读全部历史记录。
 *
 * **每次都读文件，不靠内存**：同一台电脑上经常同时跑两个实例（一个打真接口给手机、
 * 一个离线 fixture），内存各记各的会出现「A 看到 1 条、B 看到 48 条」的假象。
 * 文件是唯一真相。
 */
async function readEntries() {
	try {
		const text = await readFile(LOG_FILE, 'utf8')
		return text
			.split('\n')
			.filter(Boolean)
			.slice(-LOG_MAX)
			.map((line) => {
				try {
					return JSON.parse(line)
				} catch (e) {
					return null
				}
			})
			.filter(Boolean)
	} catch (e) {
		return []
	}
}

function localStamp(ts) {
	const d = new Date(ts)
	const p = (n) => String(n).padStart(2, '0')
	return (
		d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
		p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
	)
}

function record(entry) {
	const ts = Date.now()
	const full = { ts, at: localStamp(ts), ...entry }
	appendFile(LOG_FILE, JSON.stringify(full) + '\n').catch(() => {})
	return full
}

/**
 * 触发情况统计。挂一晚上之后看这两组数字：
 *   hourly      每小时成功/失败几次 —— 断档一眼看出来
 *   maxGap      相邻两次最长的间隔 —— 和配置的 intervalMinutes 比，差多少就是被系统延后多少
 */
function summarize(entries, hours) {
	const since = Date.now() - hours * 3600 * 1000
	const list = entries.filter((e) => e && e.ts >= since)
	const ok = list.filter((e) => e.ok).length
	const ts = list.map((e) => e.ts).sort((a, b) => a - b)
	let maxGapMs = 0
	for (let i = 1; i < ts.length; i++) maxGapMs = Math.max(maxGapMs, ts[i] - ts[i - 1])
	const buckets = {}
	list.forEach((e) => {
		const hour = String(new Date(e.ts).getHours()).padStart(2, '0') + ':00'
		const b = buckets[hour] || (buckets[hour] = { hour, ok: 0, fail: 0 })
		if (e.ok) b.ok++
		else b.fail++
	})
	return {
		windowHours: hours,
		count: list.length,
		ok,
		fail: list.length - ok,
		maxGapMinutes: Math.round(maxGapMs / 60000),
		hourly: Object.keys(buckets)
			.sort()
			.map((k) => buckets[k])
	}
}

function send(res, status, body) {
	const json = JSON.stringify(body)
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(json)
	})
	res.end(json)
}

function tokenPrefix(token) {
	return token ? token.slice(0, 6) + '…' : '(无)'
}

const DASHBOARD_FILE = path.join(root, 'docx/widget-demo-dashboard.html')
let dashboardCache = ''

async function serveDashboard(res) {
	if (!dashboardCache) {
		try {
			dashboardCache = await readFile(DASHBOARD_FILE, 'utf8')
		} catch (e) {
			dashboardCache = '<h1>缺少 widget-demo-dashboard.html</h1>'
		}
	}
	res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
	res.end(dashboardCache)
}

const server = createServer(async (req, res) => {
	const url = new URL(req.url, 'http://localhost')
	const at = new Date().toISOString().slice(11, 19)

	// 观察台：浏览器打开就是一张会自己刷新的表，不用敲命令
	if (url.pathname === '/') {
		await serveDashboard(res)
		return
	}

	// 同一份数据的 JSON 版，给脚本 / 排查用
	if (url.pathname === '/_debug') {
		const entries = await readEntries()
		send(res, 200, {
			service: 'ecowitt widget demo adapter',
			upstream: FIXTURE ? 'fixture:' + path.basename(FIXTURE) : (API_OVERRIDE || '按请求 env 选（prod 默认）'),
			logFile: LOG_FILE,
			uptimeSeconds: Math.floor((Date.now() - stats.started) / 1000),
			totalAll: entries.length,
			last24h: summarize(entries, 24),
			recent: entries.slice(-10).reverse()
		})
		return
	}

	// 触发明细：挂一晚上之后回来看这个
	//   /_log?hours=12&device=D1&limit=200
	if (url.pathname === '/_log') {
		const hours = Number(url.searchParams.get('hours') || 24)
		const device = url.searchParams.get('device') || ''
		const limit = Number(url.searchParams.get('limit') || 500)
		const since = Date.now() - hours * 3600 * 1000
		const entries = await readEntries()
		const list = entries.filter((e) => e && e.ts >= since && (!device || e.deviceId === device))
		send(res, 200, {
			summary: summarize(list, hours),
			count: list.length,
			entries: list.slice(-limit).reverse()
		})
		return
	}

	/**
	 * 预览：把一份 dashboard 直接喂进来，看**最终接口该返回什么**。
	 *
	 *   GET  /widget/preview                          → 用离线 fixture 的 dashboard，默认 cfg
	 *   POST /widget/preview  { dashboard, graph?, cfg? }
	 *
	 * 返回 `{ code, data, payload }`：`data` 就是 `/widget/data` 该回的东西，
	 * `payload` 是完整那份（含 token 段），对比着看就知道哪些字段是数据、哪些是样式。
	 */
	if (url.pathname === '/widget/preview') {
		let body = {}
		if (req.method === 'POST') {
			try {
				body = JSON.parse((await readBody(req)) || '{}')
			} catch (e) {
				send(res, 400, { code: 400, msg: 'body 不是合法 JSON' })
				return
			}
		}
		let dash = body.dashboard
		let graph = body.graph
		if (!dash && FIXTURE) {
			const fx = await fixtureData()
			dash = fx.dashboard
			graph = graph || fx.graph
		}
		if (!dash) {
			send(res, 400, { code: 400, msg: '没有 dashboard：POST 一份到 body.dashboard，或用 --fixture 启动本服务' })
			return
		}
		// cfg 也可以从 query 里来，方便直接用浏览器 / curl 点开
		let cfg = body.cfg
		if (!cfg) {
			try {
				cfg = JSON.parse(url.searchParams.get('cfg') || '{}')
			} catch (e) {
				cfg = {}
			}
		}
		try {
			const { segment, payload } = segmentOfData({
				dash,
				graph,
				deviceId: body.deviceId || url.searchParams.get('device_id') || '284693',
				cfg
			})
			send(res, 200, { code: 0, data: segment, payload })
		} catch (e) {
			send(res, e.status || 502, { code: e.status || 502, msg: e.message })
		}
		return
	}

	// 路径直接取 JS 侧常量：改接口路径只改 fetch.js，这里跟着走
	if (url.pathname !== build.fetch.WIDGET_FETCH_PATH) {
		send(res, 404, { code: 404, msg: 'not found: ' + url.pathname })
		return
	}

	const deviceId = url.searchParams.get('device_id') || ''
	const userId = url.searchParams.get('user_id') || ''
	const token = req.headers['token'] || req.headers['authorization'] || ''
	let cfg = {}
	try {
		cfg = JSON.parse(url.searchParams.get('cfg') || '{}')
	} catch (e) {
		send(res, 400, { code: 400, msg: 'cfg 不是合法 JSON' })
		return
	}
	const env = url.searchParams.get('env') === 'test' ? 'test' : 'prod'
	const upstreamBase = baseOf(env)
	if (!deviceId) {
		send(res, 400, { code: 400, msg: 'missing device_id' })
		return
	}
	// 三个维度都必填：设备、用户、登录态。少一个就说明调用方状态不完整，
	// 与其带病往下走、让上游回一个看不懂的 401，不如在这里就说清楚
	if (!userId) {
		send(res, 400, { code: 400, msg: 'missing user_id' })
		return
	}

	const started = Date.now()
	const base = {
		deviceId,
		env,
		token: tokenPrefix(token),
		modules: (cfg.modules || []).length,
		// 请求来源 IP：adb reverse 过来的是 127.0.0.1，走局域网的是手机自己的 IP。
		// 两台设备都填同一个 device_id 时，靠这个分辨是谁
		from: (req.socket && req.socket.remoteAddress) || ''
	}

	if (!token) {
		record({ ...base, ok: false, ms: 0, msg: 'no token' })
		console.log(at, '✗', deviceId, '缺 Token header')
		send(res, 401, { code: 401, msg: 'missing Token header' })
		return
	}

	try {
		activeUpstream.length = 0
		const { segment, payload } = await buildDataSegment({ deviceId, userId, cfg, token, base: upstreamBase })
		record({
			...base,
			ok: true,
			ms: Date.now() - started,
			upstream: activeUpstream.map((u) => u.path + ' ' + u.status + ' ' + u.ms + 'ms'),
			modules: segment.modules ? segment.modules.length : 0,
			readings: (segment.modules || []).reduce((n, m) => n + (m.readings || []).length, 0),
			observedAt: segment.observedAt
		})
		console.log(
			at,
			'✓',
			deviceId,
			'modules=' + (segment.modules || []).length,
			'readings=' + (payload.selection && payload.selection.feature ? 'ok' : '-'),
			Date.now() - started + 'ms'
		)
		// 外壳与真实接口一致：{ code, data }。原生侧两种形状都认（见 WidgetDataSegment）
		send(res, 200, { code: 0, data: segment })
	} catch (e) {
		record({ ...base, ok: false, ms: Date.now() - started, msg: e.message })
		console.log(at, '✗', deviceId, e.message)
		send(res, e.status || 502, { code: e.status || 502, msg: e.message })
	}
})

async function main() {
	await prepare()
	const existing = (await readEntries()).length
	server.listen(PORT, '0.0.0.0', () => {
		console.log('[demo] 组件自拉取适配服务已启动')
		console.log('  upstream :', FIXTURE ? '离线 fixture ' + path.basename(FIXTURE)
			: (API_OVERRIDE ? '固定 ' + API_OVERRIDE + '（--api 指定）' : '按请求的 env 参数选（默认 prod）'))
		console.log('  local    : http://127.0.0.1:' + PORT + '/widget/data?device_id=<id>')
		console.log('  观察台   : http://127.0.0.1:' + PORT + '/        ← 浏览器打开，自己刷新')
		console.log('  JSON     : http://127.0.0.1:' + PORT + '/_log?hours=12')
		console.log('  预览结构 : http://127.0.0.1:' + PORT + '/widget/preview   ← 直接看接口该返回什么')
		console.log('  日志文件 : ' + LOG_FILE + '  （已有 ' + existing + ' 条）')
		console.log('  iOS 需要 HTTPS：ngrok http ' + PORT + '  然后把 https 地址填进')
		console.log("             uni.setStorageSync('widgetFetchBase', 'https://xxx.ngrok-free.app')")
	})
}

process.on('SIGINT', async () => {
	await rm(buildDir, { recursive: true, force: true })
	process.exit(0)
})

main().catch(async (e) => {
	console.error('[demo] 启动失败:', e)
	await rm(buildDir, { recursive: true, force: true })
	process.exit(1)
})
