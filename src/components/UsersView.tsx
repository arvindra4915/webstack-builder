/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Key,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { TranslationKey } from '../i18n/translations.ts';
import { isAdminRole, isPlatformOwnerRole } from '../lib/inventoryService.ts';
import type { UserProfile, UserRole } from '../types/rackstock.ts';

interface UsersViewProps {
  t: (key: TranslationKey) => string;
  currentUser: UserProfile;
  users: UserProfile[];
  saving: boolean;
  onUpdateUser: (
    target: UserProfile,
    updates: { displayName?: string; mobile?: string; role?: UserRole; active?: boolean }
  ) => Promise<void>;
  onApproveUser: (target: UserProfile, role: UserRole) => Promise<void>;
  onRejectUser: (target: UserProfile) => Promise<void>;
  onCreateUser: (input: {
    email: string;
    displayName: string;
    mobile?: string;
    role: UserRole;
    password?: string;
  }) => Promise<void>;
  onResetUser: (target: UserProfile) => Promise<void>;
  onDeleteUser: (target: UserProfile) => Promise<void>;
}

export function UsersView({
  t,
  currentUser,
  users,
  saving,
  onUpdateUser,
  onApproveUser,
  onRejectUser,
  onCreateUser,
  onResetUser,
  onDeleteUser,
}: UsersViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [mobileInput, setMobileInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [roleInput, setRoleInput] = useState<UserRole>('STORE_STAFF');
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingRoles, setPendingRoles] = useState<Record<string, UserRole>>({});

  // Edit User modal state
  const [editTarget, setEditTarget] = useState<UserProfile | null>(null);
  const [editName, setEditName] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('STORE_STAFF');
  const [editActive, setEditActive] = useState(true);
  const [editError, setEditError] = useState<string | null>(null);

  const isOwner = isPlatformOwnerRole(currentUser.role);

  // Scope UsersView strictly to members of the caller's own store (plus unassigned pending users for Platform Owner)
  const storeUsers = users.filter((u) => u.organizationId === currentUser.organizationId);
  const pendingUsers = isOwner
    ? users.filter(
        (u) =>
          !u.active &&
          u.approvalStatus === 'pending' &&
          (!u.organizationId || u.organizationId === currentUser.organizationId)
      )
    : [];
  const managedUsers = storeUsers.filter(
    (u) => !(!u.active && u.approvalStatus === 'pending')
  );

  const canManageTarget = (target: UserProfile): boolean => {
    if (target.uid === currentUser.uid) return false;
    if (isOwner) return target.role !== 'PLATFORM_OWNER';
    return target.role === 'STORE_MANAGER' || target.role === 'STORE_STAFF';
  };

  const openEditUser = (u: UserProfile) => {
    setEditTarget(u);
    setEditName(u.displayName);
    setEditMobile(u.mobile ?? '');
    setEditRole(u.role);
    setEditActive(u.active);
    setEditError(null);
  };

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditError(t('userNameRequiredErr'));
      return;
    }
    const editableRoleAndStatus = canManageTarget(editTarget);
    try {
      await onUpdateUser(editTarget, {
        displayName: trimmedName,
        mobile: editMobile.trim(),
        ...(editableRoleAndStatus ? { role: editRole, active: editActive } : {}),
      });
      setEditTarget(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : t('errUpdateUserFailed'));
    }
  };

  if (!isAdminRole(currentUser.role)) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <ShieldAlert className="w-8 h-8 text-slate-400 mx-auto" />
        <h1 className="text-lg font-semibold">{t('adminOnlyTitle')}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">{t('adminOnlyBody')}</p>
      </div>
    );
  }

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!emailInput.trim() || !nameInput.trim() || !passwordInput.trim()) {
      setFormError(t('errEmailNamePassReq'));
      return;
    }
    try {
      await onCreateUser({
        email: emailInput.trim(),
        displayName: nameInput.trim(),
        mobile: mobileInput.trim() || undefined,
        role: roleInput,
        password: passwordInput.trim(),
      });
      setEmailInput('');
      setNameInput('');
      setMobileInput('');
      setPasswordInput('');
      setRoleInput('STORE_STAFF');
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('errCreateUserFailed'));
    }
  };

  const roleDisplayName = (role: UserRole): string => {
    if (role === 'PLATFORM_OWNER') return t('rolePlatformOwner');
    if (role === 'STORE_ADMIN') return t('roleStoreAdmin');
    if (role === 'STORE_MANAGER') return t('roleStoreManager');
    return t('roleStoreStaff');
  };

  return (
    <div className="space-y-6">
      <div className="rs-reveal flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('usersTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('usersSubtitle')} ·{' '}
            <span className="font-mono text-xs text-slate-500">{currentUser.organizationId}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setEmailInput('');
            setNameInput('');
            setMobileInput('');
            setPasswordInput('');
            setRoleInput('STORE_STAFF');
            setFormError(null);
            setModalOpen(true);
          }}
          className="rs-btn-primary min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>{t('createStaffAccountBtn')}</span>
        </button>
      </div>

      {isOwner && pendingUsers.length > 0 && (
        <section className="rs-reveal rs-stagger-1 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/70 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-amber-200/80 dark:border-amber-900/60 flex items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                <Clock className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold text-amber-950 dark:text-amber-200 flex items-center gap-2">
                  <span>{t('pendingApprovalsTitle')}</span>
                  <span className="px-2 py-0.5 rounded-md bg-amber-600 text-white text-xs font-mono tabular-nums">
                    {pendingUsers.length}
                  </span>
                </h2>
                <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                  {t('pendingApprovalsSubtitle')}
                </p>
              </div>
            </div>
          </div>

          <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50">
            {pendingUsers.map((u) => {
              const chosenRole: UserRole =
                pendingRoles[u.uid] ??
                (u.role === 'PLATFORM_OWNER' ? 'STORE_STAFF' : u.role);
              return (
                <div
                  key={u.uid}
                  className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white/70 dark:bg-slate-900/60"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {u.displayName}
                      </p>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300">
                        {t('approvalPendingBadge')}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-600 dark:text-slate-400 break-all">
                      {u.email}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <select
                      aria-label={`${t('selectCategoryRole')} ${u.displayName}`}
                      disabled={saving}
                      value={chosenRole}
                      onChange={(e) =>
                        setPendingRoles((prev) => ({
                          ...prev,
                          [u.uid]: e.target.value as UserRole,
                        }))
                      }
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-slate-100"
                    >
                      <option value="STORE_STAFF">{t('roleStoreStaff')}</option>
                      <option value="STORE_MANAGER">{t('roleStoreManager')}</option>
                      <option value="STORE_ADMIN">{t('roleStoreAdmin')}</option>
                    </select>

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void onApproveUser(u, chosenRole)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{t('approveAndCreate')}</span>
                    </button>

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void onRejectUser(u)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 bg-white dark:bg-slate-950 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>{t('rejectRequest')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="rs-reveal rs-stagger-2 rs-surface rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3.5 pl-5 pr-3">{t('userName')}</th>
                <th className="py-3.5 px-3">{t('userEmail')}</th>
                <th className="py-3.5 px-3">{t('userRole')}</th>
                <th className="py-3.5 px-3">{t('accountStatus')}</th>
                <th className="py-3.5 pl-3 pr-5 text-right">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {managedUsers.map((u) => {
                const isSelf = u.uid === currentUser.uid;
                const manageable = canManageTarget(u);
                const isRejected = !u.active && u.approvalStatus === 'rejected';
                return (
                  <tr key={u.uid} className="rs-table-row">
                    <td className="py-3 pl-5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                      <div>
                        <span>{u.displayName}</span>
                        {isSelf && (
                          <span className="ml-2 text-xs text-blue-700 dark:text-blue-400 font-normal">
                            · {t('youBadge')}
                          </span>
                        )}
                      </div>
                      {u.mobile && (
                        <p className="text-[11px] font-mono text-slate-500">{u.mobile}</p>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-600 dark:text-slate-400">
                      {u.email}
                    </td>
                    <td className="py-3 px-3">
                      {manageable ? (
                        <select
                          aria-label={`${t('userRole')} ${u.displayName}`}
                          disabled={saving}
                          value={u.role}
                          onChange={(e) =>
                            void onUpdateUser(u, { role: e.target.value as UserRole })
                          }
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium disabled:opacity-60"
                        >
                          {isOwner && (
                            <option value="STORE_ADMIN">{t('roleStoreAdmin')}</option>
                          )}
                          <option value="STORE_MANAGER">{t('roleStoreManager')}</option>
                          <option value="STORE_STAFF">{t('roleStoreStaff')}</option>
                        </select>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200">
                          {roleDisplayName(u.role)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs font-medium">
                      <span
                        className={
                          u.active
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }
                      >
                        {u.active
                          ? t('active')
                          : isRejected
                            ? t('rejectedBadge')
                            : t('inactive')}
                      </span>
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right space-x-2 whitespace-nowrap">
                      {(isSelf || manageable) && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => openEditUser(u)}
                          title={t('editUserTooltip')}
                          className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>{t('editUserBtn')}</span>
                        </button>
                      )}
                      {manageable && (
                        <>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void onUpdateUser(u, { active: !u.active })}
                            className="min-h-[34px] px-3 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            {u.active ? t('deactivateUser') : t('activateUser')}
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void onDeleteUser(u)}
                            title={t('deleteAccountTooltip')}
                            className="min-h-[34px] px-2.5 py-1 rounded-md border border-red-200 dark:border-red-900 text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{t('deleteUserBtn')}</span>
                          </button>
                        </>
                      )}
                      {(isSelf || manageable) && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void onResetUser(u)}
                          title={t('passwordResetTooltip')}
                          className="min-h-[34px] px-2.5 py-1 rounded-md border border-amber-200 dark:border-amber-900 text-xs font-medium hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-700 dark:text-amber-400 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Key className="w-3.5 h-3.5" />
                          <span>{t('passwordResetBtn')}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create User Modal */}
      {modalOpen && (
        <div className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50">
          <div className="rs-modal-zoom rs-surface w-full max-w-md rounded-xl p-6 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 pb-4">
              <h2 className="text-lg font-display font-bold text-slate-900 dark:text-slate-100">
                {t('createStoreStaffTitle')}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label={t('close')}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-800 dark:text-red-300">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t('userEmailIdLabel')}
                </label>
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder={t('emailPlaceholderEx')}
                  className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t('displayNameLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder={t('staffNamePlaceholder')}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t('regMobileLabel')}
                  </label>
                  <input
                    type="tel"
                    maxLength={30}
                    value={mobileInput}
                    onChange={(e) => setMobileInput(e.target.value)}
                    placeholder={t('mobilePlaceholderEx')}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t('createPasswordLabel')}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="••••••••"
                    className="w-full min-h-[38px] px-3 py-2 pr-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t('userRole')}
                </label>
                <select
                  value={roleInput}
                  onChange={(e) => setRoleInput(e.target.value as UserRole)}
                  className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="STORE_STAFF">{t('roleStoreStaff')}</option>
                  <option value="STORE_MANAGER">{t('roleStoreManager')}</option>
                  {isOwner && <option value="STORE_ADMIN">{t('roleStoreAdmin')}</option>}
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rs-btn-secondary min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[44px] px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-60"
                >
                  {saving ? t('saving') : t('create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editTarget && (
        <div className="rs-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50">
          <div className="rs-modal-zoom rs-surface w-full max-w-md rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 pb-4">
              <div>
                <h2 className="text-lg font-display font-bold text-slate-900 dark:text-slate-100">
                  {t('editUserAccountTitle')}
                </h2>
                <p className="text-xs font-mono text-slate-500 mt-0.5">{editTarget.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                aria-label={t('close')}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-800 dark:text-red-300">
                {editError}
              </div>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t('displayNameLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t('regMobileLabel')}
                  </label>
                  <input
                    type="tel"
                    maxLength={30}
                    value={editMobile}
                    onChange={(e) => setEditMobile(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                  />
                </div>
              </div>

              {canManageTarget(editTarget) && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {t('userRole')}
                    </label>
                    <select
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value as UserRole)}
                      className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    >
                      <option value="STORE_STAFF">{t('roleStoreStaff')}</option>
                      <option value="STORE_MANAGER">{t('roleStoreManager')}</option>
                      {isOwner && <option value="STORE_ADMIN">{t('roleStoreAdmin')}</option>}
                    </select>
                  </div>

                  <label className="flex items-center gap-2.5 cursor-pointer text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={editActive}
                      onChange={(e) => setEditActive(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span>{t('accountActiveLabel')}</span>
                  </label>
                </>
              )}

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-200/80 dark:border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="rs-btn-secondary min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rs-btn-primary min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-60"
                >
                  {saving ? t('saving') : t('save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
