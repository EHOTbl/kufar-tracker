export const LISTING_INSERT_COLS = [
  'ad_id', 'source', 'source_id', 'initial_price_native', 'initial_price_byn', 'initial_price_usd',
  'first_seen', 'last_seen', 'status', 'last_change_at', 'changes_count',
  'subject', 'url', 'category', 'house_type', 'house_type_code',
  'price_native', 'price_byn', 'price_usd', 'currency', 'region', 'region_code', 'area_code',
  'district', 'address', 'rooms', 'size_m2', 'plot_sotki', 'year_built', 'walls', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json',
];

export const LISTING_UPDATE_COLS = [
  'subject', 'url', 'category', 'house_type', 'house_type_code',
  'price_native', 'price_byn', 'price_usd', 'currency', 'region', 'region_code', 'area_code',
  'district', 'address', 'rooms', 'size_m2', 'plot_sotki', 'year_built', 'walls', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json', 'last_seen',
];

export const LINK_COLS = [
  'listing_id', 'source', 'source_id', 'url', 'subject', 'category', 'house_type', 'house_type_code',
  'price_native', 'currency', 'initial_price_native', 'price_byn', 'price_usd', 'initial_price_byn', 'initial_price_usd',
  'region', 'region_code', 'area_code', 'district', 'address', 'size_m2', 'plot_sotki', 'year_built', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'first_seen', 'last_seen', 'removed_at', 'status',
  'last_change_at', 'changes_count', 'params_json', 'match_score', 'match_dist', 'match_meta',
];

export const LINK_UPDATE_COLS = [
  'url', 'subject', 'category', 'house_type', 'house_type_code',
  'price_native', 'currency', 'price_byn', 'price_usd',
  'region', 'region_code', 'area_code', 'district', 'address', 'size_m2', 'plot_sotki', 'year_built', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json', 'last_seen',
];

export const sqlPlaceholders = (arr) => arr.map(() => '?').join(', ');

export const listingInsertVals = (n, now) => [
  n.ad_id, n.source || 'kufar', n.source_id ?? n.ad_id, n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null,
  now, now, 'active', null, 0,
  n.subject, n.url, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null, n.currency, n.region, n.region_code, n.area_code ?? null,
  n.district, n.address, n.rooms, n.size_m2 ?? null, n.plot_sotki ?? null, n.year_built ?? null, n.walls || '', n.lat ?? null,
  n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]',
];

export const listingUpdateVals = (n, now) => [
  n.subject, n.url, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null, n.currency, n.region, n.region_code, n.area_code ?? null,
  n.district, n.address, n.rooms, n.size_m2 ?? null, n.plot_sotki ?? null, n.year_built ?? null, n.walls || '', n.lat ?? null,
  n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]', now,
];

export const linkValsFromNorm = (n, listingId, match, now, matchMetaText = '') => [
  listingId, n.source || 'realt', n.source_id, n.url, n.subject, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.currency, n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null,
  n.price_byn ?? null, n.price_usd ?? null,
  n.region, n.region_code, n.area_code ?? null, n.district, n.address, n.size_m2 ?? null, n.plot_sotki ?? null,
  n.year_built ?? null, n.lat ?? null, n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null,
  now, now, null, 'active', null, 0, n.params_json || '[]',
  match?.score ?? null, match?.dist ?? null, matchMetaText,
];

export const linkValsFromRow = (row, listingId, match, matchMetaText = '') => [
  listingId, row.source || 'realt', row.source_id, row.url, row.subject, row.category, row.house_type, row.house_type_code,
  row.price_native ?? null, row.currency, row.initial_price_native ?? null, row.price_byn ?? null, row.price_usd ?? null,
  row.initial_price_byn ?? null, row.initial_price_usd ?? null,
  row.region, row.region_code, row.area_code ?? null, row.district, row.address, row.size_m2 ?? null, row.plot_sotki ?? null,
  row.year_built ?? null, row.lat ?? null, row.lon ?? null,
  row.image_url ?? null, row.body_short || '', row.seller || '', row.company_ad ? 1 : 0, row.list_time ?? null,
  row.first_seen, row.last_seen, row.removed_at ?? null, row.status, row.last_change_at ?? null, row.changes_count || 0,
  row.params_json || '[]', match?.score ?? null, match?.dist ?? null, matchMetaText,
];

export const linkUpdateVals = (n, now) => [
  n.url, n.subject, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.currency, n.price_byn ?? null, n.price_usd ?? null,
  n.region, n.region_code, n.area_code ?? null, n.district, n.address, n.size_m2 ?? null, n.plot_sotki ?? null,
  n.year_built ?? null, n.lat ?? null, n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]', now,
];
