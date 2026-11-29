/** Base-path aware URLs (GitHub Pages project site lives under /carpathum-gridv2/). */
export const u = (path: string) =>
  `${import.meta.env.BASE_URL.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
export const contactEmail = (import.meta.env.PUBLIC_CONTACT_EMAIL as string | undefined) || null;
