export type ApiErrorCode =
  | 'OK'
  | 'UNAUTHORIZED'
  | 'USER_DISABLED'
  | 'NEED_FULL_PHONE'
  | 'USER_NOT_FOUND'
  | 'PHONE_MISMATCH'
  | 'AMBIGUOUS_SHORT_CODE'
  | 'LOC_NOT_FOUND'
  | 'SKU_NOT_FOUND'
  | 'LOG_NOT_FOUND'
  | 'LOG_FORBIDDEN'
  | 'LOCK_TIMEOUT'
  | 'AI_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'INTERNAL_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'CONFIG_ERROR';

export interface ApiEnvelope<T = Record<string, unknown>> {
  ok: boolean;
  code: ApiErrorCode;
  message: string;
  data: T;
}

export interface UserInfo {
  userId: string;
  name: string;
  dept: string;
  title: string;
  role: 'VOLUNTEER' | 'ADMIN';
}

export interface BindResponseData {
  token: string;
  expiresAt: string;
  user: UserInfo;
}

export interface MeResponseData {
  user: UserInfo;
}

export interface LocationInfo {
  cellCode: string;
  shortCode: string;
  locId: string;
  siteName: string;
  floorName: string;
  spaceName: string;
  zoneId: string;
  zoneName: string;
  boxId: string;
  boxName: string;
  shelfName: string;
  defaultItem: string;
  displayTitle: string;
}

export type LocationTreeLevel =
  | 'sites'
  | 'floors'
  | 'spaces'
  | 'zones'
  | 'boxes'
  | 'shelves';

export interface LocationTreeItem {
  value: string;
  label: string;
  locId?: string;
  spaceName?: string;
  zoneId?: string;
  zoneName?: string;
  boxId?: string;
  boxName?: string;
  cellCode?: string;
  shortCode?: string;
  shelfName?: string;
  defaultItem?: string;
  displayTitle?: string;
}

export interface LocationTreeResponseData {
  level: LocationTreeLevel;
  items: LocationTreeItem[];
}

export interface CategoryItem {
  code: string;
  name: string;
}

export interface SkuCandidate {
  skuId: string;
  itemName: string;
  author: string;
  category: string;
  barcode: string;
  imageUrl: string;
  hasCover: boolean;
  hasInner: boolean;
  coverUrl: string;
  innerUrl: string;
  publisher: string;
  edition: string;
  price: string;
}

export interface SkuCreateResponseData {
  skuId: string;
  itemName: string;
  isExisting: boolean;
}

export interface AiInboundDualResult {
  imageUrl: string;
  coverThumbUrl: string;
  innerImageUrl: string;
  innerThumbUrl: string;
  recognizedName: string;
  author: string;
  barcode: string;
  category: string;
  publisher: string;
  edition: string;
  price: string;
}

export interface AiStocktakeItem {
  rawName: string;
  rawAuthor: string;
  rawBarcode: string;
  candidates: SkuCandidate[];
}

export interface UpdateCoverResponseData {
  skuId: string;
  coverUrl: string;
  thumbUrl: string;
}

export interface UpdateCipResponseData {
  skuId: string;
  innerUrl: string;
  thumbUrl: string;
  publisher: string;
  edition: string;
  price: string;
  barcode: string;
  recognizedTitle: string;
  recognizedAuthor: string;
}

export interface BatchSubmitItemPayload {
  skuId: string;
  itemName: string;
  qty: number;
  newCoverUrl?: string;
  newInnerUrl?: string;
  publisher?: string;
  edition?: string;
  price?: string;
  barcode?: string;
}

export interface BatchSubmitRecord {
  logId: string;
  skuId: string;
  itemName: string;
  prevQty: number;
  newQty: number;
}

export interface BatchSubmitResponseData {
  batchId: string;
  cellCode: string;
  count: number;
  records: BatchSubmitRecord[];
}

export interface CorrectResponseData {
  logId: string;
  cellCode: string;
  skuId: string;
  itemName: string;
  qty: number;
  stockUpdated: boolean;
  hasNewerActiveLog: boolean;
}

export interface VoidResponseData {
  logId: string;
  cellCode: string;
  skuId: string;
  itemName: string;
  status: 'VOIDED';
  alreadyVoided: boolean;
  stockUpdated: boolean;
  restoredQty: number | null;
  hasNewerActiveLog: boolean;
}

export interface AmbiguousShortCodeData {
  candidates: LocationInfo[];
}
