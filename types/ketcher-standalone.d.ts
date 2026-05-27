declare module "ketcher-standalone" {
  import type { ServiceMode, StructService, StructServiceOptions, StructServiceProvider } from "ketcher-core";

  export class StandaloneStructServiceProvider implements StructServiceProvider {
    mode: ServiceMode;
    constructor();
    createStructService(options: StructServiceOptions): StructService;
  }
}
