const MAX_PAGE_LIMIT = 100;
const DEFAULT_PAGE_LIMIT = 50;

/**
 * Parse and clamp pagination query params.
 * Always enforces `page >= 1` and `1 <= limit <= maxLimit` (hard ceiling 100 by default).
 */
function parsePagination(
  query = {},
  { defaultLimit = DEFAULT_PAGE_LIMIT, maxLimit = MAX_PAGE_LIMIT } = {},
) {
  const safeMax = Math.max(1, Math.min(MAX_PAGE_LIMIT, Number(maxLimit) || MAX_PAGE_LIMIT));
  const safeDefault = Math.max(1, Math.min(safeMax, Number(defaultLimit) || DEFAULT_PAGE_LIMIT));

  const rawPage = Number.parseInt(query?.page, 10);
  const rawLimit = Number.parseInt(query?.limit, 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(safeMax, rawLimit) : safeDefault;
  const skip = (page - 1) * limit;

  return { page, limit, skip };
}

function buildPaginationMeta({ page, limit, total }) {
  const safeTotal = Math.max(0, Number(total) || 0);
  return {
    page,
    limit,
    total: safeTotal,
    totalPages: Math.max(1, Math.ceil(safeTotal / limit)),
  };
}

module.exports = {
  MAX_PAGE_LIMIT,
  DEFAULT_PAGE_LIMIT,
  parsePagination,
  buildPaginationMeta,
};
