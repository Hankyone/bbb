import {
  experimental_defineHostEntry,
  experimental_readProcessIdentity,
  type ExperimentalHostWorkerLease,
} from "@get-bb/plugin-sdk/host";
import { hostContract, hostSignals } from "./lib/contract";
import { createSupervisor, type Supervisor } from "./lib/supervisor";

let supervisor: Supervisor | null = null;
let lease: ExperimentalHostWorkerLease | null = null;
let childEnv: NodeJS.ProcessEnv = { ...process.env };
let emitPending: (threadId: string) => void = () => undefined;

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    sync({ listeners, acks }, context) {
      childEnv = { ...process.env };
      emitPending = (threadId) => {
        void context.experimental_emitSignal("pending", { threadId }).catch(() => undefined);
      };
      if (!supervisor) {
        const created = createSupervisor({
          dataDir: context.experimental_paths.dataDir,
          platform: process.platform,
          nodePath: process.execPath,
          env: () => childEnv,
          onEvent: (threadId) => emitPending(threadId),
          readIdentity: experimental_readProcessIdentity,
        });
        supervisor = created;
        context.lifecycle.signal.addEventListener("abort", () => void created.stopAll(), { once: true });
      }
      if (listeners.length > 0 && !lease) lease = context.experimental_retainWorker();
      const result = supervisor.sync(listeners, acks);
      if (listeners.length === 0 && lease) {
        void lease.dispose();
        lease = null;
      }
      return { dataDir: context.experimental_paths.dataDir, ...result };
    },
  },
  async dispose() {
    await supervisor?.stopAll();
  },
});
