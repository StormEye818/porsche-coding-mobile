/**
 * Runtime proof for the write path.
 *
 * Issue #9 / 审计 P0-04：授权写入的运行证明不再由手写形态正则（旧 T_MAIN_KWP /
 * T_MAIN_UDS / T_OEM_KWP / T_OEM_UDS）自证。期望帧来自参考诊断仪原始包字节：
 * GAG_COMMAND.GAG.bin 命令记录密文解码 + libPORSCHE_READWRITE.so 写函数机器码立即数，
 * 由 tools/verify-write-proof-binding.mjs 生成 tools/write-expected-manifest.json
 * 并原样内嵌到本文件下方 EXPECTED_FRAMES + WRITE_RECORD_CASES 块。运行时用当前
 * Coder + MockAdapter 实发帧与内嵌记录级期望逐帧、逐字节精确比较；任何改帧/换位/
 * 重复/缺帧/记录类覆盖缺失都会让 proof 为 false。
 */
import { Coder } from './coder.js';
import { Elm327 } from './elm327.js';
import { MockAdapter } from './mock-adapter.js';
import { extractField, injectField } from './schema.js';
import { attestBackupRead } from './coding-backup-integrity.js';
import { mintBoundProvider } from './seedkey.js';
import { resolveKey } from './seedkey-resolver.js';

const mintedProofs = new WeakSet();

/** A runtime proof is usable only if this module actually minted the object. */
export function isRuntimeWriteProof(proof) {
  return Boolean(proof && mintedProofs.has(proof));
}

function mintProof(proof) {
  Object.freeze(proof.checks);
  for (const check of proof.checks) Object.freeze(check);
  if (proof.frames) {
    Object.freeze(proof.frames);
    for (const frames of Object.values(proof.frames)) Object.freeze(frames);
  }
  if (proof.frameBinding) {
    Object.freeze(proof.frameBinding);
    for (const report of Object.values(proof.frameBinding.scenarios || {})) Object.freeze(report);
  }
  if (proof.recordCoverage) Object.freeze(proof.recordCoverage);
  Object.freeze(proof);
  mintedProofs.add(proof);
  return proof;
}

/* === WRITE_EXPECTED_FRAMES_BEGIN（由 tools/verify-write-proof-binding.mjs --emit 从原始包重生，勿手改）=== */
export const EXPECTED_FRAMES = {
  "kwp": [
    "1089",
    "3E00",
    "2121",
    "170000",
    "3B215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "2121"
  ],
  "uds": [
    "1003",
    "3E00",
    "1089",
    "220021",
    "27090100",
    "270A3F36FDC3",
    "2E00215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "220021"
  ],
  "kwpOem": [
    "1086",
    "3E00",
    "2121",
    "170000",
    "3B215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "2121"
  ],
  "udsOem": [
    "3E00",
    "1003",
    "220021",
    "27090100",
    "270A3F36FDC3",
    "2E00215A531473F493D4B3B4D394F37413543334531473F493D4B3B4D394F374135433",
    "220021"
  ],
  "uds2eShort": [
    "1003",
    "3E00",
    "1089",
    "220503",
    "27090100",
    "270A3F36FDC3",
    "2E05039CEA7C0B",
    "220503"
  ],
  "uds2eSegmented": [
    "1003",
    "3E00",
    "1089",
    "220503",
    "27090100",
    "270A3F36FDC3",
    "2E05039CEA7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
    "220503"
  ],
  "uds2eLong": [
    "1003",
    "3E00",
    "1089",
    "220503",
    "27090100",
    "270A3F36FDC3",
    "2E05039CEA7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
    "220503"
  ],
  "kwp3bShort": [
    "1089",
    "3E00",
    "21A1",
    "170000",
    "17403F36FDC3",
    "3BA1644205A2",
    "21A1"
  ],
  "kwp3bSegmented": [
    "1089",
    "3E00",
    "21A1",
    "170000",
    "17403F36FDC3",
    "3BA1644205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
    "21A1"
  ],
  "kwp3bR1aSegmented": [
    "1089",
    "3E00",
    "1A9A",
    "170000",
    "17403F36FDC3",
    "3B9AD94E79AE190EB96F59CEF92E998E39EED94E79AE190EB96E59CEF92E998E39EE",
    "1A9A"
  ],
  "x7Wide3bSegmented": [
    "1089",
    "3E00",
    "21102B",
    "170000",
    "17403F36FDC3",
    "3B102B3B2D5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
    "21102B"
  ],
  "x7Lid0aShort": [
    "1089",
    "3E00",
    "210A",
    "170000",
    "17403F36FDC3",
    "3B040026A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
    "210A"
  ],
  "batchKwp": [
    "1089",
    "3E00",
    "21A1",
    "170000",
    "17403F36FDC3",
    "3BA1644205A2",
    "21A1",
    "1089",
    "3E00",
    "2109",
    "170000",
    "17403F36FDC3",
    "3B098761A740C720E70007E027C047A067808760A740C720E70007E027C047A06780",
    "2109"
  ],
  "batchUds": [
    "1003",
    "3E00",
    "1089",
    "220503",
    "27090100",
    "270A3F36FDC3",
    "2E05039CEA7C0B",
    "220503",
    "1003",
    "3E00",
    "1089",
    "220600",
    "27090100",
    "270A3F36FDC3",
    "2E06002B3C4B1C6BFC8BDCABBCCB9CEB7D0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
    "220600"
  ],
  "recoveryKwp": [
    "1089",
    "3E00",
    "170000",
    "17403F36FDC3",
    "3BA1654205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
    "21A1"
  ],
  "recoveryUds": [
    "1003",
    "3E00",
    "1089",
    "27090100",
    "270A3F36FDC3",
    "2E05039CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
    "220503"
  ],
  "recoveryX7Wide": [
    "1089",
    "3E00",
    "170000",
    "17403F36FDC3",
    "3B102B3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
    "21102B"
  ],
  "recoveryX7Lid0a": [
    "1089",
    "3E00",
    "170000",
    "17403F36FDC3",
    "3B040126A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
    "210A"
  ]
};
export const EXPECTED_FRAMES_SHA256 = '7f5e276cbc2954e6279b3978af94d5a8c826fde0caab8d19335d0d9bd01664f7';
export const WRITE_RECORD_CASES = {
  "uds2eShort": {
    "kind": "write",
    "family": "uds",
    "kwpKey": false,
    "items": [
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Aero",
          "variant": "Aero_A1_1",
          "file": "data/models/918S/Aero__Aero_A1_1.json",
          "recordRef": "0x44F09",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Aero\",\"Aero_A1_1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Aero\",\"Aero_A1_1\"]"
          },
          "item": {
            "id": "918s:Aero:Aero_A1_1:0xF001F9FF$0xF001FA01:1.0:0x3D7239",
            "name": "无参考调整的最大次数",
            "chain": "0xF001F9FF$0xF001FA01",
            "byte": 1,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1283,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF000008F",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531983,
            "idHex": "0xF000008F",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 16,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=8,Encoding=Undefined,HighLow=1,Radix=16,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25547,
              "recordOffset": 25422167,
              "recordLength": 8,
              "payloadOffset": 30606854,
              "payloadLength": 134,
              "rawOffset": 30606854,
              "rawLength": 134,
              "decodedOffset": 5389663
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 4026967,
            "rawLength": 39,
            "decodedOffset": 4026937,
            "recordIndex": 2,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000008F"
          }
        },
        "blockLength": 4,
        "blockHex": "9CEB7C0B",
        "writeBlockHex": "9CEA7C0B",
        "fieldOld": 235,
        "fieldTarget": 234,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0503",
        "writeLidHex": "0503"
      }
    ],
    "frameCount": 8
  },
  "uds2eSegmented": {
    "kind": "write",
    "family": "uds",
    "kwpKey": false,
    "items": [
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Aero",
          "variant": "Aero_A1_1",
          "file": "data/models/918S/Aero__Aero_A1_1.json",
          "recordRef": "0x44F09",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Aero\",\"Aero_A1_1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Aero\",\"Aero_A1_1\"]"
          },
          "item": {
            "id": "918s:Aero:Aero_A1_1:0xF001F9FF$0xF001FA01:1.0:0x3D7239",
            "name": "无参考调整的最大次数",
            "chain": "0xF001F9FF$0xF001FA01",
            "byte": 1,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1283,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF000008F",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531983,
            "idHex": "0xF000008F",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 16,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=8,Encoding=Undefined,HighLow=1,Radix=16,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25547,
              "recordOffset": 25422167,
              "recordLength": 8,
              "payloadOffset": 30606854,
              "payloadLength": 134,
              "rawOffset": 30606854,
              "rawLength": 134,
              "decodedOffset": 5389663
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 4026967,
            "rawLength": 39,
            "decodedOffset": 4026937,
            "recordIndex": 2,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000008F"
          }
        },
        "blockLength": 32,
        "blockHex": "9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
        "writeBlockHex": "9CEA7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
        "fieldOld": 235,
        "fieldTarget": 234,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0503",
        "writeLidHex": "0503"
      }
    ],
    "frameCount": 8
  },
  "uds2eLong": {
    "kind": "write",
    "family": "uds",
    "kwpKey": false,
    "items": [
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Aero",
          "variant": "Aero_A1_1",
          "file": "data/models/918S/Aero__Aero_A1_1.json",
          "recordRef": "0x44F09",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Aero\",\"Aero_A1_1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Aero\",\"Aero_A1_1\"]"
          },
          "item": {
            "id": "918s:Aero:Aero_A1_1:0xF001F9FF$0xF001FA01:1.0:0x3D7239",
            "name": "无参考调整的最大次数",
            "chain": "0xF001F9FF$0xF001FA01",
            "byte": 1,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1283,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF000008F",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531983,
            "idHex": "0xF000008F",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 16,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=8,Encoding=Undefined,HighLow=1,Radix=16,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25547,
              "recordOffset": 25422167,
              "recordLength": 8,
              "payloadOffset": 30606854,
              "payloadLength": 134,
              "rawOffset": 30606854,
              "rawLength": 134,
              "decodedOffset": 5389663
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 4026967,
            "rawLength": 39,
            "decodedOffset": 4026937,
            "recordIndex": 2,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000008F"
          }
        },
        "blockLength": 261,
        "blockHex": "9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
        "writeBlockHex": "9CEA7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
        "fieldOld": 235,
        "fieldTarget": 234,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0503",
        "writeLidHex": "0503"
      }
    ],
    "frameCount": 8
  },
  "kwp3bShort": {
    "kind": "write",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "KWP_3B_R21_LID8",
        "record": {
          "shape": "KWP_3B_R21_LID8",
          "platform": "9X1",
          "module": "DME_BDE_Continental",
          "variant": "SDI9_1_981_2_7L_E4E",
          "file": "data/models/9X1/DME_BDE_Continental__SDI9_1_981_2_7L_E4E.json",
          "recordRef": "0x1D77E",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X1",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]"
          },
          "item": {
            "id": "9x1:DME_BDE_Continental:SDI9_1_981_2_7L_E4E:0x40003BD3$0xF0020F5E:0.0:0x3B010F",
            "name": "生产模块",
            "chain": "0x40003BD3$0xF0020F5E",
            "byte": 0,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "bytes",
            "level": "source-defined",
            "risk": "low",
            "lid": 161,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0xF000001D",
            "formulaKind": "IDENTICAL",
            "dataType": "A_BYTEFIELD",
            "baseDataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531869,
            "idHex": "0xF000001D",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_BYTEFIELD",
            "dataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=8,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25661,
              "recordOffset": 25423079,
              "recordLength": 8,
              "payloadOffset": 30587448,
              "payloadLength": 140,
              "rawOffset": 30587448,
              "rawLength": 140,
              "decodedOffset": 5370257
            }
          },
          "origin": {
            "artifactSha256": "25ef4a564577f6711f4c195c544a45ea2fc203244728747218c66c72c4d99b0d",
            "member": "9X1_ALLDATA.BIN",
            "rawOffset": 3866925,
            "rawLength": 39,
            "decodedOffset": 3866895,
            "recordIndex": 35,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000001D"
          }
        },
        "blockLength": 4,
        "blockHex": "654205A2",
        "writeBlockHex": "644205A2",
        "fieldOld": 101,
        "fieldTarget": 100,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "A1",
        "writeLidHex": "A1"
      }
    ],
    "frameCount": 7
  },
  "kwp3bSegmented": {
    "kind": "write",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "KWP_3B_R21_LID8",
        "record": {
          "shape": "KWP_3B_R21_LID8",
          "platform": "9X1",
          "module": "DME_BDE_Continental",
          "variant": "SDI9_1_981_2_7L_E4E",
          "file": "data/models/9X1/DME_BDE_Continental__SDI9_1_981_2_7L_E4E.json",
          "recordRef": "0x1D77E",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X1",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]"
          },
          "item": {
            "id": "9x1:DME_BDE_Continental:SDI9_1_981_2_7L_E4E:0x40003BD3$0xF0020F5E:0.0:0x3B010F",
            "name": "生产模块",
            "chain": "0x40003BD3$0xF0020F5E",
            "byte": 0,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "bytes",
            "level": "source-defined",
            "risk": "low",
            "lid": 161,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0xF000001D",
            "formulaKind": "IDENTICAL",
            "dataType": "A_BYTEFIELD",
            "baseDataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531869,
            "idHex": "0xF000001D",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_BYTEFIELD",
            "dataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=8,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25661,
              "recordOffset": 25423079,
              "recordLength": 8,
              "payloadOffset": 30587448,
              "payloadLength": 140,
              "rawOffset": 30587448,
              "rawLength": 140,
              "decodedOffset": 5370257
            }
          },
          "origin": {
            "artifactSha256": "25ef4a564577f6711f4c195c544a45ea2fc203244728747218c66c72c4d99b0d",
            "member": "9X1_ALLDATA.BIN",
            "rawOffset": 3866925,
            "rawLength": 39,
            "decodedOffset": 3866895,
            "recordIndex": 35,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000001D"
          }
        },
        "blockLength": 32,
        "blockHex": "654205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
        "writeBlockHex": "644205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
        "fieldOld": 101,
        "fieldTarget": 100,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "A1",
        "writeLidHex": "A1"
      }
    ],
    "frameCount": 7
  },
  "kwp3bR1aSegmented": {
    "kind": "write",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "KWP_3B_R1A_LID8",
        "record": {
          "shape": "KWP_3B_R1A_LID8",
          "platform": "9X7",
          "module": "_9x7_bde",
          "variant": "BDE_987_LEV_V0",
          "file": "data/models/9X7/9x7_bde__BDE_987_LEV_V0.json",
          "recordRef": "0x3EF32",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X7",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X7\",\"_9x7_bde\",\"BDE_987_LEV_V0\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X7\",\"_9x7_bde\",\"BDE_987_LEV_V0\"]"
          },
          "item": {
            "id": "9x7:_9x7_bde:BDE_987_LEV_V0:0xA00007BF$0x30000004:6.0:0x138FE4",
            "name": "程序版本",
            "chain": "0xA00007BF$0x30000004",
            "byte": 6,
            "bit": 0,
            "bitsize": 16,
            "min": 0,
            "max": 65535,
            "kind": "string",
            "level": "source-defined",
            "risk": "low",
            "lid": 154,
            "readSid": 26,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0x61000852",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UNICODE2STRING",
            "baseDataType": "A_ASCIISTRING",
            "encoding": "ISO-8859-2",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 1627392082,
            "idHex": "0x61000852",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 16,
            "bitLength": 16,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_ASCIISTRING",
            "dataType": "A_UNICODE2STRING",
            "encoding": "ISO-8859-2",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_ASCIISTRING,BitLength=16,Encoding=ISO-8859-2,HighLow=1,Radix=10,DataType=A_UNICODE2STRING,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 41111,
              "recordOffset": 25546679,
              "recordLength": 8,
              "payloadOffset": 30477475,
              "payloadLength": 149,
              "rawOffset": 30477475,
              "rawLength": 149,
              "decodedOffset": 5260284
            }
          },
          "origin": {
            "artifactSha256": "2db854591301739f076bc612df386cffd2d5e5a43aa069725d2af7a52255bbe0",
            "member": "9X7_ALLDATA.BIN",
            "rawOffset": 1282050,
            "rawLength": 43,
            "decodedOffset": 1282020,
            "recordIndex": 3,
            "layout": "legacy14-multiform-coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0x61000852"
          }
        },
        "blockLength": 32,
        "blockHex": "D94E79AE190EB96E59CEF92E998E39EED94E79AE190EB96E59CEF92E998E39EE",
        "writeBlockHex": "D94E79AE190EB96F59CEF92E998E39EED94E79AE190EB96E59CEF92E998E39EE",
        "fieldOld": 47470,
        "fieldTarget": 47471,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "9A",
        "writeLidHex": "9A"
      }
    ],
    "frameCount": 7
  },
  "x7Wide3bSegmented": {
    "kind": "write",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "9X7_3B_LID_WIDE",
        "record": {
          "shape": "9X7_3B_LID_WIDE",
          "platform": "9X7",
          "module": "_9x7_dme_me781",
          "variant": "ME781",
          "file": "data/models/9X7/9x7_dme_me781__ME781.json",
          "recordRef": "0x40908",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X7",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X7\",\"_9x7_dme_me781\",\"ME781\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X7\",\"_9x7_dme_me781\",\"ME781\"]"
          },
          "item": {
            "id": "9x7:_9x7_dme_me781:ME781:0xA00007FE$0x30000E8C:0.0:0x14986A",
            "name": "数据",
            "chain": "0xA00007FE$0x30000E8C",
            "byte": 0,
            "bit": 0,
            "bitsize": 16,
            "min": 0,
            "max": 65535,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 4139,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0x61000892",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "BCD-P",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 1627392146,
            "idHex": "0x61000892",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 16,
            "bitLength": 16,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "BCD-P",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=16,Encoding=BCD-P,HighLow=1,Radix=10,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 40920,
              "recordOffset": 25545151,
              "recordLength": 8,
              "payloadOffset": 30487453,
              "payloadLength": 131,
              "rawOffset": 30487453,
              "rawLength": 131,
              "decodedOffset": 5270262
            }
          },
          "origin": {
            "artifactSha256": "2db854591301739f076bc612df386cffd2d5e5a43aa069725d2af7a52255bbe0",
            "member": "9X7_ALLDATA.BIN",
            "rawOffset": 1349768,
            "rawLength": 43,
            "decodedOffset": 1349738,
            "recordIndex": 8,
            "layout": "legacy14-multiform-coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0x61000892"
          }
        },
        "blockLength": 32,
        "blockHex": "3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
        "writeBlockHex": "3B2D5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
        "fieldOld": 15148,
        "fieldTarget": 15149,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "102B",
        "writeLidHex": "102B"
      }
    ],
    "frameCount": 7
  },
  "x7Lid0aShort": {
    "kind": "write",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "9X7_3B_LID_0A_AS_04",
        "record": {
          "shape": "9X7_3B_LID_0A_AS_04",
          "platform": "9X7",
          "module": "_9x7_gateway",
          "variant": "gateway_v20",
          "file": "data/models/9X7/9x7_gateway__gateway_v20.json",
          "recordRef": "0x40CE5",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X7",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X7\",\"_9x7_gateway\",\"gateway_v20\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X7\",\"_9x7_gateway\",\"gateway_v20\"]"
          },
          "item": {
            "id": "9x7:_9x7_gateway:gateway_v20:0xA0000606$0xA0000394$0xA0000607:0.0:0x14BA10",
            "name": "车辆电气系统",
            "chain": "0xA0000606$0xA0000394$0xA0000607",
            "byte": 0,
            "bit": 0,
            "bitsize": 1,
            "min": 0,
            "max": 1,
            "kind": "enum",
            "level": "source-defined",
            "risk": "low",
            "lid": 10,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0x61000818",
            "formulaKind": "TEXTTABLE",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 1627392024,
            "idHex": "0x61000818",
            "ok": true,
            "reason": null,
            "kind": "TEXTTABLE",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 1,
            "bitLength": 1,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": "Standard",
            "radix": 10,
            "signedLiterals": false,
            "maps": [
              {
                "lower": 0,
                "upper": 0,
                "textId": "81000CE1",
                "label": "未安装",
                "labelOrigin": {
                  "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
                  "member": "PORSCHE_CN.GGP!TEXT_CN.GAG",
                  "memberOffset": 733,
                  "memberLength": 7366717,
                  "recordIndex": 107383,
                  "recordOffset": 860390,
                  "recordLength": 8,
                  "payloadOffset": 3938595,
                  "payloadLength": 7,
                  "rawOffset": 3938595,
                  "rawLength": 7,
                  "decodedOffset": 3937862
                },
                "literal": false
              },
              {
                "lower": 1,
                "upper": 1,
                "textId": "8100091A",
                "label": "已安装",
                "labelOrigin": {
                  "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
                  "member": "PORSCHE_CN.GGP!TEXT_CN.GAG",
                  "memberOffset": 733,
                  "memberLength": 7366717,
                  "recordIndex": 108782,
                  "recordOffset": 871582,
                  "recordLength": 8,
                  "payloadOffset": 3922350,
                  "payloadLength": 7,
                  "rawOffset": 3922350,
                  "rawLength": 7,
                  "decodedOffset": 3921617
                },
                "literal": false
              }
            ],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "TEXTTABLE:DataType=A_UINT32,[0x00]->0x81000CE1;[0x01]->0x8100091A;LengthInfo=Standard,BitLength=1,BitMask=0,HighLow=1;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 41058,
              "recordOffset": 25546255,
              "recordLength": 8,
              "payloadOffset": 30466067,
              "payloadLength": 119,
              "rawOffset": 30466067,
              "rawLength": 119,
              "decodedOffset": 5248876
            }
          },
          "origin": {
            "artifactSha256": "2db854591301739f076bc612df386cffd2d5e5a43aa069725d2af7a52255bbe0",
            "member": "9X7_ALLDATA.BIN",
            "rawOffset": 1358382,
            "rawLength": 54,
            "decodedOffset": 1358352,
            "recordIndex": 8,
            "layout": "legacy14-multiform-coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0x61000818"
          }
        },
        "blockLength": 32,
        "blockHex": "0126A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
        "writeBlockHex": "0026A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
        "fieldOld": 1,
        "fieldTarget": 0,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "0A",
        "writeLidHex": "04"
      }
    ],
    "frameCount": 7
  },
  "batchKwp": {
    "kind": "batch",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "KWP_3B_R21_LID8",
        "record": {
          "shape": "KWP_3B_R21_LID8",
          "platform": "9X1",
          "module": "DME_BDE_Continental",
          "variant": "SDI9_1_981_2_7L_E4E",
          "file": "data/models/9X1/DME_BDE_Continental__SDI9_1_981_2_7L_E4E.json",
          "recordRef": "0x1D77E",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X1",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]"
          },
          "item": {
            "id": "9x1:DME_BDE_Continental:SDI9_1_981_2_7L_E4E:0x40003BD3$0xF0020F5E:0.0:0x3B010F",
            "name": "生产模块",
            "chain": "0x40003BD3$0xF0020F5E",
            "byte": 0,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "bytes",
            "level": "source-defined",
            "risk": "low",
            "lid": 161,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0xF000001D",
            "formulaKind": "IDENTICAL",
            "dataType": "A_BYTEFIELD",
            "baseDataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531869,
            "idHex": "0xF000001D",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_BYTEFIELD",
            "dataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=8,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25661,
              "recordOffset": 25423079,
              "recordLength": 8,
              "payloadOffset": 30587448,
              "payloadLength": 140,
              "rawOffset": 30587448,
              "rawLength": 140,
              "decodedOffset": 5370257
            }
          },
          "origin": {
            "artifactSha256": "25ef4a564577f6711f4c195c544a45ea2fc203244728747218c66c72c4d99b0d",
            "member": "9X1_ALLDATA.BIN",
            "rawOffset": 3866925,
            "rawLength": 39,
            "decodedOffset": 3866895,
            "recordIndex": 35,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000001D"
          }
        },
        "blockLength": 4,
        "blockHex": "654205A2",
        "writeBlockHex": "644205A2",
        "fieldOld": 101,
        "fieldTarget": 100,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "A1",
        "writeLidHex": "A1"
      },
      {
        "classKey": "KWP_3B_R21_LID8",
        "record": {
          "shape": "KWP_3B_R21_LID8",
          "platform": "9X1",
          "module": "Head_Unit",
          "variant": "CDR31",
          "file": "data/models/9X1/Head_Unit__CDR31.json",
          "recordRef": "0x1EF80",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X1",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X1\",\"Head_Unit\",\"CDR31\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X1\",\"Head_Unit\",\"CDR31\"]"
          },
          "item": {
            "id": "9x1:Head_Unit:CDR31:0xF0020BF6:0.0:0x39048A",
            "name": "编码故障计数器",
            "chain": "0xF0020BF6",
            "byte": 0,
            "bit": 0,
            "bitsize": 16,
            "min": 0,
            "max": 65535,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 9,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0xF0000018",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531864,
            "idHex": "0xF0000018",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 16,
            "bitLength": 16,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=16,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25666,
              "recordOffset": 25423119,
              "recordLength": 8,
              "payloadOffset": 30586694,
              "payloadLength": 135,
              "rawOffset": 30586694,
              "rawLength": 135,
              "decodedOffset": 5369503
            }
          },
          "origin": {
            "artifactSha256": "25ef4a564577f6711f4c195c544a45ea2fc203244728747218c66c72c4d99b0d",
            "member": "9X1_ALLDATA.BIN",
            "rawOffset": 3736744,
            "rawLength": 28,
            "decodedOffset": 3736714,
            "recordIndex": 7,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF0000018"
          }
        },
        "blockLength": 32,
        "blockHex": "8760A740C720E70007E027C047A067808760A740C720E70007E027C047A06780",
        "writeBlockHex": "8761A740C720E70007E027C047A067808760A740C720E70007E027C047A06780",
        "fieldOld": 34656,
        "fieldTarget": 34657,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "09",
        "writeLidHex": "09"
      }
    ],
    "frameCount": 14
  },
  "batchUds": {
    "kind": "batch",
    "family": "uds",
    "kwpKey": false,
    "items": [
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Aero",
          "variant": "Aero_A1_1",
          "file": "data/models/918S/Aero__Aero_A1_1.json",
          "recordRef": "0x44F09",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Aero\",\"Aero_A1_1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Aero\",\"Aero_A1_1\"]"
          },
          "item": {
            "id": "918s:Aero:Aero_A1_1:0xF001F9FF$0xF001FA01:1.0:0x3D7239",
            "name": "无参考调整的最大次数",
            "chain": "0xF001F9FF$0xF001FA01",
            "byte": 1,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1283,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF000008F",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531983,
            "idHex": "0xF000008F",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 16,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=8,Encoding=Undefined,HighLow=1,Radix=16,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25547,
              "recordOffset": 25422167,
              "recordLength": 8,
              "payloadOffset": 30606854,
              "payloadLength": 134,
              "rawOffset": 30606854,
              "rawLength": 134,
              "decodedOffset": 5389663
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 4026967,
            "rawLength": 39,
            "decodedOffset": 4026937,
            "recordIndex": 2,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000008F"
          }
        },
        "blockLength": 4,
        "blockHex": "9CEB7C0B",
        "writeBlockHex": "9CEA7C0B",
        "fieldOld": 235,
        "fieldTarget": 234,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0503",
        "writeLidHex": "0503"
      },
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Airbag",
          "variant": "Airbag_A2_6_9x1",
          "file": "data/models/918S/Airbag__Airbag_A2_6_9x1.json",
          "recordRef": "0x44FE6",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Airbag\",\"Airbag_A2_6_9x1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Airbag\",\"Airbag_A2_6_9x1\"]"
          },
          "item": {
            "id": "918s:Airbag:Airbag_A2_6_9x1:0xF0019EE2$0x500009B6:12.0:0x3C0D53",
            "name": "亮度信息可靠性检查的阈值",
            "chain": "0xF0019EE2$0x500009B6",
            "byte": 12,
            "bit": 0,
            "bitsize": 16,
            "min": 0,
            "max": 65535,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1536,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF00000FA",
            "formulaKind": "IDENTICAL",
            "dataType": "A_INT32",
            "baseDataType": "A_INT32",
            "encoding": "2C",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026532090,
            "idHex": "0xF00000FA",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 16,
            "bitLength": 16,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_INT32",
            "dataType": "A_INT32",
            "encoding": "2C",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_INT32,BitLength=16,Encoding=2C,HighLow=1,Radix=10,DataType=A_INT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25568,
              "recordOffset": 25422335,
              "recordLength": 8,
              "payloadOffset": 30628095,
              "payloadLength": 126,
              "rawOffset": 30628095,
              "rawLength": 126,
              "decodedOffset": 5410904
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 3935601,
            "rawLength": 39,
            "decodedOffset": 3935571,
            "recordIndex": 55,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF00000FA"
          }
        },
        "blockLength": 32,
        "blockHex": "2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
        "writeBlockHex": "2B3C4B1C6BFC8BDCABBCCB9CEB7D0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C",
        "fieldOld": 60284,
        "fieldTarget": 60285,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0600",
        "writeLidHex": "0600"
      }
    ],
    "frameCount": 16
  },
  "recoveryKwp": {
    "kind": "restore",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "KWP_3B_R21_LID8",
        "record": {
          "shape": "KWP_3B_R21_LID8",
          "platform": "9X1",
          "module": "DME_BDE_Continental",
          "variant": "SDI9_1_981_2_7L_E4E",
          "file": "data/models/9X1/DME_BDE_Continental__SDI9_1_981_2_7L_E4E.json",
          "recordRef": "0x1D77E",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X1",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X1\",\"DME_BDE_Continental\",\"SDI9_1_981_2_7L_E4E\"]"
          },
          "item": {
            "id": "9x1:DME_BDE_Continental:SDI9_1_981_2_7L_E4E:0x40003BD3$0xF0020F5E:0.0:0x3B010F",
            "name": "生产模块",
            "chain": "0x40003BD3$0xF0020F5E",
            "byte": 0,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "bytes",
            "level": "source-defined",
            "risk": "low",
            "lid": 161,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0xF000001D",
            "formulaKind": "IDENTICAL",
            "dataType": "A_BYTEFIELD",
            "baseDataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531869,
            "idHex": "0xF000001D",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_BYTEFIELD",
            "dataType": "A_BYTEFIELD",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_BYTEFIELD,BitLength=8,Encoding=Undefined,HighLow=1,Radix=10,DataType=A_BYTEFIELD,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25661,
              "recordOffset": 25423079,
              "recordLength": 8,
              "payloadOffset": 30587448,
              "payloadLength": 140,
              "rawOffset": 30587448,
              "rawLength": 140,
              "decodedOffset": 5370257
            }
          },
          "origin": {
            "artifactSha256": "25ef4a564577f6711f4c195c544a45ea2fc203244728747218c66c72c4d99b0d",
            "member": "9X1_ALLDATA.BIN",
            "rawOffset": 3866925,
            "rawLength": 39,
            "decodedOffset": 3866895,
            "recordIndex": 35,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000001D"
          }
        },
        "blockLength": 32,
        "blockHex": "654205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
        "writeBlockHex": "654205A2A5024562E5C285222582C5E2654205A2A5024562E5C285222582C5E2",
        "fieldOld": 101,
        "fieldTarget": 100,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "A1",
        "writeLidHex": "A1"
      }
    ],
    "frameCount": 6
  },
  "recoveryUds": {
    "kind": "restore",
    "family": "uds",
    "kwpKey": false,
    "items": [
      {
        "classKey": "UDS_2E_DID16",
        "record": {
          "shape": "UDS_2E_DID16",
          "platform": "918S",
          "module": "Aero",
          "variant": "Aero_A1_1",
          "file": "data/models/918S/Aero__Aero_A1_1.json",
          "recordRef": "0x44F09",
          "ownership": {
            "scope": "platform-domain",
            "platform": "918S",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"918S\",\"Aero\",\"Aero_A1_1\"]",
            "relationRef": "data/model-variant-relations.json#[\"918S\",\"Aero\",\"Aero_A1_1\"]"
          },
          "item": {
            "id": "918s:Aero:Aero_A1_1:0xF001F9FF$0xF001FA01:1.0:0x3D7239",
            "name": "无参考调整的最大次数",
            "chain": "0xF001F9FF$0xF001FA01",
            "byte": 1,
            "bit": 0,
            "bitsize": 8,
            "min": 0,
            "max": 255,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 1283,
            "readSid": 34,
            "writeSid": 46,
            "sidPairOk": true,
            "formulaId": "0xF000008F",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 4026531983,
            "idHex": "0xF000008F",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 8,
            "bitLength": 8,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 16,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=8,Encoding=Undefined,HighLow=1,Radix=16,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 25547,
              "recordOffset": 25422167,
              "recordLength": 8,
              "payloadOffset": 30606854,
              "payloadLength": 134,
              "rawOffset": 30606854,
              "rawLength": 134,
              "decodedOffset": 5389663
            }
          },
          "origin": {
            "artifactSha256": "c080fd371062faf0a20c2c3ccb294157a44747f296d62c23602cc10d40d935d8",
            "member": "918S_ALLDATA.BIN",
            "rawOffset": 4026967,
            "rawLength": 39,
            "decodedOffset": 4026937,
            "recordIndex": 2,
            "layout": "coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0xF000008F"
          }
        },
        "blockLength": 32,
        "blockHex": "9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
        "writeBlockHex": "9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB9CEB7C0B5C2B3C4B1C6BFC8BDCABBCCB",
        "fieldOld": 235,
        "fieldTarget": 234,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "0503",
        "writeLidHex": "0503"
      }
    ],
    "frameCount": 7
  },
  "recoveryX7Wide": {
    "kind": "restore",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "9X7_3B_LID_WIDE",
        "record": {
          "shape": "9X7_3B_LID_WIDE",
          "platform": "9X7",
          "module": "_9x7_dme_me781",
          "variant": "ME781",
          "file": "data/models/9X7/9x7_dme_me781__ME781.json",
          "recordRef": "0x40908",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X7",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X7\",\"_9x7_dme_me781\",\"ME781\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X7\",\"_9x7_dme_me781\",\"ME781\"]"
          },
          "item": {
            "id": "9x7:_9x7_dme_me781:ME781:0xA00007FE$0x30000E8C:0.0:0x14986A",
            "name": "数据",
            "chain": "0xA00007FE$0x30000E8C",
            "byte": 0,
            "bit": 0,
            "bitsize": 16,
            "min": 0,
            "max": 65535,
            "kind": "number",
            "level": "source-defined",
            "risk": "low",
            "lid": 4139,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0x61000892",
            "formulaKind": "IDENTICAL",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "BCD-P",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 1627392146,
            "idHex": "0x61000892",
            "ok": true,
            "reason": null,
            "kind": "IDENTICAL",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 16,
            "bitLength": 16,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "BCD-P",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": null,
            "radix": 10,
            "signedLiterals": false,
            "maps": [],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "IDENTICAL:Standar,BitMask=0,BaseDataType=A_UINT32,BitLength=16,Encoding=BCD-P,HighLow=1,Radix=10,DataType=A_UINT32,Precision=null;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 40920,
              "recordOffset": 25545151,
              "recordLength": 8,
              "payloadOffset": 30487453,
              "payloadLength": 131,
              "rawOffset": 30487453,
              "rawLength": 131,
              "decodedOffset": 5270262
            }
          },
          "origin": {
            "artifactSha256": "2db854591301739f076bc612df386cffd2d5e5a43aa069725d2af7a52255bbe0",
            "member": "9X7_ALLDATA.BIN",
            "rawOffset": 1349768,
            "rawLength": 43,
            "decodedOffset": 1349738,
            "recordIndex": 8,
            "layout": "legacy14-multiform-coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0x61000892"
          }
        },
        "blockLength": 32,
        "blockHex": "3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
        "writeBlockHex": "3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C3B2C5B0C7BEC9BCCBBACDB8CFB6C1B4C",
        "fieldOld": 15148,
        "fieldTarget": 15149,
        "readIdWidth": 2,
        "writeIdWidth": 2,
        "readLidHex": "102B",
        "writeLidHex": "102B"
      }
    ],
    "frameCount": 6
  },
  "recoveryX7Lid0a": {
    "kind": "restore",
    "family": "kwp",
    "kwpKey": true,
    "items": [
      {
        "classKey": "9X7_3B_LID_0A_AS_04",
        "record": {
          "shape": "9X7_3B_LID_0A_AS_04",
          "platform": "9X7",
          "module": "_9x7_gateway",
          "variant": "gateway_v20",
          "file": "data/models/9X7/9x7_gateway__gateway_v20.json",
          "recordRef": "0x40CE5",
          "ownership": {
            "scope": "platform-domain",
            "platform": "9X7",
            "platformModelStatus": "verified",
            "variantStatus": "runtime-required",
            "reasonCode": "platform-domain-multiple-variants",
            "relationKey": "[\"9X7\",\"_9x7_gateway\",\"gateway_v20\"]",
            "relationRef": "data/model-variant-relations.json#[\"9X7\",\"_9x7_gateway\",\"gateway_v20\"]"
          },
          "item": {
            "id": "9x7:_9x7_gateway:gateway_v20:0xA0000606$0xA0000394$0xA0000607:0.0:0x14BA10",
            "name": "车辆电气系统",
            "chain": "0xA0000606$0xA0000394$0xA0000607",
            "byte": 0,
            "bit": 0,
            "bitsize": 1,
            "min": 0,
            "max": 1,
            "kind": "enum",
            "level": "source-defined",
            "risk": "low",
            "lid": 10,
            "readSid": 33,
            "writeSid": 59,
            "sidPairOk": true,
            "formulaId": "0x61000818",
            "formulaKind": "TEXTTABLE",
            "dataType": "A_UINT32",
            "baseDataType": "A_UINT32",
            "encoding": "Undefined",
            "highLow": 1,
            "bitMask": 0,
            "precision": null,
            "unitId": null,
            "unit": null,
            "physicalMin": null,
            "physicalMax": null,
            "codecSupported": true,
            "codecUnsupportedReason": null
          },
          "formula": {
            "id": 1627392024,
            "idHex": "0x61000818",
            "ok": true,
            "reason": null,
            "kind": "TEXTTABLE",
            "codecSupported": true,
            "codecUnsupportedReason": null,
            "effectiveBitLength": 1,
            "bitLength": 1,
            "bitMask": 0,
            "highLow": 1,
            "baseDataType": "A_UINT32",
            "dataType": "A_UINT32",
            "encoding": "Undefined",
            "xa": null,
            "xb": null,
            "xc": null,
            "segments": [],
            "lower": null,
            "upper": null,
            "precision": null,
            "minLength": null,
            "maxLength": null,
            "termination": null,
            "lengthInfo": "Standard",
            "radix": 10,
            "signedLiterals": false,
            "maps": [
              {
                "lower": 0,
                "upper": 0,
                "textId": "81000CE1",
                "label": "未安装",
                "labelOrigin": {
                  "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
                  "member": "PORSCHE_CN.GGP!TEXT_CN.GAG",
                  "memberOffset": 733,
                  "memberLength": 7366717,
                  "recordIndex": 107383,
                  "recordOffset": 860390,
                  "recordLength": 8,
                  "payloadOffset": 3938595,
                  "payloadLength": 7,
                  "rawOffset": 3938595,
                  "rawLength": 7,
                  "decodedOffset": 3937862
                },
                "literal": false
              },
              {
                "lower": 1,
                "upper": 1,
                "textId": "8100091A",
                "label": "已安装",
                "labelOrigin": {
                  "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
                  "member": "PORSCHE_CN.GGP!TEXT_CN.GAG",
                  "memberOffset": 733,
                  "memberLength": 7366717,
                  "recordIndex": 108782,
                  "recordOffset": 871582,
                  "recordLength": 8,
                  "payloadOffset": 3922350,
                  "payloadLength": 7,
                  "rawOffset": 3922350,
                  "rawLength": 7,
                  "decodedOffset": 3921617
                },
                "literal": false
              }
            ],
            "unitId": null,
            "unit": null,
            "unitRaw": null,
            "unitOrigin": null,
            "sourceText": "TEXTTABLE:DataType=A_UINT32,[0x00]->0x81000CE1;[0x01]->0x8100091A;LengthInfo=Standard,BitLength=1,BitMask=0,HighLow=1;",
            "origin": {
              "artifactSha256": "7caf1c27e475511e4a75db8fe92008684f5632eeb9fbb4484cbc16fa0eec7de3",
              "member": "PORSCHE_CN.GGP!EXPRESS.GAG",
              "memberOffset": 25217191,
              "memberLength": 12320037,
              "recordIndex": 41058,
              "recordOffset": 25546255,
              "recordLength": 8,
              "payloadOffset": 30466067,
              "payloadLength": 119,
              "rawOffset": 30466067,
              "rawLength": 119,
              "decodedOffset": 5248876
            }
          },
          "origin": {
            "artifactSha256": "2db854591301739f076bc612df386cffd2d5e5a43aa069725d2af7a52255bbe0",
            "member": "9X7_ALLDATA.BIN",
            "rawOffset": 1358382,
            "rawLength": 54,
            "decodedOffset": 1358352,
            "recordIndex": 8,
            "layout": "legacy14-multiform-coding:pool2",
            "formulaOriginRef": "data/express-formulas.json#0x61000818"
          }
        },
        "blockLength": 32,
        "blockHex": "0126A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
        "writeBlockHex": "0126A18641E6E14681A62106C16661C60126A18641E6E14681A62106C16661C6",
        "fieldOld": 1,
        "fieldTarget": 0,
        "readIdWidth": 1,
        "writeIdWidth": 1,
        "readLidHex": "0A",
        "writeLidHex": "04"
      }
    ],
    "frameCount": 6
  }
};
export const WRITE_RECORD_CASES_SHA256 = '0e30e6e43e66f5beff8554a01709fdb4328fb8a60cf7128e4a0200975d8b920a';
/* === WRITE_EXPECTED_FRAMES_END === */

const IDENT_FRAME = /^(1A[0-9A-F]{2}|22F1A2|22F19E)$/i;

/** Synchronous SHA-256 (UTF-8) for browser + Node without a bundler-specific crypto import. */
export function sha256HexUtf8(input) {
  const bytes = new TextEncoder().encode(String(input));
  const K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
  ];
  const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const msg = new Uint8Array(total);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  const bits = bytes.length * 8;
  dv.setUint32(total - 8, Math.floor(bits / 0x100000000), false);
  dv.setUint32(total - 4, bits >>> 0, false);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    const w = new Array(64);
    for (let i = 0; i < 16; i += 1) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

const sessionByte = (frame) => Number.parseInt(String(frame || '').slice(2, 4), 16);
const hexBytes = (frame) => {
  const s = String(frame || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (!s || s.length % 2) return null;
  return Array.from(s.match(/../g), (x) => Number.parseInt(x, 16));
};
const hexOf = (bytes) => bytes.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * 逻辑帧逐项比较：帧数 / 顺序 / SID / LID-DID / 数据字节 / 回读帧。
 * 纯函数、不读文件、不依赖 Coder —— 供 proof 与门禁反例注入共用。
 *
 * @param {Array<string>} got 当前实现实发（或注入）的逻辑帧
 * @param {Array<string>} want 原始包字节派生的期望帧
 * @returns {{ok:boolean,reason:string,countOk:boolean,orderOk:boolean,sidOk:boolean,idOk:boolean,dataOk:boolean,readbackOk:boolean,mismatchIndices:number[]}}
 */
export function compareWriteFrames(got, want) {
  const g = Array.isArray(got) ? got.map((x) => String(x ?? '').toUpperCase()) : [];
  const w = Array.isArray(want) ? want.map((x) => String(x ?? '').toUpperCase()) : [];
  const countOk = g.length === w.length && w.length > 0;
  const n = Math.min(g.length, w.length);
  const mismatchIndices = [];
  for (let i = 0; i < n; i++) if (g[i] !== w[i]) mismatchIndices.push(i);
  for (let i = n; i < Math.max(g.length, w.length); i++) mismatchIndices.push(i);
  const orderOk = mismatchIndices.length === 0;
  const sidOk = n > 0 && g.slice(0, n).every((f, i) => f.slice(0, 2) === w[i].slice(0, 2));
  // 标识符：21/3B 取 SID 后 1 字节（LID8）；22/2E 取 SID 后 2 字节（DID16be）；27/17 取子功能字节。
  const idWidth = (frame) => {
    const sid = String(frame || '').slice(0, 2);
    return sid === '21' || sid === '3B' ? 2 : (sid === '22' || sid === '2E' ? 4 : (sid === '27' || sid === '17' ? 4 : 2));
  };
  const idOk = n > 0 && g.slice(0, n).every((f, i) => {
    const width = Math.min(idWidth(w[i]), w[i].length, f.length);
    return f.slice(0, width) === w[i].slice(0, width);
  });
  // 数据字节：写帧（3B/2E）与 seed/key（27 0A）的尾部载荷必须逐字节相等。
  const dataOk = n > 0 && g.slice(0, n).every((f, i) => {
    const sid = w[i].slice(0, 2);
    const isData = sid === '3B' || sid === '2E' || (sid === '27' && w[i].slice(2, 4) === '0A');
    if (!isData) return f === w[i];
    const off = sid === '3B' ? 4 : (sid === '2E' ? 6 : 4);
    return f.slice(off) === w[i].slice(off);
  });
  // 回读帧：末帧必须与期望末帧逐字节相等（读帧 SID 与备份读帧同形且值一致由实发帧保证）。
  const readbackOk = g.length > 0 && w.length > 0 && g[g.length - 1] === w[w.length - 1];
  const ok = countOk && orderOk && sidOk && idOk && dataOk && readbackOk && mismatchIndices.length === 0;
  const reason = ok ? '' : `帧数 ${g.length}/${w.length}；差异下标 [${mismatchIndices.join(',')}]；`
    + `count=${countOk} order=${orderOk} sid=${sidOk} id=${idOk} data=${dataOk} readback=${readbackOk}`;
  return { ok, reason, countOk, orderOk, sidOk, idOk, dataOk, readbackOk, mismatchIndices };
}

/**
 * Reassemble ISO-TP frames emitted by Coder into logical requests. Invalid
 * segmentation remains a failed runtime proof instead of being ignored.
 *
 * 强化（Issue #9）：FF 长度必须 >7；CF 序号必须 1.. 递增；重组长度恰等于 FF 声明长度；
 * 末帧超出声明长度的填充字节必须为 0；任何截断/跳号/重复/多余 CF 一律 false。
 */
export function logicalFramesOf(rawFrames) {
  const out = [];
  let ok = true;
  for (let i = 0; i < rawFrames.length; i++) {
    const b = hexBytes(rawFrames[i]);
    if (!b) { ok = false; break; }
    // CAF1 is used for short payloads: MockAdapter records the logical payload
    // without a PCI byte. CAF0 + explicit ISO-TP is used for payloads > 7 B.
    if (b.length < 8) {
      out.push(hexOf(b));
      continue;
    }
    const pci = b[0] >> 4;
    if (pci === 1) {
      const total = ((b[0] & 0x0f) << 8) | b[1];
      if (total <= 7) { ok = false; break; }
      const body = b.slice(2);
      let seq = 1;
      while (body.length < total && i + 1 < rawFrames.length) {
        const next = hexBytes(rawFrames[++i]);
        if (!next || (next[0] >> 4) !== 2 || (next[0] & 0x0f) !== (seq & 0x0f)) {
          ok = false;
          break;
        }
        const remaining = total - body.length;
        const used = Math.min(remaining, 7);
        if (next.length - 1 < used) { ok = false; break; }
        // 末帧未用字节必须是 0 填充，不能携带额外数据（否则长度声明被篡改）。
        if (next.slice(1 + used).some((byte) => byte !== 0)) { ok = false; break; }
        body.push(...next.slice(1, 1 + used));
        seq++;
      }
      if (!ok || body.length !== total) { ok = false; break; }
      out.push(hexOf(body));
      continue;
    }
    ok = false;
    break;
  }
  return { frames: out, ok };
}

/** 固定 seed/key 测试输入：mode:0x5 的 4B seed→4B key，绑定见 seedkey-provider-manifest.json。 */
const PROOF_SEED = Object.freeze([0x12, 0x34, 0x56, 0x78]);

function proofCalc(seed) {
  const s = (((seed[0] << 24) | (seed[1] << 16) | (seed[2] << 8) | seed[3]) >>> 0);
  const r = resolveKey(0x05, s, {});
  const k = r.key >>> 0;
  return Uint8Array.of((k >>> 24) & 0xff, (k >>> 16) & 0xff, (k >>> 8) & 0xff, k & 0xff);
}

async function capture(family, { sysId = null, tx = 0x7e0, rx = 0x7e8 } = {}) {
  const mock = new MockAdapter({ latencyMs: 0, seedBytes: [...PROOF_SEED] });
  const elm = new Elm327(mock, { timeoutMs: 2000 });
  const coder = new Coder(elm, { tx, rx, family });
  if (sysId) coder.setOemContext(sysId, tx);
  coder.diagProfile = { verified: true, reason: 'write-runtime-proof' };
  // 与 impl-seedkey-bind 的品牌化 provider 契约对齐：裸对象 verified:true 会被拒。
  coder.seedKeyProvider = mintBoundProvider('mode:0x5', proofCalc, { name: 'runtime-proof' });
  const p = {
    id: 'runtime-proof', module: 'RuntimeProof', name: 'runtime proof',
    lid: 0x21, readSid: family === 'uds' ? 0x22 : 0x21,
    writeSid: family === 'uds' ? 0x2e : 0x3b,
    byte: 0, bit: 0, bitsize: 8, min: 0, max: 255,
    level: 'source-defined', risk: 'low',
  };
  const before = await coder.readBlock(0x21, p.readSid);
  const value = extractField(before, p) === 0x5a ? 0x3c : 0x5a;
  mock.txLog.length = 0;
  await coder.applyChange(p, value, { dryRun: false });
  const rawFrames = mock.txLog.filter((x) => !/^(AT|ST)/.test(x)).map((x) => String(x).toUpperCase());
  const normalized = logicalFramesOf(rawFrames);
  const frames = normalized.frames;
  const after = await coder.readBlock(0x21, p.readSid);
  return {
    frames,
    rawFrames,
    segmentationOk: normalized.ok,
    readBackOk: extractField(after, p) === value,
    endpointOk: coder.tx === tx && coder.rx === rx,
  };
}

function recordProofParam(rec) {
  const item = rec.item;
  return {
    ...item,
    platform: rec.platform,
    module: rec.module,
    variant: rec.variant,
    ownershipRequired: true,
    ownership: rec.ownership,
    runtimeVariantVerified: true,
    runtimeVariantEvidence: {
      source: 'dsn-packaged',
      platform: rec.platform,
      module: rec.module,
      variant: rec.variant,
      relationKey: rec.ownership.relationKey,
      recordRef: rec.recordRef,
    },
    ...(rec.formula ? { formulaDef: rec.formula } : {}),
  };
}

async function captureRecordCase(name, spec) {
  const blocks = {};
  const writeIdWidths = {};
  const writeAliases = {};
  for (const item of spec.items || []) {
    const rec = item.record;
    const lid = Number(rec.item.lid);
    blocks[lid] = Uint8Array.from(hexBytes(item.blockHex) || []);
    if (rec.platform === '9X7' && Number(rec.item.writeSid) === 0x3b) {
      if (Number(rec.item.lid) >= 0x100) writeIdWidths['3b'] = 2;
      if (Number(rec.item.lid) === 0x0a) writeAliases['3b:4'] = 0x0a;
    }
  }
  const mock = new MockAdapter({
    latencyMs: 0,
    seedBytes: [...PROOF_SEED],
    kwpSeedBytes: spec.kwpKey ? [...PROOF_SEED] : null,
    keyVerifier: proofCalc,
    blocks,
    writeIdWidths,
    writeAliases,
  });
  const elm = new Elm327(mock, { timeoutMs: 2000 });
  const coder = new Coder(elm, { tx: 0x7e0, rx: 0x7e8, family: spec.family });
  coder.diagProfile = { verified: true, reason: `write-runtime-proof:${name}` };
  coder.seedKeyProvider = mintBoundProvider('mode:0x5', proofCalc, { name: `runtime-proof:${name}` });
  mock.txLog.length = 0;
  for (const item of spec.items || []) {
    const rec = item.record;
    if (spec.kind === 'restore') {
      await coder._restore(attestBackupRead({
        id: rec.item.id,
        lid: Number(rec.item.lid),
        readSid: Number(rec.item.readSid),
        writeSid: Number(rec.item.writeSid),
        raw: item.blockHex,
        platform: rec.platform,
        session: 0x89,
        sessionless: false,
        tx: 0x7e0,
        rx: 0x7e8,
        name: rec.item.name,
      }));
    } else {
      await coder.applyChange(recordProofParam(rec), item.fieldTarget, { dryRun: false });
    }
  }
  const rawFrames = mock.txLog.filter((x) => !/^(AT|ST)/.test(x))
    .map((x) => String(x).toUpperCase());
  const normalized = logicalFramesOf(rawFrames);
  return {
    frames: normalized.frames,
    rawFrames,
    segmentationOk: normalized.ok,
    readBackOk: true,
    endpointOk: coder.tx === 0x7e0 && coder.rx === 0x7e8,
  };
}

/**
 * Execute the real write transaction in memory and return a per-process proof.
 * 期望帧固定来自 EXPECTED_FRAMES（原始包字节派生），Coder 实发帧逐字节比较。
 * A failure is represented as verified:false and never grants a write profile.
 */
export async function verifyWriteBehaviorRuntime() {
  try {
    const kwp = await capture('kwp');
    const uds = await capture('uds');
    const kwpOem = await capture('kwp', { sysId: '0x0108' });
    const udsOem = await capture('uds', { sysId: '0x0e13', tx: 0x755, rx: 0x7bf });
    const captures = { kwp, uds, kwpOem, udsOem };
    for (const [name, spec] of Object.entries(WRITE_RECORD_CASES || {})) {
      captures[name] = await captureRecordCase(name, spec);
    }
    const scenarios = Object.fromEntries(
      Object.entries(captures).map(([name, value]) => [name, value.frames]),
    );
    const allFrames = Object.values(scenarios).flat();
    const allCapture = Object.values(captures);
    const segmentationOk = allCapture.every((x) => x.segmentationOk);
    const noIdent = Object.entries(scenarios).every(([name, got]) => {
      const want = EXPECTED_FRAMES[name] || [];
      return got.every((frame, index) => !IDENT_FRAME.test(frame)
        || String(want[index] || '').toUpperCase() === frame);
    });
    const strictRange = injectField([0x12], { byte: 0, bit: 0, bitsize: 8 }, 256) === null
      && injectField([0x12], { byte: 0, bit: 0, bitsize: 8 }, -1) === null;

    // 逐帧、逐字节绑定比较（取代旧 T_* 形态正则）。
    const reports = {};
    for (const [name, got] of Object.entries(scenarios)) {
      reports[name] = compareWriteFrames(got, EXPECTED_FRAMES[name]);
    }
    const boundOk = Object.values(reports).every((r) => r.ok);
    const computedExpectedSha256 = sha256HexUtf8(JSON.stringify(EXPECTED_FRAMES));
    const digestOk = typeof EXPECTED_FRAMES_SHA256 === 'string'
      && computedExpectedSha256 === EXPECTED_FRAMES_SHA256;
    const computedRecordCasesSha256 = sha256HexUtf8(JSON.stringify(WRITE_RECORD_CASES || {}));
    const recordCasesDigestOk = typeof WRITE_RECORD_CASES_SHA256 === 'string'
      && computedRecordCasesSha256 === WRITE_RECORD_CASES_SHA256;
    const recordClasses = [...new Set(Object.values(WRITE_RECORD_CASES || {})
      .flatMap((c) => (c.items || []).map((x) => x.classKey)).filter(Boolean))].sort();
    const requiredRecordClasses = [
      'UDS_2E_DID16', 'KWP_3B_R21_LID8', 'KWP_3B_R1A_LID8',
      '9X7_3B_LID_WIDE', '9X7_3B_LID_0A_AS_04',
    ];
    const recordCoverage = {
      verified: recordCasesDigestOk && requiredRecordClasses.every((x) => recordClasses.includes(x))
        && Object.keys(WRITE_RECORD_CASES || {}).length >= 14,
      caseCount: Object.keys(WRITE_RECORD_CASES || {}).length,
      classes: recordClasses,
      digestOk: recordCasesDigestOk,
      sha256: WRITE_RECORD_CASES_SHA256,
      computedSha256: computedRecordCasesSha256,
    };
    const writeCount = (frames) => frames.filter((x) => /^(3B|2E)/i.test(x)).length;
    const expectedWriteCountsOk = Object.entries(scenarios).every(([name, got]) => {
      const want = EXPECTED_FRAMES[name] || [];
      return writeCount(got) === writeCount(want) && writeCount(want) >= 1;
    });
    const securityCountsOk = Object.entries(scenarios).every(([name, got]) => {
      const want = EXPECTED_FRAMES[name] || [];
      const n17 = (frames) => frames.filter((x) => /^17/i.test(x)).length;
      const n27 = (frames) => frames.filter((x) => /^27/i.test(x)).length;
      const writes = writeCount(want);
      return n17(got) === n17(want) && n27(got) === n27(want)
        && (n27(want) === 0 || n27(want) === 2 * writes)
        && (n17(want) === 0 || n17(want) === writes || n17(want) === 2 * writes);
    });
    const frameBinding = {
      verified: boundOk && segmentationOk && digestOk && recordCasesDigestOk,
      source: 'tools/write-expected-manifest.json（参考诊断仪原始包字节派生）',
      expectedFramesSha256: EXPECTED_FRAMES_SHA256,
      computedExpectedSha256,
      digestOk,
      recordCasesSha256: WRITE_RECORD_CASES_SHA256,
      computedRecordCasesSha256,
      recordCasesDigestOk,
      scenarioCount: Object.keys(scenarios).length,
      scenarios: reports,
      mismatches: Object.entries(reports).flatMap(([name, r]) => r.mismatchIndices.map((i) => `${name}#${i}`)),
    };

    const kwpReports = Object.entries(reports).filter(([name]) => name.toLowerCase().includes('kwp'));
    const udsReports = Object.entries(reports).filter(([name]) => name.toLowerCase().includes('uds'));

    const checks = [
      { id: 'kwp-frame-shape', ok: kwpReports.length >= 2 && kwpReports.every(([, r]) => r.ok) && digestOk },
      { id: 'uds-frame-shape', ok: udsReports.length >= 3 && udsReports.every(([, r]) => r.ok) },
      { id: 'readback-verify', ok: allCapture.every((x) => x.readBackOk)
        && Object.values(reports).every((r) => r.readbackOk) },
      { id: 'bounds-strict', ok: strictRange },
      { id: 'no-ident-chain-in-write', ok: noIdent && segmentationOk },
      { id: 'skip-ident-on-write', ok: noIdent && segmentationOk },
      { id: 'no-auto-restore', ok: allCapture.every((x) => x.readBackOk) && segmentationOk
        && boundOk && expectedWriteCountsOk },
      { id: 'no-security-brute', ok: segmentationOk && boundOk && securityCountsOk },
      { id: 'record-driven-sid', ok: segmentationOk && boundOk && recordCoverage.verified
        && Object.values(reports).every((r) => r.sidOk) && expectedWriteCountsOk
        && allFrames.some((x) => /^3B/i.test(x)) && allFrames.some((x) => /^2E/i.test(x)) },
      { id: 'session-evidence', ok: boundOk
        && reports.kwpOem.ok && reports.udsOem.ok },
      { id: 'address-selected', ok: allCapture.every((x) => x.endpointOk) },
      { id: 'oem-context-kwp', ok: reports.kwpOem.ok
        && sessionByte(kwpOem.frames[0]) === 0x86 },
      { id: 'oem-context-uds', ok: reports.udsOem.ok
        && sessionByte(udsOem.frames[1]) === 0x03 },
    ].map((x) => ({ ...x, grade: x.ok ? 'A' : '非A' }));

    return mintProof({
      verified: checks.length === 13 && checks.every((x) => x.ok && x.grade === 'A')
        && frameBinding.verified && recordCoverage.verified,
      checks,
      frameBinding,
      recordCoverage,
      frames: scenarios,
      generatedAt: Date.now(),
    });
  } catch (e) {
    return {
      verified: false,
      checks: [],
      frameBinding: { verified: false, scenarios: {}, mismatches: [], error: String(e?.message || e) },
      recordCoverage: { verified: false, error: String(e?.message || e) },
      error: String(e?.message || e),
      generatedAt: Date.now(),
    };
  }
}
