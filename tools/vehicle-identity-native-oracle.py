#!/usr/bin/env python3
"""Replay the native SYSP vehicle-identity callers and 0x22450 dispatcher.

This is an instrumented oracle, not an ECU capture.  The loader executes the
reference ELF bytes.  Host DLL entry points are represented by named hooks;
their return values and all token inputs are fixed by each vector and recorded
in the output.  Caller vectors replace the lower 0x22450 call with a controlled
return value so each caller branch can be observed independently.  Dispatcher
vectors execute 0x22450 itself with controlled protocol callbacks.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lib_oracle import BASE, HOOK_BASE  # noqa: E402
from reference_paths import native_path  # noqa: E402
from unicorn import UC_HOOK_CODE  # noqa: E402
from unicorn.arm_const import (  # noqa: E402
    UC_ARM_REG_LR,
    UC_ARM_REG_PC,
    UC_ARM_REG_R0,
    UC_ARM_REG_R1,
    UC_ARM_REG_R2,
    UC_ARM_REG_R3,
)


from sysp_native_loader import SyspNativeLoader  # noqa: E402

SO = native_path('PORSCHE_SYSP.so', required=True)
CTX = BASE + 0x66024
OUT = 0x0D080000
SCRATCH = 0x0D070000
DISPATCH_VA = 0x22450
TOKEN_GLOBAL = BASE + 0x66020

CALLERS = {
    'PorscheReadVIN': {
        'va': 0x2210C,
        'size': 696,
        'callSites': [0x22244, 0x222F8, 0x22346],
        'args': [0x300, 0x10, 3, OUT],
    },
    'PorscheGetVinAndOdo': {
        'va': 0x25650,
        'size': 984,
        'callSites': [0x2585E, 0x258DC, 0x2595A, 0x25A4A, 0x25AFE, 0x25B76],
        'args': [CTX, OUT],
    },
    'PorscheReadVehicleVin': {
        'va': 0x2A4B4,
        'size': 672,
        'callSites': [0x2A68A, 0x2A776, 0x2A7EE],
        'args': [CTX, OUT],
    },
}

# Only architecturally meaningful argument positions are recorded.  Registers
# beyond a callee's declared inputs can contain deterministic but irrelevant
# residue from the preceding wrapper and are intentionally omitted.
ARG_COUNTS = {
    'GetTryCommTimes': 1,
    'GetCommData': 2,
    'PorscheKwpInitialize': 1,
    'PorscheCanInitialize': 1,
    'PorscheBoschInitialize': 1,
    'FromCmdIdToCmdBuff': 3,
    'UpdateCanFilterId': 1,
    'PorscheCommunicationPro': 1,
    'PorschePswCalc': 1,
    'ShowMessageBoxID': 3,
    'Connector_Identify': 1,
    'PorscheSendCommandByIDEX': 3,
    'SetVin': 2,
    'PorscheSetLinkKeep': 1,
    'OBD_ReadVIN': 1,
    'GetToken': 0,
}


def u32(value: int) -> int:
    return value & 0xFFFFFFFF


def s32(value: int) -> int:
    value &= 0xFFFFFFFF
    return value - 0x100000000 if value & 0x80000000 else value


def hx(value: int) -> str:
    return f'0x{u32(value):08x}'


class Harness:
    def __init__(self, intercept_dispatch: bool):
        self.o = SyspNativeLoader(SO)
        self._run_initializers()
        self.o.external_calls.clear()
        self.handles: dict[int, str] = {}
        self.resolved: dict[str, int] = {}
        self.override: dict[str, object] = {}
        self.events: list[dict] = []
        self.record = False
        self.intercept = intercept_dispatch
        self.force: list[int] = []
        self.o.register_hook('dlopen', self._dlopen)
        self.o.register_hook('dlsym', self._dlsym)
        self.o.register_hook('dlclose', lambda event: 0)
        if intercept_dispatch:
            self.o.uc.hook_add(UC_HOOK_CODE, self._dispatch_hook, begin=BASE + DISPATCH_VA, end=BASE + DISPATCH_VA)

    def _run_initializers(self):
        sec = self.o.secs['.init_array']
        count = sec['size'] // 4
        for va in struct.unpack_from(f'<{count}I', self.o.data, sec['off']):
            if va:
                self.o.call(BASE + (va & ~1), [])

    def _dlopen(self, event):
        name = self.o.read_cstr(event['r0'])
        handle = 0x100 + len(self.handles)
        self.handles[handle] = name
        return handle

    def _dlsym(self, event):
        return self._resolve(self.o.read_cstr(event['r1']))

    def _resolve(self, name: str) -> int:
        if name in self.resolved:
            return self.resolved[name]

        def handler(event):
            rule = self.override.get(name)
            if callable(rule):
                value = rule(event)
            elif isinstance(rule, list):
                value = rule.pop(0) if rule else 0
            elif isinstance(rule, int):
                value = rule
            else:
                value = 0
            if self.record:
                self._record_api(name, event, value)
            return value

        self.o.register_hook(name, handler)
        pointer = self.o._ensure_hook(name) | 1
        self.resolved[name] = pointer
        return pointer

    def _safe_hex(self, va: int, size: int):
        if not va or size < 0 or size > 64:
            return None
        try:
            return bytes(self.o.read(va, size)).hex()
        except Exception:
            return None

    def _record_api(self, name: str, event: dict, returned: int):
        count = ARG_COUNTS.get(name, 3)
        args = [hx(event['args'][i]) for i in range(count)]
        item = {
            'op': 'host-call',
            'name': name,
            'args': args,
            'return': s32(returned),
        }
        if name == 'PorscheSendCommandByIDEX' and event['r1'] <= 16:
            raw = self._safe_hex(event['r0'], event['r1'])
            if raw is not None:
                item['requestHex'] = raw
        elif name == 'SetVin':
            raw = self._safe_hex(event['r0'], event['r1'])
            if raw is not None:
                item['dataHex'] = raw
        self.events.append(item)

    def _dispatch_hook(self, uc, address, size, user_data):
        if not self.intercept:
            return
        args = [uc.reg_read(reg) for reg in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3)]
        lr = uc.reg_read(UC_ARM_REG_LR)
        returned = self.force.pop(0) if self.force else -1
        if self.record:
            next_va = (lr & ~1) - BASE
            self.events.append({
                'op': 'dispatch',
                'callSiteVa': f'0x{next_va - 4:05x}',
                'systemId': f'0x{args[0] & 0xFFFF:04x}',
                'return': s32(returned),
            })
        uc.reg_write(UC_ARM_REG_R0, u32(returned))
        uc.reg_write(UC_ARM_REG_LR, lr)
        uc.reg_write(UC_ARM_REG_PC, lr)

    def prepare(self):
        self.o.write(TOKEN_GLOBAL, struct.pack('<I', CTX))
        self.o.write(CTX, b'\x00' * 0x7000)
        self.o.write(OUT, b'\x00' * 0x100)
        self.o.write(SCRATCH, b'\x00' * 0x100)
        self.override.setdefault('GetToken', CTX)
        self.override.setdefault('OBD_ReadVIN', 0)

    def preload(self):
        """Populate host API slots through the native Open* wrappers."""
        self.record = False
        self.force = [0x55]
        self.prepare()
        self.o.call(BASE + CALLERS['PorscheReadVehicleVin']['va'], [CTX, OUT])

    def token_fields(self):
        widths = {
            0x24: 2, 0x30: 4, 0x63C: 1, 0x63D: 1, 0x64E: 1, 0x654: 1,
            0x65C: 4, 0x754: 1, 0x755: 1,
        }
        return {f'0x{offset:03x}': self.o.read(CTX + offset, width).hex()
                for offset, width in widths.items()}


def function_bytes(va: int, size: int) -> bytes:
    return SO.read_bytes()[va:va + size]


def run_caller(case: dict) -> dict:
    h = Harness(intercept_dispatch=True)
    h.preload()
    for name, value in case.get('overrides', {}).items():
        h.override[name] = value
    caller = case['caller']
    va = CALLERS[caller]['va']
    args = CALLERS[caller]['args']
    last = None
    for index in range(2):
        h.record = False
        h.prepare()
        h.events = []
        h.force = list(case['dispatchReturns'])
        h.record = index == 1
        last = h.o.call(BASE + va, args)
    return {
        'id': case['id'],
        'kind': 'caller-branch',
        'wireComplete': False,
        'caller': caller,
        'callerVa': f'0x{va:05x}',
        'inputs': {
            'dispatchReturns': [s32(x) for x in case['dispatchReturns']],
            'hostReturns': {k: v for k, v in case.get('overrides', {}).items() if isinstance(v, int)},
            'controlledInput': '0x22450 return values are supplied by the harness',
        },
        'trace': h.events,
        'return': s32(last),
        'outputHex': bytes(h.o.read(OUT, 17)).hex(),
        'tokenAfter': h.token_fields(),
    }


def run_dispatch(case: dict) -> dict:
    h = Harness(intercept_dispatch=False)
    h.preload()
    h.intercept = False
    h.prepare()
    defaults = {
        'GetTryCommTimes': case.get('retry', 1),
        'GetCommData': 0,
        'PorscheKwpInitialize': 0,
        'PorscheCanInitialize': 0,
        'FromCmdIdToCmdBuff': 0,
        'PorscheCommunicationPro': 0,
        'PorschePswCalc': 0,
        'UpdateCanFilterId': 0,
        'GetPrivateProFileInt': 0,
    }
    h.override.update(defaults)
    for name, value in case.get('callbacks', {}).items():
        h.override[name] = list(value) if isinstance(value, list) else value
    h.o.write(CTX + 0x63D, bytes([case['mode']]))
    h.o.write(CTX + 0x64E, bytes([case.get('rows', 0)]))
    h.o.write(CTX + 0x654, bytes([case.get('entriesPerRow', 0)]))
    # Queue row pointers expected by the CAN loop; zero is itself a valid
    # synthetic absent row and is recorded as an input.
    h.o.write(CTX + 0x670, struct.pack('<I', SCRATCH))
    h.events = []
    h.record = True
    returned = h.o.call(BASE + DISPATCH_VA, [case['systemId']])
    return {
        'id': case['id'],
        'kind': 'dispatcher',
        'wireComplete': False,
        'caller': 'FUN_00022450',
        'callerVa': '0x22450',
        'systemId': f'0x{case["systemId"]:04x}',
        'inputs': {
            'mode': f'0x{case["mode"]:02x}',
            'retry': case.get('retry', 1),
            'rows': case.get('rows', 0),
            'entriesPerRow': case.get('entriesPerRow', 0),
            'callbackReturns': case.get('callbacks', {}),
            'controlledInput': 'host API and protocol callbacks are deterministic stubs',
        },
        'trace': h.events,
        'return': s32(returned),
        'tokenAfter': h.token_fields(),
    }


CALLER_CASES = [
    # PorscheReadVehicleVin: three call sites, both protocol success codes and fallthrough.
    {'id': 'rvv-kwp-55', 'caller': 'PorscheReadVehicleVin', 'dispatchReturns': [0x55]},
    {'id': 'rvv-can-aa', 'caller': 'PorscheReadVehicleVin', 'dispatchReturns': [0xAA]},
    {'id': 'rvv-second-1', 'caller': 'PorscheReadVehicleVin', 'dispatchReturns': [-1, 1]},
    {'id': 'rvv-third-1', 'caller': 'PorscheReadVehicleVin', 'dispatchReturns': [-1, -1, 1]},
    {'id': 'rvv-all-fail', 'caller': 'PorscheReadVehicleVin', 'dispatchReturns': [-1, -1, -1]},
    # PorscheReadVIN: every call site and both success classifications.
    {'id': 'rvin-first-55', 'caller': 'PorscheReadVIN', 'dispatchReturns': [0x55]},
    {'id': 'rvin-first-aa', 'caller': 'PorscheReadVIN', 'dispatchReturns': [0xAA]},
    {'id': 'rvin-second-55', 'caller': 'PorscheReadVIN', 'dispatchReturns': [-1, 0x55]},
    {'id': 'rvin-second-aa', 'caller': 'PorscheReadVIN', 'dispatchReturns': [-1, 0xAA]},
    {'id': 'rvin-third-55', 'caller': 'PorscheReadVIN', 'dispatchReturns': [-1, -1, 0x55]},
    {'id': 'rvin-third-aa', 'caller': 'PorscheReadVIN', 'dispatchReturns': [-1, -1, 0xAA]},
    {'id': 'rvin-all-fail', 'caller': 'PorscheReadVIN', 'dispatchReturns': [-1, -1, -1]},
    {'id': 'rvin-nonzero-1', 'caller': 'PorscheReadVIN', 'dispatchReturns': [1, 1, 1]},
    # PorscheGetVinAndOdo: all six sites are selected by previous return values.
    {'id': 'vino-first-55', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0x55]},
    {'id': 'vino-after-55-second-55', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0x55, 0x55]},
    {'id': 'vino-after-55-second-aa', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0x55, 0xAA]},
    {'id': 'vino-first-aa', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0xAA]},
    {'id': 'vino-after-aa-second-55', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0xAA, 0x55]},
    {'id': 'vino-after-aa-second-aa', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [0xAA, 0xAA]},
    {'id': 'vino-second-55', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [-1, 0x55]},
    {'id': 'vino-second-aa', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [-1, 0xAA]},
    {'id': 'vino-third-55', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [-1, -1, 0x55, -1]},
    {'id': 'vino-third-aa', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [-1, -1, 0xAA, 0xAA]},
    {'id': 'vino-all-fail', 'caller': 'PorscheGetVinAndOdo', 'dispatchReturns': [-1, -1, -1]},
]


DISPATCH_CASES = [
    {'id': 'dispatch-kwp-mode1', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 1},
    {'id': 'dispatch-kwp-mode2', 'systemId': 0x309, 'mode': 0x02, 'retry': 1, 'entriesPerRow': 1},
    {'id': 'dispatch-can-mode10', 'systemId': 0x309, 'mode': 0x10, 'retry': 1, 'rows': 1, 'entriesPerRow': 1},
    {'id': 'dispatch-can-mode20', 'systemId': 0x309, 'mode': 0x20, 'retry': 1, 'rows': 1, 'entriesPerRow': 1},
    {'id': 'dispatch-unknown-mode', 'systemId': 0x309, 'mode': 0x03, 'retry': 1, 'entriesPerRow': 1},
    {'id': 'dispatch-retry-zero', 'systemId': 0x309, 'mode': 0x01, 'retry': 0, 'entriesPerRow': 1},
    {'id': 'dispatch-getcomm-negative', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 1, 'callbacks': {'GetCommData': -1}},
    {'id': 'dispatch-kwp-no-queue', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 0},
    {'id': 'dispatch-can-no-queue', 'systemId': 0x309, 'mode': 0x10, 'retry': 1, 'rows': 0, 'entriesPerRow': 0},
    {'id': 'dispatch-kwp-init-negative', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 1, 'callbacks': {'PorscheKwpInitialize': -1}},
    {'id': 'dispatch-can-init-negative', 'systemId': 0x309, 'mode': 0x10, 'retry': 1, 'rows': 1, 'entriesPerRow': 1, 'callbacks': {'PorscheCanInitialize': -1}},
    {'id': 'dispatch-kwp-comm-negative', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 1, 'callbacks': {'PorscheCommunicationPro': -1}},
    {'id': 'dispatch-can-comm-negative', 'systemId': 0x309, 'mode': 0x10, 'retry': 1, 'rows': 1, 'entriesPerRow': 1, 'callbacks': {'PorscheCommunicationPro': -1}},
    {'id': 'dispatch-kwp-psw-negative', 'systemId': 0x309, 'mode': 0x01, 'retry': 1, 'entriesPerRow': 1, 'callbacks': {'PorschePswCalc': -1}},
    {'id': 'dispatch-can-psw-negative', 'systemId': 0x309, 'mode': 0x10, 'retry': 1, 'rows': 1, 'entriesPerRow': 1, 'callbacks': {'PorschePswCalc': -1}},
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--output', type=Path, default=Path(__file__).with_name('vehicle-identity-native-vectors.json'))
    ap.add_argument('--stdout', action='store_true')
    args = ap.parse_args()

    raw = SO.read_bytes()
    artifact = {
        'name': 'libPORSCHE_SYSP.so',
        'sha256': hashlib.sha256(raw).hexdigest(),
        'bytes': len(raw),
    }
    functions = []
    for name, meta in CALLERS.items():
        body = function_bytes(meta['va'], meta['size'])
        functions.append({
            'name': name,
            'va': f'0x{meta["va"]:05x}',
            'size': meta['size'],
            'sha256': hashlib.sha256(body).hexdigest(),
            'directCallSites': [f'0x{x:05x}' for x in meta['callSites']],
        })
    functions.append({
        'name': 'FUN_00022450',
        'va': '0x22450',
        'size': 0x36E,
        'sha256': hashlib.sha256(function_bytes(0x22450, 0x36E)).hexdigest(),
        'directCallSites': [],
    })

    vectors = [run_caller(case) for case in CALLER_CASES]
    vectors += [run_dispatch(case) for case in DISPATCH_CASES]

    # Coverage and differential checks over the caller vectors.
    expected_sites = [f'0x{x:05x}' for meta in CALLERS.values() for x in meta['callSites']]
    by_site: dict[str, list[dict]] = {site: [] for site in expected_sites}
    for vector in vectors:
        for item in vector['trace']:
            if item['op'] == 'dispatch':
                by_site.setdefault(item['callSiteVa'], []).append(vector)
    uncovered = [site for site in expected_sites if not by_site.get(site)]
    if uncovered:
        raise AssertionError(f'uncovered direct call sites: {uncovered}')

    site_coverage = {}
    for site in expected_sites:
        related = by_site[site]
        signatures = {json.dumps(v['trace'], sort_keys=True) + str(v['return']) for v in related}
        if len(signatures) < 2:
            raise AssertionError(f'no differential variant for call site {site}')
        site_coverage[site] = {
            'vectors': [v['id'] for v in related],
            'distinctObservations': len(signatures),
            'changed': True,
        }
    dispatcher_by_mode = {}
    for vector in vectors:
        if vector['kind'] == 'dispatcher':
            dispatcher_by_mode[vector['id']] = vector['return']
    if dispatcher_by_mode.get('dispatch-kwp-mode1') != 0x55:
        raise AssertionError('KWP dispatch vector did not return 0x55')
    if dispatcher_by_mode.get('dispatch-can-mode10') != 0xAA:
        raise AssertionError('CAN dispatch vector did not return 0xAA')
    if dispatcher_by_mode.get('dispatch-retry-zero') != -1:
        raise AssertionError('retry-zero counterexample was not fail-closed')

    document = {
        'schemaVersion': 1,
        'artifact': artifact,
        'scope': {
            'observationClass': 'instrumented-native-replay',
            'notAnEcuCapture': True,
            'controlledInputs': ['host API slots filled from dlsym hooks', 'dispatch return values for caller vectors', 'protocol callback returns for dispatcher vectors'],
        },
        'functions': functions,
        'vectors': vectors,
        'callSiteCoverage': site_coverage,
        'summary': {
            'callerVectors': len(CALLER_CASES),
            'dispatcherVectors': len(DISPATCH_CASES),
            'directCallSites': len(expected_sites),
            'directCallSitesCovered': len(site_coverage),
        },
    }
    text = json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + '\n'
    if args.stdout:
        sys.stdout.write(text)
    else:
        args.output.write_text(text)
        print(f'vehicle identity vectors: {len(vectors)} ({len(CALLER_CASES)} caller + {len(DISPATCH_CASES)} dispatcher)')
        print(f'SHA256 {hashlib.sha256(text.encode()).hexdigest()}  {args.output}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
