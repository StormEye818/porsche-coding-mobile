/**
 * seedkey.js — Porsche seed/key 算法实现与**包内字节绑定** provider 工厂。
 *
 * 来源：安全模块 逐条还原
 *   算法 A: 算法变体 A
 *   算法 B: （另一变体）
 *
 * ⚠️ 注意：`口令位构造` 是误导（位域插入，构造命令字节），
 *   不是安全密钥计算。真算法在这里。
 *
 * 性质：纯 16 位位运算，无 AES、无查表、无大常量。
 *
 * ## 2026-12 P0-02：provider 不再自报 verified
 *
 * `seedKeyProviderVerified()` 现在只认**模块私有 WeakSet**里、且现场通过
 * manifest 向量复算的 provider。普通对象即使写 `verified:true`、甚至逐字段
 * 复制 manifest，也会被拒绝（没有 brand）。工厂 `mintBoundProvider()` 只在
 * 绑定表校验通过、且注入的 `calc` 逐向量复算一致时才铸造 provider。
 *
 * 绑定表由 `node tools/build-seedkey-provider-manifest.mjs --write-bindings`
 * 从原厂 SO 字节 + 已落盘取证向量生成（标记之间的块请勿手工编辑）。
 * 没有 VA / 字节签名 / 可复算向量或缺少必要运行态绑定的算法（如遗留
 * algo:A/9x7GW、algo:B/9x7GW、未知 0x1D state）一律 fail-closed。
 */

/** 16 位符号扩展 */
function sxth(x) {
  x &= 0xffff;
  return x & 0x8000 ? x - 0x10000 : x;
}
const uxth = (x) => x & 0xffff;
const bit = (x, n) => (x >>> n) & 1;

/** 算法 A：算法变体 A  */
export function algoA(r0) {
  r0 >>>= 0;
  const lr = sxth(r0);

  // 控制位 → 迭代次数
  const ip = 2;
  let n = (ip & (r0 >>> 3)) | bit(r0, 14);
  n |= 8 & (r0 >>> 2);
  n |= lr & 4;

  let r3 = r0;
  const pathB = (r0 & 0x200) !== 0;      // bit9 选路径
  for (let i = 0; i < n; i++) {
    if (pathB) {
      // 路径 B ：16 位右旋 1
      let r7 = (r3 >>> 1) & 0x7fff;
      if (r3 & 1) {
        r3 = (r7 | 0x8000) & 0xffff;
        r7 = r3;
      }
      r3 = sxth(r7);
    } else {
      // 路径 A：左移 / 左旋
      if (sxth(r3) < 0) {
        r3 = (r3 << 17) >>> 0;
        r3 = 1 | (r3 >>> 16);
      } else {
        r3 = (r3 << 1) & 0x1fffe;
      }
      r3 = sxth(r3);
    }
  }

  // 模式合并
  const mode = (ip & (r0 >>> 6)) | bit(r0, 11);
  // ⚠️ 实测：mode==3 时汇编直接跳过（itt ne / andne），r3 不变
  if (mode === 1) r3 = (r3 & 0xffff) | lr;
  else if (mode === 2) r3 = (r3 & 0xffff) ^ lr;
  else if (mode === 3) { /* 恒等 */ }
  else r3 = lr & r3;
  return sxth(r3);
}

/** 算法 B： */
export function algoB(r0) {
  r0 >>>= 0;
  const ip0 = 2;
  // r1 = bit3 | (r0 & 4) | (2 & (r0>>8))
  let r1 = bit(r0, 3) | (r0 & 4) | (ip0 & (r0 >>> 8));
  // n = (8 & (r0>>4)) | r1
  const n = (8 & (r0 >>> 4)) | r1;
  // ip = (2 & (r0>>5)) | bit13   ← bit13 归 ip
  const ip = (2 & (r0 >>> 5)) | bit(r0, 13);

  let r = r0;
  if (n !== 0) {
    for (let i = 0; i < n; i++) {
      if ((r0 & 0x1000) === 0) {
        // path A: 左移带进位
        r = (bit(r, 15) | ((r << 1) >>> 0)) >>> 0;
      } else {
        // path B: 右旋 1
        r = ((((r << 15) & 0xffff) | (r >>> 1)) >>> 0);
      }
    }
    r = uxth(r);
  }
  const mode = ip & 3;
  if (mode === 1) return sxth((r0 ^ r) >>> 0);
  if (mode === 2) return sxth(r0 & r);
  if (mode === 3) return sxth((r0 | r) >>> 0);
  // mode 0：用 32 位 r（未 uxth），再截 16
  return sxth((r0 + r) >>> 0);
}

/**
 * ECU 家族 → seed/key 变体。
 *
 * ⚠️ 算法按 **ECU 家族**选，不是全局一个（FINDINGS.md：143 密钥符号 / 93 类函数体指纹，
 *    最大簇 10 个同构 = 同一算法的不同 ECU 封装；家族分布 E3(20)/G2(7)/918(5)/PDK(2)…）。
 *    对非该家族的 ECU 算出的 key 是错的 → NRC 0x35 → 反复重试 → **0x36 锁死**。
 *
 * 目前只确认了 `9x7GW`（`algo-9x7` @两个 16 位位运算例程。
 * 其余家族的映射**尚未逐一确认**，不要瞎填。
 *
 * ★ 2026-12 P0-02：这里的 `verified:true` 只是历史取证标记，**不再等于可写**。
 *    可写只由 `seedKeyProviderVerified()` 的 brand + 向量复算决定。
 */
export const VARIANT_BY_ECU = {
  '9x7GW': { algo: 'A', seedBytes: 2, verified: true },
  // SO-EXPORTS 的具名 ECU 变体。⚠️ verified:false = 未逐位验证。
  //    指纹聚类显示多数变体是**独立算法**（不是换壳），用前必须 对拍 校验。
  '918Aero': { algo: 'A', seedBytes: 2, verified: false },
  '918BKV': { algo: 'A', seedBytes: 2, verified: false },
  '918EPB': { algo: 'A', seedBytes: 2, verified: false },
  '918Lenk2': { algo: 'A', seedBytes: 2, verified: false },
  '918TBF': { algo: 'A', seedBytes: 2, verified: false },
  'Actuator_for_Exterior_Noise_UDS': { algo: 'A', seedBytes: 2, verified: false },
  'Allrad_Gen1': { algo: 'A', seedBytes: 2, verified: false },
  'BMS2': { algo: 'A', seedBytes: 2, verified: false },
  'BatteCM': { algo: 'A', seedBytes: 2, verified: false },
  'BatteCM_OBC72': { algo: 'A', seedBytes: 2, verified: false },
  'BedienSG_vo_MSB_21': { algo: 'A', seedBytes: 2, verified: false },
  'BedienSG_vo_MSB_3': { algo: 'A', seedBytes: 2, verified: false },
  'CamerSysteRearView_MODE1': { algo: 'A', seedBytes: 2, verified: false },
  'CamerSysteRearView_MODE2': { algo: 'A', seedBytes: 2, verified: false },
  'CamerSysteRearView_NightVisio': { algo: 'A', seedBytes: 2, verified: false },
  'CentrModulComfoSysteUDS_BCM2': { algo: 'A', seedBytes: 2, verified: false },
  'CentralElectricsUDS_BCM1': { algo: 'A', seedBytes: 2, verified: false },
  'DME_TDI_V8': { algo: 'A', seedBytes: 2, verified: false },
  'DriveMotorContrModul': { algo: 'A', seedBytes: 2, verified: false },
  'E2_RDK3_3': { algo: 'A', seedBytes: 2, verified: false },
  'E3_Airbag': { algo: 'A', seedBytes: 2, verified: false },
  'E3_Climatronic': { algo: 'A', seedBytes: 2, verified: false },
  'E3_EBKV': { algo: 'A', seedBytes: 2, verified: false },
  'E3_EFP': { algo: 'A', seedBytes: 2, verified: false },
  'E3_ICM_Mode1': { algo: 'A', seedBytes: 2, verified: false },
  'E3_ICM_Mode1_1': { algo: 'A', seedBytes: 2, verified: false },
  'E3_ICM_Mode2': { algo: 'A', seedBytes: 2, verified: false },
  'E3_ICM_Mode2_1': { algo: 'A', seedBytes: 2, verified: false },
  'E3_MASG1': { algo: 'A', seedBytes: 2, verified: false },
  'E3_MASG2': { algo: 'A', seedBytes: 2, verified: false },
  'E3_OBC1': { algo: 'A', seedBytes: 2, verified: false },
  'E3_OBC2': { algo: 'A', seedBytes: 2, verified: false },
  'E3_PACCh': { algo: 'A', seedBytes: 2, verified: false },
  'E3_PDCC': { algo: 'A', seedBytes: 2, verified: false },
  'E3_PSM': { algo: 'A', seedBytes: 2, verified: false },
  'E3_PTM': { algo: 'A', seedBytes: 2, verified: false },
  'E3_RDK': { algo: 'A', seedBytes: 2, verified: false },
  'E3_hi_MSB': { algo: 'A', seedBytes: 2, verified: false },
  'E3_hi_MSB2': { algo: 'A', seedBytes: 2, verified: false },
  'E3_vo_MSB': { algo: 'A', seedBytes: 2, verified: false },
  'ECM_UDS': { algo: 'A', seedBytes: 2, verified: false },
  'EPB': { algo: 'A', seedBytes: 2, verified: false },
  'EPS': { algo: 'A', seedBytes: 2, verified: false },
  'Frontkamera_1': { algo: 'A', seedBytes: 2, verified: false },
  'Frontkamera_Others': { algo: 'A', seedBytes: 2, verified: false },
  'G2_BVS': { algo: 'A', seedBytes: 2, verified: false },
  'G2_EPS': { algo: 'A', seedBytes: 2, verified: false },
  'G2_GQS_ZF_21': { algo: 'A', seedBytes: 2, verified: false },
  'G2_RearAxleSteer': { algo: 'A', seedBytes: 2, verified: false },
  'G2_SoundMLB': { algo: 'A', seedBytes: 2, verified: false },
  'G2_VTS': { algo: 'A', seedBytes: 2, verified: false },
  'G2_vo_MSB_3': { algo: 'A', seedBytes: 2, verified: false },
  'J1_BMS_800V_DRX_21': { algo: 'A', seedBytes: 2, verified: false },
  'OverTheAir_21': { algo: 'A', seedBytes: 2, verified: false },
  'PDK2_21': { algo: 'A', seedBytes: 2, verified: false },
  'PDK2_21_TOP': { algo: 'A', seedBytes: 2, verified: false },
  'RealTopview': { algo: 'A', seedBytes: 2, verified: false },
  'ThermManagUDS': { algo: 'A', seedBytes: 2, verified: false },
  '_NEW9x1BKE': { algo: 'A', seedBytes: 2, verified: false },
};

/**
 * 按 ECU 名挑 seed/key 变体；不认识返回 null（调用方必须拒绝写入，不要回退默认）。
 *
 * ⚠️ **不要瞎猜**：指纹聚类显示多数变体是**独立算法**（不是换壳），
 *    用错变体 = 算错 key = NRC 0x35 → 反复重试 → **0x36 锁死**。
 *    因此只认 ① 精确匹配 ② 显式别名；**不做「变体名是模块名子串」的模糊匹配**
 *    （v0.8.4 删除：短名/包含关系会把独立算法错配到别的 ECU）。
 *    都不中 → 返回 null，调用方按「只读、写入被拒」处理。
 *    v0.8.4 批次2：`ECU_ALIAS` 仍用 includes（真实模块名里别名常是复合词，
 *    如 `BV_ECM_UDS`/`EV_EPSBOPO68X_001`，改 token 边界会漏配），因此别名命中一律带
 *    `variantSource:'alias'`；这些别名目标全部 `verified:false`，app.js 写入闸硬拦截，
 *    只保留只读路径（精确命中的变体不受影响）。
 */
const ECU_ALIAS = {
  // 明确同源（模块名是变体名的组成部分，非猜测）
  'EPB': 'EPB', 'EPS': 'EPS', 'BMS2': 'BMS2', 'ECM_UDS': 'ECM_UDS',
  'DME_TDI_V8': 'DME_TDI_V8', 'Allrad': 'Allrad_Gen1', 'ThermManag': 'ThermManagUDS',
  'RealTopview': 'RealTopview', 'Frontkamera': 'Frontkamera_1',
  'DriveMotorContrModul': 'DriveMotorContrModul', 'BatteCM': 'BatteCM',
};

export function pickVariant(ecuName = '') {
  const n = String(ecuName).toUpperCase();
  // ① 精确
  for (const [k, v] of Object.entries(VARIANT_BY_ECU)) {
    if (n === k.toUpperCase()) return { variant: k, ...v };
  }
  // ② 显式别名
  for (const [alias, k] of Object.entries(ECU_ALIAS)) {
    if (n.includes(alias.toUpperCase()) && VARIANT_BY_ECU[k]) {
      return { variant: k, ...VARIANT_BY_ECU[k], variantSource: 'alias', alias };
    }
  }
  // ③ 无：不做「变体名是模块名子串」模糊匹配（独立算法错配会 NRC 0x35 → 0x36 锁死）。
  return null;
}

// BEGIN GENERATED SEEDKEY PROVIDER BINDINGS
const GENERATED_BINDINGS = {
  "schema": "seedkey-provider-binding/v1",
  "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
  "bindingDigest": "8812b4f0d68f7bcdfbdf14c638746191203e6ebabe4a9c029e109835ca4fd5a3",
  "providers": [
    {
      "id": "asap:_NEW9x1BKE",
      "algoKind": "asap-variant",
      "symbol": "_Z40ASAP1A_CCP_ComputeKeyFromSeed__NEW9x1BKEPhtS_tPt",
      "functionVa": "0x250ec",
      "fileOffset": "0x250ec",
      "functionLength": 74,
      "functionBytesSha256": "9f9060722252ca7de2a5a97f25e4a3b8fa8afa75716600f82abf19006fc58a34",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "_NEW9x1BKE"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "bc8243db"
        },
        {
          "seed": "ffffffff",
          "key": "62a6fa29"
        },
        {
          "seed": "80000001",
          "key": "f8159fad"
        },
        {
          "seed": "01020304",
          "key": "65b7ddf3"
        },
        {
          "seed": "00000000",
          "key": "ad5e4ceb"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:01A562214A910B9312F157A8D16F298E",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_01A562214A910B9312F157A8D16F298EPhtS_tPt",
      "functionVa": "0x24ab0",
      "fileOffset": "0x24ab0",
      "functionLength": 344,
      "functionBytesSha256": "652bd3644f2da9de71944c09bbf2cf29faf6d4dbc0d8585baebaa39a4fe863e8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "01A562214A910B9312F157A8D16F298E"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "ffffffff"
        },
        {
          "seed": "80000001",
          "key": "7ffffffe"
        },
        {
          "seed": "01020304",
          "key": "02040608"
        },
        {
          "seed": "00000000",
          "key": "ffffffff"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:01EA0D371104956F002D33636F6CD69B",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_01EA0D371104956F002D33636F6CD69BPhtS_tPt",
      "functionVa": "0x22928",
      "fileOffset": "0x22928",
      "functionLength": 116,
      "functionBytesSha256": "c3e343230261c1298512d44167bbf9fe4b53b17256b0105543a34f404ed03b92",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "01EA0D371104956F002D33636F6CD69B"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234dadd"
        },
        {
          "seed": "ffffffff",
          "key": "00008464"
        },
        {
          "seed": "80000001",
          "key": "80008466"
        },
        {
          "seed": "01020304",
          "key": "01028769"
        },
        {
          "seed": "00000000",
          "key": "00008465"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:0604347974DF663819D78E3091A2922A",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_0604347974DF663819D78E3091A2922APhtS_tPt",
      "functionVa": "0x232ac",
      "fileOffset": "0x232ac",
      "functionLength": 116,
      "functionBytesSha256": "3229d13a31b77c67cf96c5b9118a461c5b3ef41f239532aa34b34d453dae7fa5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "0604347974DF663819D78E3091A2922A"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234874f"
        },
        {
          "seed": "ffffffff",
          "key": "000030d6"
        },
        {
          "seed": "80000001",
          "key": "800030d8"
        },
        {
          "seed": "01020304",
          "key": "010233db"
        },
        {
          "seed": "00000000",
          "key": "000030d7"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:0A8B1B4CF68DD51755634664F2E4F0D5",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_0A8B1B4CF68DD51755634664F2E4F0D5PhtS_tPt",
      "functionVa": "0x241cc",
      "fileOffset": "0x241cc",
      "functionLength": 200,
      "functionBytesSha256": "099268d984100bc569674c8fcfde9135ad0e78d3f4f292f1c900111f30d3c4a9",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "0A8B1B4CF68DD51755634664F2E4F0D5"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "6c4e4ef5"
        },
        {
          "seed": "ffffffff",
          "key": "ce09f948"
        },
        {
          "seed": "80000001",
          "key": "cb7f0184"
        },
        {
          "seed": "01020304",
          "key": "e25d7fa0"
        },
        {
          "seed": "00000000",
          "key": "3cb2d393"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:0B35F900BA7685F664B33786AF22FDE4",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_0B35F900BA7685F664B33786AF22FDE4PhtS_tPt",
      "functionVa": "0x23be4",
      "fileOffset": "0x23be4",
      "functionLength": 140,
      "functionBytesSha256": "bf38970c6d14a19cfd6f3fcf7115ceacc5711e726342c770185ffe6d316e97f5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "0B35F900BA7685F664B33786AF22FDE4"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "a3283f2d"
        },
        {
          "seed": "ffffffff",
          "key": "45308e17"
        },
        {
          "seed": "80000001",
          "key": "9883492b"
        },
        {
          "seed": "01020304",
          "key": "47db2b15"
        },
        {
          "seed": "00000000",
          "key": "ef2f4bdd"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:0C06174BD705DAE0356040C2503F59B2",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_0C06174BD705DAE0356040C2503F59B2PhtS_tPt",
      "functionVa": "0x22aa8",
      "fileOffset": "0x22aa8",
      "functionLength": 140,
      "functionBytesSha256": "49e9292f48d578e7855d397c7a358c81c99c672b7a649e65456f8c16cda5aefc",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "0C06174BD705DAE0356040C2503F59B2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4af151e7"
        },
        {
          "seed": "ffffffff",
          "key": "47bde2fd"
        },
        {
          "seed": "80000001",
          "key": "434df9a9"
        },
        {
          "seed": "01020304",
          "key": "47eb4fbf"
        },
        {
          "seed": "00000000",
          "key": "eca1f6f7"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:116584177CB5049F8ACBC375CC2B7562",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_116584177CB5049F8ACBC375CC2B7562PhtS_tPt",
      "functionVa": "0x23a70",
      "fileOffset": "0x23a70",
      "functionLength": 116,
      "functionBytesSha256": "320b4e74b0caa560f10f0ec404f6223b577358147db850c4dd724b123aa1169a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "116584177CB5049F8ACBC375CC2B7562"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "548598c9"
        },
        {
          "seed": "ffffffff",
          "key": "42514250"
        },
        {
          "seed": "80000001",
          "key": "c2514252"
        },
        {
          "seed": "01020304",
          "key": "43534555"
        },
        {
          "seed": "00000000",
          "key": "42514251"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:11747BDA7E076A2E7ECA0D533DF540EC",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_11747BDA7E076A2E7ECA0D533DF540ECPhtS_tPt",
      "functionVa": "0x2464c",
      "fileOffset": "0x2464c",
      "functionLength": 296,
      "functionBytesSha256": "3f4d49da646d749dcc82f56a2f2304686e395c9246b6e91bfd6436a2386c8f6e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 3,
      "params": {
        "variantId": "11747BDA7E076A2E7ECA0D533DF540EC"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b1d582"
        },
        {
          "seed": "ffffffff",
          "key": "1d2c26"
        },
        {
          "seed": "80000001",
          "key": "e9c350"
        },
        {
          "seed": "01020304",
          "key": "0741f7"
        },
        {
          "seed": "00000000",
          "key": "76d1ff"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:13AF8A4F5869A6FA45E4FD900835FFED",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_13AF8A4F5869A6FA45E4FD900835FFEDPhtS_tPt",
      "functionVa": "0x22f1c",
      "fileOffset": "0x22f1c",
      "functionLength": 116,
      "functionBytesSha256": "852c97e362b29f499c39e29e334ef5e173804e61b68322ac6e70a5ff631e020f",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "13AF8A4F5869A6FA45E4FD900835FFED"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234b088"
        },
        {
          "seed": "ffffffff",
          "key": "00005a0f"
        },
        {
          "seed": "80000001",
          "key": "80005a11"
        },
        {
          "seed": "01020304",
          "key": "01025d14"
        },
        {
          "seed": "00000000",
          "key": "00005a10"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:15F9E74D33216FE9F3C65ECBAC9AA093",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_15F9E74D33216FE9F3C65ECBAC9AA093PhtS_tPt",
      "functionVa": "0x22ea8",
      "fileOffset": "0x22ea8",
      "functionLength": 116,
      "functionBytesSha256": "014faf8b604abd3183f135ac019b50fb97128bbad2c8c86b2b2a09417b78af09",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "15F9E74D33216FE9F3C65ECBAC9AA093"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12348b0e"
        },
        {
          "seed": "ffffffff",
          "key": "00003495"
        },
        {
          "seed": "80000001",
          "key": "80003497"
        },
        {
          "seed": "01020304",
          "key": "0102379a"
        },
        {
          "seed": "00000000",
          "key": "00003496"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:185AC67DC95CC0167762F31598FA1BEA",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_185AC67DC95CC0167762F31598FA1BEAPhtS_tPt",
      "functionVa": "0x23320",
      "fileOffset": "0x23320",
      "functionLength": 116,
      "functionBytesSha256": "aef61513a1d7719ac32c70335c83ba43a886325fa9d78c7b39e4ad58a03dd704",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "185AC67DC95CC0167762F31598FA1BEA"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1235d58a"
        },
        {
          "seed": "ffffffff",
          "key": "00017f11"
        },
        {
          "seed": "80000001",
          "key": "80017f13"
        },
        {
          "seed": "01020304",
          "key": "01038216"
        },
        {
          "seed": "00000000",
          "key": "00017f12"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:1C6D563854E4E1F195DAF5890F96177B",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_1C6D563854E4E1F195DAF5890F96177BPhtS_tPt",
      "functionVa": "0x23f9c",
      "fileOffset": "0x23f9c",
      "functionLength": 200,
      "functionBytesSha256": "c82ebfdeb40babb44da4dbaada6bc22a366d4a79e09c1295509e5d88437072da",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "1C6D563854E4E1F195DAF5890F96177B"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "abfbe8af"
        },
        {
          "seed": "ffffffff",
          "key": "ad6eda7e"
        },
        {
          "seed": "80000001",
          "key": "6bf590ec"
        },
        {
          "seed": "01020304",
          "key": "b47e9304"
        },
        {
          "seed": "00000000",
          "key": "b33bdc40"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:2400B02A51433AC88778712B4E59EAAE",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_2400B02A51433AC88778712B4E59EAAEPhtS_tPt",
      "functionVa": "0x22b34",
      "fileOffset": "0x22b34",
      "functionLength": 140,
      "functionBytesSha256": "6b2d706c9e09e9226ae26d1d024bc4096f27225d6265df9cd3b6c27962e064b0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "2400B02A51433AC88778712B4E59EAAE"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "da812ca5"
        },
        {
          "seed": "ffffffff",
          "key": "51fa151f"
        },
        {
          "seed": "80000001",
          "key": "8bb9c223"
        },
        {
          "seed": "01020304",
          "key": "9481e59d"
        },
        {
          "seed": "00000000",
          "key": "e265c4d5"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:26700ADDEE7A49BA9857EC124977AC93",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_26700ADDEE7A49BA9857EC124977AC93PhtS_tPt",
      "functionVa": "0x24c08",
      "fileOffset": "0x24c08",
      "functionLength": 112,
      "functionBytesSha256": "4741774ab4787050d6ba8d84a268f4abd9e19a8a16d4119752a143f613ed4eb5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "26700ADDEE7A49BA9857EC124977AC93"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12345683"
        },
        {
          "seed": "ffffffff",
          "key": "0000000a"
        },
        {
          "seed": "80000001",
          "key": "8000000c"
        },
        {
          "seed": "01020304",
          "key": "0102030f"
        },
        {
          "seed": "00000000",
          "key": "0000000b"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:2847060DAFC70146BFC0E3703791D0F8",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_2847060DAFC70146BFC0E3703791D0F8PhtS_tPt",
      "functionVa": "0x22bc0",
      "fileOffset": "0x22bc0",
      "functionLength": 116,
      "functionBytesSha256": "0f69186e8b7b7df1fb42e4998d2ae148d6ed4ceb52fc1c6575f581397042d715",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "2847060DAFC70146BFC0E3703791D0F8"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "123486b1"
        },
        {
          "seed": "ffffffff",
          "key": "00003038"
        },
        {
          "seed": "80000001",
          "key": "8000303a"
        },
        {
          "seed": "01020304",
          "key": "0102333d"
        },
        {
          "seed": "00000000",
          "key": "00003039"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:2BF9206CB1FA70E8D1C9333C6F06F725",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_2BF9206CB1FA70E8D1C9333C6F06F725PhtS_tPt",
      "functionVa": "0x235c8",
      "fileOffset": "0x235c8",
      "functionLength": 224,
      "functionBytesSha256": "ae428dec1770377524f0075e6d87b8b7a45719329fe1afef7ab92e64da410448",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "2BF9206CB1FA70E8D1C9333C6F06F725"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3375"
        },
        {
          "seed": "ffffffff",
          "key": "0000"
        },
        {
          "seed": "80000001",
          "key": "8000"
        },
        {
          "seed": "01020304",
          "key": "0102"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:3D5365460CB39FEFC14651DF5075A1B8",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_3D5365460CB39FEFC14651DF5075A1B8PhtS_tPt",
      "functionVa": "0x222ec",
      "fileOffset": "0x222ec",
      "functionLength": 456,
      "functionBytesSha256": "0d7655cdb9b1192df539ee7121693bbb16cc0d752824929c01d49923c49016d5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "3D5365460CB39FEFC14651DF5075A1B8"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1825d6e8"
        },
        {
          "seed": "ffffffff",
          "key": "722d32ff"
        },
        {
          "seed": "80000001",
          "key": "723032ff"
        },
        {
          "seed": "01020304",
          "key": "5f4f822e"
        },
        {
          "seed": "00000000",
          "key": "bd2b9195"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:3EF21C75E1573EFC3E203052A35BEE5A",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_3EF21C75E1573EFC3E203052A35BEE5APhtS_tPt",
      "functionVa": "0x23c70",
      "fileOffset": "0x23c70",
      "functionLength": 244,
      "functionBytesSha256": "8deeba9b25b1c754f9e5c4a7e75de2a2452628d90def91d209496c177941cf0d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "3EF21C75E1573EFC3E203052A35BEE5A"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0010"
        },
        {
          "seed": "ffffffff",
          "key": "ffff"
        },
        {
          "seed": "80000001",
          "key": "8000"
        },
        {
          "seed": "01020304",
          "key": "0102"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:3F879E2AE51C814CDCDC18549BF9390A",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_3F879E2AE51C814CDCDC18549BF9390APhtS_tPt",
      "functionVa": "0x23ae4",
      "fileOffset": "0x23ae4",
      "functionLength": 140,
      "functionBytesSha256": "3d5d8aed961da0522c778390fdcd51496cc05e6d6e1bdabefe2cfed3d5d1336e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "3F879E2AE51C814CDCDC18549BF9390A"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b66cb38b"
        },
        {
          "seed": "ffffffff",
          "key": "73e4f5d9"
        },
        {
          "seed": "80000001",
          "key": "1726e6cd"
        },
        {
          "seed": "01020304",
          "key": "c9318b53"
        },
        {
          "seed": "00000000",
          "key": "c07ae41b"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:42FFC7E0DF51DDD877EBCB99DE05677D",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_42FFC7E0DF51DDD877EBCB99DE05677DPhtS_tPt",
      "functionVa": "0x24d04",
      "fileOffset": "0x24d04",
      "functionLength": 190,
      "functionBytesSha256": "ad2dfd746548fb0d5a43c3dbdaec5f3f96deeb0643f14d1bae8f95090aeddee7",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "42FFC7E0DF51DDD877EBCB99DE05677D"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7642a440"
        },
        {
          "seed": "ffffffff",
          "key": "fe4ef229"
        },
        {
          "seed": "80000001",
          "key": "13300d50"
        },
        {
          "seed": "01020304",
          "key": "2eb522d0"
        },
        {
          "seed": "00000000",
          "key": "0ab00cd0"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:45DB8D57164942E7619B720CA41BE22A",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_45DB8D57164942E7619B720CA41BE22APhtS_tPt",
      "functionVa": "0x2381c",
      "fileOffset": "0x2381c",
      "functionLength": 132,
      "functionBytesSha256": "efa072687cd188c4fcf1bc7ba1b5b5ffde58fd5a1478c2320de1c07f3096141e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "45DB8D57164942E7619B720CA41BE22A"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "308047cb"
        },
        {
          "seed": "ffffffff",
          "key": "7feafcb2"
        },
        {
          "seed": "80000001",
          "key": "8b22dff4"
        },
        {
          "seed": "01020304",
          "key": "340d97d7"
        },
        {
          "seed": "00000000",
          "key": "c586ee53"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:4768E5B66193C061322B05DF68558E13",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_4768E5B66193C061322B05DF68558E13PhtS_tPt",
      "functionVa": "0x22e30",
      "fileOffset": "0x22e30",
      "functionLength": 120,
      "functionBytesSha256": "75101cb9a16f89286d8caba1d7177f926b488add44b674c9d72aec70f494a35c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "4768E5B66193C061322B05DF68558E13"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d36d47e4"
        },
        {
          "seed": "ffffffff",
          "key": "c138f16b"
        },
        {
          "seed": "80000001",
          "key": "4138f16d"
        },
        {
          "seed": "01020304",
          "key": "c23af470"
        },
        {
          "seed": "00000000",
          "key": "c138f16c"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:494AD38D811996310A2886A910F892C3",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_494AD38D811996310A2886A910F892C3PhtS_tPt",
      "functionVa": "0x237a4",
      "fileOffset": "0x237a4",
      "functionLength": 120,
      "functionBytesSha256": "301a778c3dd5443a9bd25901538b3589999c0f757f6d7368c1f7fab4ccb61500",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "494AD38D811996310A2886A910F892C3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcb"
        },
        {
          "seed": "ffffffff",
          "key": "0000"
        },
        {
          "seed": "80000001",
          "key": "7fff"
        },
        {
          "seed": "01020304",
          "key": "fefd"
        },
        {
          "seed": "00000000",
          "key": "ffff"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:4A56BCB78E8E8B3520DA54045957A936",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_4A56BCB78E8E8B3520DA54045957A936PhtS_tPt",
      "functionVa": "0x244e8",
      "fileOffset": "0x244e8",
      "functionLength": 128,
      "functionBytesSha256": "e354431aeffbadca4b31172af6a9b596f3827fd3ef9c463ee369e6433cd87ab9",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "4A56BCB78E8E8B3520DA54045957A936"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "f528dc31"
        },
        {
          "seed": "ffffffff",
          "key": "c585ee53"
        },
        {
          "seed": "80000001",
          "key": "182de8ef"
        },
        {
          "seed": "01020304",
          "key": "58bdcad9"
        },
        {
          "seed": "00000000",
          "key": "6ed9eba1"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:4EACD11C4760A75F68C3AA2AC96FD6C9",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_4EACD11C4760A75F68C3AA2AC96FD6C9PhtS_tPt",
      "functionVa": "0x239fc",
      "fileOffset": "0x239fc",
      "functionLength": 116,
      "functionBytesSha256": "be29794c3210ad2f8dfd10a8ffd4fcc87f3258bc024b106069e7fc30bebafb40",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "4EACD11C4760A75F68C3AA2AC96FD6C9"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12357dd4"
        },
        {
          "seed": "ffffffff",
          "key": "0001275b"
        },
        {
          "seed": "80000001",
          "key": "8001275d"
        },
        {
          "seed": "01020304",
          "key": "01032a60"
        },
        {
          "seed": "00000000",
          "key": "0001275c"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:6A21ED00CC328ADDA82E457383C91F66",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_6A21ED00CC328ADDA82E457383C91F66PhtS_tPt",
      "functionVa": "0x24294",
      "fileOffset": "0x24294",
      "functionLength": 116,
      "functionBytesSha256": "a321501ca3fdcea8afeabc315037c77326b7e8a3c500747ce7e9e1b6563987c6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "6A21ED00CC328ADDA82E457383C91F66"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12356cef"
        },
        {
          "seed": "ffffffff",
          "key": "00011676"
        },
        {
          "seed": "80000001",
          "key": "80011678"
        },
        {
          "seed": "01020304",
          "key": "0103197b"
        },
        {
          "seed": "00000000",
          "key": "00011677"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:7506479DF24D07134B6A114ADD6E7EEC",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_7506479DF24D07134B6A114ADD6E7EECPhtS_tPt",
      "functionVa": "0x23b70",
      "fileOffset": "0x23b70",
      "functionLength": 116,
      "functionBytesSha256": "1fdff09ac7513f9d583ea0125b6c8ed0f27c9eb1111317e9623758d233e9e36e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "7506479DF24D07134B6A114ADD6E7EEC"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b0b0f4f4"
        },
        {
          "seed": "ffffffff",
          "key": "9e7c9e7b"
        },
        {
          "seed": "80000001",
          "key": "1e7c9e7d"
        },
        {
          "seed": "01020304",
          "key": "9f7ea180"
        },
        {
          "seed": "00000000",
          "key": "9e7c9e7c"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:7524586A4CA033F39A386E919795A353",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_7524586A4CA033F39A386E919795A353PhtS_tPt",
      "functionVa": "0x23d64",
      "fileOffset": "0x23d64",
      "functionLength": 132,
      "functionBytesSha256": "5106b88edefc79103cf788f964924647392bac0362e8ae4c80084c885b8055b0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "7524586A4CA033F39A386E919795A353"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "bc8243db"
        },
        {
          "seed": "ffffffff",
          "key": "62a6fa29"
        },
        {
          "seed": "80000001",
          "key": "f8159fad"
        },
        {
          "seed": "01020304",
          "key": "65b7ddf3"
        },
        {
          "seed": "00000000",
          "key": "ad5e4ceb"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:76F77EB427B6238B2536CC4B6A8A13DE",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_76F77EB427B6238B2536CC4B6A8A13DEPhtS_tPt",
      "functionVa": "0x23e84",
      "fileOffset": "0x23e84",
      "functionLength": 140,
      "functionBytesSha256": "90ce67bce8337d83c726b2ea6f6be77e7fcc15872cc16aeaf71e171d19f87299",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "76F77EB427B6238B2536CC4B6A8A13DE"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "977ca6aa"
        },
        {
          "seed": "ffffffff",
          "key": "1d14f268"
        },
        {
          "seed": "80000001",
          "key": "139e885c"
        },
        {
          "seed": "01020304",
          "key": "188e46c4"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:78750486AB12BD8D8E599005FDDC2DC5",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_78750486AB12BD8D8E599005FDDC2DC5PhtS_tPt",
      "functionVa": "0x24568",
      "fileOffset": "0x24568",
      "functionLength": 116,
      "functionBytesSha256": "efd87101a68d18f358f0b0728708070159b37c3293a2cdcf91daf2f8cfcbb373",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "78750486AB12BD8D8E599005FDDC2DC5"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1235068e"
        },
        {
          "seed": "ffffffff",
          "key": "0000b015"
        },
        {
          "seed": "80000001",
          "key": "8000b017"
        },
        {
          "seed": "01020304",
          "key": "0102b31a"
        },
        {
          "seed": "00000000",
          "key": "0000b016"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:7F6DED184289B009A3EBCF9DB4EE46F7",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_7F6DED184289B009A3EBCF9DB4EE46F7PhtS_tPt",
      "functionVa": "0x248d4",
      "fileOffset": "0x248d4",
      "functionLength": 316,
      "functionBytesSha256": "eb3c3496f1fbe4883967af3a9478a2291197518bc12295daa09211a93a66caf8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "7F6DED184289B009A3EBCF9DB4EE46F7"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "70505f43"
        },
        {
          "seed": "ffffffff",
          "key": "00ef7f6c"
        },
        {
          "seed": "80000001",
          "key": "00493dfc"
        },
        {
          "seed": "01020304",
          "key": "f01f4bea"
        },
        {
          "seed": "00000000",
          "key": "00bc842f"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:814487F8B49583427CE98A0D557FB1EE",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_814487F8B49583427CE98A0D557FB1EEPhtS_tPt",
      "functionVa": "0x24e3c",
      "fileOffset": "0x24e3c",
      "functionLength": 116,
      "functionBytesSha256": "02100a23f5ebf4a96902ab306584ca6d1e060cb1e13f1b76010bb1b6690f84e4",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "814487F8B49583427CE98A0D557FB1EE"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234f360"
        },
        {
          "seed": "ffffffff",
          "key": "00009ce7"
        },
        {
          "seed": "80000001",
          "key": "80009ce9"
        },
        {
          "seed": "01020304",
          "key": "01029fec"
        },
        {
          "seed": "00000000",
          "key": "00009ce8"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:8349C602556708ED4601B6F624D9CFA3",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_8349C602556708ED4601B6F624D9CFA3PhtS_tPt",
      "functionVa": "0x23404",
      "fileOffset": "0x23404",
      "functionLength": 116,
      "functionBytesSha256": "00bdf6824cc23dc480d4b1175fcd52f41cdc89aa4a65bf755e4bf0bf5323d14c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "8349C602556708ED4601B6F624D9CFA3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234ab21"
        },
        {
          "seed": "ffffffff",
          "key": "000054a8"
        },
        {
          "seed": "80000001",
          "key": "800054aa"
        },
        {
          "seed": "01020304",
          "key": "010257ad"
        },
        {
          "seed": "00000000",
          "key": "000054a9"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:8360015E6692D6D5D5B4B39254B3E770",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_8360015E6692D6D5D5B4B39254B3E770PhtS_tPt",
      "functionVa": "0x236a8",
      "fileOffset": "0x236a8",
      "functionLength": 136,
      "functionBytesSha256": "cf9d7bda31fdfe04dc06460aa258f346d88c99550fac90ef6316c0519d22a3eb",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "8360015E6692D6D5D5B4B39254B3E770"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "18a27b45"
        },
        {
          "seed": "ffffffff",
          "key": "fd17c3bf"
        },
        {
          "seed": "80000001",
          "key": "e09c1383"
        },
        {
          "seed": "01020304",
          "key": "de9c36fd"
        },
        {
          "seed": "00000000",
          "key": "37481635"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:8D18DD3E641F0AE8874B5464D931F247",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_8D18DD3E641F0AE8874B5464D931F247PhtS_tPt",
      "functionVa": "0x22c34",
      "fileOffset": "0x22c34",
      "functionLength": 120,
      "functionBytesSha256": "8fef1a1bc8e85b9d0ed869a688eb4914b2cbde10856e29d1a54a0a29be37b8e5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "8D18DD3E641F0AE8874B5464D931F247"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "130cde6a"
        },
        {
          "seed": "ffffffff",
          "key": "00d887f1"
        },
        {
          "seed": "80000001",
          "key": "80d887f3"
        },
        {
          "seed": "01020304",
          "key": "01da8af6"
        },
        {
          "seed": "00000000",
          "key": "00d887f2"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:8E26CC75E1AA3240803481F9FF45B0CB",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_8E26CC75E1AA3240803481F9FF45B0CBPhtS_tPt",
      "functionVa": "0x23914",
      "fileOffset": "0x23914",
      "functionLength": 116,
      "functionBytesSha256": "f2b7ece435ddaefb068184f8ae4c36b529cb6eba334407125e33b64cd7ce96a6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "8E26CC75E1AA3240803481F9FF45B0CB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "92345676"
        },
        {
          "seed": "ffffffff",
          "key": "7ffffffd"
        },
        {
          "seed": "80000001",
          "key": "ffffffff"
        },
        {
          "seed": "01020304",
          "key": "81020302"
        },
        {
          "seed": "00000000",
          "key": "7ffffffe"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:918Aero",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_918AeroPhtS_tPt",
      "functionVa": "0x25628",
      "fileOffset": "0x25628",
      "functionLength": 132,
      "functionBytesSha256": "2a64d03cc333b480368a9004f540e8a908d96ac07272ea3b947e819d8c750548",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "918Aero"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "23044771"
        },
        {
          "seed": "ffffffff",
          "key": "17820013"
        },
        {
          "seed": "80000001",
          "key": "a090f0fa"
        },
        {
          "seed": "01020304",
          "key": "9d3713cf"
        },
        {
          "seed": "00000000",
          "key": "a304e6b5"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:918BKV",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_918BKVPhtS_tPt",
      "functionVa": "0x256ac",
      "fileOffset": "0x256ac",
      "functionLength": 128,
      "functionBytesSha256": "c6a6c7cefe689b2325505f44f67a8a302ab1c946087a6044d7bde16b2824b784",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "918BKV"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d8c81efa"
        },
        {
          "seed": "ffffffff",
          "key": "cf51a5fb"
        },
        {
          "seed": "80000001",
          "key": "cf5ba5fb"
        },
        {
          "seed": "01020304",
          "key": "606a3e60"
        },
        {
          "seed": "00000000",
          "key": "32197022"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:918EPB",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_918EPBPhtS_tPt",
      "functionVa": "0x257b4",
      "fileOffset": "0x257b4",
      "functionLength": 116,
      "functionBytesSha256": "7e8cd64e0f4a9ab4cbe628099753b4db1c87aa53a4927617ddc90d6297a82439",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "918EPB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234ab21"
        },
        {
          "seed": "ffffffff",
          "key": "000054a8"
        },
        {
          "seed": "80000001",
          "key": "800054aa"
        },
        {
          "seed": "01020304",
          "key": "010257ad"
        },
        {
          "seed": "00000000",
          "key": "000054a9"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:918Lenk2",
      "algoKind": "asap-variant",
      "symbol": "_Z38ASAP1A_CCP_ComputeKeyFromSeed_918Lenk2PhtS_tPt",
      "functionVa": "0x25828",
      "fileOffset": "0x25828",
      "functionLength": 116,
      "functionBytesSha256": "682d2b333c35872da3f984d9b859ec9f0eb6c5f2012f7543edb13d6a2a55149c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "918Lenk2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234f360"
        },
        {
          "seed": "ffffffff",
          "key": "00009ce7"
        },
        {
          "seed": "80000001",
          "key": "80009ce9"
        },
        {
          "seed": "01020304",
          "key": "01029fec"
        },
        {
          "seed": "00000000",
          "key": "00009ce8"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:918TBF",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_918TBFPhtS_tPt",
      "functionVa": "0x2572c",
      "fileOffset": "0x2572c",
      "functionLength": 136,
      "functionBytesSha256": "a42f05fca33746bb1e80d23fc5ae27f1aa7cfa1919be4217ae6ae738e604d856",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "918TBF"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7aa26115"
        },
        {
          "seed": "ffffffff",
          "key": "542d1ca2"
        },
        {
          "seed": "80000001",
          "key": "50f183fc"
        },
        {
          "seed": "01020304",
          "key": "519b5f52"
        },
        {
          "seed": "00000000",
          "key": "55d4b2ef"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:91C0B71C660408DF11A4C211006FB913",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_91C0B71C660408DF11A4C211006FB913PhtS_tPt",
      "functionVa": "0x2267c",
      "fileOffset": "0x2267c",
      "functionLength": 456,
      "functionBytesSha256": "5b48bf623b1e9c8206d810d16fe596770f191a538a5e955189237063699c17aa",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "91C0B71C660408DF11A4C211006FB913"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "47edf680"
        },
        {
          "seed": "ffffffff",
          "key": "0f8b37af"
        },
        {
          "seed": "80000001",
          "key": "0f8b382f"
        },
        {
          "seed": "01020304",
          "key": "505b1a2e"
        },
        {
          "seed": "00000000",
          "key": "100c9d41"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:9316E2B47FC693876FA1EA72F38CA015",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_9316E2B47FC693876FA1EA72F38CA015PhtS_tPt",
      "functionVa": "0x23f10",
      "fileOffset": "0x23f10",
      "functionLength": 140,
      "functionBytesSha256": "732b92d7fa6d489aaa75a374365f57a904941e9863b1d57701dd21f9a2a88b1e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "9316E2B47FC693876FA1EA72F38CA015"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "968aa6aa"
        },
        {
          "seed": "ffffffff",
          "key": "168cf268"
        },
        {
          "seed": "80000001",
          "key": "1dca885c"
        },
        {
          "seed": "01020304",
          "key": "189246c4"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:944601F3D25CCBA6A210511751C2FF40",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_944601F3D25CCBA6A210511751C2FF40PhtS_tPt",
      "functionVa": "0x228b8",
      "fileOffset": "0x228b8",
      "functionLength": 112,
      "functionBytesSha256": "08b1a0d04f930ff61dc902265bc2fb455a75b4c38b0b6bd6fde8632a6a209282",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "944601F3D25CCBA6A210511751C2FF40"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12345acf"
        },
        {
          "seed": "ffffffff",
          "key": "00000456"
        },
        {
          "seed": "80000001",
          "key": "80000458"
        },
        {
          "seed": "01020304",
          "key": "0102075b"
        },
        {
          "seed": "00000000",
          "key": "00000457"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:95D9783BEB5C788B4358E063576B17B9",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_95D9783BEB5C788B4358E063576B17B9PhtS_tPt",
      "functionVa": "0x24c90",
      "fileOffset": "0x24c90",
      "functionLength": 116,
      "functionBytesSha256": "4a753524496b424c07cb0239a4d3abccd886718c883c1182959112cfaec45dd1",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "95D9783BEB5C788B4358E063576B17B9"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "123567e8"
        },
        {
          "seed": "ffffffff",
          "key": "0001116f"
        },
        {
          "seed": "80000001",
          "key": "80011171"
        },
        {
          "seed": "01020304",
          "key": "01031474"
        },
        {
          "seed": "00000000",
          "key": "00011170"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:9C8A2A7F4221D3D683D2E222E3C7A040",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_9C8A2A7F4221D3D683D2E222E3C7A040PhtS_tPt",
      "functionVa": "0x238a0",
      "fileOffset": "0x238a0",
      "functionLength": 116,
      "functionBytesSha256": "721c98c1f612ed9eb09b5ac170c5a2928b250530a1b97607b5b0226c909ebb58",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "9C8A2A7F4221D3D683D2E222E3C7A040"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "123567e8"
        },
        {
          "seed": "ffffffff",
          "key": "0001116f"
        },
        {
          "seed": "80000001",
          "key": "80011171"
        },
        {
          "seed": "01020304",
          "key": "01031474"
        },
        {
          "seed": "00000000",
          "key": "00011170"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:9E46569F8CC58E505F04D1ABE3B7602D",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_9E46569F8CC58E505F04D1ABE3B7602DPhtS_tPt",
      "functionVa": "0x24774",
      "fileOffset": "0x24774",
      "functionLength": 352,
      "functionBytesSha256": "b1125d9a3bca9d4c7d4e5892a6488ed14b02ded2dca727cda967c19dd2564b75",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "9E46569F8CC58E505F04D1ABE3B7602D"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "367cfef8"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000181"
        },
        {
          "seed": "01020304",
          "key": "01020304"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:9E95AD479750DBABF9068A886EC37CE7",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_9E95AD479750DBABF9068A886EC37CE7PhtS_tPt",
      "functionVa": "0x224b4",
      "fileOffset": "0x224b4",
      "functionLength": 456,
      "functionBytesSha256": "91c1524a096efe9703c2032236fa2b37a45bb2de2d6256976ad01d4f38631c13",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "9E95AD479750DBABF9068A886EC37CE7"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "33b0cae5"
        },
        {
          "seed": "ffffffff",
          "key": "18dedbc5"
        },
        {
          "seed": "80000001",
          "key": "6ff5178f"
        },
        {
          "seed": "01020304",
          "key": "2b17a12b"
        },
        {
          "seed": "00000000",
          "key": "2a969fa9"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:Actuator_for_Exterior_Noise_UDS",
      "algoKind": "asap-variant",
      "symbol": "_Z61ASAP1A_CCP_ComputeKeyFromSeed_Actuator_for_Exterior_Noise_UDSPhtS_tPt",
      "functionVa": "0x25d6c",
      "fileOffset": "0x25d6c",
      "functionLength": 128,
      "functionBytesSha256": "74245affc8f7992851082d482d4aa2653e146e7b29aa6323c85b0797d3a65e50",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "Actuator_for_Exterior_Noise_UDS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "92181aa6"
        },
        {
          "seed": "ffffffff",
          "key": "a17c6d04"
        },
        {
          "seed": "80000001",
          "key": "ef626a76"
        },
        {
          "seed": "01020304",
          "key": "cf9ae71e"
        },
        {
          "seed": "00000000",
          "key": "a17c6d44"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:AEDCE208A0C0F3058C4977948435DB08",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_AEDCE208A0C0F3058C4977948435DB08PhtS_tPt",
      "functionVa": "0x245dc",
      "fileOffset": "0x245dc",
      "functionLength": 112,
      "functionBytesSha256": "32fb5034992757291c03b92161778d7c396bf2460f5e6090e5f35ac72088b818",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "AEDCE208A0C0F3058C4977948435DB08"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12345ca3"
        },
        {
          "seed": "ffffffff",
          "key": "0000062a"
        },
        {
          "seed": "80000001",
          "key": "8000062c"
        },
        {
          "seed": "01020304",
          "key": "0102092f"
        },
        {
          "seed": "00000000",
          "key": "0000062b"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:Allrad_Gen1",
      "algoKind": "asap-variant",
      "symbol": "_Z41ASAP1A_CCP_ComputeKeyFromSeed_Allrad_Gen1PhtS_tPt",
      "functionVa": "0x25a04",
      "fileOffset": "0x25a04",
      "functionLength": 128,
      "functionBytesSha256": "97088f8678bc581ed0746f8993a8390f0503c7ba662aad84a67ea7a82faded20",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "Allrad_Gen1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1f105d40"
        },
        {
          "seed": "ffffffff",
          "key": "793d89be"
        },
        {
          "seed": "80000001",
          "key": "5ea83100"
        },
        {
          "seed": "01020304",
          "key": "f8b383d2"
        },
        {
          "seed": "00000000",
          "key": "b10af268"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ASAP1A_CCP_AerodContrUnitUDS_Marquardt_3",
      "algoKind": "asap-variant",
      "symbol": "_Z40ASAP1A_CCP_AerodContrUnitUDS_Marquardt_3PhtS_tPt",
      "functionVa": "0x267ac",
      "fileOffset": "0x267ac",
      "functionLength": 140,
      "functionBytesSha256": "1447acbcd21158331a32cd7fea672e4354875d8931156dce66ea483c145d7683",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ASAP1A_CCP_AerodContrUnitUDS_Marquardt_3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "33044ec7"
        },
        {
          "seed": "ffffffff",
          "key": "6d9adf3a"
        },
        {
          "seed": "80000001",
          "key": "dce0bf94"
        },
        {
          "seed": "01020304",
          "key": "738ce82c"
        },
        {
          "seed": "00000000",
          "key": "69b6d6c6"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ASAP1A_CCP_BV_TirePressMonit1UDS_RDKHUF_21",
      "algoKind": "asap-variant",
      "symbol": "_Z42ASAP1A_CCP_BV_TirePressMonit1UDS_RDKHUF_21PhtS_tPt",
      "functionVa": "0x2672c",
      "fileOffset": "0x2672c",
      "functionLength": 128,
      "functionBytesSha256": "5d8d51031aee8bcdd9fa9753050f53b7c79c567d3c6b8cb99be6a6ccc99ac311",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ASAP1A_CCP_BV_TirePressMonit1UDS_RDKHUF_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "07932cae"
        },
        {
          "seed": "ffffffff",
          "key": "0332d1f2"
        },
        {
          "seed": "80000001",
          "key": "02c76b5e"
        },
        {
          "seed": "01020304",
          "key": "10280c6a"
        },
        {
          "seed": "00000000",
          "key": "0007dc2a"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ASAP1A_CCP_DashBoardUDS_LGE_21",
      "algoKind": "asap-variant",
      "symbol": "_Z30ASAP1A_CCP_DashBoardUDS_LGE_21PhtS_tPt",
      "functionVa": "0x266ac",
      "fileOffset": "0x266ac",
      "functionLength": 128,
      "functionBytesSha256": "7bd022cda17d79b29b2c9caf6f0b4acc80ab0bb20f9b4a187ac8c64e45686eea",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ASAP1A_CCP_DashBoardUDS_LGE_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4c8df722"
        },
        {
          "seed": "ffffffff",
          "key": "1818c86d"
        },
        {
          "seed": "80000001",
          "key": "817fae04"
        },
        {
          "seed": "01020304",
          "key": "6b046cc6"
        },
        {
          "seed": "00000000",
          "key": "98f884e6"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ASAP1A_CCP_MUTI001_Delphi_21",
      "algoKind": "asap-variant",
      "symbol": "_Z28ASAP1A_CCP_MUTI001_Delphi_21PhtS_tPt",
      "functionVa": "0x26838",
      "fileOffset": "0x26838",
      "functionLength": 132,
      "functionBytesSha256": "16c45e4e4c552e6771e45d7bf0b64a285e489701bfdb5ba2b7234a2258bbac81",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ASAP1A_CCP_MUTI001_Delphi_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "71414853"
        },
        {
          "seed": "ffffffff",
          "key": "6b930f72"
        },
        {
          "seed": "80000001",
          "key": "7292e2f2"
        },
        {
          "seed": "01020304",
          "key": "01a83744"
        },
        {
          "seed": "00000000",
          "key": "11a3bf68"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:B47D161D70F2B011F4F0A71BB8F19480",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_B47D161D70F2B011F4F0A71BB8F19480PhtS_tPt",
      "functionVa": "0x24158",
      "fileOffset": "0x24158",
      "functionLength": 116,
      "functionBytesSha256": "ef937e611a06641eec74bf75fc3181d31b5e8c081ea86d3d69b00b0952827c86",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "B47D161D70F2B011F4F0A71BB8F19480"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234cd7a"
        },
        {
          "seed": "ffffffff",
          "key": "00007701"
        },
        {
          "seed": "80000001",
          "key": "80007703"
        },
        {
          "seed": "01020304",
          "key": "01027a06"
        },
        {
          "seed": "00000000",
          "key": "00007702"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:B74881986F0C8ECE89CD36FB0EB54F84",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_B74881986F0C8ECE89CD36FB0EB54F84PhtS_tPt",
      "functionVa": "0x23394",
      "fileOffset": "0x23394",
      "functionLength": 112,
      "functionBytesSha256": "05c2447dc4365076786c127e2434ac8a18728dd824e68597f710b9fe07aed593",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "B74881986F0C8ECE89CD36FB0EB54F84"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "123462ba"
        },
        {
          "seed": "ffffffff",
          "key": "00000c41"
        },
        {
          "seed": "80000001",
          "key": "80000c43"
        },
        {
          "seed": "01020304",
          "key": "01020f46"
        },
        {
          "seed": "00000000",
          "key": "00000c42"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:BatteCM",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_BatteCMPhtS_tPt",
      "functionVa": "0x25c68",
      "fileOffset": "0x25c68",
      "functionLength": 136,
      "functionBytesSha256": "b81dfc4541f976154902ebcf341dd9bde9c1e841269c88d372136ab33d29ed76",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "BatteCM"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "36f70ed7"
        },
        {
          "seed": "ffffffff",
          "key": "0428c09b"
        },
        {
          "seed": "80000001",
          "key": "09f461be"
        },
        {
          "seed": "01020304",
          "key": "8af960d8"
        },
        {
          "seed": "00000000",
          "key": "09f45f7e"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:BatteCM_OBC72",
      "algoKind": "asap-variant",
      "symbol": "_Z43ASAP1A_CCP_ComputeKeyFromSeed_BatteCM_OBC72PhtS_tPt",
      "functionVa": "0x25cf0",
      "fileOffset": "0x25cf0",
      "functionLength": 124,
      "functionBytesSha256": "aaeccf8e7bfc39ee8cf61e284be81532f7daf08a8fdae015f625bab40f088443",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "BatteCM_OBC72"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4f32a85e"
        },
        {
          "seed": "ffffffff",
          "key": "9fd5cb40"
        },
        {
          "seed": "80000001",
          "key": "3b75b278"
        },
        {
          "seed": "01020304",
          "key": "2602e998"
        },
        {
          "seed": "00000000",
          "key": "58a96a58"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:BedienSG_vo_MSB_21",
      "algoKind": "asap-variant",
      "symbol": "_Z48ASAP1A_CCP_ComputeKeyFromSeed_BedienSG_vo_MSB_21PhtS_tPt",
      "functionVa": "0x2765c",
      "fileOffset": "0x2765c",
      "functionLength": 140,
      "functionBytesSha256": "333d27f03b7529e55c12b55884ab7a6f54243e7a53a97a58230ee4eeb8a8b7f7",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "BedienSG_vo_MSB_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "2ffb3a8a"
        },
        {
          "seed": "ffffffff",
          "key": "1de25410"
        },
        {
          "seed": "80000001",
          "key": "5fe6a42f"
        },
        {
          "seed": "01020304",
          "key": "22cc5316"
        },
        {
          "seed": "00000000",
          "key": "1de25412"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:BedienSG_vo_MSB_3",
      "algoKind": "asap-variant",
      "symbol": "_Z47ASAP1A_CCP_ComputeKeyFromSeed_BedienSG_vo_MSB_3PhtS_tPt",
      "functionVa": "0x275d8",
      "fileOffset": "0x275d8",
      "functionLength": 132,
      "functionBytesSha256": "151724412b7c6085547024fa29bd9f4558f5a17cb264119d4e025ba4b1050880",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "BedienSG_vo_MSB_3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d1aa31bd"
        },
        {
          "seed": "ffffffff",
          "key": "8b930be7"
        },
        {
          "seed": "80000001",
          "key": "28276869"
        },
        {
          "seed": "01020304",
          "key": "508aaa28"
        },
        {
          "seed": "00000000",
          "key": "399a1143"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:BMS2",
      "algoKind": "asap-variant",
      "symbol": "_Z34ASAP1A_CCP_ComputeKeyFromSeed_BMS2PhtS_tPt",
      "functionVa": "0x25be0",
      "fileOffset": "0x25be0",
      "functionLength": 136,
      "functionBytesSha256": "a2d1618e2b38ed7f5cb1e80b5be4d07505359c020c4ae758a534b67a58bc5f75",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "BMS2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "5134b09f"
        },
        {
          "seed": "ffffffff",
          "key": "89feb49c"
        },
        {
          "seed": "80000001",
          "key": "572d17dc"
        },
        {
          "seed": "01020304",
          "key": "53ba734a"
        },
        {
          "seed": "00000000",
          "key": "854ac50a"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:C0A1224C57AC3FB81E4A0BD55C012228",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_C0A1224C57AC3FB81E4A0BD55C012228PhtS_tPt",
      "functionVa": "0x22844",
      "fileOffset": "0x22844",
      "functionLength": 116,
      "functionBytesSha256": "fd058fc06d8bf651214ebb982f8b64b28f8ca59a65fde16031f7a823bdbb709d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "C0A1224C57AC3FB81E4A0BD55C012228"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12347789"
        },
        {
          "seed": "ffffffff",
          "key": "00002110"
        },
        {
          "seed": "80000001",
          "key": "80002112"
        },
        {
          "seed": "01020304",
          "key": "01022415"
        },
        {
          "seed": "00000000",
          "key": "00002111"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:C1CBA4AF901F97C36CAEE016A5CC0E7B",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_C1CBA4AF901F97C36CAEE016A5CC0E7BPhtS_tPt",
      "functionVa": "0x231bc",
      "fileOffset": "0x231bc",
      "functionLength": 240,
      "functionBytesSha256": "409b36b207da63f59d1dd9c8e844a6e8d1634a2df2aea5e563080439b40b69fd",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "C1CBA4AF901F97C36CAEE016A5CC0E7B"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0010"
        },
        {
          "seed": "ffffffff",
          "key": "ffff"
        },
        {
          "seed": "80000001",
          "key": "8000"
        },
        {
          "seed": "01020304",
          "key": "0102"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:C3E7624220B63E3BE18878067DE4748C",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_C3E7624220B63E3BE18878067DE4748CPhtS_tPt",
      "functionVa": "0x2299c",
      "fileOffset": "0x2299c",
      "functionLength": 132,
      "functionBytesSha256": "5d549a01a3acf6ff76e256e8aa67da8506db0cfda313aea5e01147af7a9f8c17",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "C3E7624220B63E3BE18878067DE4748C"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000000",
          "key": "c585ee53"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:C5A5A0A78AACB928950975C88E19CF7C",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_C5A5A0A78AACB928950975C88E19CF7CPhtS_tPt",
      "functionVa": "0x22cac",
      "fileOffset": "0x22cac",
      "functionLength": 248,
      "functionBytesSha256": "6955ac2f941fd3088bb981707152201e3fb0a17d3eb5a5fe0c323a5ea5161dd0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "C5A5A0A78AACB928950975C88E19CF7C"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "2626"
        },
        {
          "seed": "ffffffff",
          "key": "ffff"
        },
        {
          "seed": "80000001",
          "key": "8800"
        },
        {
          "seed": "01020304",
          "key": "0204"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CamerSysteRearView_MODE1",
      "algoKind": "asap-variant",
      "symbol": "_Z54ASAP1A_CCP_ComputeKeyFromSeed_CamerSysteRearView_MODE1PhtS_tPt",
      "functionVa": "0x2710c",
      "fileOffset": "0x2710c",
      "functionLength": 116,
      "functionBytesSha256": "5c2db93594df1353c1a9938514a26cf641699ee1339a65a49dfa61b310e7ee68",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CamerSysteRearView_MODE1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a501"
        },
        {
          "seed": "ffffffff",
          "key": "00004e88"
        },
        {
          "seed": "80000001",
          "key": "80004e8a"
        },
        {
          "seed": "01020304",
          "key": "0102518d"
        },
        {
          "seed": "00000000",
          "key": "00004e89"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CamerSysteRearView_MODE2",
      "algoKind": "asap-variant",
      "symbol": "_Z54ASAP1A_CCP_ComputeKeyFromSeed_CamerSysteRearView_MODE2PhtS_tPt",
      "functionVa": "0x27180",
      "fileOffset": "0x27180",
      "functionLength": 116,
      "functionBytesSha256": "15eaaeca1c82f269066190f37c4298e21634fdcdeca6f7b044330fa4730489ec",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CamerSysteRearView_MODE2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12362d3e"
        },
        {
          "seed": "ffffffff",
          "key": "0001d6c5"
        },
        {
          "seed": "80000001",
          "key": "8001d6c7"
        },
        {
          "seed": "01020304",
          "key": "0103d9ca"
        },
        {
          "seed": "00000000",
          "key": "0001d6c6"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CamerSysteRearView_NightVisio",
      "algoKind": "asap-variant",
      "symbol": "_Z59ASAP1A_CCP_ComputeKeyFromSeed_CamerSysteRearView_NightVisioPhtS_tPt",
      "functionVa": "0x271f4",
      "fileOffset": "0x271f4",
      "functionLength": 116,
      "functionBytesSha256": "7cf793a8ac914b89c87e7b920472ab357ae706fac806703b150c89bf512863ba",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CamerSysteRearView_NightVisio"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234cda7"
        },
        {
          "seed": "ffffffff",
          "key": "0000772e"
        },
        {
          "seed": "80000001",
          "key": "80007730"
        },
        {
          "seed": "01020304",
          "key": "01027a33"
        },
        {
          "seed": "00000000",
          "key": "0000772f"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CB4E06CAEDC58D35B8055A240C1B1B89",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_CB4E06CAEDC58D35B8055A240C1B1B89PhtS_tPt",
      "functionVa": "0x23478",
      "fileOffset": "0x23478",
      "functionLength": 132,
      "functionBytesSha256": "2b1411cc55fddd6abbf2d9c128d26f3cc0eced193967ed540a1ee575b0453567",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CB4E06CAEDC58D35B8055A240C1B1B89"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000000",
          "key": "c585ee53"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CentralElectricsUDS_BCM1",
      "algoKind": "asap-variant",
      "symbol": "_Z54ASAP1A_CCP_ComputeKeyFromSeed_CentralElectricsUDS_BCM1PhtS_tPt",
      "functionVa": "0x26408",
      "fileOffset": "0x26408",
      "functionLength": 132,
      "functionBytesSha256": "0d97a835bf559a3dee7b0d9b696d43a0a18ed8f9f982d7b3a52b725f777b433b",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CentralElectricsUDS_BCM1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "79853fad"
        },
        {
          "seed": "ffffffff",
          "key": "cae5d9a7"
        },
        {
          "seed": "80000001",
          "key": "c7bd6462"
        },
        {
          "seed": "01020304",
          "key": "fa6252a4"
        },
        {
          "seed": "00000000",
          "key": "c7bd646a"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CentrModulComfoSysteUDS_BCM2",
      "algoKind": "asap-variant",
      "symbol": "_Z58ASAP1A_CCP_ComputeKeyFromSeed_CentrModulComfoSysteUDS_BCM2PhtS_tPt",
      "functionVa": "0x26390",
      "fileOffset": "0x26390",
      "functionLength": 120,
      "functionBytesSha256": "f83892dc3e1549289c500a4fb689c0f63c62d012a286f54788ef80a53526f1f0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CentrModulComfoSysteUDS_BCM2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "6378bf44"
        },
        {
          "seed": "ffffffff",
          "key": "1e8aeea1"
        },
        {
          "seed": "80000001",
          "key": "176b36a1"
        },
        {
          "seed": "01020304",
          "key": "af1e726d"
        },
        {
          "seed": "00000000",
          "key": "1e8b24a1"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:CF204DC3E999C2DA3C824397DE7EDE89",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_CF204DC3E999C2DA3C824397DE7EDE89PhtS_tPt",
      "functionVa": "0x23de8",
      "fileOffset": "0x23de8",
      "functionLength": 154,
      "functionBytesSha256": "81315487da91ab6ec704aa595ff9e729ec9f71c1a10c9424a45c9f5d705f71f4",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "CF204DC3E999C2DA3C824397DE7EDE89"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7794037a"
        },
        {
          "seed": "ffffffff",
          "key": "f8f905f5"
        },
        {
          "seed": "80000001",
          "key": "01820584"
        },
        {
          "seed": "01020304",
          "key": "14034323"
        },
        {
          "seed": "00000000",
          "key": "01020304"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:D2ACD9A34442B6428EF95114B14C95DB",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_D2ACD9A34442B6428EF95114B14C95DBPhtS_tPt",
      "functionVa": "0x24408",
      "fileOffset": "0x24408",
      "functionLength": 224,
      "functionBytesSha256": "6f63138b9cfd56196bdbc15e8abf609c92367f0b5233495ad2f3989f433ae85b",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "D2ACD9A34442B6428EF95114B14C95DB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000"
        },
        {
          "seed": "ffffffff",
          "key": "0000"
        },
        {
          "seed": "80000001",
          "key": "8000"
        },
        {
          "seed": "01020304",
          "key": "0000"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:D61F9674EC5E918218101C97593C55E0",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_D61F9674EC5E918218101C97593C55E0PhtS_tPt",
      "functionVa": "0x22da4",
      "fileOffset": "0x22da4",
      "functionLength": 140,
      "functionBytesSha256": "2c59a87dc5a4194340a5ddfa49e870df94de03597acd7540bbd65a98b0879e17",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "D61F9674EC5E918218101C97593C55E0"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b45b48ab"
        },
        {
          "seed": "ffffffff",
          "key": "7e523cf9"
        },
        {
          "seed": "80000001",
          "key": "0cb99fad"
        },
        {
          "seed": "01020304",
          "key": "9ff17c33"
        },
        {
          "seed": "00000000",
          "key": "b60d9cfb"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:D692D19211C8FF8C4D62DAABBDF800EB",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_D692D19211C8FF8C4D62DAABBDF800EBPhtS_tPt",
      "functionVa": "0x23078",
      "fileOffset": "0x23078",
      "functionLength": 116,
      "functionBytesSha256": "12723aec233fe6d0d8b76a5640a1e8860f6e03bfe714cda75b6030e361598bf8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "D692D19211C8FF8C4D62DAABBDF800EB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234c3bb"
        },
        {
          "seed": "ffffffff",
          "key": "00006d42"
        },
        {
          "seed": "80000001",
          "key": "80006d44"
        },
        {
          "seed": "01020304",
          "key": "01027047"
        },
        {
          "seed": "00000000",
          "key": "00006d43"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:D7607F784BE6D97713A0678B14B20255",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_D7607F784BE6D97713A0678B14B20255PhtS_tPt",
      "functionVa": "0x25078",
      "fileOffset": "0x25078",
      "functionLength": 116,
      "functionBytesSha256": "b4403a06cbb2ffe9f348a424012cadedb884904954ee46d8cfd39628d81b1d7d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "D7607F784BE6D97713A0678B14B20255"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234c0a6"
        },
        {
          "seed": "ffffffff",
          "key": "00006a2d"
        },
        {
          "seed": "80000001",
          "key": "80006a2f"
        },
        {
          "seed": "01020304",
          "key": "01026d32"
        },
        {
          "seed": "00000000",
          "key": "00006a2e"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:DDF82664AD7BBFD89D6469978F70B32D",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_DDF82664AD7BBFD89D6469978F70B32DPhtS_tPt",
      "functionVa": "0x23004",
      "fileOffset": "0x23004",
      "functionLength": 116,
      "functionBytesSha256": "8c5341ddef629125780128d68e100f782a552186c1cad34433fb181b7039374b",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "DDF82664AD7BBFD89D6469978F70B32D"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a4ff"
        },
        {
          "seed": "ffffffff",
          "key": "00004e86"
        },
        {
          "seed": "80000001",
          "key": "80004e88"
        },
        {
          "seed": "01020304",
          "key": "0102518b"
        },
        {
          "seed": "00000000",
          "key": "00004e87"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:DFEBB459FD90615ADC7AEE7698377B71",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_DFEBB459FD90615ADC7AEE7698377B71PhtS_tPt",
      "functionVa": "0x22220",
      "fileOffset": "0x22220",
      "functionLength": 204,
      "functionBytesSha256": "34d734671796549b2560516a1d941f90f729c47476f2f46580453338d108302c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "DFEBB459FD90615ADC7AEE7698377B71"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "01020304"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:DME_TDI_V8",
      "algoKind": "asap-variant",
      "symbol": "_Z40ASAP1A_CCP_ComputeKeyFromSeed_DME_TDI_V8PhtS_tPt",
      "functionVa": "0x2589c",
      "fileOffset": "0x2589c",
      "functionLength": 116,
      "functionBytesSha256": "2838117fb581154e73c9930e281831a41dac222cf33a3f00791556f583df15ad",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "DME_TDI_V8"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234c3bb"
        },
        {
          "seed": "ffffffff",
          "key": "00006d42"
        },
        {
          "seed": "80000001",
          "key": "80006d44"
        },
        {
          "seed": "01020304",
          "key": "01027047"
        },
        {
          "seed": "00000000",
          "key": "00006d43"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:DriveMotorContrModul",
      "algoKind": "asap-variant",
      "symbol": "_Z50ASAP1A_CCP_ComputeKeyFromSeed_DriveMotorContrModulPhtS_tPt",
      "functionVa": "0x27098",
      "fileOffset": "0x27098",
      "functionLength": 116,
      "functionBytesSha256": "a06fcefba7cad529bddf02eb5c8dd4c7d88e0e466186cc4f5efb1ad21ca6be80",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "DriveMotorContrModul"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234f19e"
        },
        {
          "seed": "ffffffff",
          "key": "00009b25"
        },
        {
          "seed": "80000001",
          "key": "80009b27"
        },
        {
          "seed": "01020304",
          "key": "01029e2a"
        },
        {
          "seed": "00000000",
          "key": "00009b26"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E006B2FF19D9E1784A4B1E156444432B",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_E006B2FF19D9E1784A4B1E156444432BPhtS_tPt",
      "functionVa": "0x234fc",
      "fileOffset": "0x234fc",
      "functionLength": 204,
      "functionBytesSha256": "55b0e0e922571947798353bbf55d80e4f758062f45c0ee6a22a2547bc8449c91",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E006B2FF19D9E1784A4B1E156444432B"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7a36767e"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "00000000"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E1D83C42C643A48F6810DFABD830CAA6",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_E1D83C42C643A48F6810DFABD830CAA6PhtS_tPt",
      "functionVa": "0x240d8",
      "fileOffset": "0x240d8",
      "functionLength": 128,
      "functionBytesSha256": "9851dcbb5e950d75be8a21da8734d58d4b9166d1a08192134ccce7c493dc0141",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E1D83C42C643A48F6810DFABD830CAA6"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "be79a33a"
        },
        {
          "seed": "ffffffff",
          "key": "c587ee53"
        },
        {
          "seed": "80000001",
          "key": "ba4e0b11"
        },
        {
          "seed": "01020304",
          "key": "0e60532e"
        },
        {
          "seed": "00000000",
          "key": "7feafcb2"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E2_RDK3_3",
      "algoKind": "asap-variant",
      "symbol": "_Z39ASAP1A_CCP_ComputeKeyFromSeed_E2_RDK3_3PhtS_tPt",
      "functionVa": "0x26590",
      "fileOffset": "0x26590",
      "functionLength": 128,
      "functionBytesSha256": "199d6bf96bb346c72b49e2c144cc8702cc0eed12033b35ad0f6ad36d6638180a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E2_RDK3_3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "52d1838f"
        },
        {
          "seed": "ffffffff",
          "key": "3a22d817"
        },
        {
          "seed": "80000001",
          "key": "a223c21f"
        },
        {
          "seed": "01020304",
          "key": "2042f9ff"
        },
        {
          "seed": "00000000",
          "key": "0002997f"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_Airbag",
      "algoKind": "asap-variant",
      "symbol": "_Z39ASAP1A_CCP_ComputeKeyFromSeed_E3_AirbagPhtS_tPt",
      "functionVa": "0x26008",
      "fileOffset": "0x26008",
      "functionLength": 128,
      "functionBytesSha256": "439037bb2d4f06b69167506ec924594fc12456353500f3e641c80693f84e7dbd",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_Airbag"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1e84bc1f"
        },
        {
          "seed": "ffffffff",
          "key": "cd01f481"
        },
        {
          "seed": "80000001",
          "key": "0d263a35"
        },
        {
          "seed": "01020304",
          "key": "855d074e"
        },
        {
          "seed": "00000000",
          "key": "089331ba"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_Climatronic",
      "algoKind": "asap-variant",
      "symbol": "_Z44ASAP1A_CCP_ComputeKeyFromSeed_E3_ClimatronicPhtS_tPt",
      "functionVa": "0x26bec",
      "fileOffset": "0x26bec",
      "functionLength": 132,
      "functionBytesSha256": "991ec2c66ae64426a7104b57357bb3e2df207057882046f066c4c0c64c46c0db",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_Climatronic"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "43d65301"
        },
        {
          "seed": "ffffffff",
          "key": "02e0345b"
        },
        {
          "seed": "80000001",
          "key": "02e0645b"
        },
        {
          "seed": "01020304",
          "key": "2f403d15"
        },
        {
          "seed": "00000000",
          "key": "713e2285"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_EBKV",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_E3_EBKVPhtS_tPt",
      "functionVa": "0x26f88",
      "fileOffset": "0x26f88",
      "functionLength": 132,
      "functionBytesSha256": "498b338a15413b2bcae507e7ce7717ef958ffd7e90eec54c4b4c2e2486e3f522",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_EBKV"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d8c81efa"
        },
        {
          "seed": "ffffffff",
          "key": "cf51a5fb"
        },
        {
          "seed": "80000001",
          "key": "cf5ba5fb"
        },
        {
          "seed": "01020304",
          "key": "606a3e60"
        },
        {
          "seed": "00000000",
          "key": "32197022"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_EFP",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_E3_EFPPhtS_tPt",
      "functionVa": "0x269cc",
      "fileOffset": "0x269cc",
      "functionLength": 132,
      "functionBytesSha256": "59de737573926f2df54de759174da5e391837a91b154170d5ca55306b33d9ba6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_EFP"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "dc9a11c4"
        },
        {
          "seed": "ffffffff",
          "key": "826854e9"
        },
        {
          "seed": "80000001",
          "key": "b6d8f736"
        },
        {
          "seed": "01020304",
          "key": "fd857fb0"
        },
        {
          "seed": "00000000",
          "key": "aa34bb06"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_hi_MSB",
      "algoKind": "asap-variant",
      "symbol": "_Z39ASAP1A_CCP_ComputeKeyFromSeed_E3_hi_MSBPhtS_tPt",
      "functionVa": "0x26adc",
      "fileOffset": "0x26adc",
      "functionLength": 140,
      "functionBytesSha256": "16fc0ae57521b4e073912a0aef34e6463bca4a2852abc4bebc9826007456c77a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_hi_MSB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "e483e579"
        },
        {
          "seed": "ffffffff",
          "key": "828d377f"
        },
        {
          "seed": "80000001",
          "key": "82ed6281"
        },
        {
          "seed": "01020304",
          "key": "858b3485"
        },
        {
          "seed": "00000000",
          "key": "828d3781"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_hi_MSB2",
      "algoKind": "asap-variant",
      "symbol": "_Z40ASAP1A_CCP_ComputeKeyFromSeed_E3_hi_MSB2PhtS_tPt",
      "functionVa": "0x26b68",
      "fileOffset": "0x26b68",
      "functionLength": 132,
      "functionBytesSha256": "1cf14776b0ce360f27ab4f1d5fd5d642262c8f29c79de9c35e2a8729cd94b83f",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_hi_MSB2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "24d0a18d"
        },
        {
          "seed": "ffffffff",
          "key": "204a266e"
        },
        {
          "seed": "80000001",
          "key": "204a9e6e"
        },
        {
          "seed": "01020304",
          "key": "300998fb"
        },
        {
          "seed": "00000000",
          "key": "5a28fc08"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_ICM_Mode1",
      "algoKind": "asap-variant",
      "symbol": "_Z42ASAP1A_CCP_ComputeKeyFromSeed_E3_ICM_Mode1PhtS_tPt",
      "functionVa": "0x268bc",
      "fileOffset": "0x268bc",
      "functionLength": 132,
      "functionBytesSha256": "8ec656ffcba74585e1478e83b3b1703d7ab7e9e0e2f0550c92d7558cace7a623",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_ICM_Mode1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "430cf477"
        },
        {
          "seed": "ffffffff",
          "key": "6319bbef"
        },
        {
          "seed": "80000001",
          "key": "670970c3"
        },
        {
          "seed": "01020304",
          "key": "342d621c"
        },
        {
          "seed": "00000000",
          "key": "e52beec1"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_ICM_Mode1_1",
      "algoKind": "asap-variant",
      "symbol": "_Z44ASAP1A_CCP_ComputeKeyFromSeed_E3_ICM_Mode1_1PhtS_tPt",
      "functionVa": "0x25dec",
      "fileOffset": "0x25dec",
      "functionLength": 132,
      "functionBytesSha256": "92cd15ea94054aa22ca0af1b7984e56b9ebd78fac6d423f2d0bea6f65ab8cef8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_ICM_Mode1_1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "430cf477"
        },
        {
          "seed": "ffffffff",
          "key": "6319bbef"
        },
        {
          "seed": "80000001",
          "key": "670970c3"
        },
        {
          "seed": "01020304",
          "key": "342d621c"
        },
        {
          "seed": "00000000",
          "key": "e52beec1"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_ICM_Mode2",
      "algoKind": "asap-variant",
      "symbol": "_Z42ASAP1A_CCP_ComputeKeyFromSeed_E3_ICM_Mode2PhtS_tPt",
      "functionVa": "0x26940",
      "fileOffset": "0x26940",
      "functionLength": 140,
      "functionBytesSha256": "5695cc243bf603698ec2d45aa4397e3e9d644b999cbbe78cc4589e8f5ed93476",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_ICM_Mode2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "07d6858b"
        },
        {
          "seed": "ffffffff",
          "key": "291c2aa1"
        },
        {
          "seed": "80000001",
          "key": "06c7d5b3"
        },
        {
          "seed": "01020304",
          "key": "08a9a2fb"
        },
        {
          "seed": "00000000",
          "key": "0391ba08"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_ICM_Mode2_1",
      "algoKind": "asap-variant",
      "symbol": "_Z44ASAP1A_CCP_ComputeKeyFromSeed_E3_ICM_Mode2_1PhtS_tPt",
      "functionVa": "0x25e70",
      "fileOffset": "0x25e70",
      "functionLength": 140,
      "functionBytesSha256": "942e73b272cb54a33335c8395cb0a78c1c3db886ae3d9d188cc83580c4d29021",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_ICM_Mode2_1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "07d6858b"
        },
        {
          "seed": "ffffffff",
          "key": "291c2aa1"
        },
        {
          "seed": "80000001",
          "key": "06c7d5b3"
        },
        {
          "seed": "01020304",
          "key": "08a9a2fb"
        },
        {
          "seed": "00000000",
          "key": "0391ba08"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_MASG1",
      "algoKind": "asap-variant",
      "symbol": "_Z38ASAP1A_CCP_ComputeKeyFromSeed_E3_MASG1PhtS_tPt",
      "functionVa": "0x2700c",
      "fileOffset": "0x2700c",
      "functionLength": 140,
      "functionBytesSha256": "da7ca9ccb36521d18da71f732381eda0f5e92269626182e4e5c45721bb886ee8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_MASG1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "33044ec7"
        },
        {
          "seed": "ffffffff",
          "key": "6d9adf3a"
        },
        {
          "seed": "80000001",
          "key": "dce0bf94"
        },
        {
          "seed": "01020304",
          "key": "738ce82c"
        },
        {
          "seed": "00000000",
          "key": "69b6d6c6"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_MASG2",
      "algoKind": "asap-variant",
      "symbol": "_Z38ASAP1A_CCP_ComputeKeyFromSeed_E3_MASG2PhtS_tPt",
      "functionVa": "0x26610",
      "fileOffset": "0x26610",
      "functionLength": 156,
      "functionBytesSha256": "b4a27d98f99d86476b36380f6efe376f8693868a21163d0c10584680cbd703e3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_MASG2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b6ef340c"
        },
        {
          "seed": "ffffffff",
          "key": "730647ca"
        },
        {
          "seed": "80000001",
          "key": "61705e44"
        },
        {
          "seed": "01020304",
          "key": "7fbd0aa8"
        },
        {
          "seed": "00000000",
          "key": "ec23deea"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_OBC1",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_E3_OBC1PhtS_tPt",
      "functionVa": "0x26e84",
      "fileOffset": "0x26e84",
      "functionLength": 136,
      "functionBytesSha256": "09799dbc6802bf19c04bd51d09a5d24375960b5bb1e18730d0369a8e7408b17b",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_OBC1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "36f70ed7"
        },
        {
          "seed": "ffffffff",
          "key": "0428c09b"
        },
        {
          "seed": "80000001",
          "key": "09f461be"
        },
        {
          "seed": "01020304",
          "key": "8af960d8"
        },
        {
          "seed": "00000000",
          "key": "09f45f7e"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_OBC2",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_E3_OBC2PhtS_tPt",
      "functionVa": "0x26f0c",
      "fileOffset": "0x26f0c",
      "functionLength": 124,
      "functionBytesSha256": "790e546024e8c4f09796638decf01ea23a80f2df11b31384ad6b2214674fd600",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_OBC2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4f32a85e"
        },
        {
          "seed": "ffffffff",
          "key": "9fd5cb40"
        },
        {
          "seed": "80000001",
          "key": "3b75b278"
        },
        {
          "seed": "01020304",
          "key": "2602e998"
        },
        {
          "seed": "00000000",
          "key": "58a96a58"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_PACCh",
      "algoKind": "asap-variant",
      "symbol": "_Z38ASAP1A_CCP_ComputeKeyFromSeed_E3_PACChPhtS_tPt",
      "functionVa": "0x26df4",
      "fileOffset": "0x26df4",
      "functionLength": 144,
      "functionBytesSha256": "5a3e5c76dd94d58dce2a04cc07900d3daf2126859ed2ed6eb77572b1cbbfe951",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_PACCh"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "ee26ef67"
        },
        {
          "seed": "ffffffff",
          "key": "99c202b5"
        },
        {
          "seed": "80000001",
          "key": "40497a6e"
        },
        {
          "seed": "01020304",
          "key": "4403df0a"
        },
        {
          "seed": "00000000",
          "key": "e7768171"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_PDCC",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_E3_PDCCPhtS_tPt",
      "functionVa": "0x26d74",
      "fileOffset": "0x26d74",
      "functionLength": 128,
      "functionBytesSha256": "d0d74a3c6d577f0d6937e4f8fe96bfb24b0f9a29dc10659c55019fb9272824ac",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_PDCC"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1f8f53f3"
        },
        {
          "seed": "ffffffff",
          "key": "30a36f3f"
        },
        {
          "seed": "80000001",
          "key": "6e3e1f33"
        },
        {
          "seed": "01020304",
          "key": "c618c36a"
        },
        {
          "seed": "00000000",
          "key": "50a294ba"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_PSM",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_E3_PSMPhtS_tPt",
      "functionVa": "0x26c70",
      "fileOffset": "0x26c70",
      "functionLength": 132,
      "functionBytesSha256": "e9c5e344607a8d712c4a44876859e8af52c9b291b7536879944b2c25f902900a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_PSM"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d0a98e6b"
        },
        {
          "seed": "ffffffff",
          "key": "052b51d8"
        },
        {
          "seed": "80000001",
          "key": "45137cc8"
        },
        {
          "seed": "01020304",
          "key": "9446b265"
        },
        {
          "seed": "00000000",
          "key": "85468546"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_PTM",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_E3_PTMPhtS_tPt",
      "functionVa": "0x25efc",
      "fileOffset": "0x25efc",
      "functionLength": 136,
      "functionBytesSha256": "d82566bdce657260e783657baa333a7c287a0e8303829eefb4593e0f70197f5b",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_PTM"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "33989a61"
        },
        {
          "seed": "ffffffff",
          "key": "b9c82063"
        },
        {
          "seed": "80000001",
          "key": "b9eb8271"
        },
        {
          "seed": "01020304",
          "key": "dffc30e7"
        },
        {
          "seed": "00000000",
          "key": "b9eb825d"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_RDK",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_E3_RDKPhtS_tPt",
      "functionVa": "0x26cf4",
      "fileOffset": "0x26cf4",
      "functionLength": 128,
      "functionBytesSha256": "88474195538138ede2fc804752522bd93293086871feee6f9149d892a7422894",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_RDK"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "07932cae"
        },
        {
          "seed": "ffffffff",
          "key": "0332d1f2"
        },
        {
          "seed": "80000001",
          "key": "02c76b5e"
        },
        {
          "seed": "01020304",
          "key": "10280c6a"
        },
        {
          "seed": "00000000",
          "key": "0007dc2a"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E3_vo_MSB",
      "algoKind": "asap-variant",
      "symbol": "_Z39ASAP1A_CCP_ComputeKeyFromSeed_E3_vo_MSBPhtS_tPt",
      "functionVa": "0x26a50",
      "fileOffset": "0x26a50",
      "functionLength": 140,
      "functionBytesSha256": "ec8521123fb107f0be2a3555391233e2e577895809ba74aff0b775f377e335d5",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "E3_vo_MSB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "317a1a3d"
        },
        {
          "seed": "ffffffff",
          "key": "03be78ea"
        },
        {
          "seed": "80000001",
          "key": "3cb33169"
        },
        {
          "seed": "01020304",
          "key": "01d62038"
        },
        {
          "seed": "00000000",
          "key": "03a716ea"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:E70BF466EE7EC94D7CA91F163898FEE5",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_E70BF466EE7EC94D7CA91F163898FEE5PhtS_tPt",
      "functionVa": "0x230ec",
      "fileOffset": "0x230ec",
      "functionLength": 208,
      "functionBytesSha256": "c69ccb2c6d4b43c404417e650a0d41d8b44ba166f63a1c65be004ca2ed947ab1",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "E70BF466EE7EC94D7CA91F163898FEE5"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0004"
        },
        {
          "seed": "ffffffff",
          "key": "8000"
        },
        {
          "seed": "80000001",
          "key": "8000"
        },
        {
          "seed": "01020304",
          "key": "2112"
        },
        {
          "seed": "00000000",
          "key": "0000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:EBB76889C822019AC780036F8C12AE38",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_EBB76889C822019AC780036F8C12AE38PhtS_tPt",
      "functionVa": "0x23730",
      "fileOffset": "0x23730",
      "functionLength": 116,
      "functionBytesSha256": "3e1fd295f8c6899bec1e9c5dbbb3b06bf30ddab5b7b8760c12ded20a192660b2",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "EBB76889C822019AC780036F8C12AE38"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12348641"
        },
        {
          "seed": "ffffffff",
          "key": "00002fc8"
        },
        {
          "seed": "80000001",
          "key": "80002fca"
        },
        {
          "seed": "01020304",
          "key": "010232cd"
        },
        {
          "seed": "00000000",
          "key": "00002fc9"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ECM_UDS",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_ECM_UDSPhtS_tPt",
      "functionVa": "0x25a84",
      "fileOffset": "0x25a84",
      "functionLength": 116,
      "functionBytesSha256": "3ef62d5f3342691c749953e27b372bed0648b80f45449878847576242e292567",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ECM_UDS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12357caf"
        },
        {
          "seed": "ffffffff",
          "key": "00012636"
        },
        {
          "seed": "80000001",
          "key": "80012638"
        },
        {
          "seed": "01020304",
          "key": "0103293b"
        },
        {
          "seed": "00000000",
          "key": "00012637"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ED8524ED02C73B97FF5D4E4DED031495",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_ED8524ED02C73B97FF5D4E4DED031495PhtS_tPt",
      "functionVa": "0x24eb0",
      "fileOffset": "0x24eb0",
      "functionLength": 456,
      "functionBytesSha256": "d8423ce099d6e0a55506347a4be5fafe1e0525c066cf909ad16d7f180b3d5905",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ED8524ED02C73B97FF5D4E4DED031495"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7033be30"
        },
        {
          "seed": "ffffffff",
          "key": "28d31910"
        },
        {
          "seed": "80000001",
          "key": "b159c8c2"
        },
        {
          "seed": "01020304",
          "key": "7b047b80"
        },
        {
          "seed": "00000000",
          "key": "3aca77a0"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ED8C844E819F6BE1506FF5260ABF394E",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_ED8C844E819F6BE1506FF5260ABF394EPhtS_tPt",
      "functionVa": "0x24a10",
      "fileOffset": "0x24a10",
      "functionLength": 158,
      "functionBytesSha256": "85e3058b67ef52749dc2ad0ad353e5d3a4e8b620b2f9769270191d39d11e4283",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ED8C844E819F6BE1506FF5260ABF394E"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "5890313e"
        },
        {
          "seed": "ffffffff",
          "key": "05eb039d"
        },
        {
          "seed": "80000001",
          "key": "0e7007e0"
        },
        {
          "seed": "01020304",
          "key": "12f10d7f"
        },
        {
          "seed": "00000000",
          "key": "0ef00560"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:EDCD8EF2E07A3CA7730968D50FB3BFFA",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_EDCD8EF2E07A3CA7730968D50FB3BFFAPhtS_tPt",
      "functionVa": "0x22f90",
      "fileOffset": "0x22f90",
      "functionLength": 116,
      "functionBytesSha256": "1d9d871dffeb131f2dffe7f37cb048963b840d109ff2e89a58695c2f71cebcc3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "EDCD8EF2E07A3CA7730968D50FB3BFFA"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234cd83"
        },
        {
          "seed": "ffffffff",
          "key": "0000770a"
        },
        {
          "seed": "80000001",
          "key": "8000770c"
        },
        {
          "seed": "01020304",
          "key": "01027a0f"
        },
        {
          "seed": "00000000",
          "key": "0000770b"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:EPB",
      "algoKind": "asap-variant",
      "symbol": "_Z33ASAP1A_CCP_ComputeKeyFromSeed_EPBPhtS_tPt",
      "functionVa": "0x25af8",
      "fileOffset": "0x25af8",
      "functionLength": 116,
      "functionBytesSha256": "8094df7b8c54d16e240105df8664774c8a9c2538dea6663bdecdf4b3b068c341",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "EPB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234b8b5"
        },
        {
          "seed": "ffffffff",
          "key": "0000623c"
        },
        {
          "seed": "80000001",
          "key": "8000623e"
        },
        {
          "seed": "01020304",
          "key": "01026541"
        },
        {
          "seed": "00000000",
          "key": "0000623d"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:EPS",
      "algoKind": "asap-variant",
      "symbol": "_Z33ASAP1A_CCP_ComputeKeyFromSeed_EPSPhtS_tPt",
      "functionVa": "0x25b6c",
      "fileOffset": "0x25b6c",
      "functionLength": 116,
      "functionBytesSha256": "8cb487e4e126cfbdcdcb24d24d0a4d3edf93f8a12a99d7e15fceee800398e160",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "EPS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12347c9a"
        },
        {
          "seed": "ffffffff",
          "key": "00002621"
        },
        {
          "seed": "80000001",
          "key": "80002623"
        },
        {
          "seed": "01020304",
          "key": "01022926"
        },
        {
          "seed": "00000000",
          "key": "00002622"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:F2A3BE0DBB59E382C9FA59BF279AECA4",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_F2A3BE0DBB59E382C9FA59BF279AECA4PhtS_tPt",
      "functionVa": "0x24308",
      "fileOffset": "0x24308",
      "functionLength": 116,
      "functionBytesSha256": "0802ec598d775b01864c220b0fe37c22d9a21f8aec7d89635152d613ad3eb01e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "F2A3BE0DBB59E382C9FA59BF279AECA4"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12353191"
        },
        {
          "seed": "ffffffff",
          "key": "0000db18"
        },
        {
          "seed": "80000001",
          "key": "8000db1a"
        },
        {
          "seed": "01020304",
          "key": "0102de1d"
        },
        {
          "seed": "00000000",
          "key": "0000db19"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:F2C78F0089B103F8E3F6FDF102EBFDB2",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_F2C78F0089B103F8E3F6FDF102EBFDB2PhtS_tPt",
      "functionVa": "0x2437c",
      "fileOffset": "0x2437c",
      "functionLength": 140,
      "functionBytesSha256": "ef59766434894740cb3a25059bd10ed3c5b7caa164da7311550fe7fe32c006be",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "F2C78F0089B103F8E3F6FDF102EBFDB2"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "88d2e5af"
        },
        {
          "seed": "ffffffff",
          "key": "09dc4f35"
        },
        {
          "seed": "80000001",
          "key": "812f8d71"
        },
        {
          "seed": "01020304",
          "key": "1f2f69f7"
        },
        {
          "seed": "00000000",
          "key": "2a838abf"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:F3D774903065B4E5A9893836D30FB228",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_F3D774903065B4E5A9893836D30FB228PhtS_tPt",
      "functionVa": "0x24064",
      "fileOffset": "0x24064",
      "functionLength": 116,
      "functionBytesSha256": "d43e4a66cfbdceb42bb4d448a7b2cea6aae9e72e41c799832af681bae61de5ed",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "F3D774903065B4E5A9893836D30FB228"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a538"
        },
        {
          "seed": "ffffffff",
          "key": "00004ebf"
        },
        {
          "seed": "80000001",
          "key": "80004ec1"
        },
        {
          "seed": "01020304",
          "key": "010251c4"
        },
        {
          "seed": "00000000",
          "key": "00004ec0"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:F7297A9C7AA868AE333F42BCD132C428",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_F7297A9C7AA868AE333F42BCD132C428PhtS_tPt",
      "functionVa": "0x22a20",
      "fileOffset": "0x22a20",
      "functionLength": 136,
      "functionBytesSha256": "aa2b495607541b4d97552e3aef754b791af59856d86ddac630917b21ea15026e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "F7297A9C7AA868AE333F42BCD132C428"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "c0ee2d8d"
        },
        {
          "seed": "ffffffff",
          "key": "ac266a77"
        },
        {
          "seed": "80000001",
          "key": "318d6ccb"
        },
        {
          "seed": "01020304",
          "key": "222816b5"
        },
        {
          "seed": "00000000",
          "key": "88396f7d"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:FC948B24A15773BA5628A6DBCD8FEC9F",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_FC948B24A15773BA5628A6DBCD8FEC9FPhtS_tPt",
      "functionVa": "0x24dc4",
      "fileOffset": "0x24dc4",
      "functionLength": 120,
      "functionBytesSha256": "7aa3eab0576c00aa31d36abd639fe2a012442c6cec0c602460295e429488c951",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "FC948B24A15773BA5628A6DBCD8FEC9F"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12378d69"
        },
        {
          "seed": "ffffffff",
          "key": "000336f0"
        },
        {
          "seed": "80000001",
          "key": "800336f2"
        },
        {
          "seed": "01020304",
          "key": "010539f5"
        },
        {
          "seed": "00000000",
          "key": "000336f1"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:FDCDA878E28DE85634ACB6C3CF5A7AAB",
      "algoKind": "asap-variant",
      "symbol": "_Z62ASAP1A_CCP_ComputeKeyFromSeed_FDCDA878E28DE85634ACB6C3CF5A7AABPhtS_tPt",
      "functionVa": "0x24c78",
      "fileOffset": "0x24c78",
      "functionLength": 22,
      "functionBytesSha256": "7ccd947b8395952093484b65364bfab18bc72c5066b0eb6be8939f170801d0a0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 2,
      "params": {
        "variantId": "FDCDA878E28DE85634ACB6C3CF5A7AAB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "eda9"
        },
        {
          "seed": "ffffffff",
          "key": "0000"
        },
        {
          "seed": "80000001",
          "key": "7fff"
        },
        {
          "seed": "01020304",
          "key": "fefc"
        },
        {
          "seed": "00000000",
          "key": "ffff"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:Frontkamera_1",
      "algoKind": "asap-variant",
      "symbol": "_Z43ASAP1A_CCP_ComputeKeyFromSeed_Frontkamera_1PhtS_tPt",
      "functionVa": "0x25910",
      "fileOffset": "0x25910",
      "functionLength": 116,
      "functionBytesSha256": "aba05ac22c9cfa1828ce5a9bde65d482b0b2907dca9c77fd7bea17731af3a936",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "Frontkamera_1"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a4ff"
        },
        {
          "seed": "ffffffff",
          "key": "00004e86"
        },
        {
          "seed": "80000001",
          "key": "80004e88"
        },
        {
          "seed": "01020304",
          "key": "0102518b"
        },
        {
          "seed": "00000000",
          "key": "00004e87"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:Frontkamera_Others",
      "algoKind": "asap-variant",
      "symbol": "_Z48ASAP1A_CCP_ComputeKeyFromSeed_Frontkamera_OthersPhtS_tPt",
      "functionVa": "0x25f84",
      "fileOffset": "0x25f84",
      "functionLength": 132,
      "functionBytesSha256": "d4912b9fd28311924a836b6048d4bfe42f85f0d4e7aa154dae3bc322603b870f",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "Frontkamera_Others"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1b188cbe"
        },
        {
          "seed": "ffffffff",
          "key": "720e0ee3"
        },
        {
          "seed": "80000001",
          "key": "70ed83ae"
        },
        {
          "seed": "01020304",
          "key": "78963d05"
        },
        {
          "seed": "00000000",
          "key": "649b5612"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_BVS",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_G2_BVSPhtS_tPt",
      "functionVa": "0x26110",
      "fileOffset": "0x26110",
      "functionLength": 128,
      "functionBytesSha256": "079acff20396fb8b3c7680a8e8d326d5fc66310424ae9644bbc98608f880f581",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_BVS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4c920126"
        },
        {
          "seed": "ffffffff",
          "key": "49f8411c"
        },
        {
          "seed": "80000001",
          "key": "ee56056b"
        },
        {
          "seed": "01020304",
          "key": "0ccfc706"
        },
        {
          "seed": "00000000",
          "key": "05d0206c"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_EPS",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_G2_EPSPhtS_tPt",
      "functionVa": "0x26504",
      "fileOffset": "0x26504",
      "functionLength": 140,
      "functionBytesSha256": "77797e9fcc598be1a54998db2180915df7d08399ca469864863b863f422f8189",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_EPS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "317a1a3d"
        },
        {
          "seed": "ffffffff",
          "key": "03be78ea"
        },
        {
          "seed": "80000001",
          "key": "3cb33169"
        },
        {
          "seed": "01020304",
          "key": "01d62038"
        },
        {
          "seed": "00000000",
          "key": "03a716ea"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_GQS_ZF_21",
      "algoKind": "asap-variant",
      "symbol": "_Z42ASAP1A_CCP_ComputeKeyFromSeed_G2_GQS_ZF_21PhtS_tPt",
      "functionVa": "0x2630c",
      "fileOffset": "0x2630c",
      "functionLength": 132,
      "functionBytesSha256": "b607090e90696957eade71ffe0f6b6d4dcaad89be126dbd64ecabbb456bbf548",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_GQS_ZF_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "160dee62"
        },
        {
          "seed": "ffffffff",
          "key": "03f101d2"
        },
        {
          "seed": "80000001",
          "key": "5f71a292"
        },
        {
          "seed": "01020304",
          "key": "0812e3e2"
        },
        {
          "seed": "00000000",
          "key": "7e93b8b2"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_RearAxleSteer",
      "algoKind": "asap-variant",
      "symbol": "_Z46ASAP1A_CCP_ComputeKeyFromSeed_G2_RearAxleSteerPhtS_tPt",
      "functionVa": "0x26190",
      "fileOffset": "0x26190",
      "functionLength": 120,
      "functionBytesSha256": "9eff7aadf555080f27301003ba2d78738006361ec85ca2b524027fba473e8e01",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_RearAxleSteer"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "ef072bce"
        },
        {
          "seed": "ffffffff",
          "key": "50f29fce"
        },
        {
          "seed": "80000001",
          "key": "263e90a9"
        },
        {
          "seed": "01020304",
          "key": "1f5bec29"
        },
        {
          "seed": "00000000",
          "key": "7df874f0"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_SoundMLB",
      "algoKind": "asap-variant",
      "symbol": "_Z41ASAP1A_CCP_ComputeKeyFromSeed_G2_SoundMLBPhtS_tPt",
      "functionVa": "0x26208",
      "fileOffset": "0x26208",
      "functionLength": 128,
      "functionBytesSha256": "08038e9251899eda3fa9b21b5fcd0066ed636e0f729be1a5448c5076f526bfee",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_SoundMLB"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "5eef186e"
        },
        {
          "seed": "ffffffff",
          "key": "04b1ca34"
        },
        {
          "seed": "80000001",
          "key": "f4e4607c"
        },
        {
          "seed": "01020304",
          "key": "537e58d6"
        },
        {
          "seed": "00000000",
          "key": "04b1caf4"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_vo_MSB_3",
      "algoKind": "asap-variant",
      "symbol": "_Z41ASAP1A_CCP_ComputeKeyFromSeed_G2_vo_MSB_3PhtS_tPt",
      "functionVa": "0x26288",
      "fileOffset": "0x26288",
      "functionLength": 132,
      "functionBytesSha256": "033a89500e507e169e51ef8fb32af131e18119d02840bf4966f7fb2ed930887e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_vo_MSB_3"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "d1aa31bd"
        },
        {
          "seed": "ffffffff",
          "key": "8b930be7"
        },
        {
          "seed": "80000001",
          "key": "28276869"
        },
        {
          "seed": "01020304",
          "key": "508aaa28"
        },
        {
          "seed": "00000000",
          "key": "399a1143"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:G2_VTS",
      "algoKind": "asap-variant",
      "symbol": "_Z36ASAP1A_CCP_ComputeKeyFromSeed_G2_VTSPhtS_tPt",
      "functionVa": "0x26088",
      "fileOffset": "0x26088",
      "functionLength": 136,
      "functionBytesSha256": "ecf61fa1f2d0037ce864c3dda9fd48c236792be02eca42dce89c936a50a7c1c3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "G2_VTS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "6c7d6c87"
        },
        {
          "seed": "ffffffff",
          "key": "62c2c83c"
        },
        {
          "seed": "80000001",
          "key": "2f92f024"
        },
        {
          "seed": "01020304",
          "key": "3f0601bb"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:J1_BMS_800V_DRX_21",
      "algoKind": "asap-variant",
      "symbol": "_Z48ASAP1A_CCP_ComputeKeyFromSeed_J1_BMS_800V_DRX_21PhtS_tPt",
      "functionVa": "0x27564",
      "fileOffset": "0x27564",
      "functionLength": 116,
      "functionBytesSha256": "48a0c8fd1262f3295d8162ad7b77f6837f906b3b528b421d33016df252ddfdb7",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "J1_BMS_800V_DRX_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "19893f01"
        },
        {
          "seed": "ffffffff",
          "key": "c5e85fee"
        },
        {
          "seed": "80000001",
          "key": "a71c7029"
        },
        {
          "seed": "01020304",
          "key": "20406080"
        },
        {
          "seed": "00000000",
          "key": "00000000"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:OverTheAir_21",
      "algoKind": "asap-variant",
      "symbol": "_Z43ASAP1A_CCP_ComputeKeyFromSeed_OverTheAir_21PhtS_tPt",
      "functionVa": "0x276e8",
      "fileOffset": "0x276e8",
      "functionLength": 128,
      "functionBytesSha256": "941bfd4aa307efac11777996d476e05a5894e8580321361c4266638dc222d2b7",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "OverTheAir_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "ee1e2be0"
        },
        {
          "seed": "ffffffff",
          "key": "9522fd8c"
        },
        {
          "seed": "80000001",
          "key": "145326f0"
        },
        {
          "seed": "01020304",
          "key": "8b114c5a"
        },
        {
          "seed": "00000000",
          "key": "9522fd0c"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:PDK2_21",
      "algoKind": "asap-variant",
      "symbol": "_Z37ASAP1A_CCP_ComputeKeyFromSeed_PDK2_21PhtS_tPt",
      "functionVa": "0x273cc",
      "fileOffset": "0x273cc",
      "functionLength": 148,
      "functionBytesSha256": "f879f3fc1601569ad9dcbdea3b30451894cf5e5c46037d2a8a9c62502bd9cec8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "PDK2_21"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "b7f29811"
        },
        {
          "seed": "ffffffff",
          "key": "b9edffd1"
        },
        {
          "seed": "80000001",
          "key": "b436754e"
        },
        {
          "seed": "01020304",
          "key": "d64e64f7"
        },
        {
          "seed": "00000000",
          "key": "bd6a9b25"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:PDK2_21_TOP",
      "algoKind": "asap-variant",
      "symbol": "_Z41ASAP1A_CCP_ComputeKeyFromSeed_PDK2_21_TOPPhtS_tPt",
      "functionVa": "0x27460",
      "fileOffset": "0x27460",
      "functionLength": 120,
      "functionBytesSha256": "f0b6167570e229db24ddbbcb0b34e4caa11956bcec5a2d2fd7fe8c0b574603c0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "PDK2_21_TOP"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "6782dd18"
        },
        {
          "seed": "ffffffff",
          "key": "78e77274"
        },
        {
          "seed": "80000001",
          "key": "0b280639"
        },
        {
          "seed": "01020304",
          "key": "7bbd746b"
        },
        {
          "seed": "00000000",
          "key": "7a7df5b6"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:RealTopview",
      "algoKind": "asap-variant",
      "symbol": "_Z41ASAP1A_CCP_ComputeKeyFromSeed_RealTopviewPhtS_tPt",
      "functionVa": "0x25984",
      "fileOffset": "0x25984",
      "functionLength": 128,
      "functionBytesSha256": "ea33ff94a5071641583b283d8c4b878493b0ec5acf3dedfe585c2dd9767528f1",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "RealTopview"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3ed4b890"
        },
        {
          "seed": "ffffffff",
          "key": "d2a7f648"
        },
        {
          "seed": "80000001",
          "key": "0c480058"
        },
        {
          "seed": "01020304",
          "key": "4ec18a50"
        },
        {
          "seed": "00000000",
          "key": "d2a7f7c8"
        }
      ],
      "verified": true
    },
    {
      "id": "asap:ThermManagUDS",
      "algoKind": "asap-variant",
      "symbol": "_Z43ASAP1A_CCP_ComputeKeyFromSeed_ThermManagUDSPhtS_tPt",
      "functionVa": "0x2648c",
      "fileOffset": "0x2648c",
      "functionLength": 120,
      "functionBytesSha256": "5a61cad1526283e79c0fc283ce55710843e9b049663e0d676345f830ed027003",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "variantId": "ThermManagUDS"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "2468acf0"
        },
        {
          "seed": "ffffffff",
          "key": "12345677"
        },
        {
          "seed": "80000001",
          "key": "92345679"
        },
        {
          "seed": "01020304",
          "key": "1336597c"
        },
        {
          "seed": "00000000",
          "key": "12345678"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x1d:state:0x18bd",
      "algoKind": "mode-dispatch-state",
      "symbol": "PORSCHESecurityModel",
      "functionVa": "0x2054c",
      "fileOffset": "0x2054c",
      "functionLength": 2532,
      "functionBytesSha256": "109903b622e4959e17c550f46d0894ea53678764836b3a29d1b22c9bd2675553",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 29,
        "state": 6333,
        "stateSource": "PORSCHE_DRIVELINKS.BIN:rec+4"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12346f35"
        },
        {
          "seed": "ffffffff",
          "key": "000018bc"
        },
        {
          "seed": "80000001",
          "key": "800018be"
        },
        {
          "seed": "01020304",
          "key": "01021bc1"
        },
        {
          "seed": "00000001",
          "key": "000018be"
        },
        {
          "seed": "db5586ae",
          "key": "db559f6b"
        },
        {
          "seed": "c8764d7e",
          "key": "c876663b"
        },
        {
          "seed": "336da9d8",
          "key": "336dc295"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x1d:state:0x4e86",
      "algoKind": "mode-dispatch-state",
      "symbol": "PORSCHESecurityModel",
      "functionVa": "0x2054c",
      "fileOffset": "0x2054c",
      "functionLength": 2532,
      "functionBytesSha256": "109903b622e4959e17c550f46d0894ea53678764836b3a29d1b22c9bd2675553",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 29,
        "state": 20102,
        "stateSource": "PORSCHE_DRIVELINKS.BIN:rec+4"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a4fe"
        },
        {
          "seed": "ffffffff",
          "key": "00004e85"
        },
        {
          "seed": "80000001",
          "key": "80004e87"
        },
        {
          "seed": "01020304",
          "key": "0102518a"
        },
        {
          "seed": "00000001",
          "key": "00004e87"
        },
        {
          "seed": "db5586ae",
          "key": "db55d534"
        },
        {
          "seed": "c8764d7e",
          "key": "c8769c04"
        },
        {
          "seed": "336da9d8",
          "key": "336df85e"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x1d:state:0x623d",
      "algoKind": "mode-dispatch-state",
      "symbol": "PORSCHESecurityModel",
      "functionVa": "0x2054c",
      "fileOffset": "0x2054c",
      "functionLength": 2532,
      "functionBytesSha256": "109903b622e4959e17c550f46d0894ea53678764836b3a29d1b22c9bd2675553",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 29,
        "state": 25149,
        "stateSource": "PORSCHE_DRIVELINKS.BIN:rec+4"
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234b8b5"
        },
        {
          "seed": "ffffffff",
          "key": "0000623c"
        },
        {
          "seed": "80000001",
          "key": "8000623e"
        },
        {
          "seed": "01020304",
          "key": "01026541"
        },
        {
          "seed": "00000001",
          "key": "0000623e"
        },
        {
          "seed": "db5586ae",
          "key": "db55e8eb"
        },
        {
          "seed": "c8764d7e",
          "key": "c876afbb"
        },
        {
          "seed": "336da9d8",
          "key": "336e0c15"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x21",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_21",
      "functionVa": "0x1f0f0",
      "fileOffset": "0x1f0f0",
      "functionLength": 22,
      "functionBytesSha256": "73726152b1efaa5a8c007d595ea290979482365819a26a9acdd1ffc653ffba8a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 33
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "be79a33a"
        },
        {
          "seed": "ffffffff",
          "key": "c587ee53"
        },
        {
          "seed": "80000001",
          "key": "ba4e0b11"
        },
        {
          "seed": "01020304",
          "key": "0e60532e"
        },
        {
          "seed": "00000001",
          "key": "3a4e0b11"
        },
        {
          "seed": "db5586ae",
          "key": "134f7b44"
        },
        {
          "seed": "c8764d7e",
          "key": "dfc8a274"
        },
        {
          "seed": "336da9d8",
          "key": "336ed3da"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x22",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_22",
      "functionVa": "0x1f106",
      "fileOffset": "0x1f106",
      "functionLength": 32,
      "functionBytesSha256": "d0f299507df06d8f59fa90e6ae4c2ce1cd4d283bac3cab1dfc67e8f57ca65f3d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 34
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "c07ae41b"
        },
        {
          "seed": "00000001",
          "key": "1726e6cd"
        },
        {
          "seed": "12345678",
          "key": "b66cb38b"
        },
        {
          "seed": "ffffffff",
          "key": "73e4f5d9"
        },
        {
          "seed": "80000000",
          "key": "c07ae41b"
        },
        {
          "seed": "01020304",
          "key": "c9318b53"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x23",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_23",
      "functionVa": "0x1f126",
      "fileOffset": "0x1f126",
      "functionLength": 32,
      "functionBytesSha256": "2d2db4229c5d94d18d11e22982afd0f514bde77f8c158ea2c4a9623553252c2d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 35
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "e265c4d5"
        },
        {
          "seed": "00000001",
          "key": "8bb9c223"
        },
        {
          "seed": "12345678",
          "key": "da812ca5"
        },
        {
          "seed": "ffffffff",
          "key": "51fa151f"
        },
        {
          "seed": "80000000",
          "key": "e265c4d5"
        },
        {
          "seed": "01020304",
          "key": "9481e59d"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x24",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_24",
      "functionVa": "0x1f146",
      "fileOffset": "0x1f146",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 36
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "db5586ae",
          "key": "e2f2ef4f"
        },
        {
          "seed": "c8764d7e",
          "key": "790acbef"
        },
        {
          "seed": "336da9d8",
          "key": "1039b683"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x26",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_26",
      "functionVa": "0x1f17a",
      "fileOffset": "0x1f17a",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 38
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "db5586ae",
          "key": "e2f2ef4f"
        },
        {
          "seed": "c8764d7e",
          "key": "790acbef"
        },
        {
          "seed": "336da9d8",
          "key": "1039b683"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x27",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_27",
      "functionVa": "0x1f192",
      "fileOffset": "0x1f192",
      "functionLength": 24,
      "functionBytesSha256": "c99704c17cc46a33b380367a9d3140e1556139377bfa968bd7e52b756dc6ee2e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 39
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "ad5e4ceb"
        },
        {
          "seed": "00000001",
          "key": "f8159fad"
        },
        {
          "seed": "12345678",
          "key": "bc8243db"
        },
        {
          "seed": "ffffffff",
          "key": "62a6fa29"
        },
        {
          "seed": "80000000",
          "key": "ad5e4ceb"
        },
        {
          "seed": "01020304",
          "key": "65b7ddf3"
        },
        {
          "seed": "00000000",
          "key": "ad5e4ceb"
        },
        {
          "seed": "00000001",
          "key": "f8159fad"
        },
        {
          "seed": "12345678",
          "key": "bc8243db"
        },
        {
          "seed": "ffffffff",
          "key": "62a6fa29"
        },
        {
          "seed": "80000000",
          "key": "ad5e4ceb"
        },
        {
          "seed": "01020304",
          "key": "65b7ddf3"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x28",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_28",
      "functionVa": "0x1f268",
      "fileOffset": "0x1f268",
      "functionLength": 14,
      "functionBytesSha256": "8226a4ffda14e5bf29be53df124a38a058bc21bd88ae4fab6ca88acd8ad33382",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 40
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "abfbe8af"
        },
        {
          "seed": "ffffffff",
          "key": "ad6eda7e"
        },
        {
          "seed": "80000001",
          "key": "6bf590ec"
        },
        {
          "seed": "01020304",
          "key": "b47e9304"
        },
        {
          "seed": "00000001",
          "key": "dad5acb5"
        },
        {
          "seed": "db5586ae",
          "key": "b87f9120"
        },
        {
          "seed": "c8764d7e",
          "key": "1da95d95"
        },
        {
          "seed": "336da9d8",
          "key": "0d79e7a7"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x29",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_29",
      "functionVa": "0x1f276",
      "fileOffset": "0x1f276",
      "functionLength": 94,
      "functionBytesSha256": "8627e18cafbbbcba0cac0ae772516f0a26ff815c932ecaf157e11dac560dc917",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 41
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "01020304"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "b6ff45f9"
        },
        {
          "seed": "c8764d7e",
          "key": "3789b281"
        },
        {
          "seed": "336da9d8",
          "key": "cc925627"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2a",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2A",
      "functionVa": "0x1f2d4",
      "fileOffset": "0x1f2d4",
      "functionLength": 8,
      "functionBytesSha256": "7b418477a5d1eac3be6bbc34eb68655e406c1a8741236b4bb86425c8afa56b07",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 42
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "000030d7"
        },
        {
          "seed": "00000001",
          "key": "000030d8"
        },
        {
          "seed": "12345678",
          "key": "1234874f"
        },
        {
          "seed": "ffffffff",
          "key": "000030d6"
        },
        {
          "seed": "80000000",
          "key": "800030d7"
        },
        {
          "seed": "01020304",
          "key": "010233db"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2b",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2B",
      "functionVa": "0x1f2dc",
      "fileOffset": "0x1f2dc",
      "functionLength": 32,
      "functionBytesSha256": "29133e85b539e499b23636a3af6fafc47fd3447e61e906215f45be8fd4b6b6ed",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 43
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "19736e43"
        },
        {
          "seed": "ffffffff",
          "key": "eabc8a21"
        },
        {
          "seed": "80000001",
          "key": "a04f5285"
        },
        {
          "seed": "01020304",
          "key": "a4eca89b"
        },
        {
          "seed": "00000001",
          "key": "a04f5285"
        },
        {
          "seed": "db5586ae",
          "key": "6ff946cf"
        },
        {
          "seed": "c8764d7e",
          "key": "98b5246f"
        },
        {
          "seed": "336da9d8",
          "key": "8ab3ed03"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2c",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2C",
      "functionVa": "0x1f2fc",
      "fileOffset": "0x1f2fc",
      "functionLength": 32,
      "functionBytesSha256": "af7d71d286fca2d542428181bdcde0214e01638522a0d453eba0411a7efc6bcf",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 44
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4af151e7"
        },
        {
          "seed": "ffffffff",
          "key": "47bde2fd"
        },
        {
          "seed": "80000001",
          "key": "434df9a9"
        },
        {
          "seed": "01020304",
          "key": "47eb4fbf"
        },
        {
          "seed": "00000001",
          "key": "434df9a9"
        },
        {
          "seed": "db5586ae",
          "key": "42ecc6ab"
        },
        {
          "seed": "c8764d7e",
          "key": "af82fd4b"
        },
        {
          "seed": "336da9d8",
          "key": "d9f76d27"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2d",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2D",
      "functionVa": "0x1f31c",
      "fileOffset": "0x1f31c",
      "functionLength": 236,
      "functionBytesSha256": "d1e65838551eb53ae1cf8ab1c31bd9269d0297975307f9f78c2d4aa1bb49cea7",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 45
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7794037a"
        },
        {
          "seed": "ffffffff",
          "key": "f8f905f5"
        },
        {
          "seed": "80000001",
          "key": "01820584"
        },
        {
          "seed": "01020304",
          "key": "14034323"
        },
        {
          "seed": "00000001",
          "key": "01020504"
        },
        {
          "seed": "db5586ae",
          "key": "47cd0ff9"
        },
        {
          "seed": "c8764d7e",
          "key": "4eaa3f44"
        },
        {
          "seed": "336da9d8",
          "key": "12250371"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2e",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2E",
      "functionVa": "0x1f408",
      "fileOffset": "0x1f408",
      "functionLength": 8,
      "functionBytesSha256": "b478020cd9714a66bfaa5d738c0fd0b27cbe06b7b387837582f606226eca106e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 46
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00011677"
        },
        {
          "seed": "00000001",
          "key": "00011678"
        },
        {
          "seed": "12345678",
          "key": "12356cef"
        },
        {
          "seed": "ffffffff",
          "key": "00011676"
        },
        {
          "seed": "80000000",
          "key": "80011677"
        },
        {
          "seed": "01020304",
          "key": "0103197b"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x2f",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_2F",
      "functionVa": "0x1f410",
      "fileOffset": "0x1f410",
      "functionLength": 8,
      "functionBytesSha256": "421f996bacc30befa8fb9e339d3c8bed9e77ae5c2f20a6133d44432789acb416",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 47
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "000054a9"
        },
        {
          "seed": "00000001",
          "key": "000054aa"
        },
        {
          "seed": "12345678",
          "key": "1234ab21"
        },
        {
          "seed": "ffffffff",
          "key": "000054a8"
        },
        {
          "seed": "80000000",
          "key": "800054a9"
        },
        {
          "seed": "01020304",
          "key": "010257ad"
        },
        {
          "seed": "00000000",
          "key": "000054a9"
        },
        {
          "seed": "00000001",
          "key": "000054aa"
        },
        {
          "seed": "12345678",
          "key": "1234ab21"
        },
        {
          "seed": "ffffffff",
          "key": "000054a8"
        },
        {
          "seed": "80000000",
          "key": "800054a9"
        },
        {
          "seed": "01020304",
          "key": "010257ad"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3",
      "functionVa": "0x1e7a6",
      "fileOffset": "0x1e7a6",
      "functionLength": 22,
      "functionBytesSha256": "73726152b1efaa5a8c007d595ea290979482365819a26a9acdd1ffc653ffba8a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 3
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "7feafcb2"
        },
        {
          "seed": "00000001",
          "key": "3a4e0b11"
        },
        {
          "seed": "12345678",
          "key": "be79a33a"
        },
        {
          "seed": "ffffffff",
          "key": "c587ee53"
        },
        {
          "seed": "80000000",
          "key": "ffeafcb2"
        },
        {
          "seed": "01020304",
          "key": "0e60532e"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x32",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_32",
      "functionVa": "0x1f51c",
      "fileOffset": "0x1f51c",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 50
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "db5586ae",
          "key": "e2f2ef4f"
        },
        {
          "seed": "c8764d7e",
          "key": "790acbef"
        },
        {
          "seed": "336da9d8",
          "key": "1039b683"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x33",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_33",
      "functionVa": "0x1f534",
      "fileOffset": "0x1f534",
      "functionLength": 120,
      "functionBytesSha256": "51eb28a9a638d5c301d8b4a6a291b4f9461646c294e50e30a07a283b5e7c0de2",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 51
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "00009e15"
        },
        {
          "seed": "ffffffff",
          "key": "0000ffff"
        },
        {
          "seed": "80000001",
          "key": "00008001"
        },
        {
          "seed": "01020304",
          "key": "00000608"
        },
        {
          "seed": "00000001",
          "key": "00008001"
        },
        {
          "seed": "db5586ae",
          "key": "0000aba1"
        },
        {
          "seed": "c8764d7e",
          "key": "0000935f"
        },
        {
          "seed": "336da9d8",
          "key": "00002002"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x34",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_34",
      "functionVa": "0x1f5ac",
      "fileOffset": "0x1f5ac",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 52
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "db5586ae",
          "key": "e2f2ef4f"
        },
        {
          "seed": "c8764d7e",
          "key": "790acbef"
        },
        {
          "seed": "336da9d8",
          "key": "1039b683"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x35",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_35",
      "functionVa": "0x1f5c4",
      "fileOffset": "0x1f5c4",
      "functionLength": 110,
      "functionBytesSha256": "6b3847432b533e8c87e927bdc666cabc592f0a83dcfb26bbb12809c0e06e946a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 53
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "000059e0"
        },
        {
          "seed": "ffffffff",
          "key": "00008000"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00000707"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "0000e6ae"
        },
        {
          "seed": "c8764d7e",
          "key": "0000cd7e"
        },
        {
          "seed": "336da9d8",
          "key": "0000bce3"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x36",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_36",
      "functionVa": "0x1f632",
      "fileOffset": "0x1f632",
      "functionLength": 32,
      "functionBytesSha256": "af7d71d286fca2d542428181bdcde0214e01638522a0d453eba0411a7efc6bcf",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 54
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "4af151e7"
        },
        {
          "seed": "ffffffff",
          "key": "47bde2fd"
        },
        {
          "seed": "80000001",
          "key": "434df9a9"
        },
        {
          "seed": "01020304",
          "key": "47eb4fbf"
        },
        {
          "seed": "00000001",
          "key": "434df9a9"
        },
        {
          "seed": "db5586ae",
          "key": "42ecc6ab"
        },
        {
          "seed": "c8764d7e",
          "key": "af82fd4b"
        },
        {
          "seed": "336da9d8",
          "key": "d9f76d27"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x37",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_37",
      "functionVa": "0x1f652",
      "fileOffset": "0x1f652",
      "functionLength": 118,
      "functionBytesSha256": "2bb687ae2f30344e78a769b500f7f53a8e3bd1dace93f4fa30792dbfbc502c70",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 55
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000a987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "00000000"
        },
        {
          "seed": "01020304",
          "key": "00000000"
        },
        {
          "seed": "00000001",
          "key": "00000000"
        },
        {
          "seed": "db5586ae",
          "key": "00008084"
        },
        {
          "seed": "c8764d7e",
          "key": "0000b281"
        },
        {
          "seed": "336da9d8",
          "key": "00006c96"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x38",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_38",
      "functionVa": "0x1f6c8",
      "fileOffset": "0x1f6c8",
      "functionLength": 6,
      "functionBytesSha256": "8a64b2aacd432b344b614af44be1a34b5c5971f8f2dccfadd25ba9adfe1e70cb",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 56
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000a987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "0000fffe"
        },
        {
          "seed": "01020304",
          "key": "0000fcfb"
        },
        {
          "seed": "00000001",
          "key": "0000fffe"
        },
        {
          "seed": "db5586ae",
          "key": "00007951"
        },
        {
          "seed": "c8764d7e",
          "key": "0000b281"
        },
        {
          "seed": "336da9d8",
          "key": "00005627"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x39",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_39",
      "functionVa": "0x1f6ce",
      "fileOffset": "0x1f6ce",
      "functionLength": 118,
      "functionBytesSha256": "c4cab9496575da33ecf560f62c948beb978ba139be722c06abbefafb060a63a8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 57
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "00004230"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "00000000"
        },
        {
          "seed": "01020304",
          "key": "00000304"
        },
        {
          "seed": "00000001",
          "key": "00000000"
        },
        {
          "seed": "db5586ae",
          "key": "00008fff"
        },
        {
          "seed": "c8764d7e",
          "key": "0000406a"
        },
        {
          "seed": "336da9d8",
          "key": "0000fffa"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3a",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3A",
      "functionVa": "0x1f744",
      "fileOffset": "0x1f744",
      "functionLength": 32,
      "functionBytesSha256": "09c34e49b4fbb39785c021310e709197b1a67368b85b1b597321faa0cf44cc4d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 58
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "b60d9cfb"
        },
        {
          "seed": "00000001",
          "key": "0cb99fad"
        },
        {
          "seed": "12345678",
          "key": "b45b48ab"
        },
        {
          "seed": "ffffffff",
          "key": "7e523cf9"
        },
        {
          "seed": "80000000",
          "key": "b60d9cfb"
        },
        {
          "seed": "01020304",
          "key": "9ff17c33"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3b",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3B",
      "functionVa": "0x1f764",
      "fileOffset": "0x1f764",
      "functionLength": 118,
      "functionBytesSha256": "4f0581f5bd9c8300c9a8ce804708c148847ae0e89640230f0c78462f8361c040",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 59
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000a987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00004334"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "0000bebe"
        },
        {
          "seed": "c8764d7e",
          "key": "0000f258"
        },
        {
          "seed": "336da9d8",
          "key": "0000a150"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3c",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3C",
      "functionVa": "0x1f7da",
      "fileOffset": "0x1f7da",
      "functionLength": 32,
      "functionBytesSha256": "f65cbc8c6f6cce62987c98c4889e3b4bbf48954c0046e64d42e4c2fdbb592baa",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 60
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "2a838abf"
        },
        {
          "seed": "00000001",
          "key": "812f8d71"
        },
        {
          "seed": "12345678",
          "key": "88d2e5af"
        },
        {
          "seed": "ffffffff",
          "key": "09dc4f35"
        },
        {
          "seed": "80000000",
          "key": "2a838abf"
        },
        {
          "seed": "01020304",
          "key": "1f2f69f7"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3d",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3D",
      "functionVa": "0x1f7fa",
      "fileOffset": "0x1f7fa",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 61
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000001",
          "key": "1c31f105"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "db5586ae",
          "key": "e2f2ef4f"
        },
        {
          "seed": "c8764d7e",
          "key": "790acbef"
        },
        {
          "seed": "336da9d8",
          "key": "1039b683"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3e",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3E",
      "functionVa": "0x1f812",
      "fileOffset": "0x1f812",
      "functionLength": 8,
      "functionBytesSha256": "1b9a6194cdb3a43fa5b2d9c02e276652533c5e6f25e2faf611e7e03fd74eb7a6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 62
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00004e87"
        },
        {
          "seed": "00000001",
          "key": "00004e88"
        },
        {
          "seed": "12345678",
          "key": "1234a4ff"
        },
        {
          "seed": "ffffffff",
          "key": "00004e86"
        },
        {
          "seed": "80000000",
          "key": "80004e87"
        },
        {
          "seed": "01020304",
          "key": "0102518b"
        },
        {
          "seed": "00000000",
          "key": "00004e87"
        },
        {
          "seed": "00000001",
          "key": "00004e88"
        },
        {
          "seed": "12345678",
          "key": "1234a4ff"
        },
        {
          "seed": "ffffffff",
          "key": "00004e86"
        },
        {
          "seed": "80000000",
          "key": "80004e87"
        },
        {
          "seed": "01020304",
          "key": "0102518b"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x3f",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_3F",
      "functionVa": "0x1f81a",
      "fileOffset": "0x1f81a",
      "functionLength": 6,
      "functionBytesSha256": "9a39254c7d653cae37486c66a0ac4724a1b0cb2185ab2589c5cc9d1a41a1fa7d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 63
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00000c42"
        },
        {
          "seed": "00000001",
          "key": "00000c43"
        },
        {
          "seed": "12345678",
          "key": "123462ba"
        },
        {
          "seed": "ffffffff",
          "key": "00000c41"
        },
        {
          "seed": "80000000",
          "key": "80000c42"
        },
        {
          "seed": "01020304",
          "key": "01020f46"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x40",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_40",
      "functionVa": "0x1f820",
      "fileOffset": "0x1f820",
      "functionLength": 8,
      "functionBytesSha256": "eeba05faeb72a74b5801c38a11dccb484d2e89728bc49debcdb14097263a511f",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 64
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00007702"
        },
        {
          "seed": "00000001",
          "key": "00007703"
        },
        {
          "seed": "12345678",
          "key": "1234cd7a"
        },
        {
          "seed": "ffffffff",
          "key": "00007701"
        },
        {
          "seed": "80000000",
          "key": "80007702"
        },
        {
          "seed": "01020304",
          "key": "01027a06"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x41",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_41",
      "functionVa": "0x1f828",
      "fileOffset": "0x1f828",
      "functionLength": 94,
      "functionBytesSha256": "8627e18cafbbbcba0cac0ae772516f0a26ff815c932ecaf157e11dac560dc917",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 65
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "01020304"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "b6ff45f9"
        },
        {
          "seed": "c8764d7e",
          "key": "3789b281"
        },
        {
          "seed": "336da9d8",
          "key": "cc925627"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x42",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_42",
      "functionVa": "0x1f886",
      "fileOffset": "0x1f886",
      "functionLength": 122,
      "functionBytesSha256": "d798b2f833fb652477a392cd7dd18e5df6a6e33047a227c5dc1da5114a65fe11",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 66
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000a987"
        },
        {
          "seed": "ffffffff",
          "key": "0000ffff"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00000608"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "00007951"
        },
        {
          "seed": "c8764d7e",
          "key": "0000ad11"
        },
        {
          "seed": "336da9d8",
          "key": "0000e4ed"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x43",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_43",
      "functionVa": "0x1f900",
      "fileOffset": "0x1f900",
      "functionLength": 6,
      "functionBytesSha256": "cfcb26bc7c9cba6c9253cfd85129875768e23b46fa6049e3f1dc3a7237a63a1c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 67
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "0000062b"
        },
        {
          "seed": "00000001",
          "key": "0000062c"
        },
        {
          "seed": "12345678",
          "key": "12345ca3"
        },
        {
          "seed": "ffffffff",
          "key": "0000062a"
        },
        {
          "seed": "80000000",
          "key": "8000062b"
        },
        {
          "seed": "01020304",
          "key": "0102092f"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x44",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_44",
      "functionVa": "0x1f906",
      "fileOffset": "0x1f906",
      "functionLength": 8,
      "functionBytesSha256": "1b9a6194cdb3a43fa5b2d9c02e276652533c5e6f25e2faf611e7e03fd74eb7a6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 68
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234a4ff"
        },
        {
          "seed": "ffffffff",
          "key": "00004e86"
        },
        {
          "seed": "80000001",
          "key": "80004e88"
        },
        {
          "seed": "01020304",
          "key": "0102518b"
        },
        {
          "seed": "00000001",
          "key": "00004e88"
        },
        {
          "seed": "db5586ae",
          "key": "db55d535"
        },
        {
          "seed": "c8764d7e",
          "key": "c8769c05"
        },
        {
          "seed": "336da9d8",
          "key": "336df85f"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x45",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_45",
      "functionVa": "0x1f90e",
      "fileOffset": "0x1f90e",
      "functionLength": 8,
      "functionBytesSha256": "ca6a6c8d633e43a03c587fe4c1d2814f940bfcdf4d8b2b3bd00a1e12317847d9",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 69
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "12348b7f"
        },
        {
          "seed": "ffffffff",
          "key": "00003506"
        },
        {
          "seed": "80000001",
          "key": "80003508"
        },
        {
          "seed": "01020304",
          "key": "0102380b"
        },
        {
          "seed": "00000001",
          "key": "00003508"
        },
        {
          "seed": "db5586ae",
          "key": "db55bbb5"
        },
        {
          "seed": "c8764d7e",
          "key": "c8768285"
        },
        {
          "seed": "336da9d8",
          "key": "336ddedf"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x46",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_46",
      "functionVa": "0x1f916",
      "fileOffset": "0x1f916",
      "functionLength": 8,
      "functionBytesSha256": "feb1023cc30aee7807837386c2f92a2c72c38c6de72972549b82e2b55c082872",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 70
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00004ec0"
        },
        {
          "seed": "00000001",
          "key": "00004ec1"
        },
        {
          "seed": "12345678",
          "key": "1234a538"
        },
        {
          "seed": "ffffffff",
          "key": "00004ebf"
        },
        {
          "seed": "80000000",
          "key": "80004ec0"
        },
        {
          "seed": "01020304",
          "key": "010251c4"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x48",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_48",
      "functionVa": "0x1f97c",
      "fileOffset": "0x1f97c",
      "functionLength": 136,
      "functionBytesSha256": "07d9159a15a83a8c6d58caa90c65a346df40990bd75b797a32efa34d3582394e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 72
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "7ffffffe"
        },
        {
          "seed": "01020304",
          "key": "fefdfcfb"
        },
        {
          "seed": "00000001",
          "key": "fffffffe"
        },
        {
          "seed": "db5586ae",
          "key": "24aa7951"
        },
        {
          "seed": "c8764d7e",
          "key": "3789b281"
        },
        {
          "seed": "336da9d8",
          "key": "cc925627"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x4a",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_4A",
      "functionVa": "0x1fa1c",
      "fileOffset": "0x1fa1c",
      "functionLength": 8,
      "functionBytesSha256": "9ca78aac3def0fbaf5b0c574d52727d239f96b985d070dcdc0316f3ea1048145",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 74
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "9234567a"
        },
        {
          "seed": "ffffffff",
          "key": "80000001"
        },
        {
          "seed": "80000001",
          "key": "00000003"
        },
        {
          "seed": "01020304",
          "key": "81020306"
        },
        {
          "seed": "00000001",
          "key": "80000003"
        },
        {
          "seed": "db5586ae",
          "key": "5b5586b0"
        },
        {
          "seed": "c8764d7e",
          "key": "48764d80"
        },
        {
          "seed": "336da9d8",
          "key": "b36da9da"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x4b",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_4B",
      "functionVa": "0x1fa46",
      "fileOffset": "0x1fa46",
      "functionLength": 34,
      "functionBytesSha256": "a9bb5b2218fbb076ce9d46ee557a6effabf16a2781817d1b42035e6d63c35e6e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 75
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00000000"
        },
        {
          "seed": "00000001",
          "key": "00000200"
        },
        {
          "seed": "12345678",
          "key": "968aa6aa"
        },
        {
          "seed": "ffffffff",
          "key": "168cf268"
        },
        {
          "seed": "80000000",
          "key": "1dca8a5c"
        },
        {
          "seed": "01020304",
          "key": "189246c4"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x4c",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_4C",
      "functionVa": "0x1fa68",
      "fileOffset": "0x1fa68",
      "functionLength": 112,
      "functionBytesSha256": "0e787c5538f5f92337e10c5fde48cc6a0d1e88e98027a6b092b58eef3bad16be",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 76
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000cf0a"
        },
        {
          "seed": "ffffffff",
          "key": "0000ffff"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00004030"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "0000ec46"
        },
        {
          "seed": "c8764d7e",
          "key": "00006fff"
        },
        {
          "seed": "336da9d8",
          "key": "0000a140"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x4d",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_4D",
      "functionVa": "0x1fad8",
      "fileOffset": "0x1fad8",
      "functionLength": 12,
      "functionBytesSha256": "4eb24e83982a0df7dbc8f5e6728ee3cd380b1658e4234fb7464d874606d61872",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 77
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00d887f2"
        },
        {
          "seed": "00000001",
          "key": "00d887f3"
        },
        {
          "seed": "12345678",
          "key": "130cde6a"
        },
        {
          "seed": "ffffffff",
          "key": "00d887f1"
        },
        {
          "seed": "80000000",
          "key": "80d887f2"
        },
        {
          "seed": "01020304",
          "key": "01da8af6"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x4e",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_4E",
      "functionVa": "0x1fae4",
      "fileOffset": "0x1fae4",
      "functionLength": 8,
      "functionBytesSha256": "592fe2020e893b484721b2bd98be8a3cdfa6517e192db3c836fc8241e50016a6",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 78
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00005a10"
        },
        {
          "seed": "00000001",
          "key": "00005a11"
        },
        {
          "seed": "12345678",
          "key": "1234b088"
        },
        {
          "seed": "ffffffff",
          "key": "00005a0f"
        },
        {
          "seed": "80000000",
          "key": "80005a10"
        },
        {
          "seed": "01020304",
          "key": "01025d14"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x5",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_5",
      "functionVa": "0x1e7c6",
      "fileOffset": "0x1e7c6",
      "functionLength": 24,
      "functionBytesSha256": "a1b4fc7f819dc0c86f34696930e25d537b35dba6c4a5e3a9326501ae34b4d056",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 5
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "c585ee53"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000000",
          "key": "c585ee53"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        },
        {
          "seed": "00000000",
          "key": "c585ee53"
        },
        {
          "seed": "00000001",
          "key": "1c31f105"
        },
        {
          "seed": "12345678",
          "key": "3f36fdc3"
        },
        {
          "seed": "ffffffff",
          "key": "6ed9eba1"
        },
        {
          "seed": "80000000",
          "key": "c585ee53"
        },
        {
          "seed": "01020304",
          "key": "dba20f1b"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x50",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_50",
      "functionVa": "0x1fb34",
      "fileOffset": "0x1fb34",
      "functionLength": 108,
      "functionBytesSha256": "98f4f21b7e4204c8937db8b926c810cdacb8a9750670a0bd98c2b17edcb8e83e",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 80
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0000a987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00000000"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "0000820a"
        },
        {
          "seed": "c8764d7e",
          "key": "0000f258"
        },
        {
          "seed": "336da9d8",
          "key": "0000a150"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x51",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_51",
      "functionVa": "0x1fba0",
      "fileOffset": "0x1fba0",
      "functionLength": 8,
      "functionBytesSha256": "74d558a7dca21d1474fbb9f85e6552c8990160c2ce8aaaddbad6e8b0c843da57",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 81
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00006d43"
        },
        {
          "seed": "00000001",
          "key": "00006d44"
        },
        {
          "seed": "12345678",
          "key": "1234c3bb"
        },
        {
          "seed": "ffffffff",
          "key": "00006d42"
        },
        {
          "seed": "80000000",
          "key": "80006d43"
        },
        {
          "seed": "01020304",
          "key": "01027047"
        },
        {
          "seed": "00000000",
          "key": "00006d43"
        },
        {
          "seed": "00000001",
          "key": "00006d44"
        },
        {
          "seed": "12345678",
          "key": "1234c3bb"
        },
        {
          "seed": "ffffffff",
          "key": "00006d42"
        },
        {
          "seed": "80000000",
          "key": "80006d43"
        },
        {
          "seed": "01020304",
          "key": "01027047"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x52",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_52",
      "functionVa": "0x1fba8",
      "fileOffset": "0x1fba8",
      "functionLength": 8,
      "functionBytesSha256": "24df369d7add680d71c11b668ebd21d6471504864888a95eb57e2695c88d60a8",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 82
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "0000770b"
        },
        {
          "seed": "00000001",
          "key": "0000770c"
        },
        {
          "seed": "12345678",
          "key": "1234cd83"
        },
        {
          "seed": "ffffffff",
          "key": "0000770a"
        },
        {
          "seed": "80000000",
          "key": "8000770b"
        },
        {
          "seed": "01020304",
          "key": "01027a0f"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x6",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_6",
      "functionVa": "0x1e7de",
      "fileOffset": "0x1e7de",
      "functionLength": 112,
      "functionBytesSha256": "d844140e5c5295b898d1375f489625b45869f6e50a7f659c11370ab51588517f",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 6
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "00004608"
        },
        {
          "seed": "ffffffff",
          "key": "0000ffff"
        },
        {
          "seed": "80000001",
          "key": "00000001"
        },
        {
          "seed": "01020304",
          "key": "00000000"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "0000ec46"
        },
        {
          "seed": "c8764d7e",
          "key": "00006fff"
        },
        {
          "seed": "336da9d8",
          "key": "0000a762"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x60",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_60",
      "functionVa": "0x1fd32",
      "fileOffset": "0x1fd32",
      "functionLength": 94,
      "functionBytesSha256": "84893de70d249c33a9fbb942016e4f7094365bea876a29ce429692c9f935b11d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 96
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "7a36767e"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "00000000"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "24aa7951"
        },
        {
          "seed": "c8764d7e",
          "key": "3789b281"
        },
        {
          "seed": "336da9d8",
          "key": "3fb6c3ae"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x61",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_61",
      "functionVa": "0x1fd90",
      "fileOffset": "0x1fd90",
      "functionLength": 4,
      "functionBytesSha256": "76d59d6d9421e19b173777c42cccb8e6fc4961b2c88888b625fea6bf5a05c9bb",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 97
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "0000000b"
        },
        {
          "seed": "00000001",
          "key": "0000000c"
        },
        {
          "seed": "12345678",
          "key": "12345683"
        },
        {
          "seed": "ffffffff",
          "key": "0000000a"
        },
        {
          "seed": "80000000",
          "key": "8000000b"
        },
        {
          "seed": "01020304",
          "key": "0102030f"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x62",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_62",
      "functionVa": "0x1fd94",
      "fileOffset": "0x1fd94",
      "functionLength": 8,
      "functionBytesSha256": "f5269f15dd09f0d01df6069bb7dfaf25f08c83adc74d5f2a3820cd55861f2bfa",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 98
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00002fc9"
        },
        {
          "seed": "00000001",
          "key": "00002fca"
        },
        {
          "seed": "12345678",
          "key": "12348641"
        },
        {
          "seed": "ffffffff",
          "key": "00002fc8"
        },
        {
          "seed": "80000000",
          "key": "80002fc9"
        },
        {
          "seed": "01020304",
          "key": "010232cd"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x63",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_63",
      "functionVa": "0x1fd9c",
      "fileOffset": "0x1fd9c",
      "functionLength": 8,
      "functionBytesSha256": "74d558a7dca21d1474fbb9f85e6552c8990160c2ce8aaaddbad6e8b0c843da57",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 99
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1234c3bb"
        },
        {
          "seed": "ffffffff",
          "key": "00006d42"
        },
        {
          "seed": "80000001",
          "key": "80006d44"
        },
        {
          "seed": "01020304",
          "key": "01027047"
        },
        {
          "seed": "00000001",
          "key": "00006d44"
        },
        {
          "seed": "db5586ae",
          "key": "db55f3f1"
        },
        {
          "seed": "c8764d7e",
          "key": "c876bac1"
        },
        {
          "seed": "336da9d8",
          "key": "336e171b"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x64",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_64",
      "functionVa": "0x1fda4",
      "fileOffset": "0x1fda4",
      "functionLength": 10,
      "functionBytesSha256": "8862d5e050759f836f589f4efb13d0373405e794960ff6a9150c93fb00e2d03a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 100
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "0001275c"
        },
        {
          "seed": "00000001",
          "key": "0001275d"
        },
        {
          "seed": "12345678",
          "key": "12357dd4"
        },
        {
          "seed": "ffffffff",
          "key": "0001275b"
        },
        {
          "seed": "80000000",
          "key": "8001275c"
        },
        {
          "seed": "01020304",
          "key": "01032a60"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x65",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_65",
      "functionVa": "0x1fdb0",
      "fileOffset": "0x1fdb0",
      "functionLength": 320,
      "functionBytesSha256": "c5bc4755af7643f4ba790acb082978bf7d0559c223b32d98ef0f937fe776c0d1",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 101
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "70505f43"
        },
        {
          "seed": "ffffffff",
          "key": "c0ef7f6c"
        },
        {
          "seed": "80000001",
          "key": "00493dfc"
        },
        {
          "seed": "01020304",
          "key": "f01f4bea"
        },
        {
          "seed": "00000001",
          "key": "d00544e1"
        },
        {
          "seed": "db5586ae",
          "key": "4038e897"
        },
        {
          "seed": "c8764d7e",
          "key": "10c45dbe"
        },
        {
          "seed": "336da9d8",
          "key": "b00adcbd"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x66",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_66",
      "functionVa": "0x1fef0",
      "fileOffset": "0x1fef0",
      "functionLength": 12,
      "functionBytesSha256": "0aa5bc3ec46cd14dfd251038e33d2ffe23047b2920352666f3468c8f21f99c03",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 102
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "000336f1"
        },
        {
          "seed": "00000001",
          "key": "000336f2"
        },
        {
          "seed": "12345678",
          "key": "12378d69"
        },
        {
          "seed": "ffffffff",
          "key": "000336f0"
        },
        {
          "seed": "80000000",
          "key": "800336f1"
        },
        {
          "seed": "01020304",
          "key": "010539f5"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x6b",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_6B",
      "functionVa": "0x1ffe2",
      "fileOffset": "0x1ffe2",
      "functionLength": 6,
      "functionBytesSha256": "32dc873818f940a1afad0a3930a06fdc34cefeca52325971182be8ee727d2672",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 107
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00000457"
        },
        {
          "seed": "00000001",
          "key": "00000458"
        },
        {
          "seed": "12345678",
          "key": "12345acf"
        },
        {
          "seed": "ffffffff",
          "key": "00000456"
        },
        {
          "seed": "80000000",
          "key": "80000457"
        },
        {
          "seed": "01020304",
          "key": "0102075b"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x6c",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_6C",
      "functionVa": "0x1ffe8",
      "fileOffset": "0x1ffe8",
      "functionLength": 10,
      "functionBytesSha256": "d8f1259766072c68c5db16e513e3fb7be05babed0b0e3af44af435e4004b84d3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 108
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00011170"
        },
        {
          "seed": "00000001",
          "key": "00011171"
        },
        {
          "seed": "12345678",
          "key": "123567e8"
        },
        {
          "seed": "ffffffff",
          "key": "0001116f"
        },
        {
          "seed": "80000000",
          "key": "80011170"
        },
        {
          "seed": "01020304",
          "key": "01031474"
        },
        {
          "seed": "00000000",
          "key": "00011170"
        },
        {
          "seed": "00000001",
          "key": "00011171"
        },
        {
          "seed": "12345678",
          "key": "123567e8"
        },
        {
          "seed": "ffffffff",
          "key": "0001116f"
        },
        {
          "seed": "80000000",
          "key": "80011170"
        },
        {
          "seed": "01020304",
          "key": "01031474"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x6d",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_6D",
      "functionVa": "0x1fff2",
      "fileOffset": "0x1fff2",
      "functionLength": 32,
      "functionBytesSha256": "5140cff02089c7db5c25f4de1f473e327c804d4be8426f968f7a59fd81e7f7c4",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 109
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "ef2f4bdd"
        },
        {
          "seed": "00000001",
          "key": "9883492b"
        },
        {
          "seed": "12345678",
          "key": "a3283f2d"
        },
        {
          "seed": "ffffffff",
          "key": "45308e17"
        },
        {
          "seed": "80000000",
          "key": "ef2f4bdd"
        },
        {
          "seed": "01020304",
          "key": "47db2b15"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x6e",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_6E",
      "functionVa": "0x20014",
      "fileOffset": "0x20014",
      "functionLength": 136,
      "functionBytesSha256": "9c9a024a480493fd414e58008008ec12b97312e5dbfa75dfcf45bf1f9fd2790d",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 110
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1b188cbe"
        },
        {
          "seed": "ffffffff",
          "key": "720e0ee3"
        },
        {
          "seed": "80000001",
          "key": "70ed83ae"
        },
        {
          "seed": "01020304",
          "key": "78963d05"
        },
        {
          "seed": "00000001",
          "key": "648f5612"
        },
        {
          "seed": "db5586ae",
          "key": "6026fe2e"
        },
        {
          "seed": "c8764d7e",
          "key": "a37e3a75"
        },
        {
          "seed": "336da9d8",
          "key": "b69c2980"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x70",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_70",
      "functionVa": "0x20124",
      "fileOffset": "0x20124",
      "functionLength": 136,
      "functionBytesSha256": "d7fe62cf29d0bd5725558e9106a93c2d500911bb52a07118ce59e5ac1ea2d46c",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 112
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "5134b09f"
        },
        {
          "seed": "ffffffff",
          "key": "89feb49c"
        },
        {
          "seed": "80000001",
          "key": "572d17dc"
        },
        {
          "seed": "01020304",
          "key": "53ba734a"
        },
        {
          "seed": "00000001",
          "key": "fd9cba37"
        },
        {
          "seed": "db5586ae",
          "key": "9e1402cf"
        },
        {
          "seed": "c8764d7e",
          "key": "541d63f6"
        },
        {
          "seed": "336da9d8",
          "key": "78c0de62"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x71",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_71",
      "functionVa": "0x201ac",
      "fileOffset": "0x201ac",
      "functionLength": 132,
      "functionBytesSha256": "ec85ca272008274a41c181c7671a043d5a222ad319349b00366805cd50f0a003",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 113
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "3ed4b890"
        },
        {
          "seed": "ffffffff",
          "key": "d2a7f648"
        },
        {
          "seed": "80000001",
          "key": "0c480058"
        },
        {
          "seed": "01020304",
          "key": "4ec18a50"
        },
        {
          "seed": "00000001",
          "key": "d2a7f748"
        },
        {
          "seed": "db5586ae",
          "key": "190c91a0"
        },
        {
          "seed": "c8764d7e",
          "key": "74939070"
        },
        {
          "seed": "336da9d8",
          "key": "4574f110"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x72",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_72",
      "functionVa": "0x20230",
      "fileOffset": "0x20230",
      "functionLength": 132,
      "functionBytesSha256": "899747777a76df4eec0ff43928bc4b0f0fc4cb228ed26ebc85cf836c71baa7df",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 114
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "1f105d40"
        },
        {
          "seed": "ffffffff",
          "key": "793d89be"
        },
        {
          "seed": "80000001",
          "key": "5ea83100"
        },
        {
          "seed": "01020304",
          "key": "f8b383d2"
        },
        {
          "seed": "00000001",
          "key": "b10afee8"
        },
        {
          "seed": "db5586ae",
          "key": "6675349c"
        },
        {
          "seed": "c8764d7e",
          "key": "d16bd19e"
        },
        {
          "seed": "336da9d8",
          "key": "35a1d6ae"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x73",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_73",
      "functionVa": "0x202b4",
      "fileOffset": "0x202b4",
      "functionLength": 136,
      "functionBytesSha256": "9430db311921d41521c55bfb40236992b486512a1a5890864a8597f8e3eb6a7a",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 115
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "ec35d93b"
        },
        {
          "seed": "ffffffff",
          "key": "aa636bc5"
        },
        {
          "seed": "80000001",
          "key": "e02db4d7"
        },
        {
          "seed": "01020304",
          "key": "8c00fa53"
        },
        {
          "seed": "00000001",
          "key": "97c72e41"
        },
        {
          "seed": "db5586ae",
          "key": "96b7fd7b"
        },
        {
          "seed": "c8764d7e",
          "key": "3e691feb"
        },
        {
          "seed": "336da9d8",
          "key": "0f1f73cf"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x74",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_74",
      "functionVa": "0x2033c",
      "fileOffset": "0x2033c",
      "functionLength": 28,
      "functionBytesSha256": "616a5f2f63023fa8d454dff9e14cfc6ab4b56d75af8782f020e9fc905c98bb05",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 116
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "37481635"
        },
        {
          "seed": "00000001",
          "key": "e09c1383"
        },
        {
          "seed": "12345678",
          "key": "18a27b45"
        },
        {
          "seed": "ffffffff",
          "key": "fd17c3bf"
        },
        {
          "seed": "80000000",
          "key": "37481635"
        },
        {
          "seed": "01020304",
          "key": "de9c36fd"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x76",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_76",
      "functionVa": "0x203e0",
      "fileOffset": "0x203e0",
      "functionLength": 132,
      "functionBytesSha256": "d5b8b8113ab32deccfc9ee93d829a02add44911517cfe2e03ed8aeae2d10ece3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 118
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "52d1838f"
        },
        {
          "seed": "ffffffff",
          "key": "3a22d817"
        },
        {
          "seed": "80000001",
          "key": "a223c21f"
        },
        {
          "seed": "01020304",
          "key": "2042f9ff"
        },
        {
          "seed": "00000001",
          "key": "0002999f"
        },
        {
          "seed": "db5586ae",
          "key": "87e9f817"
        },
        {
          "seed": "c8764d7e",
          "key": "f7dc9b07"
        },
        {
          "seed": "336da9d8",
          "key": "517bedaf"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x77",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_77",
      "functionVa": "0x20464",
      "fileOffset": "0x20464",
      "functionLength": 132,
      "functionBytesSha256": "3caeaaac31cb13d79f08a7df9f98145ab72a8b73ff26bb6e5e1dafe576c4afa3",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 119
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "0a789d9c"
        },
        {
          "seed": "ffffffff",
          "key": "4f40fedc"
        },
        {
          "seed": "80000001",
          "key": "04a5d1fc"
        },
        {
          "seed": "01020304",
          "key": "a8730e1c"
        },
        {
          "seed": "00000001",
          "key": "4f40fe1c"
        },
        {
          "seed": "db5586ae",
          "key": "99b1221c"
        },
        {
          "seed": "c8764d7e",
          "key": "598b009c"
        },
        {
          "seed": "336da9d8",
          "key": "d7b8f87c"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x8",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_8",
      "functionVa": "0x1e8b4",
      "fileOffset": "0x1e8b4",
      "functionLength": 94,
      "functionBytesSha256": "8627e18cafbbbcba0cac0ae772516f0a26ff815c932ecaf157e11dac560dc917",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 8
      },
      "vectors": [
        {
          "seed": "12345678",
          "key": "edcba987"
        },
        {
          "seed": "ffffffff",
          "key": "00000000"
        },
        {
          "seed": "80000001",
          "key": "80000001"
        },
        {
          "seed": "01020304",
          "key": "01020304"
        },
        {
          "seed": "00000001",
          "key": "00000001"
        },
        {
          "seed": "db5586ae",
          "key": "b6ff45f9"
        },
        {
          "seed": "c8764d7e",
          "key": "3789b281"
        },
        {
          "seed": "336da9d8",
          "key": "cc925627"
        }
      ],
      "verified": true
    },
    {
      "id": "mode:0x90",
      "algoKind": "mode-dispatch",
      "symbol": "Porsche_Mode_90",
      "functionVa": "0x204e8",
      "fileOffset": "0x204e8",
      "functionLength": 8,
      "functionBytesSha256": "a1935a1a03a0dd0d75f87f7322631ce81ea9c97fe5917c218c8a13ee10a72ac0",
      "artifactSha256": "fcba8457442a932ce520cdfea717462e9ff60d732e54421705a240897ea755b2",
      "seedWidths": [
        4
      ],
      "outLen": 4,
      "params": {
        "mode": 144
      },
      "vectors": [
        {
          "seed": "00000000",
          "key": "00002622"
        },
        {
          "seed": "00000001",
          "key": "00002623"
        },
        {
          "seed": "12345678",
          "key": "12347c9a"
        },
        {
          "seed": "ffffffff",
          "key": "00002621"
        },
        {
          "seed": "80000000",
          "key": "80002622"
        },
        {
          "seed": "01020304",
          "key": "01022926"
        }
      ],
      "verified": true
    }
  ]
};
// END GENERATED SEEDKEY PROVIDER BINDINGS

/** 只读暴露绑定表（供门禁交叉核对；运行时绝不改写）。 */
export const SEEDKEY_PROVIDER_BINDINGS = GENERATED_BINDINGS;

/** hex ↔ bytes（纯 JS，浏览器与 Node 都能跑，不用 Buffer）。 */
function hexToBytes(hex) {
  const s = String(hex || '').toLowerCase();
  const out = new Uint8Array(Math.floor(s.length / 2));
  for (let i = 0; i < out.length; i++) {
    const v = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(v)) throw new Error(`非法 hex 向量: ${s}`);
    out[i] = v & 0xff;
  }
  return out;
}
function bytesToHex(bytes) {
  let s = '';
  for (const b of bytes) s += (b & 0xff).toString(16).padStart(2, '0');
  return s;
}

/** 绑定表结构自检：任何缺字段/不一致 → 不铸造任何 provider（fail closed）。 */
function bindingShapeOk(b) {
  const baseOk = Boolean(b && b.verified === true && typeof b.id === 'string'
    && typeof b.symbol === 'string' && /^0x[0-9a-f]+$/.test(b.functionVa || '')
    && /^0x[0-9a-f]+$/.test(b.fileOffset || '')
    && Number.isInteger(b.functionLength) && b.functionLength > 0
    && /^[0-9a-f]{64}$/.test(b.functionBytesSha256 || '')
    && /^[0-9a-f]{64}$/.test(b.artifactSha256 || '')
    && Array.isArray(b.seedWidths) && b.seedWidths.length > 0
    && b.seedWidths.every((w) => Number.isInteger(w) && w > 0)
    && Number.isInteger(b.outLen) && b.outLen > 0
    && Array.isArray(b.vectors) && b.vectors.length > 0
    && b.vectors.every((v) => typeof v.seed === 'string' && typeof v.key === 'string'
      && b.seedWidths.includes(hexToBytes(v.seed).length)
      && hexToBytes(v.key).length === b.outLen));
  if (!baseOk) return false;
  if (b.algoKind === 'mode-dispatch-state') {
    const state = b.params && b.params.state;
    if (!Number.isInteger(b.params?.mode) || b.params.mode !== 0x1d
        || !Number.isInteger(state) || state < 0 || state > 0xffffffff) return false;
    return b.id === `mode:0x1d:state:0x${(state >>> 0).toString(16)}`;
  }
  return true;
}

const BINDING_BY_ID = new Map();
if (GENERATED_BINDINGS && /^[0-9a-f]{64}$/.test(GENERATED_BINDINGS.bindingDigest || '')
    && /^[0-9a-f]{64}$/.test(GENERATED_BINDINGS.artifactSha256 || '')
    && Array.isArray(GENERATED_BINDINGS.providers)) {
  for (const b of GENERATED_BINDINGS.providers) {
    if (!bindingShapeOk(b)) continue;
    if (b.artifactSha256 !== GENERATED_BINDINGS.artifactSha256) continue;
    BINDING_BY_ID.set(b.id, Object.freeze(b));
  }
  // 只要有一条被结构自检剔除，就整体 fail closed（不允许部分放行）。
  if (BINDING_BY_ID.size !== GENERATED_BINDINGS.providers.length) BINDING_BY_ID.clear();
}

/** 现场逐向量复算：注入的 calc 必须与 manifest 每条向量逐字节一致。 */
function verifyVectors(binding, calc) {
  if (!binding || typeof calc !== 'function') return false;
  try {
    for (const v of binding.vectors) {
      const out = calc(hexToBytes(v.seed), 0x09);
      if (!out || typeof out.length !== 'number') return false;
      if (bytesToHex(out) !== v.key.toLowerCase()) return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

/** 模块私有 brand：普通对象无法伪造，复制字段也没用。 */
const PROVIDER_BRAND = new WeakSet();

/**
 * 受控工厂：只有绑定存在且 calc 逐向量复算一致时才铸造可写 provider。
 *
 * @param {string} id manifest 中的绑定 id（如 `mode:0x05` / `asap:<ID>`）
 * @param {(seed:Uint8Array, level:number)=>Uint8Array} calc 现场算法实现
 * @param {{name?:string, needsKey?:boolean}} [meta]
 * @returns {object} 带私有 brand 的 provider；任何校验失败直接抛错（fail closed）
 */
export function mintBoundProvider(id, calc, meta = {}) {
  const binding = BINDING_BY_ID.get(id);
  if (!binding) throw new Error(`seed/key 绑定 ${id} 不在 manifest 中，拒绝铸造 provider`);
  if (typeof calc !== 'function') throw new Error(`seed/key 绑定 ${id} 缺少 calc 实现`);
  if (!verifyVectors(binding, calc)) {
    throw new Error(`seed/key 绑定 ${id} 的 calc 与 manifest 向量不一致，拒绝铸造`);
  }
  const widths = Object.freeze([...binding.seedWidths]);
  const mode = Number.isInteger(binding.params?.mode) ? binding.params.mode : null;
  const state = Number.isInteger(binding.params?.state) ? binding.params.state : null;
  const provider = Object.freeze({
    id,
    name: meta.name || binding.symbol,
    verified: true,
    algoKind: binding.algoKind,
    symbol: binding.symbol,
    ...(mode != null ? { mode } : {}),
    ...(state != null ? { state } : {}),
    functionVa: binding.functionVa,
    fileOffset: binding.fileOffset,
    functionLength: binding.functionLength,
    functionBytesSha256: binding.functionBytesSha256,
    artifactSha256: binding.artifactSha256,
    seedWidths: widths,
    outLen: binding.outLen,
    needsKey: meta.needsKey !== false,
    calc(seed, level) {
      if (!Array.isArray(seed) && !(seed instanceof Uint8Array)) {
        throw new Error('seed 必须是字节数组');
      }
      if (!widths.includes(seed.length)) {
        throw new Error(`seed 宽度 ${seed.length} 不在绑定声明 [${widths.join(',')}] 内`);
      }
      return calc(seed, level);
    },
  });
  PROVIDER_BRAND.add(provider);
  return provider;
}

/**
 * A provider is writable only when it was minted from a verified manifest
 * binding and still reproduces every vector on site. A plain object — even
 * one with `verified:true` or a full copy of the manifest fields — is rejected.
 */
export function seedKeyProviderVerified(provider) {
  if (!provider || typeof provider !== 'object') return false;
  if (!PROVIDER_BRAND.has(provider)) return false;
  const binding = BINDING_BY_ID.get(provider.id);
  if (!binding || binding.id !== provider.id) return false;
  if (provider.verified !== true) return false;
  if (provider.artifactSha256 !== binding.artifactSha256
      || provider.functionBytesSha256 !== binding.functionBytesSha256
      || provider.functionVa !== binding.functionVa
      || provider.outLen !== binding.outLen
      || (Number.isInteger(binding.params?.mode) && provider.mode !== binding.params.mode)
      || (Number.isInteger(binding.params?.state) && provider.state !== binding.params.state)
      || !Array.isArray(provider.seedWidths)
      || provider.seedWidths.length !== binding.seedWidths.length
      || !binding.seedWidths.every((w, i) => provider.seedWidths[i] === w)) return false;
  return verifyVectors(binding, provider.calc);
}

/**
 * 造 seed/key provider（`coder.seedKeyProvider` 的插槽值）。
 *
 * 兼容旧调用签名，但**不再自报可写**：algoA/algoB 是历史 2 字节包装；当前
 * DRIVELINKS 没有 0x79/0x7B 行，且其小端 seed 打包与 SO 实际 2 字节语义不一致，
 * 因此不绑定 manifest。返回对象 `verified:false`、不在 brand 内，写入会被 coder 拒绝。
 * 若将来纳入写入范围，必须先修正字节序并补对应 SO 向量/manifest 绑定。
 *
 * @param {{variant?:string, algo?:'A'|'B', seedBytes?:number, variantSource?:'exact'|'alias', alias?:string|null}} opt
 * @returns {{name:string, verified:boolean, variantSource:string, alias:string|null,
 *            seedWidths:number[], calc(seed:number[], level:number):Uint8Array}}
 */
export function makeProvider({ variant = '9x7GW', algo = 'A', seedBytes = 2,
  variantSource = 'exact', alias = null } = {}) {
  const fn = algo === 'B' ? algoB : algoA;
  const calc = (a, _level) => {
    if (a.length !== seedBytes) {
      // ⚠️ 长度不符**绝不静默截断/补零**（2026-10-16 审计）——算错 key = NRC 0x35
      //    → 反复重试 → 0x36 锁死。宁可拒算，让人去核对该 ECU 的 seed 长度。
      throw new Error(
        `seed 长度 ${a.length} ≠ 期望 ${seedBytes}（variant=${variant}），拒绝计算。` +
        `请核对该 ECU 的 seed 长度后显式配置 seedBytes —— 绝不静默截断/补零。`);
    }
    // 16 位小端打包 seed → 例程入口字
    const r0 = (a[0] | (a[1] << 8)) & 0xffff;
    const out = fn(r0) & 0xffff;
    return new Uint8Array([out & 0xff, (out >>> 8) & 0xff]);
  };
  const bindingId = `algo:${algo}/${variant}`;
  if (BINDING_BY_ID.has(bindingId)) {
    try {
      return mintBoundProvider(bindingId, calc, { name: `Porsche-${algo}(${variant})` });
    } catch (e) {
      // 落到下面的未绑定对象，保持 fail closed。
    }
  }
  return {
    name: `Porsche-${algo}(${variant})`,
    verified: false,
    variantSource,
    alias,
    seedWidths: [seedBytes],
    calc,
  };
}
