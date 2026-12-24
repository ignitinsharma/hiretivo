import { handle } from "../handler";
/* Explicitly retest a saved connection. */
export const POST = (req: Request) => handle(req, true);
