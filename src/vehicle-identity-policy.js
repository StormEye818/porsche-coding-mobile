/**
 * JS rendering of the original PorscheReadVehicleVin selection tree.
 * Runtime callbacks supply native-style integer results; no request is chosen
 * from DID heuristics or ECU names.
 */

export const VEHICLE_VIN_POLICY = Object.freeze({
  canObdVin: Object.freeze({ flag: 1, payload: '0900' }),
  canObdVINRead: Object.freeze({ flag: 1, payload: '0902' }),
  udsSession: Object.freeze({ flag: 1, payload: '1003' }),
  udsVin: Object.freeze({ flag: 1, payload: '22F190' }),
  kwpPartNo: Object.freeze({ flag: 1, payload: '1A9B' }),
  kwpName: Object.freeze({ flag: 1, payload: '2150' }),
  kwpVin: Object.freeze({ flag: 1, payload: '2151' }),
  kwpVinDirect: Object.freeze({ flag: 1, payload: '1A90' }),
  kwpLegacy: Object.freeze({ flag: 1, payload: '1A9A' }),
});

const command = (payload, flag = 1) => Object.freeze({ flag, payload });

function requireRuntime(runtime) {
  for (const name of ['connectorIdentify', 'canInitialize', 'dispatch', 'sendCommand']) {
    if (typeof runtime?.[name] !== 'function') {
      return `VEHICLE_VIN_RUNTIME_${name.toUpperCase()}_MISSING`;
    }
  }
  return null;
}

/**
 * @returns native-style { result, source, requests }.
 * sendCommand/dispatch use the native signed-int conventions: success > 0
 * where the original tests >0, and >=0 only where the original tests -1 < x.
 */
export async function runVehicleVinPolicy(runtime) {
  const invalid = requireRuntime(runtime);
  if (invalid) return Object.freeze({ result: -1, source: 'invalid-runtime', requests: [], reason: invalid });
  const requests = [];
  const send = async (payload, flag = 1) => {
    requests.push(payload);
    return runtime.sendCommand(command(payload, flag));
  };
  const connector = await runtime.connectorIdentify();

  // First CAN configuration: send supported-PID query, then OBD VIN.
  const canObd = { connector, mode: 0x10, retries: 3, rows: 1, route: 0xfbe0fd00, status: 3 };
  if (await runtime.canInitialize(canObd)) {
    await send('0900');
    if (await send('0902') > 0) {
      return Object.freeze({ result: 0, source: 'can-obd-vin', requests: Object.freeze(requests) });
    }
  }

  // Second CAN configuration: UDS session then 22 F1 90.
  const canUds = { connector, mode: 0x10, retries: 3, rows: 1, route: 0xe200ef40, status: 3 };
  if (await runtime.canInitialize(canUds)) {
    if (await send('1003') > 0) {
      if (await send('22F190') >= 0) {
        return Object.freeze({ result: 0, source: 'can-service22-vin', requests: Object.freeze(requests) });
      }
    }
  }

  const first = await runtime.dispatch(0x309);
  if (first === 0x55) {
    await send('1A9B');
    await send('2150');
    if (await send('2151') > 0) {
      return Object.freeze({ result: 0, source: 'dispatcher-55-kwp-name-vin', requests: Object.freeze(requests) });
    }
    return Object.freeze({ result: 1, source: 'dispatcher-55-failed', requests: Object.freeze(requests) });
  }
  if (first === 0xAA) {
    if (await send('1A90') >= 0) {
      return Object.freeze({ result: 0, source: 'dispatcher-aa-1a90', requests: Object.freeze(requests) });
    }
    return Object.freeze({ result: 1, source: 'dispatcher-aa-failed', requests: Object.freeze(requests) });
  }

  const second = await runtime.dispatch(0x608);
  if (second >= 1) {
    if (await send('1A90') >= 0) {
      return Object.freeze({ result: 0, source: 'dispatcher-other-system608-1a90', requests: Object.freeze(requests) });
    }
    return Object.freeze({ result: 1, source: 'system608-failed', requests: Object.freeze(requests) });
  }

  const third = await runtime.dispatch(0x101);
  if (third >= 1) {
    await send('1A9A');
    if (await send('1A90') >= 0) {
      return Object.freeze({ result: 0, source: 'dispatcher-101-1a9a-then-1a90', requests: Object.freeze(requests) });
    }
  }
  return Object.freeze({ result: 1, source: 'vin-unavailable', requests: Object.freeze(requests) });
}
