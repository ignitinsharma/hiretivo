import { handle } from "./handler";
export const dynamic = "force-dynamic";
/* Route all account operations through the same access checks. */
export const GET = (req: Request) => handle(req);
export const POST = GET;
export const DELETE = GET;
export const PATCH = GET;
