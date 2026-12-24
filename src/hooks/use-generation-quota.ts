"use client";

import { useQuery } from "@tanstack/react-query";

interface GenerationQuota {
  personalEligible: boolean;
  personalOnly: boolean;
  allowed: boolean;
  used: number;
  limit: number;
  resetsAt: string;
  plan: string;
  coverLetter: {
    allowed: boolean;
    used: number;
    limit: number;
  };
}

async function fetchQuota(): Promise<GenerationQuota> {
  const res = await fetch("/api/generation-quota");
  if (!res.ok) throw new Error("Failed to fetch quota");
  return res.json();
}

export function useGenerationQuota(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["generation-quota"],
    queryFn: fetchQuota,
    staleTime: 60_000,
  });
}
