/** The largest picture decoded from bytes nobody vouches for (a document's, a
 *  file's icon). A small file can claim a huge image, which takes four bytes a
 *  pixel; its header gives the size before any are decoded. */
export const MAX_PICTURE_PIXELS = 50_000_000;

/** The same for a picture of the user's own, which may be a large scan or a
 *  panorama: only what no camera makes. */
export const MAX_OWN_PICTURE_PIXELS = 250_000_000;
