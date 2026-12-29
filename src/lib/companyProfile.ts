import type { CompanyProfile, Organization, WorkspaceSettings } from '../types/rackstock.ts';

const PROFILE_STORAGE_PREFIX = 'rackstock_company_profile_v1::';
const MAX_LOGO_INPUT_BYTES = 5 * 1024 * 1024; // 5 MB raw upload cap
const MAX_LOGO_DATA_URL_LENGTH = 180_000; // ~135 KB base64 cap

const INTERNAL_NAME_PLACEHOLDERS = new Set([
  'rackstock',
  'rackstock store',
  'rackstock main store',
  'rackstock spare parts',
  'rackstock warehouse',
]);

const INTERNAL_ADDRESS_PLACEHOLDERS = new Set([
  'primary owner warehouse',
  'owner warehouse',
  'default warehouse',
]);

/**
 * Strips internal platform/seed placeholder names so customer-facing Estimates
 * never display "RackStock Store" or other software labels as the workshop name.
 */
export function sanitizeCompanyName(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').trim().slice(0, 120);
  if (!cleaned) return '';
  if (INTERNAL_NAME_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

/**
 * Strips internal warehouse seed addresses (e.g. "Primary Owner Warehouse") so
 * customer-facing Estimates only display genuine configured workshop addresses.
 */
export function sanitizeCompanyAddress(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').trim().slice(0, 300);
  if (!cleaned) return '';
  if (INTERNAL_ADDRESS_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

export function sanitizeCompanyLogoDataUrl(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.length > MAX_LOGO_DATA_URL_LENGTH) return '';
  if (!/^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

export function emptyCompanyProfile(): CompanyProfile {
  return {
    companyName: '',
    logoDataUrl: '',
    address: '',
    phone: '',
    gstin: '',
    termsAndConditions: '',
    updatedAt: null,
  };
}

function getProfileStorageKey(organizationId: string): string {
  return `${PROFILE_STORAGE_PREFIX}${organizationId.trim()}`;
}

/**
 * Reads the Store's independently saved Company / Workshop Profile from store-scoped storage.
 * Strictly isolated by `organizationId` — never leaks across stores.
 */
export function readStoreCompanyProfile(organizationId: string | null | undefined): CompanyProfile | null {
  const cleanOrg = String(organizationId ?? '').trim();
  if (!cleanOrg || typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(getProfileStorageKey(cleanOrg));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CompanyProfile> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    return {
      companyName: sanitizeCompanyName(parsed.companyName),
      logoDataUrl: sanitizeCompanyLogoDataUrl(parsed.logoDataUrl),
      address: sanitizeCompanyAddress(parsed.address),
      phone: String(parsed.phone ?? '').trim().slice(0, 30),
      gstin: String(parsed.gstin ?? '').trim().toUpperCase().slice(0, 30),
      termsAndConditions: String(parsed.termsAndConditions ?? '').trim().slice(0, 1000),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * Persists the Store's Company / Workshop Profile cleanly in store-scoped storage.
 */
export function writeStoreCompanyProfile(
  organizationId: string,
  profile: Omit<CompanyProfile, 'updatedAt'>
): CompanyProfile {
  const cleanOrg = organizationId.trim();
  const normalized: CompanyProfile = {
    companyName: sanitizeCompanyName(profile.companyName),
    logoDataUrl: sanitizeCompanyLogoDataUrl(profile.logoDataUrl),
    address: sanitizeCompanyAddress(profile.address),
    phone: String(profile.phone ?? '').trim().slice(0, 30),
    gstin: String(profile.gstin ?? '').trim().toUpperCase().slice(0, 30),
    termsAndConditions: String(profile.termsAndConditions ?? '').trim().slice(0, 1000),
    updatedAt: new Date().toISOString(),
  };

  if (cleanOrg && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(getProfileStorageKey(cleanOrg), JSON.stringify(normalized));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  return normalized;
}

/**
 * Merges the saved Store Company Profile with genuine Store Organization/Settings fields,
 * strictly omitting internal placeholder strings and never inventing missing business details.
 */
export function resolveEffectiveCompanyProfile(
  savedProfile: CompanyProfile | null,
  settings: WorkspaceSettings | null,
  organization: Organization | null
): CompanyProfile {
  const cloudUpdatedAt =
    typeof settings?.companyProfileUpdatedAt === 'string' && settings.companyProfileUpdatedAt.trim()
      ? settings.companyProfileUpdatedAt.trim()
      : null;
  const localUpdatedAt =
    typeof savedProfile?.updatedAt === 'string' && savedProfile.updatedAt.trim()
      ? savedProfile.updatedAt.trim()
      : null;

  const hasCloudCompanyFields = Boolean(
    settings?.companyName ||
      settings?.companyLogoDataUrl ||
      settings?.companyAddress ||
      settings?.companyPhone ||
      settings?.companyGstin ||
      settings?.companyTermsAndConditions ||
      cloudUpdatedAt
  );

  // Cloud Firestore settings win whenever synced more recently than local cache (or when local cache is empty)
  const preferCloud =
    hasCloudCompanyFields &&
    (!localUpdatedAt || (cloudUpdatedAt !== null && cloudUpdatedAt >= localUpdatedAt));

  const pickString = (
    localVal: string,
    cloudVal: string,
    fallbackVal = ''
  ): string => {
    if (preferCloud) {
      return cloudVal || localVal || fallbackVal;
    }
    return localVal || cloudVal || fallbackVal;
  };

  const localName = sanitizeCompanyName(savedProfile?.companyName);
  const cloudName = sanitizeCompanyName(settings?.companyName);
  const fallbackName =
    sanitizeCompanyName(organization?.storeName) ||
    sanitizeCompanyName(settings?.organizationName) ||
    '';

  const localLogo = sanitizeCompanyLogoDataUrl(savedProfile?.logoDataUrl);
  const cloudLogo = sanitizeCompanyLogoDataUrl(settings?.companyLogoDataUrl);

  const localAddress = sanitizeCompanyAddress(savedProfile?.address);
  const cloudAddress = sanitizeCompanyAddress(settings?.companyAddress);
  const fallbackAddress = sanitizeCompanyAddress(organization?.address);

  const localPhone = String(savedProfile?.phone ?? '').trim().slice(0, 30);
  const cloudPhone = String(settings?.companyPhone ?? '').trim().slice(0, 30);
  const fallbackPhone = String(organization?.mobile ?? '').trim().slice(0, 30);

  const localGstin = String(savedProfile?.gstin ?? '').trim().toUpperCase().slice(0, 30);
  const cloudGstin = String(settings?.companyGstin ?? '').trim().toUpperCase().slice(0, 30);

  const localTerms = String(savedProfile?.termsAndConditions ?? '').trim().slice(0, 1000);
  const cloudTerms = String(settings?.companyTermsAndConditions ?? '').trim().slice(0, 1000);

  return {
    companyName: pickString(localName, cloudName, fallbackName),
    logoDataUrl: preferCloud ? cloudLogo : localUpdatedAt ? localLogo : cloudLogo,
    address: pickString(localAddress, cloudAddress, fallbackAddress),
    phone: pickString(localPhone, cloudPhone, fallbackPhone),
    gstin: pickString(localGstin, cloudGstin),
    termsAndConditions: pickString(localTerms, cloudTerms),
    updatedAt: preferCloud ? cloudUpdatedAt ?? localUpdatedAt : localUpdatedAt ?? cloudUpdatedAt,
  };
}

/**
 * Resizes and compresses an uploaded logo image file in the browser into a crisp,
 * PDF-ready PNG/JPEG Data URL (<= 360x140px) with zero external dependencies.
 */
export async function compressLogoImageFile(
  file: File,
  language: 'en' | 'hi' = 'en'
): Promise<string> {
  const isHi = language === 'hi';
  const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    throw new Error(
      isHi
        ? 'कृपया PNG, JPG, या WebP लोगो इमेज अपलोड करें।'
        : 'Please upload a PNG, JPG, or WebP logo image.'
    );
  }
  if (file.size > MAX_LOGO_INPUT_BYTES) {
    throw new Error(
      isHi
        ? 'लोगो इमेज बहुत बड़ी है। कृपया 5 MB से छोटी इमेज चुनें।'
        : 'Logo image is too large. Please select an image under 5 MB.'
    );
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () =>
      reject(
        new Error(
          isHi ? 'चयनित लोगो इमेज पढ़ने में विफल।' : 'Failed to read the selected logo image.'
        )
      );
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () =>
      reject(
        new Error(
          isHi ? 'चयनित लोगो इमेज डिकोड नहीं हो सकी।' : 'Could not decode the selected logo image.'
        )
      );
    el.src = rawDataUrl;
  });

  const maxW = 360;
  const maxH = 140;
  const ratio = Math.min(maxW / Math.max(1, img.width), maxH / Math.max(1, img.height), 1);
  const targetW = Math.max(1, Math.round(img.width * ratio));
  const targetH = Math.max(1, Math.round(img.height * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(
      isHi
        ? 'लोगो प्रोसेस करने के लिए ब्राउज़र कैनवस उपलब्ध नहीं है।'
        : 'Browser canvas is unavailable for logo processing.'
    );
  }

  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  // Prefer PNG to preserve transparent workshop logos cleanly
  let outUrl = canvas.toDataURL('image/png');
  if (outUrl.length > MAX_LOGO_DATA_URL_LENGTH) {
    // Fallback to white-backed crisp JPEG if PNG exceeds size budget
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    outUrl = canvas.toDataURL('image/jpeg', 0.85);
  }
  if (outUrl.length > MAX_LOGO_DATA_URL_LENGTH) {
    outUrl = canvas.toDataURL('image/jpeg', 0.68);
  }
  if (outUrl.length > MAX_LOGO_DATA_URL_LENGTH) {
    throw new Error(
      isHi
        ? 'लोगो इमेज बहुत बड़ी/जटिल है। कृपया सरल या छोटा PNG/JPG लोगो चुनें।'
        : 'Logo image is too complex. Please choose a simpler or smaller PNG/JPG logo.'
    );
  }

  return outUrl;
}
