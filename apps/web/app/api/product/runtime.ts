import { CredentialVault } from "@promptwerk/credentials";
import { createExecutionRuntime } from "@promptwerk/product";
type Runtime = {
  vault: CredentialVault;
  execution: ReturnType<typeof createExecutionRuntime>;
};
const globals = globalThis as typeof globalThis & {
  promptwerkProductRuntime?: Runtime;
};
export const productRuntime = (globals.promptwerkProductRuntime ??= {
  vault: new CredentialVault(),
  execution: createExecutionRuntime(),
});
