/**
 * prepare-data.mjs — 从压缩源还原超大运行期数据 data/measure.json。
 *
 * 背景：data/measure.json 解压后 100,909,545 字节，超过 GitHub 单文件 100 MiB 硬限。
 * 仓库只跟踪确定性 gzip 包 data/measure.json.gz（约 4.6 MiB），
 * postinstall / sync 时按原字节还原 data/measure.json（.gitignore 排除）。
 *
 * 运行：
 *   node scripts/prepare-data.mjs
 *
 * 幂等：目标已存在且 sha256 等于期望值时不重复写盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GZ_PATH = path.join(ROOT, 'data', 'measure.json.gz');
const OUT_PATH = path.join(ROOT, 'data', 'measure.json');
const EXPECT_SIZE = 100909545;
const EXPECT_SHA256 = '082b243d7943e794bab9a950531071922f589ba60a50195bf9b8ad88c97faf54';

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function isValidTarget() {
  try {
    const st = fs.statSync(OUT_PATH);
    return st.isFile() && st.size === EXPECT_SIZE && sha256File(OUT_PATH) === EXPECT_SHA256;
  } catch {
    return false;
  }
}

export async function prepareMeasureData() {
  if (isValidTarget()) return { skipped: true, size: EXPECT_SIZE, sha256: EXPECT_SHA256 };
  if (!fs.existsSync(GZ_PATH)) {
    throw new Error(`缺少 ${path.relative(ROOT, GZ_PATH)}，无法还原 data/measure.json`);
  }
  const tmp = `${OUT_PATH}.tmp-${process.pid}`;
  try {
    await pipeline(fs.createReadStream(GZ_PATH), zlib.createGunzip(), fs.createWriteStream(tmp));
    const st = fs.statSync(tmp);
    if (st.size !== EXPECT_SIZE) {
      throw new Error(`measure.json 还原大小不符：${st.size} != ${EXPECT_SIZE}`);
    }
    const sha = sha256File(tmp);
    if (sha !== EXPECT_SHA256) {
      throw new Error(`measure.json 还原 sha256 不符：${sha} != ${EXPECT_SHA256}`);
    }
    fs.renameSync(tmp, OUT_PATH);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore cleanup */ }
  }
  return { skipped: false, size: EXPECT_SIZE, sha256: EXPECT_SHA256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const r = await prepareMeasureData();
    console.log(r.skipped
      ? 'PREPARE_MEASURE_DATA ok skipped=1 sha256=' + EXPECT_SHA256
      : `PREPARE_MEASURE_DATA ok restored=1 size=${r.size} sha256=${r.sha256}`);
  } catch (e) {
    console.error(`PREPARE_MEASURE_DATA FAIL ${e && e.message ? e.message : e}`);
    process.exit(1);
  }
}
