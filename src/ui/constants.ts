/**
 * The long-form body limit, shared by the composer, the counter and the server
 * contract. Exported as a constant so there is exactly one number to change.
 */
export const BODY_MAX = 8000;
export const TITLE_MAX = 120;

/** Warning threshold: the counter switches colour before the hard limit. */
export const BODY_WARN = BODY_MAX - 500;

export const NOTES_PAGE_SIZE = 20;
export const SEARCH_PAGE_SIZE = 20;

export const SITE_NAME = '数字花园';
export const SITE_TAGLINE = '把笔记连成会生长的语义网络';
export const SITE_DESCRIPTION =
  '数字花园把每条笔记编码成语义向量，自动发现相近的想法，并把整个花园投影成一张可探索的图谱。';
