/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useMemo, useState } from 'react';
import {
  Ban,
  Building2,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import type {
  Organization,
  OwnerMigrationReport,
  PlatformAuditLog,
  StoreRegistrationRequest,
  StoreStatus,
  UserProfile,
} from '../types/rackstock.ts';

interface PlatformOwnerViewProps {
  t: (key: TranslationKey) => string;
  currentUser: UserProfile;
  organizations: Organization[];
  registrations: StoreRegistrationRequest[];
  platformAuditLogs: PlatformAuditLog[];
  allUsers: UserProfile[];
  migrationReport: OwnerMigrationReport | null;
  saving: boolean;
  onApproveStore: (req: StoreRegistrationRequest) => Promise<void>;
  onRejectStore: (req: StoreRegistrationRequest, reason: string) => Promise<void>;
  onSetOrganizationStatus: (org: Organization, status: StoreStatus) => Promise<void>;
  onRunOwnerMigration: () => Promise<void>;
}

type PlatformTab = 'pending' | 'stores' | 'audit' | 'integrity';

function formatShortDate(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export function PlatformOwnerView({
  t,
  currentUser,
  organizations,
  registrations,
  platformAuditLogs,
  allUsers,
  migrationReport,
  saving,
  onApproveStore,
  onRejectStore,
  onSetOrganizationStatus,
  onRunOwnerMigration,
}: PlatformOwnerViewProps) {
  const [activeTab, setActiveTab] = useState<PlatformTab>('pending');
  const [storeSearch, setStoreSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED'>('ALL');
  const [regFilter, setRegFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const [rejectingUid, setRejectingUid] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const kpis = useMemo(() => {
    const activeStores = organizations.filter((o) => o.status === 'ACTIVE').length;
    const suspendedStores = organizations.filter((o) => o.status === 'SUSPENDED').length;
    const pendingRequests = registrations.filter((r) => r.status === 'PENDING').length;
    return {
      totalStores: organizations.length,
      activeStores,
      pendingRequests,
      suspendedStores,
    };
  }, [organizations, registrations]);

  const staffCountByOrg = useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of allUsers) {
      if (!u.organizationId) continue;
      counts.set(u.organizationId, (counts.get(u.organizationId) ?? 0) + 1);
    }
    return counts;
  }, [allUsers]);

  const filteredRegistrations = useMemo(() => {
    return registrations
      .filter((r) => (regFilter === 'PENDING' ? r.status === 'PENDING' : true))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }, [registrations, regFilter]);

  const filteredStores = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    return organizations
      .filter((o) => (statusFilter === 'ALL' ? true : o.status === statusFilter))
      .filter((o) => {
        if (!q) return true;
        return (
          o.storeName.toLowerCase().includes(q) ||
          o.organizationId.toLowerCase().includes(q) ||
          o.adminName.toLowerCase().includes(q) ||
          o.adminEmail.toLowerCase().includes(q) ||
          o.mobile.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.isOwnerStore !== b.isOwnerStore) return a.isOwnerStore ? -1 : 1;
        return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
      });
  }, [organizations, statusFilter, storeSearch]);

  if (currentUser.role !== 'PLATFORM_OWNER') {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <ShieldAlert className="w-8 h-8 text-red-500 mx-auto" />
        <h1 className="text-lg font-semibold">Platform Owner Access Only</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          This control panel is restricted exclusively to the RackStock Platform Owner.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('platformTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('platformSubtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void onRunOwnerMigration()}
          className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-2 self-start sm:self-auto disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${saving ? 'animate-spin' : ''}`} />
          <span>Verify Owner Store Integrity</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="rs-reveal rs-stagger-1 grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('platformKpiTotalStores')}
          </p>
          <p className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {kpis.totalStores}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('platformKpiActiveStores')}
          </p>
          <p className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpis.activeStores}
          </p>
        </div>
        <div
          className={`rs-card-interactive rounded-2xl p-4 ${
            kpis.pendingRequests > 0
              ? '!bg-amber-50/80 dark:!bg-amber-950/30 !border-amber-200 dark:!border-amber-900'
              : ''
          }`}
        >
          <p className="text-xs font-medium uppercase tracking-wider text-amber-800 dark:text-amber-300">
            {t('platformKpiPendingStores')}
          </p>
          <p className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {kpis.pendingRequests}
          </p>
        </div>
        <div className="rs-card-interactive rounded-2xl p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('platformKpiSuspendedStores')}
          </p>
          <p className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
            {kpis.suspendedStores}
          </p>
        </div>
      </div>

      {/* Privacy Architecture Notice */}
      <div className="p-3.5 rounded-xl bg-slate-100/80 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start gap-3 text-xs text-slate-600 dark:text-slate-400">
        <Lock className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900 dark:text-slate-100">
            Strict Customer Privacy Enforced:
          </strong>{' '}
          Customer store inventory, racks, stock balances, movements, and Job Cards are isolated
          by Firestore Security Rules and remain hidden from the Platform Owner unless a store
          explicitly grants time-limited support access from its Store Settings.
        </p>
      </div>

      {/* Section Tabs */}
      <div className="border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
        {(
          [
            {
              id: 'pending',
              label: t('platformTabPending'),
              count: kpis.pendingRequests,
            },
            {
              id: 'stores',
              label: t('platformTabStores'),
              count: kpis.totalStores,
            },
            {
              id: 'audit',
              label: t('platformTabAudit'),
              count: platformAuditLogs.length,
            },
            {
              id: 'integrity',
              label: t('platformTabMigration'),
            },
          ] as Array<{ id: PlatformTab; label: string; count?: number }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors inline-flex items-center gap-2 whitespace-nowrap ${
              activeTab === tab.id
                ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums ${
                  tab.id === 'pending' && tab.count > 0
                    ? 'bg-amber-600 text-white font-bold'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* TAB 1: Pending & Historical Store Registrations */}
      {activeTab === 'pending' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-xs">
              <button
                type="button"
                onClick={() => setRegFilter('PENDING')}
                className={`px-3 py-1.5 rounded-md font-medium ${
                  regFilter === 'PENDING'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Pending Only ({kpis.pendingRequests})
              </button>
              <button
                type="button"
                onClick={() => setRegFilter('ALL')}
                className={`px-3 py-1.5 rounded-md font-medium ${
                  regFilter === 'ALL'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                All Requests ({registrations.length})
              </button>
            </div>
          </div>

          {filteredRegistrations.length === 0 ? (
            <div className="rs-surface rounded-2xl p-10 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No {regFilter === 'PENDING' ? 'pending ' : ''}store registration requests.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRegistrations.map((req) => {
                const isRejecting = rejectingUid === req.uid;
                return (
                  <div
                    key={req.id}
                    className="rs-card-interactive rounded-2xl p-5 space-y-4"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
                          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                            {req.storeName}
                          </h3>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                              req.status === 'PENDING'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                : req.status === 'APPROVED'
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                            }`}
                          >
                            {req.status}
                          </span>
                          {req.organizationId && (
                            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {req.organizationId}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            Admin: {req.adminName}
                          </span>
                          <span className="font-mono">{req.email}</span>
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="w-3 h-3" />
                            {req.mobile}
                          </span>
                        </div>

                        <p className="text-xs text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span>{req.address}</span>
                        </p>

                        <p className="text-[11px] text-slate-400 font-mono">
                          Submitted: {formatShortDate(req.createdAt)}
                          {req.reviewedByName ? ` · Reviewed by ${req.reviewedByName}` : ''}
                        </p>

                        {req.rejectionReason && (
                          <p className="text-xs text-red-700 dark:text-red-400">
                            Rejection reason: {req.rejectionReason}
                          </p>
                        )}
                      </div>

                      {req.status === 'PENDING' && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void onApproveStore(req)}
                            className="min-h-[40px] px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>{t('approveStoreBtn')}</span>
                          </button>

                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              setRejectingUid(isRejecting ? null : req.uid);
                              setRejectReason('');
                            }}
                            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900 bg-white dark:bg-slate-950 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <XCircle className="w-4 h-4" />
                            <span>{t('rejectStoreBtn')}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {isRejecting && req.status === 'PENDING' && (
                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          maxLength={300}
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="Optional reason for rejection (visible to applicant)..."
                          className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                        <button
                          type="button"
                          disabled={saving}
                          onClick={async () => {
                            await onRejectStore(req, rejectReason);
                            setRejectingUid(null);
                            setRejectReason('');
                          }}
                          className="min-h-[38px] px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50"
                        >
                          Confirm Rejection
                        </button>
                        <button
                          type="button"
                          onClick={() => setRejectingUid(null)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                        >
                          {t('cancel')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Registered Stores Registry */}
      {activeTab === 'stores' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={storeSearch}
                onChange={(e) => setStoreSearch(e.target.value)}
                placeholder="Search by Store Name, Organization ID, Admin Name, Email, or Mobile..."
                className="rs-input w-full min-h-[40px] pl-9 pr-3 py-2 rounded-xl text-sm"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'SUSPENDED')
              }
              className="rs-input min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active Only</option>
              <option value="SUSPENDED">Suspended Only</option>
            </select>
          </div>

          <div className="rs-surface rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3.5 pl-5 pr-3">Store / Organization ID</th>
                    <th className="py-3.5 px-3">Store Admin</th>
                    <th className="py-3.5 px-3">Users</th>
                    <th className="py-3.5 px-3">Privacy & Status</th>
                    <th className="py-3.5 pl-3 pr-5 text-right">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredStores.map((org) => {
                    const userCount = staffCountByOrg.get(org.organizationId) ?? 0;
                    const supportActive =
                      org.supportAccessGranted &&
                      org.supportAccessExpiresAt !== null &&
                      new Date(org.supportAccessExpiresAt).getTime() > Date.now();
                    return (
                      <tr
                        key={org.id}
                        className="rs-table-row"
                      >
                        <td className="py-3.5 pl-5 pr-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {org.storeName}
                            </span>
                            {org.isOwnerStore && (
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                                {t('ownerStoreBadge')}
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-mono text-slate-500 mt-0.5">
                            {org.organizationId}
                          </p>
                          {org.address && (
                            <p className="text-[11px] text-slate-400 truncate max-w-xs">
                              {org.address}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-3">
                          <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {org.adminName}
                          </p>
                          <p className="text-xs font-mono text-slate-500">{org.adminEmail}</p>
                          {org.mobile && (
                            <p className="text-[11px] font-mono text-slate-400">{org.mobile}</p>
                          )}
                        </td>
                        <td className="py-3.5 px-3">
                          <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            <Users className="w-3.5 h-3.5 text-slate-400" />
                            {userCount}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 space-y-1">
                          <div>
                            <span
                              className={`text-xs font-semibold ${
                                org.status === 'ACTIVE'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {org.status}
                            </span>
                          </div>
                          {!org.isOwnerStore && (
                            <div className="text-[11px] inline-flex items-center gap-1 text-slate-500">
                              <Lock className="w-3 h-3" />
                              <span>
                                {supportActive
                                  ? t('supportAccessActiveBadge')
                                  : t('privacyProtectedBadge')}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                          {org.isOwnerStore ? (
                            <span className="text-xs text-slate-400">Protected</span>
                          ) : org.status === 'ACTIVE' ? (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void onSetOrganizationStatus(org, 'SUSPENDED')}
                              className="min-h-[34px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>{t('suspendStoreBtn')}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void onSetOrganizationStatus(org, 'ACTIVE')}
                              className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>{t('reactivateStoreBtn')}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredStores.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-sm text-slate-500">
                        {t('noData')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Immutable Platform Audit Logs */}
      {activeTab === 'audit' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 font-medium">
                  <th className="py-3 pl-5 pr-3">{t('date')}</th>
                  <th className="py-3 px-3">{t('auditAction')}</th>
                  <th className="py-3 px-3">Target Org</th>
                  <th className="py-3 px-3">{t('auditSummary')}</th>
                  <th className="py-3 pl-3 pr-5">{t('performedBy')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {platformAuditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-3 pl-5 pr-3 font-mono whitespace-nowrap text-slate-500">
                      {formatShortDate(log.createdAt)}
                    </td>
                    <td className="py-3 px-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-600 dark:text-slate-400">
                      {log.targetOrgId || '—'}
                    </td>
                    <td className="py-3 px-3 text-slate-700 dark:text-slate-300">
                      {log.summary}
                    </td>
                    <td className="py-3 pl-3 pr-5 whitespace-nowrap text-slate-600 dark:text-slate-400">
                      {log.actorName} ({log.actorRole})
                    </td>
                  </tr>
                ))}
                {platformAuditLogs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-sm text-slate-500">
                      No platform governance events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: Owner Store Data Preservation & Integrity Verification */}
      {activeTab === 'integrity' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Owner Master Store Verification (`rackstock-main`)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Verifies that your existing parts, racks, stock balances, movements, and Job Cards
                are preserved under your independent owner organization with zero data loss.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void onRunOwnerMigration()}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold inline-flex items-center gap-2 self-start sm:self-auto disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${saving ? 'animate-spin' : ''}`} />
              <span>Run Integrity Verification</span>
            </button>
          </div>

          {migrationReport ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  { label: 'Distinct Parts', value: migrationReport.verifiedCounts.parts },
                  { label: 'Racks', value: migrationReport.verifiedCounts.racks },
                  {
                    label: 'Balance Rows',
                    value: migrationReport.verifiedCounts.stockBalances,
                  },
                  {
                    label: 'Total Units',
                    value: migrationReport.verifiedCounts.totalUnitsInStock,
                  },
                  { label: 'Movements', value: migrationReport.verifiedCounts.movements },
                  {
                    label: 'Vehicle Entries',
                    value: migrationReport.verifiedCounts.vehicleRegisters,
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                  >
                    <p className="text-[11px] text-slate-500">{stat.label}</p>
                    <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {stat.value.toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                Verified at {formatShortDate(migrationReport.completedAt)} · Organization ID:{' '}
                <span className="font-mono">{migrationReport.ownerOrganizationId}</span> · Legacy
                staff accounts migrated: {migrationReport.migratedUsersCount}
              </p>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Click "Run Integrity Verification" to inspect live counts and ensure legacy owner
              staff accounts are mapped to <span className="font-mono">rackstock-main</span>.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
