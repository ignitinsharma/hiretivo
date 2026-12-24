-- CreateTable
CREATE TABLE "UserAIProvider" (
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAIProvider_pkey" PRIMARY KEY ("userId","provider")
);

-- CreateTable
CREATE TABLE "UserAIPreference" (
    "userId" TEXT NOT NULL,
    "activeProvider" TEXT,
    "personalOnly" BOOLEAN NOT NULL DEFAULT false,
    "fallbackConsent" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "UserAIPreference_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "UserAIProvider" ADD CONSTRAINT "UserAIProvider_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAIPreference" ADD CONSTRAINT "UserAIPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
