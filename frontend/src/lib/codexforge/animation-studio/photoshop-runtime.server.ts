import "server-only";
import { openStudioOperatorRepository } from "./operator-repository.server";
import { createPhotoshopService } from "./photoshop-service.server";
import { readPhotoshopConfiguration, verifyPhotoshopSource } from "./photoshop-config.server";
import { assertPhotoshopHostAvailable, createPhotoshopNativeBridge } from "./photoshop-adapter.server";

// One process-local coordinator across route modules. Durable jobs/receipts and the
// native worker fence, not this object, prevent replay after a process restart.
const key = Symbol.for("codexforge.studio.photoshop.service.v1");
type Host = Record<symbol, unknown>;
const host = process as unknown as Host;
const service = (host[key] ??= createPhotoshopService({
  openRepository: openStudioOperatorRepository,
  configuration: readPhotoshopConfiguration,
  verifyOriginal: verifyPhotoshopSource,
  hostAvailable: assertPhotoshopHostAvailable,
  bridge: createPhotoshopNativeBridge(),
})) as ReturnType<typeof createPhotoshopService>;
export const inspectStudioPhotoshop = service.inspect;
export const executeStudioPhotoshop = service.execute;
