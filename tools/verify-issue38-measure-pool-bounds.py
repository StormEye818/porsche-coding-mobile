#!/usr/bin/env python3
"""Issue #38 regression: measurement-pool 16-byte record bounds.

Covers:
  1. aligned record ranges include the last complete 16-byte record and exclude
     partial tails; base probing and export share the same boundary helper;
  2. synthetic ALLDATA blobs exercise single-record pools, a valid tail-only
     record, and partial trailing bytes through the real parse_measure_rows;
  3. regenerated data keeps 981 PASM right-rear height (offset 11), the two
     BCM_hinten tail records, all 49 recovered single-field variants, and all
     15 base-re-selected pools aligned to the pool end.
"""
from __future__ import annotations

import importlib.util
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

def load_module(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

builder = load_module("issue38_build_package_runtime", "tools/build-package-runtime.py")
auditor = load_module("issue38_audit_read_measure_coding", "tools/audit-read-measure-coding.py")

passed = 0
failed = []

def ok(name: str, cond: bool, detail: str = "") -> None:
    global passed
    if cond:
        passed += 1
        print(f"  ok   {name}" + (f" — {detail}" if detail else ""))
    else:
        failed.append(name)
        print(f"  FAIL {name}" + (f" — {detail}" if detail else ""))

def row_record(dsid=0x50003F36, byte=11, bit=0, fid=0xF000261C, sid=0x22, pid=0):
    return struct.pack("<BIIHBI", sid, pid, dsid, byte, bit, fid)

def synthetic_blob(pool: bytes):
    """Minimal one-module/one-variant ALLDATA container for parse_measure_rows."""
    b = bytearray()
    b.append(1)  # module count
    name = b"T\x00"
    b += struct.pack("<H", len(name)) + name
    mod_ptr_pos = len(b)
    b += struct.pack("<I", 0)
    variant_table = len(b)
    struct.pack_into("<I", b, mod_ptr_pos, variant_table)
    b += struct.pack("<I", 1) + b"\x00"  # variant count + pad
    vname = b"V\x00"
    b += struct.pack("<H", len(vname)) + vname
    vptr_pos = len(b)
    b += struct.pack("<I", 0)
    vptr = len(b)
    struct.pack_into("<I", b, vptr_pos, vptr)
    pool_start = vptr + 20 + 1  # +1 so pool_bounds sees start > variant_ptr + 20
    b += struct.pack("<5I", 0, pool_start, 0, 0, 0)
    b += b"\x00"
    assert len(b) == pool_start
    b += pool
    return bytes(b), pool_start

print("\n[1] shared record-range boundary")
for length in (0, 15, 16, 31, 47, 63, 141, 223):
    for base in range(16):
        rng = list(builder.measure_record_range(length, base))
        expected = [i for i in range(base, length, 16) if i + 16 <= length]
        if rng != expected:
            ok(f"builder range L={length} base={base}", False, f"{rng} != {expected}")
            break
else:
    ok("builder/auditor ranges equal i + 16 <= pool_len for all bases 0..15",
       all(list(builder.measure_record_range(L, b))
           == list(auditor.measure_record_range(L, b)) for L in range(0, 300) for b in range(16)))
ok("single-record pool length 31 base 15 includes the only record",
   list(builder.measure_record_range(31, 15)) == [15])
ok("PASM pool length 223 base 15 includes last record at 207",
   list(builder.measure_record_range(223, 15))[-1] == 207)
ok("partial tail excluded while exact-fit tail included",
   list(builder.measure_record_range(47, 15)) == [15, 31]
   and list(builder.measure_record_range(62, 15)) == [15, 31])
ok("old exclusive bound would skip the tail record (counterexample)",
   15 not in range(15, 31 - 16, 16)
   and 207 not in range(15, 223 - 16, 16)
   and 31 not in range(15, 47 - 16, 16))
bsrc = (ROOT / "tools/build-package-runtime.py").read_text(encoding="utf-8")
asrc = (ROOT / "tools/audit-read-measure-coding.py").read_text(encoding="utf-8")
ok("base probe and export loops call the same boundary helper",
   bsrc.count("for i in measure_record_range(pool_len, base):") == 1
   and bsrc.count("for i in measure_record_range(pool_len, best_base):") == 1
   and asrc.count("for i in measure_record_range(pool_len, base):") == 1
   and asrc.count("for i in measure_record_range(pool_len, best_base):") == 1)

print("\n[2] synthetic extraction through parse_measure_rows")
blob, pool_start = synthetic_blob(b"\x00" * 15 + row_record())
rows = builder.parse_measure_rows("SYN", blob, "0" * 64, "1" * 64)
ok("single-record pool exports the tail record",
   len(rows) == 1 and rows[0]["byte"] == 11 and rows[0]["nameId"] == "0x50003F36"
   and rows[0]["formulaId"] == "0xF000261C"
   and rows[0]["origin"]["decodedOffset"] == pool_start + 15,
   f"rows={len(rows)} offset={rows[0]['origin']['decodedOffset'] if rows else None}")

blob, pool_start = synthetic_blob(b"\x00" * 15 + row_record(byte=5) + row_record(byte=11))
rows = builder.parse_measure_rows("SYN", blob, "0" * 64, "1" * 64)
ok("two-record pool reads the complete tail record at offset +31",
   len(rows) == 2
   and [r["origin"]["decodedOffset"] for r in rows] == [pool_start + 15, pool_start + 31]
   and [r["byte"] for r in rows] == [5, 11])

blob, pool_start = synthetic_blob(b"\x00" * 15 + b"\x00" * 16 + row_record(byte=11))
rows = builder.parse_measure_rows("SYN", blob, "0" * 64, "1" * 64)
ok("tail-only valid record is found when base probe includes the last slot",
   len(rows) == 1 and rows[0]["origin"]["decodedOffset"] == pool_start + 31,
   f"rows={len(rows)}")

blob, pool_start = synthetic_blob(b"\x00" * 15 + row_record(byte=5) + row_record(byte=11) + b"\x11" * 15)
rows = builder.parse_measure_rows("SYN", blob, "0" * 64, "1" * 64)
ok("partial trailing bytes are never read as an extra record",
   len(rows) == 2 and [r["origin"]["decodedOffset"] for r in rows] == [pool_start + 15, pool_start + 31])

print("\n[3] regenerated data: 981 PASM and BCM_hinten tail records")
index = json.loads((ROOT / "data/measure/index.json").read_text(encoding="utf-8"))
docs = {}
for platform, meta in index["platforms"].items():
    docs[platform] = json.loads((ROOT / meta["file"]).read_text(encoding="utf-8"))
counts = {p: len(d["params"]) for p, d in docs.items()}
ok("measurement index and platform docs hold 575493 rows across 14 platforms",
   len(index["platforms"]) == 14 and sum(counts.values()) == 575493
   and all(index["platforms"][p]["count"] == counts[p] for p in counts),
   f"total={sum(counts.values())}")

pasm = [r for r in docs["9X1"]["params"]
        if r["module"] == "PASM_PADM" and r["variant"] == "PASM_9x1_a2_1"
        and r["readSid"] == 0x22 and r["pid"] == 0 and r["byte"] in (5, 7, 9, 11)]
by_byte = {r["byte"]: r for r in pasm if r["nameId"] in {
    "0x50003F33", "0x50003F34", "0x50003F35", "0x50003F36"}}
ok("PASM_9x1_a2_1 22 00 00 defines all four heights at offsets 5/7/9/11",
   set(by_byte) == {5, 7, 9, 11}
   and all(r["formulaId"] == "0xF000261C" and r["readSid"] == 0x22 and r["pid"] == 0
           for r in by_byte.values()),
   f"offsets={sorted(by_byte)}")
rr = by_byte.get(11)
ok("PASM right-rear height restores offset 11 with byte provenance",
   rr is not None and rr["nameId"] == "0x50003F36"
   and rr["name"] == "右后高度值（传感器，已测量）"
   and rr["origin"]["decodedOffset"] == 8724906
   and rr["origin"]["rawOffset"] == 8724936
   and rr["origin"]["member"] == "9X1_ALLDATA.BIN"
   and rr["origin"]["formulaOriginRef"] == "data/express-formulas.json#0xF000261C",
   f"row={rr['origin'] if rr else None}")

hinten = docs["9X1"]["params"]
for name, variant, off, name_id, byte, bit, bitsize, fid in [
    ("滑动/举升式车顶", "BCM_hinten_BaseSys", 2989472, "0x4000035D", 1, 7, 1, "0xF0002AF2"),
    ("电源电压（控制单元）", "BCM_hinten_E2_GT2", 3160540, "0x40005C98", 0, 0, 8, "0xF0001EFE"),
]:
    hit = [r for r in hinten if r["module"] == "BCM_hinten"
           and r["variant"] == variant and r["origin"]["decodedOffset"] == off]
    ok(f"BCM_hinten tail record {variant}@{off} exported",
       len(hit) == 1 and hit[0]["nameId"] == name_id and hit[0]["byte"] == byte
       and hit[0]["bit"] == bit and hit[0]["bitsize"] == bitsize
       and hit[0]["formulaId"] == fid and hit[0]["name"] == name,
       f"hits={len(hit)}")

print("\n[4] recovered single-field variants and base-re-selected pools")
SINGLE = [
    ('918S', 'Aero', 'Aero_BaseSys', 4020742, 4020773),
    ('918S', 'BV_BatteChargContrModulUDS', 'BV_BatteChargContrModulUDS_BaseSys', 4570497, 4570528),
    ('918S', 'BV_BatteChargContrModulUDS', 'EV_BatteChargModul_001', 4583394, 4583425),
    ('918S', 'BV_BatteChargContrModulUDS', 'EV_OBC72_PAG', 4594137, 4594168),
    ('918S', 'BV_BatteChargContrModulUDS', 'EV_OnBoardChargKLOPAG_002', 4609549, 4609580),
    ('992', 'BV_ActuaForStrucBorneSoundUDS', 'BV_ActuaForStrucBorneSoundUDS_BaseSys', 6814945, 6814976),
    ('992', 'BV_ActuaForStrucBorneSoundUDS', 'EV_PASDRETROIALPINPO633_001', 6820939, 6820970),
    ('992', 'BV_AllWheelContrUDS', 'EV_AWDCHANGONPA_001', 585954, 585985),
    ('992', 'BV_AntenContrModulUDS', 'BV_AntenContrModulUDS_BaseSys', 807694, 807725),
    ('992', 'BV_DCDCConveContrModulHVUDS', 'BV_DCDCConveContrModulHVUDS_BaseSys', 5616358, 5616389),
    ('992', 'BV_DCDCConveContrModulHVUDS', 'EV_DCDCHVInovAU53X_001', 5621191, 5621222),
    ('992', 'BV_DynamAssemMountUDS', 'BV_DynamAssemMountUDS_BaseSys', 6730866, 6730897),
    ('992', 'BV_InforContrUnit1UDS', 'BV_InforContrUnit1UDS_BaseSys', 1712872, 1712903),
    ('992', 'BV_SteerAssisUDS', 'EV_EPSFSBASMMBw_002', 481964, 481995),
    ('992', 'BV_SteerColumElectUDS', 'BV_SteerColumElectUDS_BaseSys', 777942, 777973),
    ('992', 'BV_WaterContrUnitUDS', 'EV_WaterContrUnitAU536_006', 3028870, 3028901),
    ('CAJUN', 'BV_ECM20_FSI', 'BV_ECM20_FSI_BaseSys', 4399704, 4399735),
    ('CAJUN', 'BV_EnginContrModulMacanIII', 'BV_EnginContrModulMacanIII_BaseSys', 4735120, 4735151),
    ('CAJUN', 'BV_FrontSensoDriveAssisSysteUDS', 'EV_MFKBoschMQBB_000', 7044229, 7044260),
    ('CAJUN', 'EPS', 'EPS_BaseSys', 4275756, 4275787),
    ('CAJUN', 'EPS', 'EV_RCEPSAU48X_003', 4280289, 4280320),
    ('E2', 'BV_ECM30TFS', 'BV_ECM30TFS_BaseSys', 3520304, 3520335),
    ('E2', 'CAN_CAN_Gateway', 'unprogrammiertes_Gateway', 3243272, 3243303),
    ('E2', 'DME_BDE_Continental', 'SDI_8_1_unprogrammiert', 2237114, 2237145),
    ('E2', 'Heckklappe', 'unprogrammiertes_SG_PLG', 3929606, 3929637),
    ('E3', 'BV_AllWheelContrUDS', 'EV_HANGONMPTPO68x_001', 1555979, 1556010),
    ('E3', 'BV_DCDCConveContrModulHVUDS', 'BV_DCDCConveContrModulHVUDS_BaseSys', 12442823, 12442854),
    ('E3', 'BV_DCDCConveContrModulHVUDS', 'EV_DCDCHVInovAU53X_001', 12447650, 12447681),
    ('E3', 'BV_DriveMotorContrModulUDS', 'EV_DMCM0853021971907079_001', 1451604, 1451635),
    ('E3', 'BV_InforContrUnit1UDS', 'BV_InforContrUnit1UDS_BaseSys', 113639, 113670),
    ('E3', 'BV_SteerColumElectUDS', 'BV_SteerColumElectUDS_BaseSys', 5087145, 5087176),
    ('G1', 'BV_BatteEnergContrModulUDS', 'BV_BatteEnergContrModulUDS_BaseSys', 4649585, 4649616),
    ('G1', 'Heckklappe', 'unprogrammiertes_SG_PLG', 2636458, 2636489),
    ('G2', 'BV_ActuaForExterNoiseUDS', 'EV_ESoundMLBEvoS1NN_002', 7293844, 7293875),
    ('G2', 'BV_ActuaForExterNoiseUDS', 'EV_ESoundMLBEvoS1NN_003', 7296845, 7296876),
    ('G2', 'BV_ContrUnitLaneChangAssis2UDS', 'BV_ContrUnitLaneChangAssis2UDS_BaseSys', 5701625, 5701656),
    ('G2', 'BV_DoorElectRearPasseSideUDS', 'BV_DoorElectRearPasseSideUDS_BaseSys', 1629066, 1629097),
    ('G2', 'BV_DoorElectRearPasseSideUDS', 'EV_DCU2RearPasseMAXHCONT_001', 1631198, 1631229),
    ('G2', 'BV_InforContrUnit1UDS', 'BV_InforContrUnit1UDS_BaseSys', 851284, 851315),
    ('G2', 'BV_RollContrSysteUDS', 'BV_RollContrSysteUDS_BaseSys', 3945918, 3945949),
    ('G3', 'BV_DCDCConveContrModulHVUDS', 'BV_DCDCConveContrModulHVUDS_BaseSys', 7733141, 7733172),
    ('G3', 'BV_DCDCConveContrModulHVUDS', 'EV_DCDCHVInovAU53X_001', 7737814, 7737845),
    ('G3', 'BV_DriveMotorContrModulUDS', 'EV_DMCM0853021971907079_001', 7686309, 7686340),
    ('G3', 'BV_SteerColumElectUDS', 'BV_SteerColumElectUDS_BaseSys', 5281183, 5281214),
    ('J1', 'BV_ActuaForExterNoiseUDS', 'BV_ActuaForExterNoiseUDS_BaseSys', 9489557, 9489588),
    ('J1', 'BV_ActuaForExterNoiseUDS', 'EV_ActuaForExterNoiseUDS_003', 9512272, 9512303),
    ('J1', 'BV_RollContrSysteUDS', 'BV_RollContrSysteUDS_BaseSys', 9331079, 9331110),
    ('J1', 'BV_SteerAssisUDS', 'EV_EPSFSBASMMBw_002', 9947873, 9947904),
    ('J1', 'BV_SteerColumElectUDS', 'BV_SteerColumElectUDS_BaseSys', 424390, 424421),
]
BASE_CHANGES = [
    ('918S', 'Kombiinstrument', 'unprogrammiertes_SG_Kombi', 3831141, 3831250, 13, 3),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO513_003', 3042499, 3042640, 13, 4),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO513_004', 3183790, 3183931, 13, 4),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO513_005', 3327919, 3328060, 13, 4),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO513_006', 3491386, 3491527, 13, 4),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO536_001', 3653139, 3653280, 13, 4),
    ('992', 'BV_DashBoardUDS', 'EV_DashBoardLGEPO536_002', 3837062, 3837203, 13, 4),
    ('9X1', 'DME_BDE_Continental', 'SDI_9_1_unprogrammiert', 4789045, 4789376, 11, 9),
    ('CS1', 'DME_BDE_Continental', 'SDI_9_1_unprogrammiert', 5668340, 5668671, 11, 9),
    ('E3', 'BV_NightVisioUDS', 'EV_NightVisioG3AUTOLPO536_001', 1679453, 1683178, 13, 116),
    ('G2', 'BV_BedienSG_vo_MSB', 'EV_BSGVBHTCPO536_001', 9048066, 9048205, 11, 3),
    ('G2', 'BV_BedienSG_vo_MSB', 'EV_BSGVPREHPO536_001', 9050490, 9050663, 13, 5),
    ('G2', 'BV_BedienSG_vo_MSB', 'EV_BSGVPREHPO68x_001', 9054262, 9054435, 13, 5),
    ('G2', 'BV_BedienSG_vo_MSB', 'EV_BSGVPREHPO68x_002', 9057526, 9057699, 13, 5),
    ('G2', 'BV_BedienSG_vo_MSB', 'EV_BedienSG_vo_BHTC_PO623', 9060993, 9062286, 13, 40),
]

single_bad = []
for platform, module, variant, start, end in SINGLE:
    rows = [r for r in docs[platform]["params"]
            if r["module"] == module and r["variant"] == variant
            and start <= r["origin"]["decodedOffset"] < end]
    if len(rows) != 1 or rows[0]["origin"]["decodedOffset"] != start + 15:
        single_bad.append((platform, module, variant, len(rows)))
ok("all 49 single-record pools export their tail record at base 15",
   len(SINGLE) == 49 and not single_bad, f"bad={single_bad[:3]}")

change_bad = []
for platform, module, variant, start, end, base, count in BASE_CHANGES:
    rows = [r for r in docs[platform]["params"]
            if r["module"] == module and r["variant"] == variant
            and start <= r["origin"]["decodedOffset"] < end]
    offs = [r["origin"]["decodedOffset"] for r in rows]
    if (len(rows) != count
            or len(set(offs)) != len(offs)
            or any((off - start) % 16 != base for off in offs)
            or (end - start) % 16 != base):
        change_bad.append((platform, module, variant, len(rows), count, base))
ok("all 15 base-re-selected pools align to pool end without missing/duplicate slots",
   len(BASE_CHANGES) == 15 and not change_bad, f"bad={change_bad[:3]}")

print(f"\n===== issue 38 measurement pool bounds: {passed} passed / {len(failed)} failed =====")
if failed:
    for name in failed:
        print("FAILED:", name)
    sys.exit(1)
print("ISSUE38_MEASURE_POOL_BOUNDS_PASS")
