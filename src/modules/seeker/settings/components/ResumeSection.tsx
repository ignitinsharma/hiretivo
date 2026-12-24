import { ResumeReadiness } from "@/components/shared/ResumeReadiness";

export function ResumeSection() {
  return (
    <section className="min-w-0 space-y-4">
      <h3 className="text-lg font-bold text-brand-foreground">Resume</h3>
      <ResumeReadiness settings />
    </section>
  );
}
