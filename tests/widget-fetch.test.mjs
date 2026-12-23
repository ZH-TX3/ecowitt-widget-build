// 自拉取状态机：native/shared/widget-fetch-cases.json
//
// 两端原生各写一遍 pull()（Kotlin / Swift），以前只有 parity 的字符串 grep。
// 这里按两端的规则写一份 JS 参考模型，把「顺序 + 每一步的后果」钉住：
//   闸门顺序（组件 → schema → enabled → [非手动: 熔断 → minAge] → 10 秒去重）
//   响应分型（成功 / 空态 / 40012 / 业务码 / 网络失败）
//   失败记账与占位态（第 maxFailures 次失败当帧就要换占位）
//
// 跑法：node --test tests/widget-fetch.test.mjs
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

const CASES = JSON.parse(await readFile(path.join(root, 'native/shared/widget-fetch-cases.json'), 'utf8')).cases

after(() => {})

/** 10 秒并发去重窗口、熔断默认上限 —— 与两端常量一致（parity 盯着） */
const DEDUP_SECONDS = 10
const DEFAULT_MAX_FAILURES = 3

/**
 * 原生 `pull()` 的参考模型。**顺序就是规则**：熔断和 minAge 都在「非手动」那一组里
 * （后台自己跑才守），10 秒去重在组外 —— 手动刷新也吃。
 */
function decidePull(input) {
	const s = input || {}
	if (s.hasWidgets === false) return { action: 'skip', reason: 'no-widgets' }
	if (Number(s.schemaVersion == null ? 4 : s.schemaVersion) < 4) return { action: 'skip', reason: 'old-schema' }
	if (s.fetch && s.fetch.enabled === false) return { action: 'skip', reason: 'disabled' }

	const failures = Number(s.failures || 0)
	const maxFailures = Number(s.maxFailures || DEFAULT_MAX_FAILURES)
	const manual = s.manual === true
	if (!manual) {
		if (failures >= maxFailures) return { action: 'skip', reason: 'breaker' }
		const minAgeSeconds = Number(s.minAgeMinutes == null ? 5 : s.minAgeMinutes) * 60
		if (Number(s.ageSeconds == null ? Infinity : s.ageSeconds) < minAgeSeconds) {
			return { action: 'skip', reason: 'min-age' }
		}
	}
	if (Number(s.sinceFetchSeconds == null ? Infinity : s.sinceFetchSeconds) < DEDUP_SECONDS) {
		return { action: 'skip', reason: 'dedup' }
	}

	// 还没给响应 = 走到这里就该发请求了
	if (!('response' in s)) return { action: 'request' }

	const res = s.response
	const fail = () => {
		// 熔断后手动重试仍失败：封顶在 maxFailures，计数不跟着点几下往上飘
		const after = Math.min(failures + 1, maxFailures)
		return { action: 'fail', failuresAfter: after, stale: after >= maxFailures }
	}
	if (res == null) return fail()

	const code = res.code == null ? 0 : Number(res.code)
	if (code === 40012) return { action: 'empty', failuresAfter: 0 }
	if (code !== 0) return fail()

	const modules = (res.data && res.data.modules) || []
	if (!modules.length) return { action: 'empty', failuresAfter: 0 }
	return { action: 'merge', failuresAfter: 0 }
}

describe('自拉取状态机（widget-fetch-cases.json）', () => {
	CASES.forEach((item) => {
		test(item.name, () => {
			const out = decidePull(item.input)
			const expect = item.expect || {}
			Object.keys(expect).forEach((key) => {
				assert.equal(out[key], expect[key], `${key}: 期望 ${expect[key]}，实际 ${out[key]}（${item.why}）`)
			})
		})
	})

	test('用例名不重复、每条都写了 why', () => {
		const names = CASES.map((c) => c.name)
		assert.equal(new Set(names).size, names.length)
		CASES.forEach((c) => assert.ok(c.why, `${c.name} 缺 why`))
	})

	test('闸门归组：熔断 + minAge 只在非手动时守，10 秒去重手动也吃', () => {
		// 自动：熔断挡死
		assert.equal(decidePull({ failures: 3, sinceFetchSeconds: 999 }).reason, 'breaker')
		// 手动：熔断不拦（一次点击就是一次探针），只剩去重
		assert.equal(decidePull({ failures: 3, manual: true, sinceFetchSeconds: 3 }).reason, 'dedup')
		assert.equal(decidePull({ failures: 3, manual: true, ageSeconds: 1, sinceFetchSeconds: 999 }).action, 'request')
	})
})
