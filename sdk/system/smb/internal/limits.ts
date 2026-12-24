// How many connections a file server for a whole network keeps, and how many of
// them one computer may have: in the browser and as `yore-share` on Linux.
export const MOST_CONNECTIONS = 64;
export const MOST_FROM_ONE = 16;
/** How long a connection says nothing before its open files may be closed for
 *  others that need the room. */
export const QUIET_MS = 60_000;
