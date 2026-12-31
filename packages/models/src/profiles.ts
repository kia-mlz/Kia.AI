export type ResourceProfile = "low" | "balanced" | "high";

export const RESOURCE_PROFILES: readonly ResourceProfile[] = ["low", "balanced", "high"];

export interface ProfilePolicy {
  label: string;
  description: string;
  /** Memory kept free for the OS and other apps. */
  reserveBytes: number;
  /** Largest share of the remaining memory one model may use. */
  maxModelFraction: number;
}

const GIB = 1024 ** 3;

export const PROFILES: Readonly<Record<ResourceProfile, ProfilePolicy>> = {
  low: {
    label: "Low Resource",
    description: "Small models and little memory. Keep the machine responsive.",
    reserveBytes: 6 * GIB,
    maxModelFraction: 0.5,
  },
  balanced: {
    label: "Balanced",
    description: "Default. One mid-size model with room for context and the OS.",
    reserveBytes: 6 * GIB,
    maxModelFraction: 0.6,
  },
  high: {
    label: "High Performance",
    description: "Use more memory for one larger model when the machine has room.",
    reserveBytes: 4 * GIB,
    maxModelFraction: 0.75,
  },
};

/**
 * Memory budget for a model under a profile: the memory left after the
 * reserve, times the profile's maximum share. Never negative.
 */
export function memoryBudget(totalMemoryBytes: number, profile: ResourceProfile): number {
  const policy = PROFILES[profile];
  const usable = totalMemoryBytes - policy.reserveBytes;
  if (usable <= 0) return 0;
  return Math.floor(usable * policy.maxModelFraction);
}
