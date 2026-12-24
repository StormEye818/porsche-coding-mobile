/**
 * ELM327 runtime adapter for the recovered vehicle-VIN selection policy.
 * It observes only operations the target device actually performs: address
 * acknowledgements, transmitted diagnostic payloads and received replies.
 */

const isTransportClosedError = (error) => error?.code === 'TRANSPORT_CLOSED';

export const ELM_VIN_ROUTES = Object.freeze({
  0xfbe0fd00: Object.freeze({ tx: 0x7df, rx: 0x7e8, label: 'functional-obd' }),
  0xe200ef40: Object.freeze({ tx: 0x710, rx: 0x77a, label: 'gateway-service' }),
});

export class VehicleVinRuntimeUnproven extends Error {
  constructor(code, detail = '') {
    super(detail || code);
    this.name = 'VehicleVinRuntimeUnproven';
    this.code = code;
    this.unproven = true;
  }
}

export class ElmVehicleVinRuntime {
  constructor(coder, { timeoutMs = 5000, systemDispatcher = null } = {}) {
    if (!coder || typeof coder.setAddress !== 'function' || typeof coder.uds !== 'function') {
      throw new TypeError('ElmVehicleVinRuntime requires Coder-like setAddress() and uds()');
    }
    this.coder = coder;
    this.timeoutMs = timeoutMs;
    this.systemDispatcher = systemDispatcher;
  }

  /** Prepare a real ELM327 route. Only accepted AT/address setup returns 1. */
  async canInitialize(config = {}) {
    const route = ELM_VIN_ROUTES[Number(config.route)];
    if (!route) return 0;
    try {
      await this.coder.setAddress(route.tx, route.rx, route.label);
      return this.coder._addressReady === true ? 1 : 0;
    } catch (error) {
      if (isTransportClosedError(error)) throw error;
      return 0;
    }
  }

  /** Return a native-style positive reply length or negative failure status. */
  async sendCommand(command = {}) {
    const payload = String(command.payload ?? command.payloadHex ?? '').toUpperCase();
    if (!/^[0-9A-F]+$/.test(payload) || payload.length % 2) return -1;
    try {
      const response = await this.coder.uds(payload, this.timeoutMs, {
        allowEmpty: command.flag === 0,
      });
      if (command.flag === 0) return 1;
      const length = Array.isArray(response?.body) ? response.body.length : 0;
      return length > 0 ? length : -1;
    } catch (error) {
      if (isTransportClosedError(error)) throw error;
      return Number.isInteger(error?.nrc) && error.nrc > 0 ? -error.nrc : -1;
    }
  }

  /** A system dispatcher must be supplied only by an evidence-backed adapter. */
  async dispatch(systemId) {
    if (typeof this.systemDispatcher !== 'function') {
      throw new VehicleVinRuntimeUnproven(
        'VEHICLE_VIN_SYSTEM_DISPATCH_UNPROVEN',
        `no ELM327 system profile executor for 0x${Number(systemId).toString(16)}`,
      );
    }
    const value = Number(await this.systemDispatcher(Number(systemId)));
    if (!Number.isInteger(value)) {
      throw new VehicleVinRuntimeUnproven(
        'VEHICLE_VIN_SYSTEM_DISPATCH_INVALID',
        `invalid dispatcher result for 0x${Number(systemId).toString(16)}`,
      );
    }
    return value;
  }
}

/**
 * Execute an evidence-backed system profile only when every step maps to a
 * normal ELM327 diagnostic request. Compound script flags remain unproven.
 */
export function createElmSystemDispatcher(runtime, profiles = []) {
  if (!(runtime instanceof ElmVehicleVinRuntime)) {
    throw new TypeError('createElmSystemDispatcher requires ElmVehicleVinRuntime');
  }
  return async (systemId) => {
    const id = `0x${Number(systemId).toString(16).padStart(4, '0')}`;
    const candidates = profiles.filter((p) => String(p.sysId).toLowerCase() === id);
    for (const profile of candidates) {
      if (!Number.isInteger(profile.tx) || !Number.isInteger(profile.rx)) continue;
      if (!Array.isArray(profile.commands) || !profile.commands.length) continue;
      if (profile.commands.some((c) => ![0, 1].includes(c.flag))) continue;
      try {
        await runtime.coder.setAddress(profile.tx, profile.rx, profile.id || id);
        if (runtime.coder._addressReady !== true) continue;
      } catch (error) {
        if (isTransportClosedError(error)) throw error;
        continue;
      }
      let ok = true;
      for (const command of profile.commands) {
        const status = await runtime.sendCommand(command);
        if (status < 0) { ok = false; break; }
      }
      if (ok && Number.isInteger(profile.nativeReturn)) return profile.nativeReturn;
    }
    throw new VehicleVinRuntimeUnproven(
      'VEHICLE_VIN_SYSTEM_DISPATCH_UNPROVEN',
      `no executable ELM327 profile for system ${id}`,
    );
  };
}
