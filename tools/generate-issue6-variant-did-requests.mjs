#!/usr/bin/env node
/** 生成 Issue #6 两个 981 变体的静态编码 DID 请求清单；支持性仍由回包和实车记录回答。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUTPUT_JSON = 'docs/evidence/issue6-variant-did-requests.json';
const OUTPUT_MD = 'docs/evidence/issue6-variant-did-requests.md';
const SOURCES = [
  'data/models/9X1/BCM_hinten__BCM_hinten_9x1_VR12.json',
  'data/models/9X1/BCM_vorne__BCM_vorne_9x1_Basis_VR12.json',
];

const keyOf = (sid, did) => `${Number(sid).toString(16)}:${Number(did).toString(16)}`;
const hex = (value, width = 4) => `0x${Number(value).toString(16).toUpperCase().padStart(width, '0')}`;

function buildVariant(source) {
  const data = JSON.parse(readFileSync(join(ROOT, source), 'utf8'));
  const manifest = new Set((data.readBlocks || []).map((block) => keyOf(
    block.readSid ?? block.sid, block.did ?? block.lid,
  )));
  const groups = new Map();
  const referenced = new Set();
  let codingRecords = 0;
  for (const item of data.items || []) {
    const sid = Number(item.readSid);
    const did = Number(item.lid);
    if (!Number.isInteger(sid) || !Number.isInteger(did)) continue;
    const key = keyOf(sid, did);
    referenced.add(key);
    if (manifest.size && !manifest.has(key)) continue;
    codingRecords += 1;
    const group = String(item.path?.[0] || '未分组');
    if (!groups.has(group)) groups.set(group, new Map());
    const requests = groups.get(group);
    if (!requests.has(key)) requests.set(key, { sid, did, codingRecords: 0 });
    requests.get(key).codingRecords += 1;
  }
  return {
    source,
    platform: data.platform,
    module: data.module,
    variant: data.variant,
    referencedUniqueBlocks: referenced.size,
    requestedUniqueBlocks: [...groups.values()].reduce((sum, rows) => sum + rows.size, 0),
    codingRecords,
    groups: [...groups.entries()].map(([name, rows]) => ({
      name,
      requests: [...rows.values()],
    })),
    missingFromReadBlocks: [...referenced].filter((key) => !manifest.has(key)).sort(),
  };
}

export function buildDocument() {
  return {
    schemaVersion: 1,
    generatedBy: 'tools/generate-issue6-variant-did-requests.mjs',
    evidenceKind: 'static-request-manifest',
    note: '只列当前变体编码记录引用且进入 readBlocks 计划的唯一读块；不据静态引用断言装备或读取成功。',
    variants: SOURCES.map(buildVariant),
  };
}

function renderMarkdown(document) {
  const lines = [
    '# Issue #6 变体级编码 DID 静态请求清单',
    '',
    '本清单由 `tools/generate-issue6-variant-did-requests.mjs` 从当前变体的 `codingItem` 与 `readBlocks` 生成。它列出会进入按需读取计划的唯一读块；是否可读、条件不满足或受保护仍以 ECU 回包为准。',
    '',
  ];
  for (const variant of document.variants) {
    lines.push(
      `## ${variant.module} / ${variant.variant}`,
      '',
      `- 变体文件：\`${variant.source}\``,
      `- 平台：\`${variant.platform}\`；编码记录引用唯一块 ${variant.referencedUniqueBlocks} 个，进入请求计划 ${variant.requestedUniqueBlocks} 个。`,
      '',
      '| 编码分组 | 读 SID | DID | 引用该块的编码记录 |',
      '|---|---:|---:|---:|',
    );
    for (const group of variant.groups) {
      const label = group.name.replaceAll('|', '\\|');
      for (const row of group.requests) {
        lines.push(`| ${label} | ${hex(row.sid, 2)} | ${hex(row.did)} | ${row.codingRecords} |`);
      }
    }
    lines.push('');
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

const check = process.argv.includes('--check');
const document = buildDocument();
if (document.variants.some((variant) => variant.missingFromReadBlocks.length)) {
  console.error('ISSUE6_VARIANT_MANIFEST_FAIL：存在编码记录引用但未进入 readBlocks 的读块');
  process.exit(1);
}
const outputs = new Map([
  [OUTPUT_JSON, `${JSON.stringify(document, null, 2)}\n`],
  [OUTPUT_MD, renderMarkdown(document)],
]);
if (check) {
  const stale = [...outputs].filter(([file, expected]) => {
    try { return readFileSync(join(ROOT, file), 'utf8') !== expected; } catch { return true; }
  });
  if (stale.length) {
    console.error(`ISSUE6_VARIANT_MANIFEST_FAIL：以下生成文件缺失或过期：${stale.map(([file]) => file).join(', ')}`);
    process.exit(1);
  }
  console.log('ISSUE6_VARIANT_MANIFEST_PASS');
} else {
  for (const [file, content] of outputs) writeFileSync(join(ROOT, file), content);
  console.log(`已生成 ${OUTPUT_JSON} 与 ${OUTPUT_MD}`);
}
