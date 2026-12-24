import { accountRequest } from "@/lib/ai/account";
import { enabled } from "@/lib/ai/providers";
import { auth } from "@/auth";
import { UserRole } from "@/constants/enums";
import { createRateLimiter, dataFetchRateLimiter, getRateLimitIp } from "@/lib/rate-limit";
const writes = createRateLimiter("ai-providers", 5, "1 m");
const reply = (error: string, status: number) => Response.json({ error }, { status });

/* Authenticate and scope every operation to the current seeker. */
export async function handle(req: Request, test = false) {
  if (!enabled) return reply("Unavailable", 404);
  const session = await auth();
  if (!session?.user?.id) return reply("Unauthorized", 401);
  if (session.user.role !== UserRole.SEEKER) return reply("Forbidden", 403);
  const userId = session.user.id;
  const read = req.method === "GET";
  if (!(await (read ? dataFetchRateLimiter : writes).limit(read ? getRateLimitIp(req) : userId)).success)
    return reply("Try again in a minute.", 429);
  return accountRequest(req, userId, test);
}
