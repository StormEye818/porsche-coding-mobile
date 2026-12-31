#!/usr/bin/env python3
"""用 v2 真值（含 b[2]!=0 形态）核对我方 data/models 的 (readSid, writeSid, lid)。

用法: python3 tools/xcheck-model-write-truth.py <truth.json>

一次性对拍脚本，**不是门禁**（需要外部真值表 argv，不接入 npm test，不以 verify- 命名）。
"""
import json, glob, collections, sys

truth = json.load(open(sys.argv[1]))
idx = {}
for p, d in truth.items():
    for ch, lst in d.items():
        idx[(p, ch)] = set((r[0], r[1], r[2]) for r in lst)

ok = 0
nohit = 0
needfix = []
for f in glob.glob('data/models/*/*.json'):
    try:
        j = json.load(open(f))
    except Exception:
        continue
    for it in j.get('items', []):
        p = (it.get('platform') or '').upper()
        ch = it.get('chain')
        cands = idx.get((p, ch))
        if cands is None:
            nohit += 1
            continue
        cur = (it.get('readSid'), it.get('writeSid'), it.get('lid'))
        if cur in cands:
            ok += 1
        else:
            needfix.append((f, it, cands))

print('我方 items 合计        : %s' % format(ok + nohit + len(needfix), ','))
print('  三元组已在 431 真值内 : %s' % format(ok, ','))
print('  chain 不在 431 真值   : %s' % format(nohit, ','))
print('  三元组需修            : %s' % format(len(needfix), ','))
print()

# 需修项按平台/成因分类
byp = collections.Counter()
why = collections.Counter()
for f, it, cands in needfix:
    p = (it.get('platform') or '').upper()
    byp[p] += 1
    R, W, L = it.get('readSid'), it.get('writeSid'), it.get('lid')
    lo = (L or 0) & 0xff
    bylo = [c for c in cands if (c[2] & 0xff) == lo]
    if not bylo:
        why['lid低字节无候选'] += 1
    elif len(bylo) == 1:
        why['lid低字节唯一'] += 1
    else:
        m = [c for c in bylo if c[0] == R and c[1] == W]
        why['低字节多候选·R+W可定' if m else '低字节多候选·歧义'] += 1

print('需修项按平台:')
for k, v in byp.most_common():
    print('   %-8s %9s' % (k, format(v, ',')))
print()
print('需修项成因:')
for k, v in why.most_common():
    print('   %-22s %9s' % (k, format(v, ',')))
print()
print('样例 5 条:')
for f, it, cands in needfix[:5]:
    print('   %s  %s/%s  chain=%s' % (f, it.get('module'), it.get('variant'), it.get('chain')))
    print('      我方 R%02X/W%02X/lid=%s' % (it.get('readSid'), it.get('writeSid'), it.get('lid')))
    print('      431 : %s' % [(('R%02X' % c[0]), ('W%02X' % c[1]), c[2]) for c in sorted(cands)])
