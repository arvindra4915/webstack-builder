export type UserRole =
  | 'PLATFORM_OWNER'
  | 'STORE_ADMIN'
  | 'STORE_MANAGER'
  | 'STORE_STAFF';

export type LegacyUserRole = 'admin' | 'store_executive' | 'normal_user';

export type Language = 'en' | 'hi';

export type ThemeMode = 'light' | 'dark' | 'system';

export type StockStatus = 'in_stock' | 'low_stock' | 'out_of_stock';

export type MovementType =
  | 'IN'
  | 'OUT'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'ADJUSTMENT'
  | 'IMPORT'
  | 'DELETE';

export type NavSection =
  | 'platform'
  | 'dashboard'
  | 'inventory'
  | 'racks'
  | 'operations'
  | 'adjustmentRequests'
  | 'vehicleRegister'
  | 'estimate'
  | 'reorderPo'
  | 'lubricants'
  | 'fsnAgeing'
  | 'audit'
  | 'movements'
  | 'reports'
  | 'excel'
  | 'users'
  | 'backup'
  | 'settings';

export type UserApprovalStatus = 'pending' | 'approved' | 'rejected';

export type AccountStatus =
  | 'ACTIVE'
  | 'PENDING'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'DEACTIVATED';

export type StoreStatus = 'ACTIVE' | 'SUSPENDED';

export type StoreRegistrationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export const OWNER_ORGANIZATION_ID = 'rackstock-main' as const;
export const WORKSPACE_ID = OWNER_ORGANIZATION_ID;

export const PLATFORM_OWNER_EMAIL = 'arvindrasolanki4915@gmail.com';
export const BOOTSTRAP_ADMIN_EMAIL = PLATFORM_OWNER_EMAIL;

export const PLATFORM_OWNER_EMAILS = [
  'arvindrasolanki4915@gmail.com',
  'arvindsolanki7746@gmail.com',
] as const;

export const BOOTSTRAP_ADMIN_EMAILS = PLATFORM_OWNER_EMAILS;

export const PROVISIONED_PLATFORM_OWNER_ACCOUNTS: Readonly<Record<string, string>> = {
  yad72F0KCCUY0RFhbDlSAbo10In2: 'arvindsolanki7746@gmail.com',
};

export function isPlatformOwnerEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const cleaned = email.trim().toLowerCase();
  return PLATFORM_OWNER_EMAILS.some((e) => e.toLowerCase() === cleaned);
}

export function isVerifiedBootstrapOwnerIdentity(
  uid: string | null | undefined,
  email: string | null | undefined,
  emailVerified: boolean | undefined
): boolean {
  if (!email) return false;
  const cleanedEmail = email.trim().toLowerCase();
  if (isPlatformOwnerEmail(cleanedEmail) && emailVerified === true) {
    return true;
  }
  const cleanedUid = (uid ?? '').trim();
  if (cleanedUid && PROVISIONED_PLATFORM_OWNER_ACCOUNTS[cleanedUid] === cleanedEmail) {
    return true;
  }
  return false;
}

export function isBootstrapAdminEmail(email: string | null | undefined): boolean {
  return isPlatformOwnerEmail(email);
}

export function normalizeUserRole(
  rawRole: unknown,
  email?: string | null
): UserRole {
  if (isPlatformOwnerEmail(email)) {
    return 'PLATFORM_OWNER';
  }
  const value = String(rawRole ?? '').trim();
  if (value === 'PLATFORM_OWNER') return 'PLATFORM_OWNER';
  if (value === 'STORE_ADMIN' || value === 'admin') return 'STORE_ADMIN';
  if (value === 'STORE_MANAGER' || value === 'store_executive') return 'STORE_MANAGER';
  if (value === 'STORE_STAFF' || value === 'normal_user') return 'STORE_STAFF';
  return 'STORE_STAFF';
}

export function deriveAccountStatus(
  rawAccountStatus: unknown,
  active: boolean,
  approvalStatus: UserApprovalStatus
): AccountStatus {
  const s = String(rawAccountStatus ?? '').trim().toUpperCase();
  if (
    s === 'ACTIVE' ||
    s === 'PENDING' ||
    s === 'REJECTED' ||
    s === 'SUSPENDED' ||
    s === 'DEACTIVATED'
  ) {
    return s;
  }
  if (approvalStatus === 'pending') return 'PENDING';
  if (approvalStatus === 'rejected') return 'REJECTED';
  return active ? 'ACTIVE' : 'DEACTIVATED';
}

export interface Organization {
  id: string;
  organizationId: string;
  storeName: string;
  adminUid: string;
  adminName: string;
  adminEmail: string;
  mobile: string;
  address: string;
  status: StoreStatus;
  isOwnerStore: boolean;
  supportAccessGranted: boolean;
  supportAccessExpiresAt: string | null;
  subscriptionPlan?: 'FREE' | 'PRO' | 'ENTERPRISE';
  subscriptionStatus?: 'ACTIVE' | 'TRIAL' | 'EXPIRED';
  approvedByUid: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface StoreRegistrationRequest {
  id: string;
  uid: string;
  storeName: string;
  adminName: string;
  mobile: string;
  email: string;
  address: string;
  status: StoreRegistrationStatus;
  organizationId: string;
  reviewedByUid: string;
  reviewedByName: string;
  rejectionReason: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PlatformAuditLog {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  targetOrgId: string;
  summary: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAt: string | null;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  mobile?: string;
  role: UserRole;
  organizationId: string;
  active: boolean;
  accountStatus: AccountStatus;
  approvalStatus?: UserApprovalStatus;
  language: Language;
  theme: ThemeMode;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Part {
  id: string;
  workspaceId: string;
  organizationId?: string;
  partNumber: string;
  description: string;
  barcode: string;
  category: string;
  unit: string;
  partMinStock: number;
  unitPrice?: number;
  sellingRate?: number;
  lastIssuedDate?: string;
  supersededBy?: string;
  replacesPartNo?: string;
  alternatePartNos?: string[];
  compatibleModels?: string;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Rack {
  id: string;
  workspaceId: string;
  organizationId?: string;
  code: string;
  name: string;
  zone: string;
  notes: string;
  active: boolean;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface StockBalance {
  id: string;
  workspaceId: string;
  organizationId?: string;
  partId: string;
  partNumber: string;
  partDescription: string;
  barcode: string;
  rackId: string;
  rackCode: string;
  totalIn: number;
  totalOut: number;
  currentBalance: number;
  rackMinStock: number;
  updatedBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Movement {
  id: string;
  workspaceId: string;
  organizationId?: string;
  idempotencyKey: string;
  type: MovementType;
  transferGroupId: string;
  partId: string;
  partNumber: string;
  partDescription: string;
  rackId: string;
  rackCode: string;
  counterpartRackCode: string;
  quantity: number;
  previousBalance: number;
  newBalance: number;
  referenceNo: string;
  remarks: string;
  performedByUid: string;
  performedByName: string;
  createdAt: string | null;
}

export interface AuditLog {
  id: string;
  workspaceId: string;
  organizationId?: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAt: string | null;
}

export interface WorkspaceSettings {
  id: string;
  workspaceId: string;
  organizationId?: string;
  organizationName: string;
  warehouseCode: string;
  defaultMinStock: number;
  lowStockAlertPercent: number;
  companyName?: string;
  companyLogoDataUrl?: string;
  companyAddress?: string;
  companyPhone?: string;
  companyGstin?: string;
  companyTermsAndConditions?: string;
  companyProfileUpdatedAt?: string | null;
  updatedBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CompanyProfile {
  companyName: string;
  logoDataUrl: string;
  address: string;
  phone: string;
  gstin: string;
  termsAndConditions: string;
  updatedAt: string | null;
}

export interface StockOperationPayload {
  idempotencyKey: string;
  operation: 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';
  partId: string;
  rackId: string;
  rackCode?: string;
  balanceId?: string;
  destinationRackId?: string;
  destinationRackCode?: string;
  destinationBalanceId?: string;
  quantity: number;
  targetBalance?: number;
  rackMinStock?: number;
  referenceNo: string;
  remarks: string;
}

export interface PendingOfflineOp {
  id: string;
  organizationId?: string;
  createdAtIso: string;
  payload: StockOperationPayload;
  summaryLabel: string;
  error?: string;
}

export interface ExcelImportRow {
  rowIndex: number;
  partNumber: string;
  partDescription: string;
  barcode: string;
  category: string;
  unit: string;
  rackCode: string;
  targetBalance: number;
  minStock: number;
  unitPrice?: number;
  lastIssuedDate?: string;
  supersededBy?: string;
  replacesPartNo?: string;
  alternatePartNos?: string[];
  compatibleModels?: string;
}

export type ReconciliationAction =
  | 'create_new'
  | 'increase'
  | 'decrease'
  | 'min_only'
  | 'unchanged'
  | 'invalid';

export interface ExcelReconciliationItem {
  row: ExcelImportRow;
  action: ReconciliationAction;
  existingBalance: number | null;
  existingMinStock: number | null;
  delta: number;
  willCreatePart: boolean;
  willCreateRack: boolean;
  errorReason?: string;
}

export interface BackupSnapshot {
  app: 'RackStock';
  version: '2.0';
  organizationId?: string;
  exportedAt: string;
  exportedBy: string;
  counts: {
    parts: number;
    racks: number;
    stockBalances: number;
    movements: number;
    lubricantDrums?: number;
    estimates?: number;
    vehicleEntries?: number;
  };
  settings: Omit<WorkspaceSettings, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy'> | null;
  companyProfile?: CompanyProfile | null;
  parts: Array<Omit<Part, 'createdAt' | 'updatedAt' | 'createdBy'>>;
  racks: Array<Omit<Rack, 'createdAt' | 'updatedAt' | 'createdBy'>>;
  stockBalances: Array<
    Omit<StockBalance, 'createdAt' | 'updatedAt' | 'updatedBy'> & {
      locationMinStock?: number;
    }
  >;
  movements?: Array<Omit<Movement, 'createdAt'>>;
  lubricantDrums?: LubricantDrum[];
  estimates?: Estimate[];
  vehicleEntries?: VehicleRegisterEntry[];
}

export type VehicleIssueType = 'FLOOR' | 'OTC';

export interface VehicleRegisterEntry {
  id: string;
  workspaceId: string;
  organizationId?: string;
  date: string;
  vehicleNumber: string;
  partId: string;
  partNumber: string;
  description: string;
  quantity: number;
  jobCardNumber: string;
  issueType?: VehicleIssueType;
  paidPrice: number;
  warrantyPrice: number;
  amcPrice: number;
  fmsPrice: number;
  rackId?: string;
  rackCode?: string;
  movementId?: string;
  remarks?: string;
  createdByUid: string;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface JobCardDraftItem {
  id: string;
  partNumberInput: string;
  partId: string;
  description: string;
  quantity: string;
  issueType: VehicleIssueType;
  category: 'paid' | 'warranty' | 'amc' | 'fms';
  unitPrice: string;
  rackId: string;
  customDescription?: string;
  customRackCode?: string;
}

export interface JobCardDraft {
  id: string;
  workspaceId: string;
  organizationId: string;
  date: string;
  vehicleNumber: string;
  jobCardNumber: string;
  notes?: string;
  items: JobCardDraftItem[];
  linkedEstimateId?: string;
  linkedEstimateNumber?: string;
  createdByUid?: string;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface OwnerMigrationReport {
  ownerOrganizationId: string;
  ownerOrgCreated: boolean;
  migratedUsersCount: number;
  verifiedCounts: {
    parts: number;
    racks: number;
    stockBalances: number;
    totalUnitsInStock: number;
    movements: number;
    vehicleRegisters: number;
  };
  completedAt: string;
}

export type EstimateStatus =
  | 'DRAFT'
  | 'FINALIZED'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'CONVERTED';

export type EstimateGstType = 'INTRA_STATE' | 'INTER_STATE';

export type EstimateGstMode = 'COMPONENT' | 'LEGACY_GLOBAL';

export interface EstimateItem {
  id: string;
  partId: string;
  partNumber: string;
  description: string;
  quantity: number;
  rate: number;
  amount: number;
  discountPercent?: number;
  discountAmount?: number;
  gstEnabled?: boolean;
  gstRate?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  gstAmount?: number;
  lineTotal?: number;
  isManualPart: boolean;
  referenceStockAtCreation: number;
}

export interface EstimateGstComponentBreakdown {
  key: string;
  category: 'PART' | 'COMPUTER' | 'LABOUR' | 'OTHER';
  label: string;
  baseAmount: number;
  discountPercent?: number;
  itemDiscountAmount?: number;
  discountShare: number;
  netBaseAmount: number;
  gstEnabled: boolean;
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  totalWithGst: number;
}

export interface EstimateGstRateSlab {
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
}

export interface EstimateManualCharge {
  id: string;
  label: string;
  amount: number;
  gstEnabled: boolean;
  gstRate: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  gstAmount?: number;
  lineTotal?: number;
}

export interface EstimateTotals {
  partsSubtotal: number;
  partsDiscountTotal?: number;
  additionalChargesTotal: number;
  grossSubtotal: number;
  discountAmount: number;
  netSubtotal: number;
  nonTaxableAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  grandTotal: number;
  anyGstEnabled: boolean;
  effectiveUniformGstRate: number;
  computerTaxableAmount: number;
  computerGstAmount: number;
  labourTaxableAmount: number;
  labourGstAmount: number;
  otherTaxableAmount: number;
  otherGstAmount: number;
  manualChargeCalculations?: Array<{
    baseAmount: number;
    discountShare: number;
    netBaseAmount: number;
    gstEnabled: boolean;
    gstRate: number;
    taxableAmount: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    gstAmount: number;
    lineTotal: number;
  }>;
  itemCalculations: Array<{
    baseAmount: number;
    discountPercent?: number;
    itemDiscountAmount?: number;
    discountShare: number;
    netBaseAmount: number;
    gstEnabled: boolean;
    gstRate: number;
    taxableAmount: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    gstAmount: number;
    lineTotal: number;
  }>;
  componentBreakdown: EstimateGstComponentBreakdown[];
  rateBreakdown: EstimateGstRateSlab[];
}

export interface Estimate {
  id: string;
  workspaceId: string;
  organizationId: string;
  estimateNumber: string;
  revisionNumber: number;
  sourceEstimateNumber: string;
  estimateDate: string;
  vehicleNumber: string;
  customerName: string;
  customerMobile: string;
  status: EstimateStatus;
  items: EstimateItem[];
  computerCharges: number;
  computerGstEnabled?: boolean;
  computerGstRate?: number;
  computerTaxableAmount?: number;
  computerGstAmount?: number;
  labourCharges: number;
  labourGstEnabled?: boolean;
  labourGstRate?: number;
  labourTaxableAmount?: number;
  labourGstAmount?: number;
  otherCharges: number;
  otherChargesLabel: string;
  otherGstEnabled?: boolean;
  otherGstRate?: number;
  otherTaxableAmount?: number;
  otherGstAmount?: number;
  manualCharges?: EstimateManualCharge[];
  discountAmount: number;
  gstMode?: EstimateGstMode;
  gstEnabled: boolean;
  gstType: EstimateGstType;
  gstRate: number;
  gstin: string;
  partsSubtotal: number;
  partsDiscountTotal?: number;
  additionalChargesTotal: number;
  nonTaxableAmount?: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  grandTotal: number;
  notes: string;
  termsAndConditions: string;
  convertedJobCardNumber: string;
  convertedAt: string;
  createdByUid: string;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface EstimateInputPayload {
  estimateDate: string;
  vehicleNumber: string;
  customerName: string;
  customerMobile: string;
  status?: 'DRAFT' | 'FINALIZED';
  items: EstimateItem[];
  computerCharges: number;
  computerGstEnabled?: boolean;
  computerGstRate?: number;
  labourCharges: number;
  labourGstEnabled?: boolean;
  labourGstRate?: number;
  otherCharges: number;
  otherChargesLabel: string;
  otherGstEnabled?: boolean;
  otherGstRate?: number;
  manualCharges?: EstimateManualCharge[];
  discountAmount: number;
  gstMode?: EstimateGstMode;
  gstEnabled?: boolean;
  gstType: EstimateGstType;
  gstRate?: number;
  gstin: string;
  notes: string;
  termsAndConditions: string;
}

export interface EstimateJobCardDraft {
  estimateId: string;
  estimateNumber: string;
  estimateDate: string;
  vehicleNumber: string;
  customerName: string;
  items: Array<{
    estimateItemId: string;
    partId: string;
    partNumber: string;
    description: string;
    quantity: number;
    unitPrice: number;
    rackId: string;
  }>;
}

export type PoOrderType = 'REGULAR' | 'VOR';

export interface PoDraftItem {
  partId: string;
  partNumber: string;
  description: string;
  unit: string;
  currentStock: number;
  minStock: number;
  suggestedOrderQty: number;
  orderQty: number;
  orderType: PoOrderType;
  unitPrice?: number;
  estimatedValue?: number;
  rackLocations: string;
}

export interface PoDraftSnapshot {
  id: string;
  organizationId: string;
  poNumber: string;
  createdAtIso: string;
  draftDate: string;
  createdBy: string;
  supplierNote: string;
  totalItems: number;
  totalUnits: number;
  vorCount: number;
  totalEstimatedValue?: number;
  items: PoDraftItem[];
}

export type LubricantDrumStatus = 'ACTIVE' | 'CLOSED';
export type LubricantUnitLabel = 'L' | 'Kg';
export type LubricantVarianceStatus = 'MATCHED' | 'SHORT' | 'EXCESS';

export interface LubricantDispenseLog {
  id: string;
  drumId: string;
  containerId: string;
  oilGrade: string;
  date: string;
  quantityLitres: number;
  unitLabel: LubricantUnitLabel;
  unitRate: number;
  totalValue: number;
  vehicleOrJobCard: string;
  technicianRemarks: string;
  issuedBy: string;
  createdAtIso: string;
}

export interface LubricantTopUpLog {
  id: string;
  drumId: string;
  containerId: string;
  date: string;
  addedLitres: number;
  unitLabel: LubricantUnitLabel;
  unitRate: number;
  remarks: string;
  addedBy: string;
  createdAtIso: string;
}

export interface LubricantDrum {
  id: string;
  workspaceId?: string;
  organizationId: string;
  oilGrade: string;
  partNumber: string;
  partId?: string;
  containerId: string;
  capacityLitres: number;
  openingStockLitres?: number;
  unitLabel: LubricantUnitLabel;
  rackLocation: string;
  openedDate: string;
  unitRate: number;
  totalIssuedLitres: number;
  remainingLitres: number;
  status: LubricantDrumStatus;
  dispenseLogs: LubricantDispenseLog[];
  topUpLogs?: LubricantTopUpLog[];
  actualLeftoverLitres?: number;
  theoreticalRemainingLitres?: number;
  varianceLitres?: number;
  varianceStatus?: LubricantVarianceStatus;
  closedAtIso?: string;
  closedDate?: string;
  closedBy?: string;
  closingRemarks?: string;
  createdByUid?: string;
  createdBy: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export type FsnCategory = 'FAST' | 'NORMAL' | 'SLOW' | 'DEAD';

export type FsnFilterMode = 'ALL' | 'FAST' | 'SLOW' | 'DEAD' | 'CRITICAL_DEAD';

export type FsnDateSource =
  | 'OUT_MOVEMENT'
  | 'IMPORTED_DATE'
  | 'FALLBACK_IN'
  | 'FALLBACK_CREATED';

export interface FsnPartAgeingRecord {
  partId: string;
  partNumber: string;
  description: string;
  category: string;
  unit: string;
  totalStock: number;
  unitPrice: number;
  blockedValue: number;
  rackLocations: string;
  lastIssuedDateIso: string;
  neverIssued: boolean;
  dateSource: FsnDateSource;
  daysIdle: number;
  fsnCategory: FsnCategory;
  isCriticalDead: boolean;
}

export interface FsnSummaryMetrics {
  totalParts: number;
  fastCount: number;
  fastBlockedValue: number;
  normalCount: number;
  normalBlockedValue: number;
  slowCount: number;
  slowBlockedValue: number;
  deadCount: number;
  deadBlockedValue: number;
  criticalDeadCount: number;
  criticalDeadBlockedValue: number;
  slowAndDeadCount: number;
  totalBlockedValue: number;
}

export type StockAdjustmentRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface StockAdjustmentRequest {
  id: string;
  workspaceId: string;
  organizationId: string;
  requestType: 'ADD_STOCK' | 'NEW_PART_STOCK';
  adjustmentDirection?: 'IN' | 'OUT';
  partId?: string;
  partNumber: string;
  description: string;
  unit: string;
  rackId?: string;
  rackCode: string;
  requestedQty: number;
  approvedQty?: number;
  currentSystemQty: number;
  reason: string;
  status: StockAdjustmentRequestStatus;
  requestedByUid: string;
  requestedByName: string;
  requestedByRole: UserRole;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedAt?: string | null;
  adminNote?: string;
  createdAt: string | null;
  updatedAt: string | null;
}
