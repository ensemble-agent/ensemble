import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ChevronRight,
  Container,
  Download,
  Eye,
  FileCode2,
  Folder,
  HardDrive,
  KeyRound,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import type {
  AdminUserSummary,
  ArtifactItem,
  ChatMessage,
  UserRole,
  WorkspaceFileEntry,
} from '../../../shared/types';
import {
  type AdminUserChatSummary,
  adminDeleteUserChat,
  adminDeleteUserChatFile,
  adminFetchUserChatFileContent,
  adminFetchUserChatFiles,
  adminFetchUserChatMessages,
  adminFetchUserChats,
  adminUpdateUser,
  adminUserChatFileDownloadUrl,
} from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { ThemedSelect } from '../ThemedSelect';
import { ADMIN_BADGE, ADMIN_BTN, ADMIN_CARD, ADMIN_INPUT, formatBytes } from './adminUi';

interface UsersTabProps {
  users: AdminUserSummary[];
  currentUserId?: string;
  onReloadUsers: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleString();
}

function getContainerBadgeTone(status: string): 'success' | 'info' | 'danger' | 'neutral' {
  if (status === 'ready' || status === 'running') return 'success';
  if (status === 'starting' || status === 'initializing' || status === 'provisioning') {
    return 'info';
  }
  if (status === 'error') return 'danger';
  return 'neutral';
}

export function UsersTab({
  users,
  currentUserId,
  onReloadUsers,
  onConfirm,
}: UsersTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);

  // Account editing states
  const [editEmail, setEditEmail] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('user');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingAccount, setSavingAccount] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);

  // User chats & workspace explorer states
  const [chats, setChats] = useState<AdminUserChatSummary[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [chatViewTab, setChatViewTab] = useState<'messages' | 'files'>('messages');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [currentDir, setCurrentDir] = useState('');
  const [fileEntries, setFileEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{
    path: string;
    name: string;
    size: number;
    mimeType: string;
    isBinary: boolean;
    tooLarge: boolean;
    content: string;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) ?? null,
    [users, selectedUserId]
  );

  const selectedChat = useMemo(
    () => chats.find((c) => c.id === selectedChatId) ?? null,
    [chats, selectedChatId]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, roleFilter]);

  const totals = useMemo(() => {
    let admins = 0;
    let runningContainers = 0;
    let totalDisk = 0;
    for (const u of users) {
      if (u.role === 'admin') admins += 1;
      runningContainers += u.containersRunning;
      totalDisk += u.diskUsageBytes;
    }
    return {
      totalUsers: users.length,
      admins,
      runningContainers,
      totalDisk,
    };
  }, [users]);

  const loadUserChats = useCallback(async (userId: string) => {
    setLoadingChats(true);
    setChatsError(null);
    try {
      const res = await adminFetchUserChats(userId);
      setChats(res.chats);
    } catch (err) {
      setChatsError((err as Error).message || 'Failed to load user chats');
    } finally {
      setLoadingChats(false);
    }
  }, []);

  const loadChatMessages = useCallback(async (userId: string, convId: string) => {
    setLoadingMessages(true);
    try {
      const res = await adminFetchUserChatMessages(userId, convId);
      setMessages(res.messages);
      setArtifacts(res.artifacts);
    } catch (err) {
      setAccountError((err as Error).message || 'Failed to load messages');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  const loadChatFiles = useCallback(async (userId: string, convId: string, dirPath: string) => {
    setLoadingFiles(true);
    setFilesError(null);
    try {
      const res = await adminFetchUserChatFiles(userId, convId, dirPath);
      setCurrentDir(res.path);
      setFileEntries(res.entries);
    } catch (err) {
      setFilesError((err as Error).message || 'Failed to read workspace directory');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedUser) return;
    setEditEmail(selectedUser.email);
    setEditRole(selectedUser.role);
    setNewPassword('');
    setConfirmPassword('');
    setAccountError(null);
    setSelectedChatId(null);
    setMessages([]);
    setArtifacts([]);
    setCurrentDir('');
    setFileEntries([]);
    setPreviewFile(null);
    void loadUserChats(selectedUser.id);
  }, [selectedUser?.id, loadUserChats]);

  useEffect(() => {
    if (!selectedUser || !selectedChatId) return;
    setPreviewFile(null);
    setCurrentDir('');
    if (chatViewTab === 'messages') {
      void loadChatMessages(selectedUser.id, selectedChatId);
    } else {
      void loadChatFiles(selectedUser.id, selectedChatId, '');
    }
  }, [selectedUser?.id, selectedChatId, chatViewTab, loadChatMessages, loadChatFiles]);

  const handleSaveAccountDetails = async () => {
    if (!selectedUser) return;
    const trimmedEmail = editEmail.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setAccountError('Enter a valid email address.');
      return;
    }
    setSavingAccount(true);
    setAccountError(null);
    try {
      await adminUpdateUser(selectedUser.id, {
        email: trimmedEmail,
        role: editRole,
      });
      await onReloadUsers();
      notifySaved('User details updated');
    } catch (err) {
      setAccountError((err as Error).message || 'Failed to update user');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleResetPassword = async () => {
    if (!selectedUser) return;
    if (newPassword.length < 8) {
      setAccountError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setAccountError('Passwords do not match.');
      return;
    }
    setSavingPassword(true);
    setAccountError(null);
    try {
      await adminUpdateUser(selectedUser.id, { newPassword });
      setNewPassword('');
      setConfirmPassword('');
      notifySaved('Password reset');
    } catch (err) {
      setAccountError((err as Error).message || 'Failed to reset password');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleOpenPreview = async (entry: WorkspaceFileEntry) => {
    if (!selectedUser || !selectedChatId) return;
    if (entry.isDirectory) {
      setPreviewFile(null);
      await loadChatFiles(selectedUser.id, selectedChatId, entry.path);
      return;
    }
    setLoadingPreview(true);
    setFilesError(null);
    try {
      const res = await adminFetchUserChatFileContent(selectedUser.id, selectedChatId, entry.path);
      setPreviewFile(res.file);
    } catch (err) {
      setFilesError((err as Error).message || 'Failed to preview file');
    } finally {
      setLoadingPreview(false);
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [] as Array<{ label: string; path: string }>;
    const parts = currentDir.split('/').filter(Boolean);
    return parts.map((part, idx) => ({
      label: part,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  return (
    <AnimatePresence mode="wait" initial={false}>
      {!selectedUser ? (
        <motion.div
          key="users-list"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.16 }}
          className="space-y-4"
        >
          {/* Overview Stats */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className={ADMIN_CARD}>
              <div className="text-[11px] font-medium text-[var(--cgpt-text-muted)]">Users</div>
              <div className="mt-1 text-lg font-semibold text-[var(--cgpt-text)]">
                {totals.totalUsers}
              </div>
            </div>
            <div className={ADMIN_CARD}>
              <div className="text-[11px] font-medium text-[var(--cgpt-text-muted)]">Admins</div>
              <div className="mt-1 text-lg font-semibold text-[var(--cgpt-text)]">
                {totals.admins}
              </div>
            </div>
            <div className={ADMIN_CARD}>
              <div className="text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                Running Containers
              </div>
              <div className="mt-1 text-lg font-semibold text-[var(--cgpt-text)]">
                {totals.runningContainers}
              </div>
            </div>
            <div className={ADMIN_CARD}>
              <div className="text-[11px] font-medium text-[var(--cgpt-text-muted)]">
                Workspace Storage
              </div>
              <div className="mt-1 text-lg font-semibold text-[var(--cgpt-text)]">
                {formatBytes(totals.totalDisk)}
              </div>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-2.5`}>
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by username, email, or user ID..."
                className={`${ADMIN_INPUT} pl-8`}
              />
            </div>
            <div className="flex items-center gap-2">
              <div className="w-36">
                <ThemedSelect
                  size="sm"
                  value={roleFilter}
                  onChange={(val) => setRoleFilter(val as 'all' | UserRole)}
                  options={[
                    { value: 'all', label: 'All Roles' },
                    { value: 'admin', label: 'Admins' },
                    { value: 'user', label: 'Users' },
                  ]}
                />
              </div>
              <button
                type="button"
                onClick={() => void onReloadUsers()}
                className={ADMIN_BTN.secondary}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>
          </div>

          {/* Users List */}
          <div className="space-y-2.5">
            {filteredUsers.length === 0 ? (
              <div className={`${ADMIN_CARD} py-8 text-center text-xs text-[var(--cgpt-text-muted)]`}>
                No users match the current filter.
              </div>
            ) : (
              filteredUsers.map((u) => {
                const isSelf = u.id === currentUserId;
                return (
                  <div
                    key={u.id}
                    className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]">
                          {u.role === 'admin' ? (
                            <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
                          ) : (
                            <UserIcon className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <span className="text-sm font-semibold text-[var(--cgpt-text)]">
                          {u.username}
                        </span>
                        <span className={u.role === 'admin' ? ADMIN_BADGE.info : ADMIN_BADGE.neutral}>
                          {u.role}
                        </span>
                        {isSelf && <span className={ADMIN_BADGE.success}>you</span>}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--cgpt-text-muted)]">
                        <span className="flex items-center gap-1">
                          <Mail className="h-3 w-3" />
                          {u.email}
                        </span>
                        <span>Joined {new Date(u.createdAt).toLocaleDateString()}</span>
                        <span>Last active {formatDateTime(u.lastActiveAt)}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                        <span className={ADMIN_BADGE.neutral}>
                          <MessageSquare className="h-3 w-3" />
                          {u.conversationCount} chats · {u.messageCount} msgs
                        </span>
                        <span
                          className={
                            u.containersRunning > 0 ? ADMIN_BADGE.success : ADMIN_BADGE.neutral
                          }
                        >
                          <Container className="h-3 w-3" />
                          {u.containersRunning} running · {u.containersStopped} stopped
                        </span>
                        <span className={ADMIN_BADGE.neutral}>
                          <HardDrive className="h-3 w-3" />
                          {formatBytes(u.diskUsageBytes)}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedUserId(u.id)}
                        className={ADMIN_BTN.secondary}
                      >
                        Manage & Inspect
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </motion.div>
      ) : (
        <motion.div
          key={`user-detail-${selectedUser.id}`}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.16 }}
          className="space-y-4"
        >
          {/* Inspector Header */}
          <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => setSelectedUserId(null)}
                className={ADMIN_BTN.secondary}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                All Users
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-semibold text-[var(--cgpt-text)]">
                    {selectedUser.username}
                  </span>
                  <span
                    className={selectedUser.role === 'admin' ? ADMIN_BADGE.info : ADMIN_BADGE.neutral}
                  >
                    {selectedUser.role}
                  </span>
                </div>
                <div className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
                  ID: {selectedUser.id} · Disk: {formatBytes(selectedUser.diskUsageBytes)} ·{' '}
                  {selectedUser.containersRunning} running / {selectedUser.containersStopped} stopped
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void onReloadUsers();
                void loadUserChats(selectedUser.id);
              }}
              className={ADMIN_BTN.secondary}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>

          {accountError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {accountError}
            </div>
          )}

          {/* Account Details & Password Reset Grid */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className={`${ADMIN_CARD} space-y-3`}>
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cgpt-text)]">
                <Mail className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                Account & Access Role
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                  Email Address
                  <input
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className={`${ADMIN_INPUT} mt-1`}
                    placeholder="user@example.com"
                  />
                </label>
                <div className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  <div className="mb-1">Role</div>
                  <ThemedSelect
                    size="sm"
                    value={editRole}
                    disabled={selectedUser.id === currentUserId}
                    onChange={(val) => setEditRole(val as UserRole)}
                    options={[
                      { value: 'user', label: 'User' },
                      { value: 'admin', label: 'Admin' },
                    ]}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[var(--cgpt-text-muted)]">
                  {selectedUser.id === currentUserId
                    ? 'Own role cannot be changed while signed in.'
                    : 'Updates apply immediately.'}
                </span>
                <button
                  type="button"
                  disabled={savingAccount}
                  onClick={() => void handleSaveAccountDetails()}
                  className={ADMIN_BTN.primary}
                >
                  {savingAccount && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Details
                </button>
              </div>
            </div>

            <div className={`${ADMIN_CARD} space-y-3`}>
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cgpt-text)]">
                <KeyRound className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                Reset Password
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                  New Password
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={`${ADMIN_INPUT} mt-1`}
                    placeholder="Minimum 8 characters"
                  />
                </label>
                <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                  Confirm Password
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={`${ADMIN_INPUT} mt-1`}
                    placeholder="Repeat password"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[var(--cgpt-text-muted)]">
                  Stored hashes are write-only and never readable.
                </span>
                <button
                  type="button"
                  disabled={savingPassword || !newPassword}
                  onClick={() => void handleResetPassword()}
                  className={ADMIN_BTN.secondary}
                >
                  {savingPassword && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Reset Password
                </button>
              </div>
            </div>
          </div>

          {/* Chats & Workspace Files */}
          <div className={`${ADMIN_CARD} space-y-3`}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                  User Conversations & Workspaces ({chats.length})
                </h3>
                <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                  Select a chat to inspect its read-only transcript, artifacts, container status, and workspace files.
                </p>
              </div>
            </div>

            {chatsError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
                {chatsError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Chat List */}
              <div className="space-y-2 lg:col-span-5">
                {loadingChats ? (
                  <div className="flex items-center gap-2 py-6 text-xs text-[var(--cgpt-text-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading conversations...
                  </div>
                ) : chats.length === 0 ? (
                  <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-4 text-center text-xs text-[var(--cgpt-text-muted)]">
                    This user has no conversations yet.
                  </div>
                ) : (
                  <div className="max-h-[440px] space-y-1.5 overflow-y-auto pr-1">
                    {chats.map((chat) => {
                      const active = chat.id === selectedChatId;
                      return (
                        <div
                          key={chat.id}
                          className={`flex items-start justify-between gap-2 rounded-lg border p-2.5 transition ${
                            active
                              ? 'border-[var(--cgpt-text-secondary)] bg-[var(--cgpt-surface-hover)]/65'
                              : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] hover:bg-[var(--cgpt-surface)]/70'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedChatId(chat.id)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate text-xs font-medium text-[var(--cgpt-text)]">
                              {chat.title || 'Untitled Chat'}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--cgpt-text-muted)]">
                              <span className={ADMIN_BADGE[getContainerBadgeTone(chat.containerStatus)]}>
                                {chat.containerStatus}
                              </span>
                              <span>{chat.messageCount ?? 0} msgs</span>
                              <span>·</span>
                              <span>{formatBytes(chat.diskUsageBytes)}</span>
                            </div>
                          </button>
                          <button
                            type="button"
                            title="Delete conversation and workspace"
                            onClick={() =>
                              onConfirm({
                                title: 'Delete User Conversation?',
                                description: `Permanently delete "${chat.title}" and remove its workspace files and container?`,
                                label: 'Delete Chat',
                                run: async () => {
                                  await adminDeleteUserChat(selectedUser.id, chat.id);
                                  if (selectedChatId === chat.id) {
                                    setSelectedChatId(null);
                                  }
                                  await Promise.all([
                                    loadUserChats(selectedUser.id),
                                    onReloadUsers(),
                                  ]);
                                  notifySaved('User conversation deleted');
                                },
                              })
                            }
                            className={ADMIN_BTN.iconDanger}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Chat Detail Inspector */}
              <div className="lg:col-span-7">
                {!selectedChat ? (
                  <div className="flex h-full min-h-[220px] items-center justify-center rounded-lg border border-dashed border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-6 text-center text-xs text-[var(--cgpt-text-muted)]">
                    Select a conversation on the left to inspect messages or browse workspace files.
                  </div>
                ) : (
                  <div className="space-y-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cgpt-border)] pb-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                          {selectedChat.title}
                        </div>
                        <div className="truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                          {selectedChat.id}
                          {selectedChat.containerName ? ` · ${selectedChat.containerName}` : ''}
                        </div>
                      </div>
                      <div className="inline-flex rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-0.5">
                        {(['messages', 'files'] as const).map((tab) => {
                          const active = chatViewTab === tab;
                          return (
                            <button
                              key={tab}
                              type="button"
                              onClick={() => setChatViewTab(tab)}
                              className={`relative rounded-md px-2.5 py-1 text-xs font-medium transition ${
                                active
                                  ? 'text-[var(--cgpt-bg)]'
                                  : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="adminUserChatInspectorPill"
                                  transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                  className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                                />
                              )}
                              <span className="relative z-10 capitalize">{tab}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {chatViewTab === 'messages' ? (
                      loadingMessages ? (
                        <div className="flex items-center gap-2 py-8 text-xs text-[var(--cgpt-text-muted)]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Loading transcript...
                        </div>
                      ) : messages.length === 0 ? (
                        <div className="py-8 text-center text-xs text-[var(--cgpt-text-muted)]">
                          No messages in this conversation.
                        </div>
                      ) : (
                        <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                          {artifacts.length > 0 && (
                            <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-2 text-[11px] text-[var(--cgpt-text-secondary)]">
                              <span className="font-medium text-[var(--cgpt-text)]">
                                {artifacts.length} artifact{artifacts.length === 1 ? '' : 's'}:
                              </span>{' '}
                              {artifacts.map((a) => `${a.title} (${a.filePath})`).join(', ')}
                            </div>
                          )}
                          {messages.map((msg) => (
                            <div
                              key={msg.id}
                              className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 p-2.5"
                            >
                              <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
                                <span
                                  className={
                                    msg.role === 'user' ? ADMIN_BADGE.info : ADMIN_BADGE.neutral
                                  }
                                >
                                  {msg.role}
                                </span>
                                <span className="text-[var(--cgpt-text-muted)]">
                                  {msg.modelDisplayName ? `${msg.modelDisplayName} · ` : ''}
                                  {new Date(msg.createdAt).toLocaleString()}
                                </span>
                              </div>
                              <div className="whitespace-pre-wrap break-words text-xs text-[var(--cgpt-text)]">
                                {msg.content || (msg.error ? `Error: ${msg.error}` : '(no text content)')}
                              </div>
                              {msg.toolCalls && msg.toolCalls.length > 0 && (
                                <div className="mt-1.5 text-[10.5px] text-[var(--cgpt-text-muted)]">
                                  Tool calls: {msg.toolCalls.length}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )
                    ) : (
                      <div className="space-y-2.5">
                        {/* Workspace Breadcrumbs */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1 text-[11px]">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewFile(null);
                                void loadChatFiles(selectedUser.id, selectedChat.id, '');
                              }}
                              className="rounded px-1.5 py-0.5 font-medium text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              workspace
                            </button>
                            {breadcrumbs.map((bc) => (
                              <span key={bc.path} className="flex items-center gap-1">
                                <span className="text-[var(--cgpt-text-muted)]">/</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPreviewFile(null);
                                    void loadChatFiles(selectedUser.id, selectedChat.id, bc.path);
                                  }}
                                  className="rounded px-1.5 py-0.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                                >
                                  {bc.label}
                                </button>
                              </span>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => void loadChatFiles(selectedUser.id, selectedChat.id, currentDir)}
                            className={ADMIN_BTN.icon}
                            title="Refresh files"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {filesError && (
                          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-400">
                            {filesError}
                          </div>
                        )}

                        {loadingFiles ? (
                          <div className="flex items-center gap-2 py-6 text-xs text-[var(--cgpt-text-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Listing files...
                          </div>
                        ) : (
                          <div className="max-h-[240px] space-y-1 overflow-y-auto pr-1">
                            {currentDir && (
                              <button
                                type="button"
                                onClick={() => {
                                  const parent = currentDir.split('/').slice(0, -1).join('/');
                                  setPreviewFile(null);
                                  void loadChatFiles(selectedUser.id, selectedChat.id, parent);
                                }}
                                className="flex w-full items-center gap-2 rounded-lg border border-[var(--cgpt-border)] px-2.5 py-1.5 text-left text-xs text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)]"
                              >
                                <Folder className="h-3.5 w-3.5" />
                                ..
                              </button>
                            )}
                            {fileEntries.length === 0 ? (
                              <div className="py-6 text-center text-xs text-[var(--cgpt-text-muted)]">
                                Directory is empty.
                              </div>
                            ) : (
                              fileEntries.map((entry) => (
                                <div
                                  key={entry.path}
                                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 px-2.5 py-1.5"
                                >
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenPreview(entry)}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  >
                                    {entry.isDirectory ? (
                                      <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                    ) : (
                                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                    )}
                                    <span className="truncate text-xs text-[var(--cgpt-text)]">
                                      {entry.name}
                                    </span>
                                    {!entry.isDirectory && (
                                      <span className="shrink-0 text-[10.5px] text-[var(--cgpt-text-muted)]">
                                        {formatBytes(entry.size)}
                                      </span>
                                    )}
                                  </button>
                                  <div className="flex shrink-0 items-center gap-1">
                                    {!entry.isDirectory && (
                                      <>
                                        <button
                                          type="button"
                                          title="Preview file"
                                          onClick={() => void handleOpenPreview(entry)}
                                          className={ADMIN_BTN.icon}
                                        >
                                          <Eye className="h-3.5 w-3.5" />
                                        </button>
                                        <a
                                          href={adminUserChatFileDownloadUrl(
                                            selectedUser.id,
                                            selectedChat.id,
                                            entry.path
                                          )}
                                          download={entry.name}
                                          title="Download file"
                                          className={ADMIN_BTN.icon}
                                        >
                                          <Download className="h-3.5 w-3.5" />
                                        </a>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      title="Delete file or folder"
                                      onClick={() =>
                                        onConfirm({
                                          title: 'Delete Workspace Entry?',
                                          description: `Delete "${entry.path}" from ${selectedUser.username}'s workspace?`,
                                          label: 'Delete',
                                          run: async () => {
                                            await adminDeleteUserChatFile(
                                              selectedUser.id,
                                              selectedChat.id,
                                              entry.path
                                            );
                                            if (previewFile?.path === entry.path) {
                                              setPreviewFile(null);
                                            }
                                            await Promise.all([
                                              loadChatFiles(selectedUser.id, selectedChat.id, currentDir),
                                              loadUserChats(selectedUser.id),
                                              onReloadUsers(),
                                            ]);
                                            notifySaved('Workspace item deleted');
                                          },
                                        })
                                      }
                                      className={ADMIN_BTN.iconDanger}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}

                        {/* File Content Preview */}
                        {loadingPreview ? (
                          <div className="flex items-center gap-2 rounded-lg border border-[var(--cgpt-border)] p-3 text-xs text-[var(--cgpt-text-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading file preview...
                          </div>
                        ) : previewFile ? (
                          <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-2.5">
                            <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
                              <span className="truncate font-mono text-[var(--cgpt-text)]">
                                {previewFile.path} ({formatBytes(previewFile.size)})
                              </span>
                              <button
                                type="button"
                                onClick={() => setPreviewFile(null)}
                                className="text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                              >
                                Close
                              </button>
                            </div>
                            {previewFile.isBinary ? (
                              <div className="text-xs text-[var(--cgpt-text-muted)]">
                                Binary file ({previewFile.mimeType}). Use the download button to inspect locally.
                              </div>
                            ) : previewFile.tooLarge ? (
                              <div className="text-xs text-[var(--cgpt-text-muted)]">
                                File is too large for inline preview. Use the download button instead.
                              </div>
                            ) : (
                              <pre className="max-h-52 overflow-auto rounded border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2 font-mono text-[11px] leading-relaxed text-[var(--cgpt-text)]">
                                {previewFile.content}
                              </pre>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
