/**
 * wording-ban.mjs — 发布面/提交信息/issue/评论 共用的禁词规则单一真值。
 *
 * 规则来源：scripts/build-android.sh 与 scripts/install-device.sh 原先各自内联的
 * 发版面泄漏正则（不得出现第三方设备型号、厂商分析软件名、内部逆向工具/术语、
 * 厂商库内部符号）。两处内联拷贝已收敛到本模块，新增渠道只消费本模块。
 *
 * 注意：本文件属于仓库内部门禁源码，不属于发布面资产；命中样本在自检里用拼接
 * 构造，避免把禁用词字面量再写一遍。
 */

/** @typedef {{ id: string, label: string, re: RegExp }} WordingRule */

/** @type {ReadonlyArray<WordingRule>} */
export const WORDING_BAN_RULES = Object.freeze([
  { id: 'device-model-number', label: '第三方设备数字型号', re: /[Xx]43[0-9]/ },
  { id: 'vendor-cli-code', label: '厂商分析软件缩写', re: /YZ[A-Z]{2}/ },
  { id: 'vendor-platform-code', label: '厂商平台代号', re: /DS[A-Z]{5}/ },
  { id: 'vendor-product-name', label: '厂商产品名', re: /Un[a-z]+rn/ },
  { id: 'vendor-brand', label: '厂商品牌名', re: /[Oo]racle/ },
  { id: 'reverse-term-1', label: '逆向取证术语', re: /逆[向]/ },
  { id: 'reverse-term-2', label: '逆向取证术语', re: /破[解]/ },
  { id: 'vendor-lib-prefix', label: '厂商库文件名', re: /libPORSC[HE]/ },
  { id: 'vendor-lib-variant', label: '厂商库变体名', re: /flat-si[x]/ },
  { id: 'vendor-rodata-offset-1', label: '厂商库内部偏移', re: /0x1e2b0/ },
  { id: 'vendor-rodata-offset-2', label: '厂商库内部偏移', re: /0x1e348/ },
  { id: 'cipher-name', label: '加密算法实现名', re: /[Rr]ijndael/ },
  { id: 'disasm-term', label: '反汇编术语', re: /反[汇]编/ },
  { id: 'prng-term', label: '随机数术语', re: /LFS[R]/ },
]);

/** 规则源码（正则字符串），供 Python 侧 zip 扫描复用同一份定义。 */
export function wordingRuleSources() {
  return WORDING_BAN_RULES.map((r) => ({ id: r.id, source: r.re.source }));
}

/**
 * 扫描一段文本；返回 [{ id, label, match, line, column }]。
 * 只报告规则 id 与位置，不打印整段原文。
 * @param {string} text
 */
export function scanWording(text) {
  const hits = [];
  if (typeof text !== 'string' || text.length === 0) return hits;
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    for (const rule of WORDING_BAN_RULES) {
      const re = new RegExp(rule.re.source, 'g');
      let m;
      while ((m = re.exec(line)) !== null) {
        hits.push({
          id: rule.id, label: rule.label, match: m[0], line: li + 1, column: m.index + 1,
        });
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }
  }
  return hits;
}

/** 生成短摘要（规则 + 行号），不回显整句。 */
export function describeHits(hits, limit = 12) {
  return hits.slice(0, limit).map((h) => `${h.id}@line${h.line}:${h.match}`).join(' | ')
    + (hits.length > limit ? ` | …(+${hits.length - limit})` : '');
}
