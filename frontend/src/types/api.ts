export type ApiErrorCode =
  | 'OK'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'USER_DISABLED'
  | 'NEED_FULL_PHONE'
  | 'NEED_PIN'
  | 'PIN_MISMATCH'
  | 'PIN_NOT_CONFIGURED'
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

export type UserRole = 'volunteer' | 'manager' | 'admin';

export interface UserInfo {
  userId: string;
  name: string;
  dept: string;
  title: string;
  role: UserRole;
  siteName?: string;
}

export interface BindResponseData {
  token: string;
  expiresAt: string;
  role?: UserRole;
  user: UserInfo;
}

export interface VerifyPinResponseData {
  token: string;
  expiresAt: string;
  role: UserRole;
  user: UserInfo;
}

export interface SwitchableUserItem {
  userId: string;
  name: string;
  dept: string;
  title: string;
  role: UserRole;
  siteName: string;
  requiresPin: boolean;
  pinConfigured: boolean;
}

export interface ListUsersResponseData {
  users: SwitchableUserItem[];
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

// ==================== v3.1 靜態儲位快照與視覺化導覽型別 ====================

export interface SnapshotSpaceItem {
  locId: string;
  spaceName: string;
}

export interface SnapshotZoneItem {
  zoneId: string;
  zoneName: string;
}

export interface SnapshotBoxItem {
  boxId: string;
  boxName: string;
  label: string;
}

export interface SnapshotShelfItem {
  cellCode: string;
  shortCode: string;
  shelfName: string;
  defaultItem: string;
  displayTitle: string;
}

export interface LocationTreeSnapshot {
  level?: 'all';
  syncedAt: string;
  sites: string[];
  floorsBySite: Record<string, string[]>;
  spacesBySiteFloor: Record<string, SnapshotSpaceItem[]>;
  zonesByLoc: Record<string, SnapshotZoneItem[]>;
  boxesByZone: Record<string, SnapshotBoxItem[]>;
  shelvesByZoneBox: Record<string, SnapshotShelfItem[]>;
  cells: LocationInfo[];
}

export interface FloorplanHotspot {
  id: string;
  label: string;
  zoneIds: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CellHotspot {
  id?: string;
  cellCode: string;
  shortCode: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HotspotBoardConfig {
  boardId: string;
  title: string;
  image: string;
  hotspots: CellHotspot[];
}

export interface ZoneVisualConfig {
  zoneId: string;
  zoneName: string;
  coverImage: string;
  hotspotBoards: HotspotBoardConfig[];
}

export interface ReferenceImageItem {
  title: string;
  image: string;
}

export interface SpaceVisualConfig {
  spaceName: string;
  floorplanImage?: string;
  floorplanHotspots?: FloorplanHotspot[];
  referenceImages?: ReferenceImageItem[];
  zones: ZoneVisualConfig[];
}

export interface LocationVisualMapConfig {
  version: string;
  spaces: Record<string, SpaceVisualConfig>;
}

// ==================== v3.2 盤點進度統計報表型別 ====================

export interface ReportSiteOption {
  siteCode: string;
  siteName: string;
}

export interface ReportKpi {
  totalCells: number;
  countedCells: number;
  uncountedCells: number;
  completionRate: number;
  lastCountedAt: string;
}

export interface ReportUncountedCell {
  cellCode: string;
  shortCode: string;
  cellName: string;
  boxName: string;
  defaultItem: string;
}

export interface ReportZoneSummary {
  zoneId: string;
  zoneName: string;
  totalCells: number;
  countedCells: number;
  uncountedCells: number;
  completionRate: number;
  lastCountedAt: string;
  uncountedList: ReportUncountedCell[];
}

export interface ReportSpaceSummary {
  locId: string;
  floorName: string;
  spaceName: string;
  totalCells: number;
  countedCells: number;
  uncountedCells: number;
  completionRate: number;
  lastCountedAt: string;
  zones: ReportZoneSummary[];
}

export interface ReportSiteSummary {
  siteCode: string;
  siteName: string;
  totalCells: number;
  countedCells: number;
  uncountedCells: number;
  completionRate: number;
  lastCountedAt: string;
  spaces: ReportSpaceSummary[];
}

export interface ReportCellDetail {
  siteCode: string;
  siteName: string;
  floorName: string;
  locId: string;
  spaceName: string;
  zoneId: string;
  zoneName: string;
  boxName: string;
  cellCode: string;
  shortCode: string;
  cellName: string;
  status: 'COUNTED' | 'UNCOUNTED';
  lastCountedAt: string;
  lastCountedBy: string;
  skuCount: number;
  totalQty: number;
  itemsSummary: string;
}

export interface ReportSummaryResponseData {
  generatedAt: string;
  cached: boolean;
  role: UserRole;
  selectedSite: string;
  canSwitchSite: boolean;
  canExport: boolean;
  availableSites: ReportSiteOption[];
  kpi: ReportKpi;
  sites: ReportSiteSummary[];
  details: ReportCellDetail[];
}
