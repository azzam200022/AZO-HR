import { QueryClient } from "@tanstack/react-query";

// Exported so lib/session can wipe it at session boundaries — cached data outlives logout.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Keep tab switches instantaneous while ensuring mutations & live polling stay accurate.
      staleTime: 25_000,
      gcTime: 10 * 60_000,
      placeholderData: (previousData: unknown) => previousData,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});
