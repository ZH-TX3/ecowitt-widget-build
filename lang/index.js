//国际化语言插件，支持中文和英文, 在模板中使用$t('翻译')渲染
import Vue from "vue";
import VueI18n from "vue-i18n";
import common from "@/services/common";
import {
	formartLang
} from '@/unit/transLang.js'

import en from "./en";
import zh from "./zh";
Vue.use(VueI18n);

/**
 * 服务端支持的语言（`/setting/getLanguageList` 的 title 字段）：
 * en-us / zh-cn / de / it / nl / es / cs / fr / pt / pl
 *
 * 这里只需要主语言码就能做匹配 —— `uni.getLocale()` 给的是 `zh-Hans-CN`、`pt-BR`、
 * `de-DE` 这种，而服务端只认上面那十个。
 */
const SUPPORTED_LANGS = ['en-us', 'zh-cn', 'de', 'it', 'nl', 'es', 'cs', 'fr', 'pt', 'pl']

/**
 * 首次启动时按系统语言选一个。
 *
 * ⚠️ 以前只判 `zh` 和 `de`，其余（it / nl / es / cs / fr / pt / pl）**全部落到 en-us** ——
 * 法语用户第一次进来永远是英文，而 App 明明支持法语。这就是「默认英文」那道限制。
 */
function detectLang() {
	const system = String(uni.getLocale() || '').toLowerCase().replace(/_/g, '-')
	if (SUPPORTED_LANGS.indexOf(system) >= 0) return system
	// 只比主语言码：pt-BR → pt、zh-Hans-CN → zh → zh-cn、es-419 → es
	const primary = system.split('-')[0]
	const hit = SUPPORTED_LANGS.filter((code) => code.split('-')[0] === primary)[0]
	return hit || 'en-us'
}

let currentLang = uni.getStorageSync("CURRENT_LANG"); //获取缓存语言
if (!currentLang) {
	currentLang = detectLang();
	uni.setStorageSync("CURRENT_LANG", currentLang);
}
const i18n = new VueI18n({
	// 默认选择的语言
	locale: currentLang,
	fallbackLocale: "en-us", //如果对应的语言中找不到相关字段，则自动回退到英文状态下
	silentFallbackWarn: true, //清除回退语言警告
	messages: {
		en: en,
		'en-us': en,
		zh: zh,
		'zh-cn': zh,
		de: en,
		it: en
	},
});

// 设置当前语言
function setLanguage(lang) {
	i18n.locale = lang;
	return Promise.resolve();
}

//这个方法可以放入new vue created中
// 这个接口保持与app版本更新逻辑, 同时在切换多语言后会重新请求接口存在app本地
export function loadLanguageAsync() {
	const lang = uni.getStorageSync("CURRENT_LANG");
	common.getLangList().then((response) => {
		const data = formartLang(response.data, lang);
		if (data.length != 0) {
			uni.setStorageSync('LANG_DATA', {
				lang,
				data
			}) //将数据存贮起来
		}

		i18n.mergeLocaleMessage(lang, data);

		// i18n.setLocaleMessage(lang, response.data); //mergeLocaleMessage , 可以兼容本地新增对象而服务端不存在的情况
		// return setLanguage(lang);
	}).catch(err => {
		console.log(err);
	});
}

export function t(localeKey) {
	const locale = currentLang || "en";
	const hasKey = i18n.te(localeKey, locale); // 使用i18n的 te 方法来检查是否能够匹配到对应键值
	const translatedStr = i18n.t(localeKey);
	// console.log(hasKey, translatedStr);
	// if (hasKey) {
	//   return translatedStr
	// }
	return translatedStr || localeKey;
}
// console.log(t('graph.winddirName'), '888');

export default i18n;