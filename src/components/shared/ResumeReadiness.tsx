"use client";

import { toast } from "sonner";
import { ResumeParseStatus } from "@/constants/enums";
import { useSession } from "next-auth/react";
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/axios";
import { enabled } from "@/lib/ai/providers";
import { uploadService } from "@/services/upload.service";

interface ResumeStatus {
  file: { name: string; size: number; type: string } | null;
  status: ResumeParseStatus;
}

/* The file stays accessible while parsing, including after a provider error. */
export function ResumeReadiness({
  settings = false,
  onReady,
}: {
  settings?: boolean;
  onReady?: (ready: boolean) => void;
}) {
  const { data: session } = useSession();
  const statusKey = ["resume-status", session?.user?.id];
  const input = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const status = useQuery({
    queryKey: statusKey,
    enabled: !!session?.user?.id,
    queryFn: async () => (await apiClient.get<ResumeStatus>("/resume/parse-status")).data,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const upload = useMutation({
    mutationFn: uploadService.uploadResume,
    onSuccess: async () => {
      void client.invalidateQueries({ queryKey: ["seeker-settings"] });
      await client.invalidateQueries({ queryKey: statusKey });
    },
  });
  const file = status.data?.file;
  const parse = useQuery({
    queryKey: ["resume-parse", session?.user?.id, status.dataUpdatedAt],
    enabled: status.data?.status === ResumeParseStatus.UNPARSED && !status.isFetching && !upload.isPending,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      await apiClient.post("/resume/parse");
      if (client.getQueryState(statusKey)?.dataUpdatedAt === status.dataUpdatedAt)
        client.setQueryData(statusKey, { file, status: ResumeParseStatus.PARSED });
      return true;
    },
  });
  const ready = status.data?.status === ResumeParseStatus.PARSED && !status.isError && !upload.isPending;
  useEffect(() => {
    onReady?.(ready);
  }, [onReady, ready]);
  if (ready && !settings) return null;
  const error = status.error ?? parse.error;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border bg-white p-4 text-sm"
      aria-live="polite"
    >
      <div className="min-w-0 flex-1 space-y-1">
        {file && <p className="break-all font-semibold text-brand-foreground">{file.name}</p>}
        <p className="text-brand-foreground-muted">
          {file?.size ? Math.ceil(file.size / 1024) + " KB · " : ""}
          {upload.isPending
            ? "Uploading…"
            : status.isPending
              ? "Checking resume…"
              : ready
                ? "Ready for generation"
                : status.isError
                  ? "Resume check failed"
                  : !file
                    ? "PDF, DOC or DOCX up to 5 MB"
                    : parse.isError
                      ? "Saved · Parsing failed"
                      : "Analyzing resume…"}
        </p>
        {(upload.error || error) && (
          <p role="alert" className="text-brand-danger">
            {upload.error?.message ?? error?.message}
          </p>
        )}
        {parse.error && enabled && (
          <a
            className="text-brand-primary underline"
            href="/settings?tab=ai"
            target="_blank"
            rel="noreferrer"
          >
            AI Providers
          </a>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {settings && file && (
          <>
            {file.type === "application/pdf" && (
              <a
                className="text-brand-primary hover:underline"
                href="/api/upload/resume/view"
                target="_blank"
                rel="noreferrer"
              >
                View
              </a>
            )}
            <a
              className="text-brand-primary hover:underline"
              href="/api/upload/resume/view?download=1"
              download
            >
              Download
            </a>
          </>
        )}
        {error && (
          <Button
            type="button"
            variant="secondary"
            disabled={parse.isFetching || status.isFetching}
            onClick={() => void (status.isError ? status.refetch() : parse.refetch())}
          >
            Retry
          </Button>
        )}
        {status.data && (settings || !file || parse.isError) && (
          <>
            <input
              ref={input}
              type="file"
              accept=".pdf,.doc,.docx"
              className="hidden"
              onChange={(event) => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) upload.mutate(selected);
              }}
            />
            <Button
              type="button"
              variant="primary"
              disabled={upload.isPending || parse.isFetching}
              onClick={() => input.current?.click()}
            >
              {file ? "Replace resume" : "Upload your resume"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/* Provide a direct upload action from browse, saved jobs and dashboard. */
export function showGenerationError(message: string) {
  toast.error(
    message,
    message.startsWith("Upload your resume")
      ? {
          action: {
            label: "Upload your resume",
            onClick: () => window.location.assign("/settings?tab=resume"),
          },
        }
      : undefined,
  );
}
