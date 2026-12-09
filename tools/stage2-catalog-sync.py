#!/usr/bin/env python3
"""阶段 2-B：同步 data/models-catalog.json（计数 / variants / groups / total）。

背景
----
catalog 是派生数据（source 自述：rebuild-all.py:262 汇总生成），但该脚本已不在
仓库中。阶段 1 的门禁修复与阶段 2-A 的补齐共改动 5,682 个文件，catalog 已严重
过时：实测 variants[].count 不符 2,483 处、module.count 语义混乱（585 处等于
主文件实际、180 处等于 variants 主 count、381 处其他）。

本脚本按**从现有 catalog 反推并 100% 验证过的规则**全量重算：

  variants[]   name = 文件名去掉 .json（merged 文件亦然，不是 merged_all_variants）
               file = 文件名
               count = 该文件 items 条数
               排序 = count 降序，tie-break name 升序（实测 1,116/1,116 符合）
  主变体       file / default / variant
               现有 module 保持原值（避免 UI 默认项变化）
               新 module 取 count 最大者（tie-break name 升序）
               实测「主变体 == items 最多」1,116/1,116 零例外
               实测 file == default 1,146/1,146 零例外
  module.count = 主变体文件的 items 条数
  groups[]     主变体文件的 items 按 path[0] 分组计数
               排序 = count 降序（实测 ACC3 前 5 与 path[0] 分布完全吻合）
  mergedFrom   该 module 下顶层 variant == merged_all_variants 的文件数
  total        该 slug 下全部文件的 items 条数之和

modules 列表顺序保持现有顺序，新 module 按名称升序追加到末尾。
输出保持原 compact 格式（单行、ensure_ascii=False）。
"""
import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / 'data' / 'models'
CATALOG = ROOT / 'data' / 'models-catalog.json'
MERGED = 'merged_all_variants'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    cat = json.loads(CATALOG.read_text(encoding='utf-8'))
    old_models = cat['models']

    # ---- 扫盘 ----
    # (slug, module) -> [(file, variant_top, count, groups_counter)]
    by_mod: Dict[Tuple[str, str], List[dict]] = defaultdict(list)
    slug_total: Counter = Counter()
    n_files = 0
    for fp in sorted(MODELS.glob('*/*.json')):
        obj = json.loads(fp.read_text(encoding='utf-8'))
        items = obj.get('items', [])
        mod = obj.get('module')
        slug = fp.parent.name
        n_files += 1
        slug_total[slug] += len(items)
        g = Counter()
        for it in items:
            p = it.get('path') or []
            g[p[0] if p else None] += 1
        by_mod[(slug, mod)].append({
            'file': fp.name,
            'name': fp.name[:-5] if fp.name.endswith('.json') else fp.name,
            'variant_top': obj.get('variant'),
            'count': len(items),
            'groups': g,
        })

    stat: Counter = Counter()
    new_modules: List[Tuple[str, str]] = []
    for mk, m in old_models.items():
        slug = m['slug']
        old_order = [mo['module'] for mo in m['modules']]
        old_by_name = {mo['module']: mo for mo in m['modules']}
        present = {mod for (s, mod) in by_mod if s == slug}
        modules_out = []
        for mod in old_order:
            files = by_mod.get((slug, mod))
            if not files:
                stat['原module文件全消失(保留原样)'] += 1
                modules_out.append(old_by_name[mod])
                continue
            files.sort(key=lambda f: (-f['count'], f['name']))
            old = old_by_name[mod]
            # 主变体：保持原值
            keep = next((f for f in files if f['file'] == old['file']), None)
            if keep is None:
                keep = files[0]
                stat['原主变体文件不存在→改用最多'] += 1
            else:
                stat['主变体保持'] += 1
            merged_n = sum(1 for f in files if f['variant_top'] == MERGED)
            mo = {
                'module': mod,
                'count': keep['count'],
                'file': keep['file'],
                'default': keep['file'],
                'variant': keep['name'],
                'variants': [{'name': f['name'], 'file': f['file'],
                              'count': f['count']} for f in files],
                'groups': [{'name': k, 'count': v}
                           for k, v in sorted(keep['groups'].items(),
                                              key=lambda kv: (-kv[1], str(kv[0])))],
            }
            if merged_n:
                mo['mergedFrom'] = merged_n
            modules_out.append(mo)
        # 新 module（补齐产生）
        for mod in sorted(present - set(old_order)):
            files = by_mod[(slug, mod)]
            files.sort(key=lambda f: (-f['count'], f['name']))
            keep = files[0]
            merged_n = sum(1 for f in files if f['variant_top'] == MERGED)
            mo = {
                'module': mod,
                'count': keep['count'],
                'file': keep['file'],
                'default': keep['file'],
                'variant': keep['name'],
                'variants': [{'name': f['name'], 'file': f['file'],
                              'count': f['count']} for f in files],
                'groups': [{'name': k, 'count': v}
                           for k, v in sorted(keep['groups'].items(),
                                              key=lambda kv: (-kv[1], str(kv[0])))],
            }
            if merged_n:
                mo['mergedFrom'] = merged_n
            modules_out.append(mo)
            new_modules.append((slug, mod))
            stat['新module'] += 1
        m['modules'] = modules_out
        old_total = m.get('total')
        m['total'] = slug_total[slug]
        if old_total != m['total']:
            stat['total变化'] += 1

    # ---- 校验 ----
    for mk, m in old_models.items():
        slug = m['slug']
        if m['total'] != slug_total[slug]:
            raise SystemExit(f'FATAL {slug}: total {m["total"]} != 实测 {slug_total[slug]}')
        for mo in m['modules']:
            if mo['file'] != mo['default']:
                raise SystemExit(f'FATAL {slug}/{mo["module"]}: file != default')
            for v in mo['variants']:
                fp = MODELS / slug / v['file']
                if not fp.is_file():
                    raise SystemExit(f'FATAL {slug}: variants 指向不存在的文件 {v["file"]}')
                real = len(json.loads(fp.read_text(encoding='utf-8')).get('items', []))
                if real != v['count']:
                    raise SystemExit(f'FATAL {slug}/{v["file"]}: count {v["count"]} != {real}')
            cs = [v['count'] for v in mo['variants']]
            if cs != sorted(cs, reverse=True):
                raise SystemExit(f'FATAL {slug}/{mo["module"]}: variants 未按 count 降序')
            main_fp = MODELS / slug / mo['file']
            main_n = len(json.loads(main_fp.read_text(encoding='utf-8')).get('items', []))
            if mo['count'] != main_n:
                raise SystemExit(f'FATAL {slug}/{mo["module"]}: count {mo["count"]} != {main_n}')

    print(f'扫描文件 {n_files}')
    print('统计:')
    for k, v in stat.most_common():
        print(f'  {k}: {v}')
    print(f'\n新 module {len(new_modules)} 个')
    for s, mod in new_modules[:10]:
        print(f'   {s}/{mod}')
    tot = sum(m['total'] for m in old_models.values())
    print(f'\ncatalog total 合计: {tot}')
    if args.dry_run:
        print('\nSTAGE2_CATALOG_OK DRY_RUN')
        return 0

    CATALOG.write_text(json.dumps(cat, ensure_ascii=False, separators=(',', ':')),
                       encoding='utf-8')
    print(f'\n已写盘 {CATALOG.relative_to(ROOT)}')
    print('STAGE2_CATALOG_OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
