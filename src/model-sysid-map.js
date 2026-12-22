// ⚠️ 自动生成，勿手改。源：data/all-model-sysids.json（tools/export-all-model-sysids.py）
// 编译：node tools/build-model-sysid-map.mjs
// RE-CODINGADDR-20261110 §6 步骤1-3 在全量车型的落地：25 车型 / 14 平台定案。
export const MODEL_SYSID_INDEX = {
 "911（996）": {
  "platform": "9X6",
  "gen": "0x01",
  "confidence": "high",
  "apply": true
 },
 "Boxster（986）": {
  "platform": "9X6",
  "gen": "0x01",
  "confidence": "high",
  "apply": true
 },
 "Cayenne-9PA（至2010年款止）": {
  "platform": "E1",
  "gen": "0x03",
  "confidence": "high",
  "apply": true
 },
 "911（997）": {
  "platform": "9X7",
  "gen": "0x05",
  "confidence": "high",
  "apply": true
 },
 "Cayman（987）": {
  "platform": "9X7",
  "gen": "0x05",
  "confidence": "high",
  "apply": true
 },
 "Boxster（987）": {
  "platform": "9X7",
  "gen": "0x05",
  "confidence": "high",
  "apply": true
 },
 "Carrera GT": {
  "platform": null,
  "gen": null,
  "confidence": "modelAmbiguous",
  "apply": false
 },
 "GT2（996）": {
  "platform": null,
  "gen": null,
  "confidence": "modelAmbiguous",
  "apply": false
 },
 "GT3（996）": {
  "platform": null,
  "gen": null,
  "confidence": "modelAmbiguous",
  "apply": false
 },
 "911（964/993）": {
  "platform": null,
  "gen": null,
  "confidence": "modelAmbiguous",
  "apply": false
 },
 "Cayenne-92A（2011 - 2017）": {
  "platform": "E2",
  "gen": "0x0b",
  "confidence": "high",
  "apply": true
 },
 "Panamera-970（至2016年款止）": {
  "platform": "G1",
  "gen": "0x0c",
  "confidence": "high",
  "apply": true
 },
 "Cayman（981）": {
  "platform": "9X1",
  "gen": "0x0e",
  "confidence": "high",
  "apply": true
 },
 "Cayman（982）": {
  "platform": "9X1",
  "gen": "0x0e",
  "confidence": "high",
  "apply": true
 },
 "Boxster（981）": {
  "platform": "9X1",
  "gen": "0x0e",
  "confidence": "high",
  "apply": true
 },
 "Boxster（982）": {
  "platform": "9X1",
  "gen": "0x0e",
  "confidence": "high",
  "apply": true
 },
 "911（991）": {
  "platform": "9X1",
  "gen": "0x0e",
  "confidence": "high",
  "apply": true
 },
 "918 Spyder": {
  "platform": "918S",
  "gen": "0x10",
  "confidence": "high",
  "apply": true
 },
 "Macan": {
  "platform": "CAJUN",
  "gen": "0x0f",
  "confidence": "high",
  "apply": true
 },
 "Cayenne-9YA（自2018年款起）": {
  "platform": "E3",
  "gen": "0x12",
  "confidence": "medium",
  "apply": true
 },
 "Panamera-971（2017-2024）": {
  "platform": "G2",
  "gen": "0x12",
  "confidence": "high",
  "apply": true
 },
 "Cayman GT4 Clubsport": {
  "platform": "CS1",
  "gen": "0x13",
  "confidence": "high",
  "apply": true
 },
 "911（992）": {
  "platform": "992",
  "gen": "0x14",
  "confidence": "high",
  "apply": true
 },
 "Taycan": {
  "platform": "J1",
  "gen": "0x15",
  "confidence": "high",
  "apply": true
 },
 "Panamera-YA（自2024年款起）": {
  "platform": "G3",
  "gen": "0x16",
  "confidence": "medium",
  "apply": true
 }
};
// ★ E3：DSN 索引 type=0x11，但 comm 子表的模块 sysId 全为 0x12xx；运行时保留 gen=0x12。
//   依据 data/platform-type-map.json:e3Note（索引层与模块映射层是两类证据，不按 DSN type 覆盖）。
export const PLATFORM_MODULES = {
 "992": {
  "gen": "0x14",
  "confidence": "high",
  "modules": {
   "BV_ActuaForStrucBorneSoundUDS": "0x1481",
   "BV_AdaptCruisContrUDS": "0x1440",
   "BV_AerodContrUnitUDS": "0x1493",
   "BV_AirbaUDS": "0x1404",
   "BV_AllWheelContrUDS": "0x1435",
   "BV_AnaloClockUDS": "0x1449",
   "BV_AntenContrModulUDS": "0x1463",
   "BV_BatteEnergContrModulUDS": "0x1442",
   "BV_BatteJunctBoxUDS": "0x149e",
   "BV_BatteMonitContrModulUDS": "0x145e",
   "BV_BeameModulMatriHeadlLeftUDS": "0x14b9",
   "BV_BeameModulMatriHeadlRightUDS": "0x14b8",
   "BV_BedienSG_vo_MSB": "0x1466",
   "BV_Brake1UDS": "0x1405",
   "BV_BrakeBoostUDS": "0x1486",
   "BV_CamerSysteRearViewUDS": "0x1451",
   "BV_CeiliLightModulUDS": "0x1483",
   "BV_CentrElectUDS": "0x1420",
   "BV_CentrModulComfoSysteUDS": "0x1423",
   "BV_Charg1MobilDevicUDS": "0x14b1",
   "BV_ChassContrUDS": "0x1413",
   "BV_ContrModulForSunroUDS": "0x142d",
   "BV_ContrUnitDigitMatriLightUDS": "0x1458",
   "BV_ContrUnitForWiperMotorUDS": "0x1492",
   "BV_ContrUnitLaneChangAssis2UDS": "0x1460",
   "BV_DCDCConveContrModulHVUDS": "0x14b4",
   "BV_DashBoardUDS": "0x1408",
   "BV_DoorElectDriveSideUDS": "0x1479",
   "BV_DoorElectPasseSideUDS": "0x147a",
   "BV_DriveMotorContrModulUDS": "0x1443",
   "BV_DynamAssemMountUDS": "0x14ad",
   "BV_ElectAdjusSteerColumUDS": "0x148c",
   "BV_ElectRoofContrUDS": "0x14ab",
   "BV_EnginContrModul1UDS": "0x1401",
   "BV_FreshAirBloweFrontUDS": "0x1489",
   "BV_FrontAxleLiftSysteUDS": "0x14ac",
   "BV_FrontSensoDriveAssisSysteUDS": "0x148f",
   "BV_GaragDoorOpeneContrModulUDS": "0x1491",
   "BV_GatewUDS": "0x1409",
   "BV_GearShiftContrModulUDS": "0x1444",
   "BV_InforContrUnit1UDS": "0x1446",
   "BV_LaneChangAssisUDS": "0x145f",
   "BV_LightContrLeft2UDS": "0x146a",
   "BV_LightContrRight2UDS": "0x146b",
   "BV_NightVisioUDS": "0x148d",
   "BV_RearAxleSteerUDS": "0x14ae",
   "BV_RollContrSyste2UDS": "0x1464",
   "BV_SeatAdjusDriveSideUDS": "0x146c",
   "BV_SeatAdjusPasseSideUDS": "0x146d",
   "BV_SoundSysteUDS": "0x1441",
   "BV_SteerAssisUDS": "0x1445",
   "BV_SteerColumElectUDS": "0x1436",
   "BV_SteerColumLockiUDS": "0x148b",
   "BV_TelemCommuUnitUDS": "0x14a2",
   "BV_ThermManagUDS": "0x1488",
   "BV_TirePressMonit1UDS": "0x1437",
   "BV_TransContrModulUDS": "0x1402",
   "BV_VehicTrackSysteUDS": "0x1494"
  }
 },
 "918S": {
  "gen": "0x10",
  "confidence": "high",
  "modules": {
   "Aero": "0x1075",
   "Airbag": "0x1004",
   "AnzeigenDomaenenRechner": "0x1073",
   "BCM_hinten": "0x1023",
   "BCM_vorne": "0x1020",
   "BKE": "0x1007",
   "BKV": "0x1072",
   "BMS2": "0x1042",
   "BV_AirCondiComprUDS": "0x1048",
   "BV_BatteChargContrModulUDS": "0x1070",
   "BV_DriveMotorContrModulUDS_A01": "0x1071",
   "CAN_CAN_Gateway": "0x1009",
   "EPB": "0x1032",
   "Getriebesteuerung_PDK": "0x1002",
   "Hinterachslenkung": "0x1059",
   "Kombiinstrument": "0x1008",
   "Lenkstockschalter": "0x1076",
   "Lenkstockschalter2": "0x1076",
   "Lift_VA": "0x105b",
   "MED17_1_11": "0x1001",
   "PASM_PADM": "0x1013",
   "PSM": "0x1005",
   "RDK": "0x1037",
   "SCHEINWERFER": "0x1058",
   "Steering_Control_Unit": "0x1045",
   "TUER_VORNE": "0x101e",
   "Touchbedienfeld": "0x1074",
   "Waehlhebel": "0x1044"
  }
 },
 "9X1": {
  "gen": "0x0e",
  "confidence": "high",
  "modules": {
   "ACC3": "0x0e40",
   "Airbag": "0x0e04",
   "Allrad": "0x0e52",
   "BCM_hinten": "0x0e23",
   "BCM_vorne": "0x0e20",
   "BKE": "0x0e07",
   "BV_ActuaForStrucBorneSoundUDS": "0x0e57",
   "BV_ContrUnitLaneChangAssis2UDS": "0x0f4d",
   "BV_ECM_UDS": "0x0e01",
   "BV_EnginContrModul1UDS": "0x0e01",
   "BV_InforContrUnit1UDS": "0x0e46",
   "BV_InforContrUnit1UDSDesay": "0x0e46",
   "BV_SoundSysteUDS": "0x0e41",
   "BV_TVTunerUDS": "0x0e4b",
   "CAN_CAN_Gateway": "0x0e09",
   "DME_BDE_Continental": "0x0e01",
   "EPB": "0x0e32",
   "ERA_GLONASS": "0x0ea5",
   "ERA_GLONASS_VFA": "0x0ea5",
   "Frontkamera": "0x0e4a",
   "Getriebesteuerung_PDK": "0x0e02",
   "Head_Unit": "0x0e46",
   "Hinterachslenkung": "0x0e59",
   "Kombiinstrument_MM": "0x0e08",
   "Lenkstockschalter": "0x0e36",
   "Lift_VA": "0x0e5b",
   "Lift_VA_Gen2": "0x0e5b",
   "MED17_1_11": "0x0e01",
   "PASM_PADM": "0x0e13",
   "PDC": "0x0e12",
   "PDCC_2": "0x0e2b",
   "PSM": "0x0e05",
   "RDK": "0x0e37",
   "RDK3": "0x0e37",
   "Rueckfahrkamera_II": "0x0e51",
   "SCHEINWERFER": "0x0e58",
   "SCHEINWERFER_LED": "0x0e2f",
   "SWSG": "0x0e2f",
   "Sitzsteuergeraet": "0x0e4c",
   "Steering_Control_Unit": "0x0e45",
   "TUER_HINTEN": "0x0e4f",
   "TUER_VORNE": "0x0e1e",
   "TVTuner": "0x0e4b",
   "Verdeck_Synchronisation": "0x0e27",
   "Verdeck_Targa": "0x0e27",
   "Verstaerker": "0x0e41",
   "Waehlhebel": "0x0e44",
   "Zusatzinstrument": "0x0e1d"
  }
 },
 "9X6": {
  "gen": "0x01",
  "confidence": "high",
  "modules": {
   "9x6_ABS": "0x0103",
   "9x6_Airbag": "0x0104",
   "9x6_Alarmanlage": "0x0116",
   "9x6_DME_ME7_11_M": "0x0101",
   "9x6_DME_ME7_11_S": "0x0101",
   "9x6_DME_ME7_2": "0x0101",
   "9x6_DME_ME7_8": "0x0101",
   "9x6_DME_M_5_2_2": "0x0101",
   "9x6_Klimaanlage": "0x0107",
   "9x6_Klima_GT": "0x0107",
   "9x6_Kombi": "0x0108",
   "9x6_PCM1": "0x0346",
   "9x6_PSM": "0x0103",
   "9x6_RDK": "0x0319",
   "9x6_SitzMemo": "0x0126",
   "9x6_TargaDach": "0x0127",
   "9x6_Tiptronic_G40G50": "0x0102",
   "9x6_Tiptronic_GTOP": "0x0102",
   "9x6_UEB": "0x0124",
   "9x6_Verdeck": "0x0127",
   "9x6_lwr": "0x0129",
   "9x6_pdc": "0x0112",
   "E1_pcm2_bose": "0x0346",
   "E1_pcm2_cd_navi": "0x0346",
   "E1_pcm2_cdc": "0x0346",
   "E1_pcm2_gw": "0x0346",
   "E1_pcm2_mmi": "0x0346",
   "E1_pcm2_sbs": "0x0346",
   "E1_pcm2_telefon": "0x0346"
  }
 },
 "9X7": {
  "gen": "0x05",
  "confidence": "high",
  "modules": {
   "Dynamische_Aggregatelagerung": "0x05C0",
   "Getriebesteuerung_PDK": "0x0502",
   "Head_Unit": "0x050A",
   "TVTuner": "0x05BB",
   "Waehlhebel": "0x0544",
   "_9x7_CDR24": "0x050A",
   "_9x7_airbag": "0x0511",
   "_9x7_aws": "0x051B",
   "_9x7_bde": "0x0501",
   "_9x7_bsg": "0x050B",
   "_9x7_bug": "0x0520",
   "_9x7_dme_me78": "0x0501",
   "_9x7_dme_me781": "0x0501",
   "_9x7_gateway": "0x0509",
   "_9x7_heck": "0x0523",
   "_9x7_klima": "0x0507",
   "_9x7_kombi": "0x0508",
   "_9x7_kurve": "0x0529",
   "_9x7_lenk": "0x050C",
   "_9x7_park": "0x0512",
   "_9x7_pas": "0x0521",
   "_9x7_pasm": "0x0522",
   "_9x7_pcm2_amp": "0x0541",
   "_9x7_pcm2_cdc": "0x05BC",
   "_9x7_pcm2_mmi": "0x05BD",
   "_9x7_pcm2_navi": "0x05BE",
   "_9x7_pcm2_tel": "0x05BF",
   "_9x7_pdc": "0x0512",
   "_9x7_psm": "0x0505",
   "_9x7_ptm": "0x0525",
   "_9x7_rdk": "0x0519",
   "_9x7_sitz": "0x0526",
   "_9x7_targa": "0x0528",
   "_9x7_tiptrnc_987": "0x0502",
   "_9x7_tiptrnc_C7": "0x0502",
   "_9x7_tiptrnc_997": "0x0502",
   "_9x7_tuerb": "0x051F",
   "_9x7_tuerf": "0x051E",
   "_9x7_uhr": "0x051D",
   "_9x7_vdst": "0x0527"
  }
 },
 "CAJUN": {
  "gen": "0x0f",
  "confidence": "high",
  "modules": {
   "ACC3": "0x0f40",
   "Airbag": "0x0f04",
   "Allrad": "0x0f35",
   "BCM_hinten": "0x0f23",
   "BCM_vorne": "0x0f20",
   "BKE": "0x0f07",
   "BV_ActuaForStrucBorneSoundUDS": "0x0f57",
   "BV_BKE": "0x0f07",
   "BV_Charg1MobilDevicUDS": "0x0fb1",
   "BV_ContrUnitLaneChangAssis2UDS": "0x0f60",
   "BV_ECM20_FSI": "0x0f01",
   "BV_ECM30_GEN2_TNF": "0x0f01",
   "BV_ECM_UDS": "0x0f01",
   "BV_EnginContrModul1UDS": "0x0f01",
   "BV_EnginContrModulMacanIII": "0x0f01",
   "BV_FrontSensoDriveAssisSysteUDS": "0x0f4a",
   "BV_InforContrUnit1PAGUDS": "0x0f46",
   "BV_InforContrUnit1UDS": "0x0f46",
   "BV_InforContrUnit1UDSDesay": "0x0f46",
   "BV_MediaPlayePosit1UDS": "0x0f80",
   "BV_ParkiAssisUDS": "0x0f12",
   "BV_R4Evo4": "0x0f01",
   "BV_RealTopView2": "0x0f51",
   "BV_ReducContrModulUDS": "0x0f56",
   "BV_SoundSysteUDS": "0x0f41",
   "BV_TVTunerUDS": "0x0f4b",
   "BV_TrailFunctUDS": "0x0f54",
   "BV_TransContrModulUDS": "0x0f02",
   "CAN_CAN_Gateway": "0x0f09",
   "DME_BDE_Continental": "0x0f01",
   "EPB": "0x0f32",
   "EPS": "0x0f45",
   "ERA_GLONASS": "0x0fa5",
   "ERA_GLONASS_VFA": "0x0fa5",
   "ESP_Colorado": "0x0f05",
   "Frontkamera": "0x0f4a",
   "Head_Unit": "0x0f46",
   "Heckklappe": "0x0f34",
   "Kombiinstrument_MM": "0x0f08",
   "Kompass": "0x0f49",
   "Lenkstockschalter": "0x0f36",
   "PASM": "0x0f13",
   "PDC": "0x0f12",
   "Quersperre": "0x0f53",
   "RDK3": "0x0f37",
   "Rueckfahrkamera_II": "0x0f51",
   "SCHEINWERFER": "0x0f58",
   "SWA2": "0x0f4d",
   "Sitzsteuergeraet": "0x0f4c",
   "TUER_HINTEN": "0x0f4f",
   "TUER_VORNE": "0x0f1e",
   "TVTuner": "0x0f4b",
   "Verstaerker": "0x0f41",
   "Zusatzheizung": "0x0f55",
   "Zusatzinstrument": "0x0f1d"
  }
 },
 "CS1": {
  "gen": "0x13",
  "confidence": "high",
  "modules": {
   "Airbag": "0x1304",
   "BCM_hinten": "0x1323",
   "BCM_vorne": "0x1320",
   "BKE": "0x1307",
   "CAN_CAN_Gateway": "0x1309",
   "DME_BDE_Continental": "0x1301",
   "Getriebesteuerung_PDK": "0x1302",
   "Kombiinstrument_MM": "0x1308",
   "Lenkstockschalter": "0x1336",
   "PSM": "0x1305",
   "RDK": "0x1337",
   "Steering_Control_Unit": "0x1345",
   "Waehlhebel": "0x1344",
   "BV_EnginContrModul1UDS": "0x1301"
  }
 },
 "E1": {
  "gen": "0x03",
  "confidence": "high",
  "modules": {
   "E1_EDC17": "0x0301",
   "E1_ahsg": "0x032C",
   "E1_airbag": "0x0304",
   "E1_aws": "0x031B",
   "E1_bsg": "0x030B",
   "E1_gateway_can": "0x0309",
   "E1_gateway_kline": "0x0309",
   "E1_grda": "0x032D",
   "E1_heck": "0x0318",
   "E1_heck_kl": "0x031C",
   "E1_kessy": "0x0306",
   "E1_klima": "0x0307",
   "E1_kombi": "0x0308",
   "E1_komp": "0x031A",
   "E1_lenk": "0x030C",
   "E1_lssg": "0x0317",
   "E1_lwr_links": "0x032F",
   "E1_lwr_rechts": "0x0330",
   "E1_med91_me711": "0x0301",
   "E1_niveau": "0x0313",
   "E1_pcm2_gw": "0x0346",
   "E1_pcm2_mmi": "0x0346",
   "E1_pdc": "0x0312",
   "E1_pdcc_ors": "0x032B",
   "E1_psm": "0x0305",
   "E1_qssg": "0x032A",
   "E1_rdk": "0x0319",
   "E1_sdi41": "0x0301",
   "E1_sitzb": "0x0315",
   "E1_sitzf": "0x0314",
   "E1_swsg_links": "0x030E",
   "E1_swsg_rechts": "0x030F",
   "E1_tiptrnc": "0x0302",
   "E1_wisch": "0x030D",
   "E1_wzh": "0x032E"
  }
 },
 "E2": {
  "gen": "0x0b",
  "confidence": "high",
  "modules": {
   "ACC3": "0x0b40",
   "Airbag": "0x0b04",
   "Allrad": "0x0b35",
   "Anhaenger": "0x0b54",
   "BCM_hinten": "0x0b23",
   "BCM_vorne": "0x0b20",
   "BKE": "0x0b07",
   "BMS2": "0x0b42",
   "BV_ActuaForExterNoiseUDS": "0x0b82",
   "BV_ActuaForStrucBorneSoundUDS": "0x0b57",
   "BV_AirCondiComprUDS": "0x0b48",
   "BV_BatteChargContrModulUDS": "0x0b70",
   "BV_BatteEnergContrModulUDS": "0x0b42",
   "BV_DriveMotorContrModulUDS_A01": "0x0b43",
   "BV_ECM30TFS": "0x0b01",
   "BV_ECM30TNF": "0x0b01",
   "BV_ECM30_GEN2_TNF": "0x0b01",
   "BV_ECM36FSI": "0x0b01",
   "BV_ECM42TDI": "0x0b01",
   "BV_ECM_UDS": "0x0b01",
   "BV_InforContrUnit1UDS": "0x0b46",
   "BV_MediaPlayePosit1UDS": "0x0b80",
   "BV_RealTopView2": "0x0b51",
   "BV_SoundSysteUDS": "0x0b41",
   "BV_TVTunerUDS": "0x0b4b",
   "BV_TrailFunctUDS": "0x0b54",
   "BV_TransContrModulUDS": "0x0b02",
   "CAN_CAN_Gateway": "0x0b09",
   "DME_BDE_Continental": "0x0b01",
   "DME_SIMOS_30_TFSI": "0x0b01",
   "EPB": "0x0b32",
   "ERA_GLONASS": "0x0ba5",
   "ESP_Colorado": "0x0b05",
   "Frontkamera": "0x0b4a",
   "Head_Unit": "0x0b46",
   "Heckklappe": "0x0b34",
   "Kombiinstrument": "0x0b08",
   "Kompass": "0x0b49",
   "Lenkhilfe": "0x0b45",
   "Lenkstockschalter": "0x0b36",
   "PASM": "0x0b13",
   "PDC": "0x0b12",
   "PDCC": "0x0b2b",
   "Quersperre": "0x0b53",
   "RDK": "0x0b37",
   "RDK3": "0x0b37",
   "Rueckfahrkamera": "0x0b51",
   "Rueckfahrkamera_II": "0x0b51",
   "SCHEINWERFER": "0x0b58",
   "SWA": "0x0b4d",
   "SWA2": "0x0b4d",
   "SWSG_mit_AFS_ALWR": "0x0b2f",
   "Sitzsteuergeraet": "0x0b4c",
   "TUER_HINTEN": "0x0b4f",
   "TUER_VORNE": "0x0b1e",
   "TVTuner": "0x0b4b",
   "Verstaerker": "0x0b41",
   "Zusatzheizung": "0x0b55",
   "Zusatzinstrument": "0x0b1d"
  }
 },
 "E3": {
  "gen": "0x12",
  "confidence": "medium",
  "modules": {
   "BV_ActivAccelPedalUDS": "0x128a",
   "BV_ActuaForExterNoiseUDS": "0x1282",
   "BV_ActuaForStrucBorneSoundUDS": "0x1281",
   "BV_AdaptCruisContrInnoDriveUDS": "0x128e",
   "BV_AdaptCruisContrUDS": "0x12aa",
   "BV_AerodContrUnitUDS": "0x1293",
   "BV_AirCondiComprSubUDS": "0x1248",
   "BV_AirCondiUDS": "0x1207",
   "BV_AirbaUDS": "0x1204",
   "BV_AnaloClockUDS": "0x1249",
   "BV_AuxilParkiHeateUDS": "0x1255",
   "BV_BatteChargContrModulUDS": "0x1270",
   "BV_BatteEnergContrModul2UDS": "0x125d",
   "BV_BatteEnergContrModulUDS": "0x1242",
   "BV_BatteJunctBoxUDS": "0x129e",
   "BV_BatteMonitContrModulUDS": "0x125e",
   "BV_BedienSG_hi_MSB": "0x1267",
   "BV_BedienSG_vo_MSB": "0x1266",
   "BV_Brake1UDS": "0x1205",
   "BV_BrakeBoostUDS": "0x1286",
   "BV_CamerSysteRearViewUDS": "0x1251",
   "BV_CeiliLightModulUDS": "0x1283",
   "BV_CellModulContr1UDS": "0x1295",
   "BV_CellModulContr2UDS": "0x1296",
   "BV_CellModulContr3UDS": "0x1297",
   "BV_CellModulContr4UDS": "0x1298",
   "BV_CellModulContr5UDS": "0x1299",
   "BV_CellModulContr6UDS": "0x129a",
   "BV_CellModulContr7UDS": "0x129b",
   "BV_CellModulContr8UDS": "0x129c",
   "BV_CentrElectUDS": "0x1220",
   "BV_CentrModulComfoSysteUDS": "0x1223",
   "BV_Charg1MobilDevicUDS": "0x12b1",
   "BV_ChassContrUDS": "0x1213",
   "BV_ClutcContrUnitSubUDS": "0x129f",
   "BV_ContrHeadRearLeftUDS": "0x1261",
   "BV_ContrHeadRearRightUDS": "0x1262",
   "BV_ContrModulForSunroUDS": "0x122d",
   "BV_ContrUnitForWiperMotorUDS": "0x1292",
   "BV_ContrUnitLaneChangAssis2UDS": "0x1260",
   "BV_DCDCConveContrModulUDS": "0x127f",
   "BV_DashBoardUDS": "0x1208",
   "BV_DeckLidContrUnitUDS": "0x1234",
   "BV_DisplUnit3ForMultiSysteUDS": "0x1285",
   "BV_DisplUnit4ForMultiSysteUDS": "0x1284",
   "BV_DoorElectDriveSideUDS": "0x1279",
   "BV_DoorElectPasseSideUDS": "0x127a",
   "BV_DoorElectRearDriveSideUDS": "0x127b",
   "BV_DoorElectRearPasseSideUDS": "0x127c",
   "BV_DriveMotorContrModulUDS": "0x1243",
   "BV_ElectAdjusSteerColumUDS": "0x128c",
   "BV_EnginContrModul1UDS": "0x1201",
   "BV_FreshAirBloweFrontUDS": "0x1289",
   "BV_FrontSensoDriveAssisSysteUDS": "0x124a",
   "BV_GaragDoorOpeneContrModulUDS": "0x1291",
   "BV_GatewUDS": "0x1209",
   "BV_GearShiftContrModulUDS": "0x1244",
   "BV_HeadUpDisplUDS": "0x129d",
   "BV_InforContrUnit1UDS": "0x1246",
   "BV_InfotInterUDS": "0x12b2",
   "BV_LaneChangAssisUDS": "0x125f",
   "BV_LightContrLeft2UDS": "0x126a",
   "BV_LightContrLeftUDS": "0x1268",
   "BV_LightContrRight2UDS": "0x126b",
   "BV_LightContrRightUDS": "0x1269",
   "BV_LockElectUDS": "0x1253",
   "BV_MediaPlayePosit1UDS": "0x1280",
   "BV_NightVisioUDS": "0x128d",
   "BV_RearAxleSteerUDS": "0x1290",
   "BV_ReducContrModulUDS": "0x12a3",
   "BV_RollContrSysteUDS": "0x1264",
   "BV_SeatAdjusDriveSideUDS": "0x126c",
   "BV_SeatAdjusPasseSideUDS": "0x126d",
   "BV_SoundSysteUDS": "0x1241",
   "BV_SteerAssisUDS": "0x1245",
   "BV_SteerColumElectUDS": "0x1236",
   "BV_SteerColumLockiUDS": "0x128b",
   "BV_TelemCommuUnitUDS": "0x12a2",
   "BV_TelemDiagnContrUnitUDS": "0x12b3",
   "BV_ThermManagUDS": "0x1288",
   "BV_TirePressMonit1UDS": "0x1237",
   "BV_TrailFunctUDS": "0x1254",
   "BV_TransContrModulUDS": "0x1202",
   "BV_VehicTrackSysteUDS": "0x1294"
  }
 },
 "G1": {
  "gen": "0x0c",
  "confidence": "high",
  "modules": {
   "ACC3": "0x0c40",
   "Airbag": "0x0c04",
   "Anhaenger": "0x0c54",
   "BCM_hinten": "0x0c23",
   "BCM_vorne": "0x0c20",
   "BKE": "0x0c07",
   "BMS2": "0x0c42",
   "BV_AirCondiComprUDS": "0x0c48",
   "BV_BatteChargContrModulUDS": "0x0c70",
   "BV_BatteEnergContrModulUDS": "0x0c42",
   "BV_DriveMotorContrModulUDS_A01": "0x0c43",
   "BV_ECM30TFS": "0x0c01",
   "BV_ECM30_GEN2_TNF": "0x0c01",
   "BV_TransContrModulUDS": "0x0c02",
   "CAN_CAN_Gateway": "0x0c09",
   "DME_BDE_Continental": "0x0c01",
   "EPB": "0x0c32",
   "Frontkamera": "0x0c4a",
   "Getriebesteuerung_PDK": "0x0c02",
   "Head_Unit": "0x0c46",
   "Heckklappe": "0x0c34",
   "Kombiinstrument": "0x0c08",
   "Lenkhilfe": "0x0c45",
   "Lenkstockschalter": "0x0c36",
   "PASM": "0x0c13",
   "PDC": "0x0c12",
   "PDCC": "0x0c2b",
   "PSM": "0x0c05",
   "Quersperre": "0x0c53",
   "RDK": "0x0c37",
   "RDK3": "0x0c37",
   "RealTopview": "0x0c51",
   "Rueckfahrkamera": "0x0c51",
   "Rueckfahrkamera_II": "0x0c51",
   "SCHEINWERFER": "0x0c58",
   "SWA": "0x0c4d",
   "SWA2": "0x0c4d",
   "SWSG_mit_AFS_ALWR": "0x0c2f",
   "Sitzsteuergeraet": "0x0c4c",
   "TUER_HINTEN": "0x0c4f",
   "TUER_VORNE": "0x0c1e",
   "TVTuner": "0x0c4b",
   "Verstaerker": "0x0c41",
   "Waehlhebel": "0x0c44",
   "Zusatzheizung": "0x0c55",
   "Zusatzinstrument": "0x0c1d"
  }
 },
 "G2": {
  "gen": "0x12",
  "confidence": "high",
  "modules": {
   "BV_ActivAccelPedalUDS": "0x128a",
   "BV_ActuaForExterNoiseUDS": "0x1282",
   "BV_ActuaForStrucBorneSoundUDS": "0x1281",
   "BV_AdaptCruisContr2UDS": "0x12a9",
   "BV_AdaptCruisContrInnoDriveUDS": "0x128e",
   "BV_AdaptCruisContrUDS": "0x12aa",
   "BV_AerodContrUnitUDS": "0x1293",
   "BV_AirCondiComprSubUDS": "0x1248",
   "BV_AirCondiUDS": "0x1207",
   "BV_AirbaUDS": "0x1204",
   "BV_AnaloClockUDS": "0x1249",
   "BV_AuxilParkiHeateUDS": "0x1255",
   "BV_BatteChargContrModulUDS": "0x1270",
   "BV_BatteEnergContrModul2UDS": "0x125d",
   "BV_BatteEnergContrModulUDS": "0x1242",
   "BV_BatteJunctBoxUDS": "0x129e",
   "BV_BatteMonitContrModulUDS": "0x125e",
   "BV_BedienSG_hi_MSB": "0x1267",
   "BV_BedienSG_vo_MSB": "0x1266",
   "BV_Brake1UDS": "0x1205",
   "BV_BrakeBoostUDS": "0x1286",
   "BV_CamerSysteRearViewUDS": "0x1251",
   "BV_CeiliLightModulUDS": "0x1283",
   "BV_CellModulContr1UDS": "0x1295",
   "BV_CellModulContr2UDS": "0x1296",
   "BV_CellModulContr3UDS": "0x1297",
   "BV_CellModulContr4UDS": "0x1298",
   "BV_CellModulContr5UDS": "0x1299",
   "BV_CellModulContr6UDS": "0x129a",
   "BV_CellModulContr7UDS": "0x129b",
   "BV_CellModulContr8UDS": "0x129c",
   "BV_CentrElectUDS": "0x1220",
   "BV_CentrModulComfoSysteUDS": "0x1223",
   "BV_Charg1MobilDevicUDS": "0x12b1",
   "BV_ChassContrUDS": "0x1213",
   "BV_ClutcContrUnitSubUDS": "0x129f",
   "BV_ContrHeadRearLeftUDS": "0x1261",
   "BV_ContrHeadRearRightUDS": "0x1262",
   "BV_ContrModul2ForSunroUDS": "0x12a8",
   "BV_ContrModulForSunroUDS": "0x122d",
   "BV_ContrUnitForWiperMotorUDS": "0x1292",
   "BV_ContrUnitLaneChangAssis2UDS": "0x1260",
   "BV_DCDCConveContrModulUDS": "0x127f",
   "BV_DashBoardUDS": "0x1208",
   "BV_DeckLidContrUnitUDS": "0x1234",
   "BV_DisplUnit3ForMultiSysteUDS": "0x1285",
   "BV_DisplUnit4ForMultiSysteUDS": "0x1284",
   "BV_DoorElectDriveSideUDS": "0x1279",
   "BV_DoorElectPasseSideUDS": "0x127a",
   "BV_DoorElectRearDriveSideUDS": "0x127b",
   "BV_DoorElectRearPasseSideUDS": "0x127c",
   "BV_DriveMotorContrModulUDS": "0x1243",
   "BV_ERA_GLONASS": "0x12a5",
   "BV_ElectAdjusSteerColumUDS": "0x128c",
   "BV_EnginContrModul1UDS": "0x1201",
   "BV_FreshAirBloweFrontUDS": "0x1289",
   "BV_FrontSensoDriveAssisSysteUDS": "0x124a",
   "BV_GaragDoorOpeneContrModulUDS": "0x1291",
   "BV_GatewUDS": "0x1209",
   "BV_GearShiftContrModulUDS": "0x1244",
   "BV_HeadUpDisplUDS": "0x129d",
   "BV_InforContrUnit1UDS": "0x1246",
   "BV_InfotInterUDS": "0x12b2",
   "BV_LaneChangAssisUDS": "0x125f",
   "BV_LightContrLeft2UDS": "0x126a",
   "BV_LightContrLeftUDS": "0x1268",
   "BV_LightContrRight2UDS": "0x126b",
   "BV_LightContrRightUDS": "0x1269",
   "BV_LockElectUDS": "0x1253",
   "BV_MediaPlayePosit1UDS": "0x1280",
   "BV_NightVisioUDS": "0x128d",
   "BV_RearAxleSteerUDS": "0x1290",
   "BV_ReducContrModulUDS": "0x12a3",
   "BV_RollContrSysteUDS": "0x1264",
   "BV_SeatAdjusDriveSideUDS": "0x126c",
   "BV_SeatAdjusPasseSideUDS": "0x126d",
   "BV_SeatAdjusRearDriveSideUDS": "0x12a0",
   "BV_SeatAdjusRearPasseSideUDS": "0x12a1",
   "BV_SoundSysteUDS": "0x1241",
   "BV_SteerAssisUDS": "0x1245",
   "BV_SteerColumElectUDS": "0x1236",
   "BV_SteerColumLockiUDS": "0x128b",
   "BV_TVTunerUDS": "0x124b",
   "BV_TelemCommuUnitUDS": "0x12a2",
   "BV_TelemDiagnContrUnitUDS": "0x12b3",
   "BV_ThermManagUDS": "0x1288",
   "BV_TirePressMonit1UDS": "0x1237",
   "BV_TrailFunctUDS": "0x1254",
   "BV_TransContrModulUDS": "0x1202",
   "BV_VehicTrackSysteUDS": "0x1294"
  }
 },
 "G3": {
  "gen": "0x16",
  "confidence": "medium",
  "modules": {
   "BV_ActuaForExterNoiseUDS": "0x1682",
   "BV_ActuaForStrucBorneSoundUDS": "0x1681",
   "BV_AdaptCruisContrUDS": "0x1640",
   "BV_AerodContrUnitUDS": "0x1693",
   "BV_AirCondiUDS": "0x1607",
   "BV_AirbaUDS": "0x1604",
   "BV_AntenContrModulUDS": "0x1663",
   "BV_AuxilParkiHeateUDS": "0x1655",
   "BV_BatteChargContrModulUDS": "0x1670",
   "BV_BatteEnergContrModulUDS": "0x1642",
   "BV_BeameModulMatriHeadlLeftUDS": "0x16b9",
   "BV_BeameModulMatriHeadlRightUDS": "0x16b8",
   "BV_BedienSG_hi_MSB": "0x1667",
   "BV_BedienSG_vo_MSB": "0x1666",
   "BV_Brake1UDS": "0x1605",
   "BV_BrakeBoostUDS": "0x1686",
   "BV_CamerSysteRearViewUDS": "0x1651",
   "BV_CentrElectUDS": "0x1620",
   "BV_CentrModulComfoSysteUDS": "0x1623",
   "BV_Charg1MobilDevicUDS": "0x16b1",
   "BV_Charg2MobilDevicUDS": "0x16ba",
   "BV_ChassContrUDS": "0x1613",
   "BV_ContrModul2ForSunroUDS": "0x16a8",
   "BV_ContrModulForSunroUDS": "0x162d",
   "BV_ContrUnitDigitMatriLightUDS": "0x1658",
   "BV_ContrUnitLaneChangAssis2UDS": "0x1660",
   "BV_DCDCConveContrModulHVUDS": "0x16b4",
   "BV_DashBoardUDS": "0x1608",
   "BV_DeckLidContrUnitUDS": "0x1634",
   "BV_DoorElectDriveSideUDS": "0x1679",
   "BV_DoorElectPasseSideUDS": "0x167a",
   "BV_DoorElectRearDriveSideUDS": "0x167b",
   "BV_DoorElectRearPasseSideUDS": "0x167c",
   "BV_DriveMotorContrModulUDS": "0x1643",
   "BV_EnginContrModul1UDS": "0x1601",
   "BV_FrontCorneRadar1UDS": "0x167e",
   "BV_FrontCorneRadar2UDS": "0x167d",
   "BV_FrontSensoDriveAssisSysteUDS": "0x168f",
   "BV_GatewUDS": "0x1609",
   "BV_GearShiftContrModulUDS": "0x1644",
   "BV_HeadUpDisplUDS": "0x169d",
   "BV_InforContrUnit1UDS": "0x1646",
   "BV_InfotInterUDS": "0x16b2",
   "BV_LaneChangAssisUDS": "0x165f",
   "BV_LightContrLeft2UDS": "0x166a",
   "BV_LightContrRight2UDS": "0x166b",
   "BV_LockElectUDS": "0x1653",
   "BV_NightVisioUDS": "0x168d",
   "BV_RearAxleSteerUDS": "0x1690",
   "BV_RollContrSysteUDS": "0x1664",
   "BV_SeatAdjusDriveSideUDS": "0x166c",
   "BV_SeatAdjusPasseSideUDS": "0x166d",
   "BV_SeatAdjusRearDriveSideUDS": "0x16a0",
   "BV_SeatAdjusRearPasseSideUDS": "0x16a1",
   "BV_SoundSysteUDS": "0x1641",
   "BV_SteerAssisUDS": "0x1645",
   "BV_SteerColumElectUDS": "0x1636",
   "BV_SteerColumLockiUDS": "0x168b",
   "BV_TelemCommuUnitUDS": "0x16a2",
   "BV_TelemDiagnContrUnitUDS": "0x16b3",
   "BV_ThermManagUDS": "0x1688",
   "BV_TirePressMonit1UDS": "0x1637",
   "BV_TrailFunctUDS": "0x1654",
   "BV_TransContrModulUDS": "0x1602"
  }
 },
 "J1": {
  "gen": "0x15",
  "confidence": "high",
  "modules": {
   "BV_ActuaForExterNoiseUDS": "0x1582",
   "BV_ActuaForStrucBorneSoundUDS": "0x1581",
   "BV_AdaptCruisContrUDS": "0x1540",
   "BV_AerodContrUnitUDS": "0x1593",
   "BV_AirCondiComprSubUDS": "0x1548",
   "BV_AirCondiUDS": "0x1507",
   "BV_AirbaUDS": "0x1504",
   "BV_AnaloClockUDS": "0x1549",
   "BV_AntenContrModulUDS": "0x1563",
   "BV_BatteChargContrModulUDS": "0x1570",
   "BV_BatteEnergContrModulUDS": "0x1542",
   "BV_BatteMonitContrModulUDS": "0x155e",
   "BV_BeameModulMatriHeadlLeftUDS": "0x15b9",
   "BV_BeameModulMatriHeadlRightUDS": "0x15b8",
   "BV_BedienSG_hi_MSB": "0x1567",
   "BV_Brake1UDS": "0x1505",
   "BV_BrakeBoostUDS": "0x1586",
   "BV_CamerSysteRearViewUDS": "0x1551",
   "BV_CeiliLightModulUDS": "0x1583",
   "BV_CentrElectUDS": "0x1520",
   "BV_CentrModulComfoSysteUDS": "0x1523",
   "BV_Charg1MobilDevicUDS": "0x15b1",
   "BV_ChassContrUDS": "0x1513",
   "BV_ContrModulForSunroUDS": "0x152d",
   "BV_ContrUnitDigitMatriLightUDS": "0x1558",
   "BV_ContrUnitForWiperMotorUDS": "0x1592",
   "BV_ContrUnitLaneChangAssis2UDS": "0x1560",
   "BV_DCDCConveContrModulHV2UDS": "0x15b5",
   "BV_DCDCConveContrModulHVUDS": "0x15b7",
   "BV_DashBoardUDS": "0x1508",
   "BV_DeckLidContrUnitUDS": "0x1534",
   "BV_DoorElectDriveSideUDS": "0x1579",
   "BV_DoorElectPasseSideUDS": "0x157a",
   "BV_DoorElectRearDriveSideUDS": "0x157b",
   "BV_DoorElectRearPasseSideUDS": "0x157c",
   "BV_DriveMotorContrModulUDS": "0x1543",
   "BV_ElectAdjusSteerColumUDS": "0x158c",
   "BV_EnginContrModul1UDS": "0x1501",
   "BV_FrontCorneRadar1UDS": "0x157e",
   "BV_FrontCorneRadar2UDS": "0x157d",
   "BV_FrontSensoDriveAssisSysteUDS": "0x158f",
   "BV_GaragDoorOpeneContrModulUDS": "0x1591",
   "BV_GatewUDS": "0x1509",
   "BV_GearShiftContrModulUDS": "0x1544",
   "BV_HeadUpDisplUDS": "0x159d",
   "BV_InforContrUnit1UDS": "0x1546",
   "BV_InfotInterUDS": "0x15b2",
   "BV_LaneChangAssisUDS": "0x155f",
   "BV_LightContrLeft2UDS": "0x156a",
   "BV_LightContrRight2UDS": "0x156b",
   "BV_LockElectUDS": "0x1553",
   "BV_NightVisioUDS": "0x158d",
   "BV_OverTheAirFunctContrUnitUDS": "0x15b6",
   "BV_RearAxleSteerUDS": "0x1590",
   "BV_RollContrSysteUDS": "0x1564",
   "BV_SeatAdjusDriveSideUDS": "0x156c",
   "BV_SeatAdjusPasseSideUDS": "0x156d",
   "BV_SoundSysteUDS": "0x1541",
   "BV_SteerAssisUDS": "0x1545",
   "BV_SteerColumElectUDS": "0x1536",
   "BV_TelemCommuUnitUDS": "0x15a2",
   "BV_TelemDiagnContrUnitUDS": "0x15b3",
   "BV_ThermManagUDS": "0x1588",
   "BV_TirePressMonit1UDS": "0x1537",
   "BV_TrailFunctUDS": "0x1554",
   "BV_ValveBlock1InDriveSideFrontSeatUDS": "0x156e",
   "BV_ValveBlock1InPasseSideFrontSeatUDS": "0x156f",
   "BV_ValveBlock2InDriveSideFrontSeatUDS": "0x1577",
   "BV_ValveBlock2InPasseSideFrontSeatUDS": "0x1578"
  }
 }
};
export const SYSTEM_LABEL_BASE = {
 "安全气囊": "0x0e04",
 "网关": "0x0e09",
 "ECM/DME(发动机控制模块)": "0x0e01",
 "Tiptronic 变速器控制": "0x0e02",
 "选档杆": "0x0e44",
 "IC(仪表)": "0x0e08",
 "转向盘电子设备": "0x0e36",
 "附加仪表 - 时钟": "0x0e1d",
 "PCM/CDR（通信管理/CD、收音机）": "0x0e46",
 "电视调谐器": "0x0e4b",
 "外部放大器": "0x0e41",
 "AC(空调系统)": "0x0e07",
 "驻车辅助系统": "0x0e12",
 "驻车制动器": "0x0e32",
 "轮胎压力监控 （TPM）": "0x0e37",
 "水平高度控制/PASM": "0x0e13",
 "EPS(电动助力转向系统)": "0x0e45",
 "ESP/PSM(电控稳定系统)": "0x0e05",
 "前端电子设备": "0x0e20",
 "后端电子设备": "0x0e23",
 "左侧前照灯": "0x0e58",
 "中央前照灯": "0x0e58",
 "右前照灯": "0x0e58",
 "驾驶员侧座椅存储器": "0x0e4c",
 "乘客侧座椅存储器": "0x0e4e",
 "驾驶员侧车门": "0x0e1e",
 "乘客侧车门": "0x0e1f",
 "可折叠顶篷": "0x0e27",
 "CCS/ACC(巡航控制系统)": "0x0e40",
 "前摄像头": "0x0e4a",
 "倒车摄像头": "0x0e51",
 "调音器": "0x0e57",
 "车道变换辅助系统，右侧（主设备）": "0x0f4d",
 "车道变换辅助系统，左侧（从动设备）": "0x0f4d",
 "紧急呼叫系统 （ERA Glonass）": "0x0ea5"
};
export const PLATFORM_DME = {
 "9X1": {
  "sysId": "0x0e01",
  "modules": [
   "BV_ECM_UDS",
   "DME_BDE_Continental"
  ]
 },
 "9X6": {
  "sysId": "0x0101",
  "modules": [
   "9x6_DME_ME7_11_M",
   "9x6_DME_ME7_11_S",
   "9x6_DME_ME7_2",
   "9x6_DME_ME7_8",
   "9x6_DME_M_5_2_2"
  ]
 },
 "9X7": {
  "sysId": "0x0501",
  "modules": [
   "_9x7_dme_me78",
   "_9x7_dme_me781"
  ]
 },
 "CAJUN": {
  "sysId": "0x0f01",
  "modules": [
   "BV_ECM20_FSI",
   "BV_ECM30_GEN2_TNF",
   "BV_ECM_UDS",
   "DME_BDE_Continental"
  ]
 },
 "CS1": {
  "sysId": "0x1301",
  "modules": [
   "DME_BDE_Continental"
  ]
 },
 "E2": {
  "sysId": "0x0b01",
  "modules": [
   "BV_ECM30TFS",
   "BV_ECM30TNF",
   "BV_ECM30_GEN2_TNF",
   "BV_ECM36FSI",
   "BV_ECM42TDI",
   "BV_ECM_UDS",
   "DME_BDE_Continental",
   "DME_SIMOS_30_TFSI"
  ]
 },
 "G1": {
  "sysId": "0x0c01",
  "modules": [
   "BV_ECM30TFS",
   "BV_ECM30_GEN2_TNF",
   "DME_BDE_Continental"
  ]
 }
};
export const COMM_ADDR_BY_SYSID = {
 "0x0b12": {
  "tx": 1802,
  "rx": 1908
 },
 "0x0b37": {
  "tx": 1803,
  "rx": 1909
 },
 "0x0b36": {
  "tx": 1804,
  "rx": 1910
 },
 "0x0b23": {
  "tx": 1805,
  "rx": 1911
 },
 "0x0b20": {
  "tx": 1806,
  "rx": 1912
 },
 "0x0b35": {
  "tx": 1807,
  "rx": 1913
 },
 "0x0b09": {
  "tx": 1808,
  "rx": 1914
 },
 "0x0b45": {
  "tx": 1810,
  "rx": 1916
 },
 "0x0b05": {
  "tx": 1811,
  "rx": 1917
 },
 "0x0b08": {
  "tx": 1812,
  "rx": 1918
 },
 "0x0b04": {
  "tx": 1813,
  "rx": 1919
 },
 "0x0b48": {
  "tx": 1817,
  "rx": 1923
 },
 "0x0b2b": {
  "tx": 1826,
  "rx": 1932
 },
 "0x0b34": {
  "tx": 1827,
  "rx": 1933
 },
 "0x0b2f": {
  "tx": 1829,
  "rx": 1935
 },
 "0x0b1d": {
  "tx": 1833,
  "rx": 1939
 },
 "0x0b70": {
  "tx": 1860,
  "rx": 1966
 },
 "0x0b07": {
  "tx": 1862,
  "rx": 1968
 },
 "0x0b54": {
  "tx": 1863,
  "rx": 1969
 },
 "0x0b4d": {
  "tx": 1870,
  "rx": 1976
 },
 "0x0b4a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x0b49": {
  "tx": 1872,
  "rx": 1978
 },
 "0x0b32": {
  "tx": 1874,
  "rx": 1980
 },
 "0x0b30": {
  "tx": 1876,
  "rx": 1982
 },
 "0x0b13": {
  "tx": 1877,
  "rx": 1983
 },
 "0x0b40": {
  "tx": 1879,
  "rx": 1985
 },
 "0x0ba5": {
  "tx": 1895,
  "rx": 2001
 },
 "0x0b51": {
  "tx": 1897,
  "rx": 2003
 },
 "0x0b4b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x0b41": {
  "tx": 1903,
  "rx": 2009
 },
 "0x0b80": {
  "tx": 1904,
  "rx": 2010
 },
 "0x0b46": {
  "tx": 1907,
  "rx": 2013
 },
 "0x0b01": {
  "tx": 2016,
  "rx": 2024
 },
 "0x0b02": {
  "tx": 2017,
  "rx": 2025
 },
 "0x0bb0": {
  "tx": 2018,
  "rx": 2026
 },
 "0x0b42": {
  "tx": 2021,
  "rx": 2029
 },
 "0x0b43": {
  "tx": 2022,
  "rx": 2030
 },
 "0x0c12": {
  "tx": 1802,
  "rx": 1908
 },
 "0x0c37": {
  "tx": 1803,
  "rx": 1909
 },
 "0x0c36": {
  "tx": 1804,
  "rx": 1910
 },
 "0x0c23": {
  "tx": 1805,
  "rx": 1911
 },
 "0x0c20": {
  "tx": 1806,
  "rx": 1912
 },
 "0x0c09": {
  "tx": 1808,
  "rx": 1914
 },
 "0x0c45": {
  "tx": 1810,
  "rx": 1916
 },
 "0x0c05": {
  "tx": 1811,
  "rx": 1917
 },
 "0x0c08": {
  "tx": 1812,
  "rx": 1918
 },
 "0x0c04": {
  "tx": 1813,
  "rx": 1919
 },
 "0x0c48": {
  "tx": 1817,
  "rx": 1923
 },
 "0x0c2b": {
  "tx": 1826,
  "rx": 1932
 },
 "0x0c34": {
  "tx": 1827,
  "rx": 1933
 },
 "0x0c2f": {
  "tx": 1829,
  "rx": 1935
 },
 "0x0c1d": {
  "tx": 1833,
  "rx": 1939
 },
 "0x0c70": {
  "tx": 1860,
  "rx": 1966
 },
 "0x0c07": {
  "tx": 1862,
  "rx": 1968
 },
 "0x0c4d": {
  "tx": 1870,
  "rx": 1976
 },
 "0x0c4a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x0c32": {
  "tx": 1874,
  "rx": 1980
 },
 "0x0c44": {
  "tx": 1875,
  "rx": 1981
 },
 "0x0c30": {
  "tx": 1876,
  "rx": 1982
 },
 "0x0c13": {
  "tx": 1877,
  "rx": 1983
 },
 "0x0c40": {
  "tx": 1879,
  "rx": 1985
 },
 "0x0c51": {
  "tx": 1897,
  "rx": 2003
 },
 "0x0c4b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x0c41": {
  "tx": 1903,
  "rx": 2009
 },
 "0x0c46": {
  "tx": 1907,
  "rx": 2013
 },
 "0x0c01": {
  "tx": 2016,
  "rx": 2024
 },
 "0x0c42": {
  "tx": 2021,
  "rx": 2029
 },
 "0x0c43": {
  "tx": 2022,
  "rx": 2030
 },
 "0x0d60": {
  "tx": 1234,
  "rx": 562
 },
 "0x0d12": {
  "tx": 1802,
  "rx": 1908
 },
 "0x0d37": {
  "tx": 1803,
  "rx": 1909
 },
 "0x0d36": {
  "tx": 1804,
  "rx": 1910
 },
 "0x0d23": {
  "tx": 1805,
  "rx": 1911
 },
 "0x0d20": {
  "tx": 1806,
  "rx": 1912
 },
 "0x0d09": {
  "tx": 1808,
  "rx": 1914
 },
 "0x0d45": {
  "tx": 1810,
  "rx": 1916
 },
 "0x0d05": {
  "tx": 1811,
  "rx": 1917
 },
 "0x0d08": {
  "tx": 1812,
  "rx": 1918
 },
 "0x0d04": {
  "tx": 1813,
  "rx": 1919
 },
 "0x0d02": {
  "tx": 1822,
  "rx": 1928
 },
 "0x0d2f": {
  "tx": 1829,
  "rx": 1935
 },
 "0x0d1d": {
  "tx": 1833,
  "rx": 1939
 },
 "0x0d27": {
  "tx": 1837,
  "rx": 1943
 },
 "0x0d07": {
  "tx": 1862,
  "rx": 1968
 },
 "0x0d5f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x0d4a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x0d32": {
  "tx": 1874,
  "rx": 1980
 },
 "0x0d44": {
  "tx": 1875,
  "rx": 1981
 },
 "0x0d30": {
  "tx": 1876,
  "rx": 1982
 },
 "0x0d13": {
  "tx": 1877,
  "rx": 1983
 },
 "0x0d40": {
  "tx": 1879,
  "rx": 1985
 },
 "0x0da5": {
  "tx": 1895,
  "rx": 2001
 },
 "0x0d51": {
  "tx": 1897,
  "rx": 2003
 },
 "0x0d4b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x0d41": {
  "tx": 1903,
  "rx": 2009
 },
 "0x0d46": {
  "tx": 1907,
  "rx": 2013
 },
 "0x0d01": {
  "tx": 2016,
  "rx": 2024
 },
 "0x0e60": {
  "tx": 1234,
  "rx": 562
 },
 "0x0e12": {
  "tx": 1802,
  "rx": 1908
 },
 "0x0e37": {
  "tx": 1803,
  "rx": 1909
 },
 "0x0e36": {
  "tx": 1804,
  "rx": 1910
 },
 "0x0e23": {
  "tx": 1805,
  "rx": 1911
 },
 "0x0e20": {
  "tx": 1806,
  "rx": 1912
 },
 "0x0e52": {
  "tx": 1807,
  "rx": 1913
 },
 "0x0e09": {
  "tx": 1808,
  "rx": 1914
 },
 "0x0e45": {
  "tx": 1810,
  "rx": 1916
 },
 "0x0e05": {
  "tx": 1811,
  "rx": 1917
 },
 "0x0e08": {
  "tx": 1812,
  "rx": 1918
 },
 "0x0e04": {
  "tx": 1813,
  "rx": 1919
 },
 "0x0e02": {
  "tx": 1822,
  "rx": 1928
 },
 "0x0e2b": {
  "tx": 1826,
  "rx": 1932
 },
 "0x0e2f": {
  "tx": 1829,
  "rx": 1935
 },
 "0x0e1d": {
  "tx": 1833,
  "rx": 1939
 },
 "0x0e27": {
  "tx": 1837,
  "rx": 1943
 },
 "0x0e07": {
  "tx": 1862,
  "rx": 1968
 },
 "0x0e5f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x0e4a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x0e32": {
  "tx": 1874,
  "rx": 1980
 },
 "0x0e44": {
  "tx": 1875,
  "rx": 1981
 },
 "0x0e30": {
  "tx": 1876,
  "rx": 1982
 },
 "0x0e13": {
  "tx": 1877,
  "rx": 1983
 },
 "0x0e40": {
  "tx": 1879,
  "rx": 1985
 },
 "0x0e5b": {
  "tx": 1881,
  "rx": 1987
 },
 "0x0e59": {
  "tx": 1888,
  "rx": 1994
 },
 "0x0e5a": {
  "tx": 1889,
  "rx": 1995
 },
 "0x0ea5": {
  "tx": 1895,
  "rx": 2001
 },
 "0x0e51": {
  "tx": 1897,
  "rx": 2003
 },
 "0x0e4b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x0e41": {
  "tx": 1903,
  "rx": 2009
 },
 "0x0e46": {
  "tx": 1907,
  "rx": 2013
 },
 "0x0e01": {
  "tx": 2016,
  "rx": 2024
 },
 "0x0f60": {
  "tx": 1234,
  "rx": 562
 },
 "0x0f12": {
  "tx": 1802,
  "rx": 1908
 },
 "0x0f37": {
  "tx": 1803,
  "rx": 1909
 },
 "0x0f36": {
  "tx": 1804,
  "rx": 1910
 },
 "0x0f23": {
  "tx": 1805,
  "rx": 1911
 },
 "0x0f20": {
  "tx": 1806,
  "rx": 1912
 },
 "0x0f35": {
  "tx": 1807,
  "rx": 1913
 },
 "0x0f09": {
  "tx": 1808,
  "rx": 1914
 },
 "0x0f45": {
  "tx": 1810,
  "rx": 1916
 },
 "0x0f05": {
  "tx": 1811,
  "rx": 1917
 },
 "0x0f08": {
  "tx": 1812,
  "rx": 1918
 },
 "0x0f04": {
  "tx": 1813,
  "rx": 1919
 },
 "0x0f34": {
  "tx": 1827,
  "rx": 1933
 },
 "0x0f1d": {
  "tx": 1833,
  "rx": 1939
 },
 "0x0f56": {
  "tx": 1834,
  "rx": 1940
 },
 "0x0f07": {
  "tx": 1862,
  "rx": 1968
 },
 "0x0f54": {
  "tx": 1863,
  "rx": 1969
 },
 "0x0f4d": {
  "tx": 1870,
  "rx": 1976
 },
 "0x0f4a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x0f49": {
  "tx": 1872,
  "rx": 1978
 },
 "0x0f32": {
  "tx": 1874,
  "rx": 1980
 },
 "0x0f13": {
  "tx": 1877,
  "rx": 1983
 },
 "0x0f40": {
  "tx": 1879,
  "rx": 1985
 },
 "0x0fa5": {
  "tx": 1895,
  "rx": 2001
 },
 "0x0f51": {
  "tx": 1897,
  "rx": 2003
 },
 "0x0f4b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x0f41": {
  "tx": 1903,
  "rx": 2009
 },
 "0x0f80": {
  "tx": 1904,
  "rx": 2010
 },
 "0x0f46": {
  "tx": 1907,
  "rx": 2013
 },
 "0x0f01": {
  "tx": 2016,
  "rx": 2024
 },
 "0x0f02": {
  "tx": 2017,
  "rx": 2025
 },
 "0x1037": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1076": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1023": {
  "tx": 1805,
  "rx": 1911
 },
 "0x1020": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1009": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1045": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1005": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1008": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1004": {
  "tx": 1813,
  "rx": 1919
 },
 "0x1048": {
  "tx": 1817,
  "rx": 1923
 },
 "0x1002": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1075": {
  "tx": 1828,
  "rx": 1934
 },
 "0x1074": {
  "tx": 1846,
  "rx": 1952
 },
 "0x1072": {
  "tx": 1851,
  "rx": 1957
 },
 "0x1070": {
  "tx": 1860,
  "rx": 1966
 },
 "0x1007": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1032": {
  "tx": 1874,
  "rx": 1980
 },
 "0x1044": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1013": {
  "tx": 1877,
  "rx": 1983
 },
 "0x105b": {
  "tx": 1881,
  "rx": 1987
 },
 "0x1059": {
  "tx": 1888,
  "rx": 1994
 },
 "0x105a": {
  "tx": 1889,
  "rx": 1995
 },
 "0x1073": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1001": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1042": {
  "tx": 2021,
  "rx": 2029
 },
 "0x1043": {
  "tx": 2022,
  "rx": 2030
 },
 "0x1071": {
  "tx": 2023,
  "rx": 2031
 },
 "0x1137": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1136": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1120": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1135": {
  "tx": 1807,
  "rx": 1913
 },
 "0x1109": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1145": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1105": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1108": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1104": {
  "tx": 1813,
  "rx": 1919
 },
 "0x119d": {
  "tx": 1819,
  "rx": 1925
 },
 "0x1181": {
  "tx": 1820,
  "rx": 1926
 },
 "0x1153": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1134": {
  "tx": 1827,
  "rx": 1933
 },
 "0x1193": {
  "tx": 1828,
  "rx": 1934
 },
 "0x118d": {
  "tx": 1831,
  "rx": 1937
 },
 "0x11a3": {
  "tx": 1834,
  "rx": 1940
 },
 "0x1194": {
  "tx": 1835,
  "rx": 1941
 },
 "0x1187": {
  "tx": 1838,
  "rx": 1944
 },
 "0x118b": {
  "tx": 1841,
  "rx": 1947
 },
 "0x1186": {
  "tx": 1851,
  "rx": 1957
 },
 "0x117b": {
  "tx": 1854,
  "rx": 1960
 },
 "0x117c": {
  "tx": 1855,
  "rx": 1961
 },
 "0x117f": {
  "tx": 1857,
  "rx": 1963
 },
 "0x1188": {
  "tx": 1858,
  "rx": 1964
 },
 "0x1170": {
  "tx": 1860,
  "rx": 1966
 },
 "0x1107": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1154": {
  "tx": 1863,
  "rx": 1969
 },
 "0x11b2": {
  "tx": 1865,
  "rx": 1971
 },
 "0x1179": {
  "tx": 1866,
  "rx": 1972
 },
 "0x117a": {
  "tx": 1867,
  "rx": 1973
 },
 "0x116c": {
  "tx": 1868,
  "rx": 1974
 },
 "0x116d": {
  "tx": 1869,
  "rx": 1975
 },
 "0x115f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x118f": {
  "tx": 1871,
  "rx": 1977
 },
 "0x1144": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1140": {
  "tx": 1879,
  "rx": 1985
 },
 "0x1190": {
  "tx": 1888,
  "rx": 1994
 },
 "0x1182": {
  "tx": 1892,
  "rx": 1998
 },
 "0x11a2": {
  "tx": 1895,
  "rx": 2001
 },
 "0x1151": {
  "tx": 1897,
  "rx": 2003
 },
 "0x1155": {
  "tx": 1898,
  "rx": 2004
 },
 "0x1141": {
  "tx": 1903,
  "rx": 2009
 },
 "0x1180": {
  "tx": 1904,
  "rx": 2010
 },
 "0x1146": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1101": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1102": {
  "tx": 2017,
  "rx": 2025
 },
 "0x1237": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1236": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1220": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1209": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1245": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1205": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1208": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1204": {
  "tx": 1813,
  "rx": 1919
 },
 "0x129d": {
  "tx": 1819,
  "rx": 1925
 },
 "0x1281": {
  "tx": 1820,
  "rx": 1926
 },
 "0x1253": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1234": {
  "tx": 1827,
  "rx": 1933
 },
 "0x1293": {
  "tx": 1828,
  "rx": 1934
 },
 "0x128d": {
  "tx": 1831,
  "rx": 1937
 },
 "0x12a3": {
  "tx": 1834,
  "rx": 1940
 },
 "0x1294": {
  "tx": 1835,
  "rx": 1941
 },
 "0x128b": {
  "tx": 1841,
  "rx": 1947
 },
 "0x1286": {
  "tx": 1851,
  "rx": 1957
 },
 "0x127b": {
  "tx": 1854,
  "rx": 1960
 },
 "0x127c": {
  "tx": 1855,
  "rx": 1961
 },
 "0x127f": {
  "tx": 1857,
  "rx": 1963
 },
 "0x1288": {
  "tx": 1858,
  "rx": 1964
 },
 "0x1270": {
  "tx": 1860,
  "rx": 1966
 },
 "0x1207": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1254": {
  "tx": 1863,
  "rx": 1969
 },
 "0x12b2": {
  "tx": 1865,
  "rx": 1971
 },
 "0x1279": {
  "tx": 1866,
  "rx": 1972
 },
 "0x127a": {
  "tx": 1867,
  "rx": 1973
 },
 "0x126c": {
  "tx": 1868,
  "rx": 1974
 },
 "0x126d": {
  "tx": 1869,
  "rx": 1975
 },
 "0x125f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x124a": {
  "tx": 1871,
  "rx": 1977
 },
 "0x1244": {
  "tx": 1875,
  "rx": 1981
 },
 "0x12a9": {
  "tx": 1878,
  "rx": 1984
 },
 "0x12aa": {
  "tx": 1879,
  "rx": 1985
 },
 "0x1290": {
  "tx": 1888,
  "rx": 1994
 },
 "0x1282": {
  "tx": 1892,
  "rx": 1998
 },
 "0x12a2": {
  "tx": 1895,
  "rx": 2001
 },
 "0x1251": {
  "tx": 1897,
  "rx": 2003
 },
 "0x1255": {
  "tx": 1898,
  "rx": 2004
 },
 "0x124b": {
  "tx": 1901,
  "rx": 2007
 },
 "0x1241": {
  "tx": 1903,
  "rx": 2009
 },
 "0x1280": {
  "tx": 1904,
  "rx": 2010
 },
 "0x1246": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1201": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1202": {
  "tx": 2017,
  "rx": 2025
 },
 "0x1337": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1336": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1323": {
  "tx": 1805,
  "rx": 1911
 },
 "0x1320": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1309": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1345": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1305": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1308": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1304": {
  "tx": 1813,
  "rx": 1919
 },
 "0x1302": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1307": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1344": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1301": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1437": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1436": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1420": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1435": {
  "tx": 1807,
  "rx": 1913
 },
 "0x1409": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1445": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1405": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1408": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1404": {
  "tx": 1813,
  "rx": 1919
 },
 "0x1481": {
  "tx": 1820,
  "rx": 1926
 },
 "0x1493": {
  "tx": 1828,
  "rx": 1934
 },
 "0x148d": {
  "tx": 1831,
  "rx": 1937
 },
 "0x1494": {
  "tx": 1835,
  "rx": 1941
 },
 "0x14ab": {
  "tx": 1837,
  "rx": 1943
 },
 "0x148b": {
  "tx": 1841,
  "rx": 1947
 },
 "0x1486": {
  "tx": 1851,
  "rx": 1957
 },
 "0x1488": {
  "tx": 1858,
  "rx": 1964
 },
 "0x1479": {
  "tx": 1866,
  "rx": 1972
 },
 "0x147a": {
  "tx": 1867,
  "rx": 1973
 },
 "0x146c": {
  "tx": 1868,
  "rx": 1974
 },
 "0x146d": {
  "tx": 1869,
  "rx": 1975
 },
 "0x145f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x148f": {
  "tx": 1871,
  "rx": 1977
 },
 "0x1444": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1440": {
  "tx": 1879,
  "rx": 1985
 },
 "0x14ac": {
  "tx": 1881,
  "rx": 1987
 },
 "0x14ae": {
  "tx": 1888,
  "rx": 1994
 },
 "0x14af": {
  "tx": 1889,
  "rx": 1995
 },
 "0x14a2": {
  "tx": 1895,
  "rx": 2001
 },
 "0x1451": {
  "tx": 1897,
  "rx": 2003
 },
 "0x1441": {
  "tx": 1903,
  "rx": 2009
 },
 "0x1446": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1401": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1402": {
  "tx": 2017,
  "rx": 2025
 },
 "0x1537": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1536": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1520": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1509": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1545": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1505": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1508": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1504": {
  "tx": 1813,
  "rx": 1919
 },
 "0x159d": {
  "tx": 1819,
  "rx": 1925
 },
 "0x1581": {
  "tx": 1820,
  "rx": 1926
 },
 "0x1553": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1534": {
  "tx": 1827,
  "rx": 1933
 },
 "0x1593": {
  "tx": 1828,
  "rx": 1934
 },
 "0x158d": {
  "tx": 1831,
  "rx": 1937
 },
 "0x158b": {
  "tx": 1841,
  "rx": 1947
 },
 "0x1586": {
  "tx": 1851,
  "rx": 1957
 },
 "0x157b": {
  "tx": 1854,
  "rx": 1960
 },
 "0x157c": {
  "tx": 1855,
  "rx": 1961
 },
 "0x1588": {
  "tx": 1858,
  "rx": 1964
 },
 "0x1570": {
  "tx": 1860,
  "rx": 1966
 },
 "0x1507": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1554": {
  "tx": 1863,
  "rx": 1969
 },
 "0x15b2": {
  "tx": 1865,
  "rx": 1971
 },
 "0x1579": {
  "tx": 1866,
  "rx": 1972
 },
 "0x157a": {
  "tx": 1867,
  "rx": 1973
 },
 "0x156c": {
  "tx": 1868,
  "rx": 1974
 },
 "0x156d": {
  "tx": 1869,
  "rx": 1975
 },
 "0x155f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x158f": {
  "tx": 1871,
  "rx": 1977
 },
 "0x1544": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1540": {
  "tx": 1879,
  "rx": 1985
 },
 "0x1590": {
  "tx": 1888,
  "rx": 1994
 },
 "0x1582": {
  "tx": 1892,
  "rx": 1998
 },
 "0x15a2": {
  "tx": 1895,
  "rx": 2001
 },
 "0x1551": {
  "tx": 1897,
  "rx": 2003
 },
 "0x1541": {
  "tx": 1903,
  "rx": 2009
 },
 "0x1546": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1501": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1637": {
  "tx": 1803,
  "rx": 1909
 },
 "0x1636": {
  "tx": 1804,
  "rx": 1910
 },
 "0x1620": {
  "tx": 1806,
  "rx": 1912
 },
 "0x1609": {
  "tx": 1808,
  "rx": 1914
 },
 "0x1645": {
  "tx": 1810,
  "rx": 1916
 },
 "0x1605": {
  "tx": 1811,
  "rx": 1917
 },
 "0x1608": {
  "tx": 1812,
  "rx": 1918
 },
 "0x1604": {
  "tx": 1813,
  "rx": 1919
 },
 "0x169d": {
  "tx": 1819,
  "rx": 1925
 },
 "0x1681": {
  "tx": 1820,
  "rx": 1926
 },
 "0x1653": {
  "tx": 1822,
  "rx": 1928
 },
 "0x1634": {
  "tx": 1827,
  "rx": 1933
 },
 "0x1693": {
  "tx": 1828,
  "rx": 1934
 },
 "0x168d": {
  "tx": 1831,
  "rx": 1937
 },
 "0x168b": {
  "tx": 1841,
  "rx": 1947
 },
 "0x1686": {
  "tx": 1851,
  "rx": 1957
 },
 "0x167b": {
  "tx": 1854,
  "rx": 1960
 },
 "0x167c": {
  "tx": 1855,
  "rx": 1961
 },
 "0x1688": {
  "tx": 1858,
  "rx": 1964
 },
 "0x1670": {
  "tx": 1860,
  "rx": 1966
 },
 "0x1607": {
  "tx": 1862,
  "rx": 1968
 },
 "0x1654": {
  "tx": 1863,
  "rx": 1969
 },
 "0x16b2": {
  "tx": 1865,
  "rx": 1971
 },
 "0x1679": {
  "tx": 1866,
  "rx": 1972
 },
 "0x167a": {
  "tx": 1867,
  "rx": 1973
 },
 "0x166c": {
  "tx": 1868,
  "rx": 1974
 },
 "0x166d": {
  "tx": 1869,
  "rx": 1975
 },
 "0x165f": {
  "tx": 1870,
  "rx": 1976
 },
 "0x168f": {
  "tx": 1871,
  "rx": 1977
 },
 "0x1644": {
  "tx": 1875,
  "rx": 1981
 },
 "0x1640": {
  "tx": 1879,
  "rx": 1985
 },
 "0x1690": {
  "tx": 1888,
  "rx": 1994
 },
 "0x1682": {
  "tx": 1892,
  "rx": 1998
 },
 "0x16a2": {
  "tx": 1895,
  "rx": 2001
 },
 "0x1651": {
  "tx": 1897,
  "rx": 2003
 },
 "0x1655": {
  "tx": 1898,
  "rx": 2004
 },
 "0x1641": {
  "tx": 1903,
  "rx": 2009
 },
 "0x1646": {
  "tx": 1907,
  "rx": 2013
 },
 "0x1601": {
  "tx": 2016,
  "rx": 2024
 },
 "0x1602": {
  "tx": 2017,
  "rx": 2025
 },
 "0x0301": {
  "tx": 64,
  "rx": 96
 },
 "0x030e": {
  "tx": 1248,
  "rx": 1264
 },
 "0x030f": {
  "tx": 1262,
  "rx": 1278
 },
 "0x040b": {
  "tx": 1472,
  "rx": 1728
 },
 "0x041e": {
  "tx": 1474,
  "rx": 1730
 },
 "0x041f": {
  "tx": 1475,
  "rx": 1731
 },
 "0x0426": {
  "tx": 1478,
  "rx": 1734
 },
 "0x0420": {
  "tx": 1479,
  "rx": 1735
 },
 "0x0423": {
  "tx": 1480,
  "rx": 1736
 },
 "0x0419": {
  "tx": 1481,
  "rx": 1737
 },
 "0x040c": {
  "tx": 1482,
  "rx": 1738
 },
 "0x0407": {
  "tx": 1484,
  "rx": 1740
 },
 "0x0421": {
  "tx": 1489,
  "rx": 1745
 },
 "0x041b": {
  "tx": 1490,
  "rx": 1746
 },
 "0x0401": {
  "tx": 1520,
  "rx": 1776
 },
 "0x0402": {
  "tx": 1521,
  "rx": 1777
 },
 "0x0405": {
  "tx": 1522,
  "rx": 1778
 },
 "0x0411": {
  "tx": 1523,
  "rx": 1779
 },
 "0x0422": {
  "tx": 1524,
  "rx": 1780
 },
 "0x0409": {
  "tx": 1531,
  "rx": 1787
 },
 "0x0412": {
  "tx": 1533,
  "rx": 1789
 },
 "0x041d": {
  "tx": 1534,
  "rx": 1790
 },
 "0x0408": {
  "tx": 1535,
  "rx": 1791
 },
 "0x050b": {
  "tx": 1472,
  "rx": 1728
 },
 "0x051e": {
  "tx": 1474,
  "rx": 1730
 },
 "0x051f": {
  "tx": 1475,
  "rx": 1731
 },
 "0x0527": {
  "tx": 1476,
  "rx": 1732
 },
 "0x0528": {
  "tx": 1477,
  "rx": 1733
 },
 "0x0526": {
  "tx": 1478,
  "rx": 1734
 },
 "0x0520": {
  "tx": 1479,
  "rx": 1735
 },
 "0x0523": {
  "tx": 1480,
  "rx": 1736
 },
 "0x0519": {
  "tx": 1481,
  "rx": 1737
 },
 "0x050c": {
  "tx": 1482,
  "rx": 1738
 },
 "0x0507": {
  "tx": 1484,
  "rx": 1740
 },
 "0x0521": {
  "tx": 1489,
  "rx": 1745
 },
 "0x051b": {
  "tx": 1490,
  "rx": 1746
 },
 "0x05bb": {
  "tx": 1505,
  "rx": 1761
 },
 "0x050a": {
  "tx": 1507,
  "rx": 1763
 },
 "0x05bd": {
  "tx": 1508,
  "rx": 1764
 },
 "0x05be": {
  "tx": 1509,
  "rx": 1765
 },
 "0x05bc": {
  "tx": 1512,
  "rx": 1768
 },
 "0x0541": {
  "tx": 1514,
  "rx": 1770
 },
 "0x05bf": {
  "tx": 1515,
  "rx": 1771
 },
 "0x0501": {
  "tx": 1520,
  "rx": 1776
 },
 "0x0505": {
  "tx": 1522,
  "rx": 1778
 },
 "0x0511": {
  "tx": 1523,
  "rx": 1779
 },
 "0x0522": {
  "tx": 1524,
  "rx": 1780
 },
 "0x0525": {
  "tx": 1525,
  "rx": 1781
 },
 "0x0529": {
  "tx": 1526,
  "rx": 1782
 },
 "0x0544": {
  "tx": 1527,
  "rx": 1783
 },
 "0x05c0": {
  "tx": 1528,
  "rx": 1784
 },
 "0x0509": {
  "tx": 1531,
  "rx": 1787
 },
 "0x0512": {
  "tx": 1533,
  "rx": 1789
 },
 "0x051d": {
  "tx": 1534,
  "rx": 258
 },
 "0x0508": {
  "tx": 1535,
  "rx": 1791
 },
 "0x060b": {
  "tx": 1472,
  "rx": 1728
 },
 "0x061e": {
  "tx": 1474,
  "rx": 1730
 },
 "0x061f": {
  "tx": 1475,
  "rx": 1731
 },
 "0x0626": {
  "tx": 1478,
  "rx": 1734
 },
 "0x0620": {
  "tx": 1479,
  "rx": 1735
 },
 "0x0623": {
  "tx": 1480,
  "rx": 1736
 },
 "0x0619": {
  "tx": 1481,
  "rx": 1737
 },
 "0x060c": {
  "tx": 1482,
  "rx": 1738
 },
 "0x0607": {
  "tx": 1484,
  "rx": 1740
 },
 "0x0621": {
  "tx": 1489,
  "rx": 1745
 },
 "0x061b": {
  "tx": 1490,
  "rx": 1746
 },
 "0x06bb": {
  "tx": 1505,
  "rx": 1761
 },
 "0x060a": {
  "tx": 1507,
  "rx": 1763
 },
 "0x06bd": {
  "tx": 1508,
  "rx": 1764
 },
 "0x06be": {
  "tx": 1509,
  "rx": 1765
 },
 "0x06bc": {
  "tx": 1512,
  "rx": 1768
 },
 "0x0641": {
  "tx": 1514,
  "rx": 1770
 },
 "0x06bf": {
  "tx": 1515,
  "rx": 1771
 },
 "0x0601": {
  "tx": 1520,
  "rx": 1776
 },
 "0x0605": {
  "tx": 1522,
  "rx": 1778
 },
 "0x0611": {
  "tx": 1523,
  "rx": 1779
 },
 "0x0622": {
  "tx": 1524,
  "rx": 1780
 },
 "0x0629": {
  "tx": 1526,
  "rx": 1782
 },
 "0x0644": {
  "tx": 1527,
  "rx": 1783
 },
 "0x06c0": {
  "tx": 1528,
  "rx": 1784
 },
 "0x0609": {
  "tx": 1531,
  "rx": 1787
 },
 "0x0612": {
  "tx": 1533,
  "rx": 1789
 },
 "0x061d": {
  "tx": 1534,
  "rx": 258
 },
 "0x0608": {
  "tx": 1535,
  "rx": 1791
 }
};

const norm = (x) => String(x ?? '').toLowerCase();
const lowByte = (hex) => parseInt(hex, 16) & 0xff;

/** 车型 label → 平台信息；未定案/低置信平台返回 null（调用方回退全局表，不猜）。 */
export function platformInfoFor(modelLabel) {
  const i = MODEL_SYSID_INDEX[String(modelLabel ?? '').trim()];
  return i && i.apply ? i : null;
}

/** 模块名 → 当前平台专属 sysId；无证据返回 null。 */
export function sysIdForModule(name, modelLabel) {
  const i = platformInfoFor(modelLabel);
  if (!i) return null;
  return PLATFORM_MODULES[i.platform]?.modules?.[name] ?? null;
}

/** sysId → 模块名（平台专属优先，全局表兜底）。 */
export function modulesForSysId(sysId, modelLabel) {
  const i = platformInfoFor(modelLabel);
  const out = [];
  if (i) {
    const mods = PLATFORM_MODULES[i.platform]?.modules || {};
    for (const [n, s] of Object.entries(mods)) if (norm(s) === norm(sysId)) out.push(n);
  }
  return out;
}

/** Platform → package-proven DME/ECM sysId (empty when the platform has no DME). */
export function dmeTargetForPlatform(platform) {
  return PLATFORM_DME[String(platform || '').toUpperCase()] || null;
}

/** sysId → unique package-proven CAN pair, or null when ambiguous/absent. */
export function commAddressForSysId(sysId) {
  return COMM_ADDR_BY_SYSID[String(sysId || '').toLowerCase()] || null;
}

/**
 * ★ 2026-11-11 全链路审计 P0 修复：bind-plan 的键必须按「当前车型平台 sysId」直查。
 * 旧链路 addrEntryFor() 只在 ecu-addresses.json（209 条旧代表A 条目）里找 sysId，
 * 新代 0x10/0x12/0x14/0x15/0x16 的 sysId 全部不在该表 → entry=null →
 * bindPlanFor(null) 拿不到计划 → 本轮生成的 191 个新代静态候选运行时不可达，
 * 还会经 aliasEntryFor 回退到旧代地址（错代）。此函数用平台映射直接给出键。
 * 顺序与 addrEntryFor 一致：①中文菜单标签 ②模块名 ③旧表条目 sysId（兜底）。
 */
/**
 * ★ 2026-11-11 参考诊断仪对齐（CODE-AUDIT §4.2 偏离⑧）：bind-plan 键只按
 * ①**模块名精确查**平台映射（all-model-sysids 的精确 join）② 981 全局标签基值
 * ③旧地址表实际命中的 sysId 兜底。删除「家族低字节跨代平移」自创推断。
 * 顺序与 addrEntryFor 一致：模块名 → 中文标签（仅 981）→ 旧表条目 sysId。
 */
export function planSysIdFor(label, modules, modelLabel, entrySysId) {
  const sids = [...new Set((modules || [])
    .map((m) => sysIdForModule(m, modelLabel)).filter(Boolean))];
  // 多候选模块映射到不同平台 sysId 时，必须等身份/变体证据，不能取首。
  if (sids.length > 1) return null;
  if (sids.length === 1) return sids[0];
  const info = platformInfoFor(modelLabel);
  const g = SYSTEM_LABEL_BASE[String(label ?? '')] || null;
  if (info && info.gen === '0x0e') return g || entrySysId || null;
  return entrySysId || null;
}
