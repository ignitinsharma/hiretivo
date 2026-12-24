import { isRedirectError } from "next/dist/client/components/redirect";
import { resumeInfo } from "@/lib/resume-file";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { UserRole } from "@/constants/enums";
import { EmailVerificationBanner } from "@/components/shared/EmailVerificationBanner";
import { SeekerOnboardingContainer } from "@/modules/seeker-onboarding";
import { resolveSeekerOnboardingStep } from "@/lib/onboarding/progress";
import type {
  SeekerOnboardingStep,
  SeekerSituation,
} from "@/modules/seeker-onboarding/types/seeker-onboarding.types";

export const dynamic = "force-dynamic";

export default async function SeekerOnboardingPage() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      redirect("/seeker/login");
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        onboardingCompleted: true,
        onboardingStep: true,
        verificationStatus: true,
        name: true,
        email: true,
        seekerProfile: {
          select: {
            situation: true,
            phone: true,
            linkedinUrl: true,
            githubUrl: true,
            websiteUrl: true,
            resumeKey: true,
          },
        },
      },
    });

    if (
      user?.onboardingCompleted === true &&
      user?.verificationStatus !== "NOT_SUBMITTED" &&
      user?.verificationStatus !== "REJECTED"
    ) {
      redirect("/dashboard");
    }

    const profile = user?.seekerProfile;

    const initialStep: SeekerOnboardingStep = resolveSeekerOnboardingStep(
      user?.onboardingStep,
      profile ? { situation: profile.situation } : null,
    );

    return (
      <>
        <EmailVerificationBanner />
        <SeekerOnboardingContainer
          initialStep={initialStep}
          initialData={{
            userName: user?.name ?? "",
            userEmail: user?.email ?? "",
            step1: {
              name: user?.name ?? "",
              phone: profile?.phone ?? "",
              linkedinUrl: profile?.linkedinUrl ?? "",
              githubUrl: profile?.githubUrl ?? null,
              portfolioUrl: profile?.websiteUrl ?? null,
              situation: profile?.situation as SeekerSituation | null | undefined,
            },
            step3: {
              resume: profile?.resumeKey
                ? {
                    ...resumeInfo(profile.resumeKey),
                    key: "uploaded",
                    url: null,
                    file: null,
                  }
                : null,
            },
          }}
        />
      </>
    );
  } catch (error) {
    if (isRedirectError(error)) throw error;
    console.error("[onboarding] Page render failed:", error);
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="text-center max-w-md">
          <h1 className="text-xl font-semibold text-red-11 mb-2">Something went wrong</h1>
          <p className="text-sm text-gray-11">
            We couldn&apos;t load your onboarding. Please try refreshing the page or
            contact support if the problem persists.
          </p>
          <a
            href="/seeker/onboarding"
            className="mt-4 inline-block rounded-md bg-indigo-9 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-10"
          >
            Try again
          </a>
        </div>
      </div>
    );
  }
}
