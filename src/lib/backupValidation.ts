import type { BackupSnapshot } from '../types/rackstock.ts';
import {
  hasDangerousPrototypeKeys,
  parseStrictNonNegativeNumber,
  sanitizePartNumber,
  sanitizeRackCode,
  sanitizeTextInput,
} from './inputSanitizer.ts';
import {
  normalizePartCode,
  parseAlternatePartNosInput,
  sanitizeCompatibleModels,
} from './partLinkingUtils.ts';

export const MAX_BACKUP_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_BACKUP_RECORDS_PER_COLLECTION = 50_000;

export interface BackupChecksum {
  algorithm: 'SHA-256';
  value: string;
}

export interface SignedBackupSnapshot extends BackupSnapshot {
  checksum?: BackupChecksum;
}

export interface ValidatedBackupResult {
  snapshot: SignedBackupSnapshot;
  checksumVerified: boolean;
  isLegacyUnsigned: boolean;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Deterministic canonical JSON serialization (sorted object keys) so SHA-256 checksums
 * remain identical across browsers, formatting whitespace, or key ordering differences.
 */
function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${sortedKeys
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`)
    .join(',')}}`;
}

function extractChecksumPayload(snapshot: BackupSnapshot): Record<string, unknown> {
  return {
    app: snapshot.app,
    version: snapshot.version,
    organizationId: snapshot.organizationId ?? '',
    exportedAt: snapshot.exportedAt,
    exportedBy: snapshot.exportedBy,
    counts: snapshot.counts,
    settings: snapshot.settings ?? null,
    ...(snapshot.companyProfile !== undefined ? { companyProfile: snapshot.companyProfile } : {}),
    parts: snapshot.parts,
    racks: snapshot.racks,
    stockBalances: snapshot.stockBalances,
    movements: snapshot.movements ?? [],
    ...(snapshot.lubricantDrums !== undefined ? { lubricantDrums: snapshot.lubricantDrums } : {}),
    ...(snapshot.estimates !== undefined ? { estimates: snapshot.estimates } : {}),
    ...(snapshot.vehicleEntries !== undefined ? { vehicleEntries: snapshot.vehicleEntries } : {}),
  };
}

/**
 * Computes a SHA-256 integrity checksum over a RackStock backup snapshot using Web Crypto.
 */
export async function computeBackupChecksum(snapshot: BackupSnapshot): Promise<BackupChecksum> {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API is required to generate backup checksums.');
  }
  const canonical = canonicalJsonStringify(extractChecksumPayload(snapshot));
  const data = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return {
    algorithm: 'SHA-256',
    value: bytesToHex(new Uint8Array(digest)),
  };
}

/**
 * Attaches a SHA-256 integrity checksum to a newly exported BackupSnapshot.
 */
export async function signBackupSnapshot(snapshot: BackupSnapshot): Promise<SignedBackupSnapshot> {
  const checksum = await computeBackupChecksum(snapshot);
  return {
    ...snapshot,
    checksum,
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Strictly validates JSON syntax, schema structure, non-negative quantities,
 * prototype safety, text sanitization, and SHA-256 checksum before allowing restore.
 * Throws a descriptive Error if the file is corrupted, tampered, or malformed.
 */
export async function validateAndParseBackupJson(rawText: string): Promise<ValidatedBackupResult> {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('Backup file is empty.');
  }
  if (rawText.length > MAX_BACKUP_FILE_BYTES) {
    throw new Error('Backup file exceeds the 25 MB safety limit.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON syntax. The backup file appears corrupted.');
  }

  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid backup structure: root must be a JSON object.');
  }
  if (hasDangerousPrototypeKeys(parsed)) {
    throw new Error('Rejected backup file containing unsafe property keys.');
  }

  if (parsed.app !== 'RackStock') {
    throw new Error('Unrecognized backup file: missing RackStock application signature.');
  }
  if (parsed.version !== '2.0') {
    throw new Error(`Unsupported backup version "${String(parsed.version ?? 'unknown')}". Expected version 2.0.`);
  }
  if (
    !Array.isArray(parsed.parts) ||
    !Array.isArray(parsed.racks) ||
    !Array.isArray(parsed.stockBalances)
  ) {
    throw new Error('Invalid backup schema: parts, racks, and stockBalances arrays are required.');
  }
  if (parsed.movements !== undefined && !Array.isArray(parsed.movements)) {
    throw new Error('Invalid backup schema: movements must be an array.');
  }
  if (parsed.lubricantDrums !== undefined && !Array.isArray(parsed.lubricantDrums)) {
    throw new Error('Invalid backup schema: lubricantDrums must be an array.');
  }
  if (parsed.estimates !== undefined && !Array.isArray(parsed.estimates)) {
    throw new Error('Invalid backup schema: estimates must be an array.');
  }
  if (parsed.vehicleEntries !== undefined && !Array.isArray(parsed.vehicleEntries)) {
    throw new Error('Invalid backup schema: vehicleEntries must be an array.');
  }

  if (
    parsed.parts.length > MAX_BACKUP_RECORDS_PER_COLLECTION ||
    parsed.racks.length > MAX_BACKUP_RECORDS_PER_COLLECTION ||
    parsed.stockBalances.length > MAX_BACKUP_RECORDS_PER_COLLECTION ||
    (Array.isArray(parsed.lubricantDrums) &&
      parsed.lubricantDrums.length > MAX_BACKUP_RECORDS_PER_COLLECTION) ||
    (Array.isArray(parsed.estimates) &&
      parsed.estimates.length > MAX_BACKUP_RECORDS_PER_COLLECTION) ||
    (Array.isArray(parsed.vehicleEntries) &&
      parsed.vehicleEntries.length > MAX_BACKUP_RECORDS_PER_COLLECTION)
  ) {
    throw new Error('Backup exceeds maximum safe record limits.');
  }

  // Validate declared counts match actual array lengths (catches truncated/corrupted files)
  if (isPlainRecord(parsed.counts)) {
    const c = parsed.counts;
    if (
      (typeof c.parts === 'number' && c.parts !== parsed.parts.length) ||
      (typeof c.racks === 'number' && c.racks !== parsed.racks.length) ||
      (typeof c.stockBalances === 'number' && c.stockBalances !== parsed.stockBalances.length) ||
      (typeof c.lubricantDrums === 'number' &&
        Array.isArray(parsed.lubricantDrums) &&
        c.lubricantDrums !== parsed.lubricantDrums.length) ||
      (typeof c.estimates === 'number' &&
        Array.isArray(parsed.estimates) &&
        c.estimates !== parsed.estimates.length) ||
      (typeof c.vehicleEntries === 'number' &&
        Array.isArray(parsed.vehicleEntries) &&
        c.vehicleEntries !== parsed.vehicleEntries.length)
    ) {
      throw new Error('Backup record counts do not match file contents. File may be truncated or tampered.');
    }
  }

  // Verify SHA-256 checksum BEFORE sanitizing (checksum was computed over exact exported payload)
  let checksumVerified = false;
  let isLegacyUnsigned = true;
  if (parsed.checksum !== undefined) {
    isLegacyUnsigned = false;
    if (
      !isPlainRecord(parsed.checksum) ||
      parsed.checksum.algorithm !== 'SHA-256' ||
      typeof parsed.checksum.value !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(parsed.checksum.value)
    ) {
      throw new Error('Invalid backup checksum header. File integrity cannot be verified.');
    }
    const computed = await computeBackupChecksum(parsed as unknown as BackupSnapshot);
    if (computed.value.toLowerCase() !== parsed.checksum.value.toLowerCase()) {
      throw new Error(
        'Backup SHA-256 checksum mismatch. The file has been modified or corrupted and cannot be restored.'
      );
    }
    checksumVerified = true;
  }

  // Validate & sanitize Parts
  const sanitizedParts: BackupSnapshot['parts'] = [];
  for (let i = 0; i < parsed.parts.length; i += 1) {
    const p = parsed.parts[i];
    if (!isPlainRecord(p)) {
      throw new Error(`Invalid part entry at index ${i}.`);
    }
    const id = sanitizeTextInput(p.id, { maxLength: 120 });
    const partNumber = sanitizePartNumber(p.partNumber);
    const description = sanitizeTextInput(p.description, { maxLength: 240 });
    const partMinStock = parseStrictNonNegativeNumber(p.partMinStock, { allowEmptyAsZero: true });
    if (!id || !partNumber || partMinStock === null) {
      throw new Error(`Invalid part record at index ${i}: missing id/partNumber or negative minStock.`);
    }
    sanitizedParts.push({
      id,
      workspaceId: sanitizeTextInput(p.workspaceId, { maxLength: 80 }),
      organizationId: p.organizationId ? sanitizeTextInput(p.organizationId, { maxLength: 80 }) : undefined,
      partNumber,
      description,
      barcode: sanitizeTextInput(p.barcode, { maxLength: 160 }),
      category: sanitizeTextInput(p.category, { maxLength: 80 }),
      unit: sanitizeTextInput(p.unit, { maxLength: 24 }) || 'PCS',
      partMinStock,
      ...(p.supersededBy !== undefined ? { supersededBy: normalizePartCode(p.supersededBy) } : {}),
      ...(p.replacesPartNo !== undefined ? { replacesPartNo: normalizePartCode(p.replacesPartNo) } : {}),
      ...(p.alternatePartNos !== undefined
        ? { alternatePartNos: parseAlternatePartNosInput(p.alternatePartNos, partNumber) }
        : {}),
      ...(p.compatibleModels !== undefined
        ? { compatibleModels: sanitizeCompatibleModels(p.compatibleModels) }
        : {}),
    });
  }

  // Validate & sanitize Racks
  const sanitizedRacks: BackupSnapshot['racks'] = [];
  for (let i = 0; i < parsed.racks.length; i += 1) {
    const r = parsed.racks[i];
    if (!isPlainRecord(r)) {
      throw new Error(`Invalid rack entry at index ${i}.`);
    }
    const id = sanitizeTextInput(r.id, { maxLength: 120 });
    const code = sanitizeRackCode(r.code);
    const name = sanitizeTextInput(r.name, { maxLength: 120 });
    if (!id || !code) {
      throw new Error(`Invalid rack record at index ${i}: missing id or rack code.`);
    }
    sanitizedRacks.push({
      id,
      workspaceId: sanitizeTextInput(r.workspaceId, { maxLength: 80 }),
      organizationId: r.organizationId ? sanitizeTextInput(r.organizationId, { maxLength: 80 }) : undefined,
      code,
      name: name || code,
      zone: sanitizeTextInput(r.zone, { maxLength: 80 }),
      notes: sanitizeTextInput(r.notes, { maxLength: 300, multiline: true }),
      active: r.active !== false,
    });
  }

  // Validate & sanitize Stock Balances (strict non-negative quantities)
  const sanitizedBalances: BackupSnapshot['stockBalances'] = [];
  for (let i = 0; i < parsed.stockBalances.length; i += 1) {
    const b = parsed.stockBalances[i];
    if (!isPlainRecord(b)) {
      throw new Error(`Invalid stock balance entry at index ${i}.`);
    }
    const id = sanitizeTextInput(b.id, { maxLength: 140 });
    const partId = sanitizeTextInput(b.partId, { maxLength: 120 });
    const rackId = sanitizeTextInput(b.rackId, { maxLength: 120 });
    const totalIn = parseStrictNonNegativeNumber(b.totalIn, { allowEmptyAsZero: true });
    const totalOut = parseStrictNonNegativeNumber(b.totalOut, { allowEmptyAsZero: true });
    const currentBalance = parseStrictNonNegativeNumber(b.currentBalance);
    const rackMinStock = parseStrictNonNegativeNumber(b.rackMinStock ?? b.locationMinStock, {
      allowEmptyAsZero: true,
    });

    if (
      !id ||
      !partId ||
      !rackId ||
      totalIn === null ||
      totalOut === null ||
      currentBalance === null ||
      rackMinStock === null
    ) {
      throw new Error(
        `Invalid stock balance at index ${i}: quantities must be non-negative numbers with valid partId & rackId.`
      );
    }

    sanitizedBalances.push({
      id,
      workspaceId: sanitizeTextInput(b.workspaceId, { maxLength: 80 }),
      organizationId: b.organizationId ? sanitizeTextInput(b.organizationId, { maxLength: 80 }) : undefined,
      partId,
      partNumber: sanitizePartNumber(b.partNumber),
      partDescription: sanitizeTextInput(b.partDescription, { maxLength: 240 }),
      barcode: sanitizeTextInput(b.barcode, { maxLength: 160 }),
      rackId,
      rackCode: sanitizeRackCode(b.rackCode),
      totalIn,
      totalOut,
      currentBalance,
      rackMinStock,
    });
  }

  // Validate settings if present
  let sanitizedSettings: BackupSnapshot['settings'] = null;
  if (isPlainRecord(parsed.settings)) {
    const defaultMinStock = parseStrictNonNegativeNumber(parsed.settings.defaultMinStock, {
      allowEmptyAsZero: true,
    });
    const lowStockAlertPercent = parseStrictNonNegativeNumber(
      parsed.settings.lowStockAlertPercent,
      { allowEmptyAsZero: true, max: 500 }
    );
    if (defaultMinStock === null || lowStockAlertPercent === null) {
      throw new Error('Invalid settings section in backup file.');
    }
    sanitizedSettings = {
      workspaceId: sanitizeTextInput(parsed.settings.workspaceId, { maxLength: 80 }),
      organizationId: parsed.settings.organizationId
        ? sanitizeTextInput(parsed.settings.organizationId, { maxLength: 80 })
        : undefined,
      organizationName: sanitizeTextInput(parsed.settings.organizationName, { maxLength: 120 }),
      warehouseCode: sanitizeTextInput(parsed.settings.warehouseCode, {
        maxLength: 40,
        uppercase: true,
      }),
      defaultMinStock,
      lowStockAlertPercent,
    };
  }

  const sanitizedSnapshot: SignedBackupSnapshot = {
    app: 'RackStock',
    version: '2.0',
    organizationId: parsed.organizationId
      ? sanitizeTextInput(parsed.organizationId, { maxLength: 80 })
      : undefined,
    exportedAt: sanitizeTextInput(parsed.exportedAt, { maxLength: 60 }) || new Date().toISOString(),
    exportedBy: sanitizeTextInput(parsed.exportedBy, { maxLength: 120 }) || 'Unknown',
    counts: {
      parts: sanitizedParts.length,
      racks: sanitizedRacks.length,
      stockBalances: sanitizedBalances.length,
      movements: Array.isArray(parsed.movements) ? parsed.movements.length : 0,
      ...(Array.isArray(parsed.lubricantDrums) ? { lubricantDrums: parsed.lubricantDrums.length } : {}),
      ...(Array.isArray(parsed.estimates) ? { estimates: parsed.estimates.length } : {}),
      ...(Array.isArray(parsed.vehicleEntries) ? { vehicleEntries: parsed.vehicleEntries.length } : {}),
    },
    settings: sanitizedSettings,
    ...(isPlainRecord(parsed.companyProfile)
      ? { companyProfile: parsed.companyProfile as unknown as BackupSnapshot['companyProfile'] }
      : {}),
    parts: sanitizedParts,
    racks: sanitizedRacks,
    stockBalances: sanitizedBalances,
    movements: Array.isArray(parsed.movements)
      ? (parsed.movements as BackupSnapshot['movements'])
      : undefined,
    ...(Array.isArray(parsed.lubricantDrums)
      ? { lubricantDrums: parsed.lubricantDrums as BackupSnapshot['lubricantDrums'] }
      : {}),
    ...(Array.isArray(parsed.estimates)
      ? { estimates: parsed.estimates as BackupSnapshot['estimates'] }
      : {}),
    ...(Array.isArray(parsed.vehicleEntries)
      ? { vehicleEntries: parsed.vehicleEntries as BackupSnapshot['vehicleEntries'] }
      : {}),
    checksum:
      checksumVerified && parsed.checksum
        ? {
            algorithm: 'SHA-256',
            value: String(parsed.checksum.value ?? ''),
          }
        : undefined,
  };

  return {
    snapshot: sanitizedSnapshot,
    checksumVerified,
    isLegacyUnsigned,
  };
}
