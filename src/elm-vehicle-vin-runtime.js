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
    const payload = String(command.payload || '').toUpperCase();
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
