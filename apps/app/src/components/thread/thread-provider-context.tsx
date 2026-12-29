import { createContext, useContext } from "react";

export interface ThreadProviderContextValue {
  providerId: string | null;
  pluginId: string | null;
  supportsCommandBackground: boolean;
}

const UNKNOWN_THREAD_PROVIDER: ThreadProviderContextValue = {
  providerId: null,
  pluginId: null,
  supportsCommandBackground: false,
};

export const ThreadProviderContext = createContext<ThreadProviderContextValue>(
  UNKNOWN_THREAD_PROVIDER,
);

export function useThreadProvider(): ThreadProviderContextValue {
  return useContext(ThreadProviderContext);
}
