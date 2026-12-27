import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AlertSettings, TeamMember, ApiKeyRecord } from '@seo/shared';
import { hashToken, safeEqual } from './security.js';
import { storedPath } from './stored-path.js';
import { DATA_DIR_MODE } from './data-permissions.js';
import { writeDataFile } from './data-file.js';
import { assertNameLength, assertSingleEmail } from './mail-values.js';

const settingsDir = path.resolve(process.cwd(), '.data', 'settings');
fs.mkdirSync(settingsDir, { recursive: true, mode: DATA_DIR_MODE });

const ownerKey = (ownerId: string) => crypto.createHash('sha256').update(ownerId).digest('hex');
const fileFor = (ownerId: string, kind: string) => storedPath(settingsDir, `${ownerKey(ownerId)}-${kind}.json`);
// アプリが作らない名前のファイルが混ざっていても、ほかの設定の読み込みを止めない
const settingFiles = (suffix: string): string[] => fs.readdirSync(settingsDir).flatMap((name) => {
  if (!name.endsWith(suffix)) return [];
  try { return [storedPath(settingsDir, name)]; } catch { return []; }
});
const readJson = <T>(file: string, fallback: T): T => {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; } catch { return fallback; }
};
const writeJson = (file: string, value: unknown) => writeDataFile(file, JSON.stringify(value, null, 2));

const defaultAlerts: AlertSettings = {
  enabled: false,
  scoreThreshold: 75,
  notifyOnBrokenLinks: true,
  brokenLinkThreshold: 3,
  webhookUrl: '',
  slackChannel: '',
  emailNotifications: false,
  notificationEmail: '',
};

export function getAlertSettings(ownerId: string): AlertSettings {
  const { __ownerId: _ownerId, ...stored } = readJson<Record<string, unknown>>(fileFor(ownerId, 'alerts'), {});
  return { ...defaultAlerts, ...stored } as AlertSettings;
}

export function saveAlertSettings(ownerId: string, settings: Partial<AlertSettings>): AlertSettings {
  const current = getAlertSettings(ownerId);
  // 前に保存した値のままなら、ほかの設定（通知を切るなど）の保存を止めない。送る時にも宛先を確かめる
  if (settings.notificationEmail && settings.notificationEmail !== current.notificationEmail) {
    assertSingleEmail(settings.notificationEmail);
  }
  const updated = { ...current, ...settings };
  writeJson(fileFor(ownerId, 'alerts'), { ...updated, __ownerId: ownerId });
  return updated;
}

export function listEnabledAlertOwners(): string[] {
  const owners = new Set<string>();
  for (const file of settingFiles('-alerts.json')) {
    const stored = readJson<Record<string, unknown>>(file, {});
    if (stored.enabled === true && typeof stored.__ownerId === 'string') owners.add(stored.__ownerId);
  }
  return [...owners];
}

export function listTeamMembers(ownerId: string, owner?: { name: string; email: string }): TeamMember[] {
  const stored = readJson<TeamMember[]>(fileFor(ownerId, 'team'), []);
  if (stored.length || !owner) return stored;
  return [{ id: ownerId, name: owner.name, email: owner.email, role: 'admin', status: 'active', createdAt: new Date().toISOString() }];
}

export function assertCanAddMember(ownerId: string, name: string, email: string, owner?: { name: string; email: string }): void {
  assertSingleEmail(email);
  assertNameLength(name);
  if (listTeamMembers(ownerId, owner).some((member) => member.email.toLowerCase() === email.toLowerCase())) throw new Error('このメールアドレスは既に追加されています');
}

export function addTeamMember(ownerId: string, name: string, email: string, role: TeamMember['role'], owner?: { name: string; email: string }): TeamMember {
  assertCanAddMember(ownerId, name, email, owner);
  const members = listTeamMembers(ownerId, owner);
  const member: TeamMember = { id: `usr_${crypto.randomBytes(8).toString('hex')}`, name, email: email.toLowerCase(), role, status: 'invited', createdAt: new Date().toISOString() };
  writeJson(fileFor(ownerId, 'team'), [...members, member]);
  return member;
}

export function removeTeamMember(ownerId: string, id: string): boolean {
  const members = listTeamMembers(ownerId);
  const target = members.find((member) => member.id === id);
  if (!target || target.role === 'admin') return false;
  writeJson(fileFor(ownerId, 'team'), members.filter((member) => member.id !== id));
  return true;
}

interface StoredApiKey extends ApiKeyRecord { tokenHash: string; ownerId: string }
const storedKeys = (ownerId: string): StoredApiKey[] => readJson(fileFor(ownerId, 'api-keys'), []);

export function listApiKeys(ownerId: string): ApiKeyRecord[] {
  return storedKeys(ownerId).map(({ tokenHash: _tokenHash, ownerId: _ownerId, fullKey: _fullKey, ...key }) => key);
}

export function createApiKey(ownerId: string, name: string, scopes: ('read' | 'write' | 'admin')[]): ApiKeyRecord {
  const rawKey = `seo_${crypto.randomBytes(32).toString('base64url')}`;
  const record: StoredApiKey = {
    id: `key_${crypto.randomBytes(8).toString('hex')}`,
    name,
    keyPrefix: `${rawKey.slice(0, 12)}...`,
    fullKey: undefined,
    tokenHash: hashToken(rawKey),
    ownerId,
    scopes,
    createdAt: new Date().toISOString(),
  };
  writeJson(fileFor(ownerId, 'api-keys'), [...storedKeys(ownerId), record]);
  return {
    id: record.id,
    name: record.name,
    keyPrefix: record.keyPrefix,
    fullKey: rawKey,
    scopes: record.scopes,
    createdAt: record.createdAt,
  };
}

export function revokeApiKey(ownerId: string, id: string): boolean {
  const keys = storedKeys(ownerId);
  if (!keys.some((key) => key.id === id)) return false;
  writeJson(fileFor(ownerId, 'api-keys'), keys.filter((key) => key.id !== id));
  return true;
}

export function verifyApiKey(rawKey: string, requiredScope: 'read' | 'write' | 'admin' = 'read'): { ownerId: string; key: ApiKeyRecord } | null {
  for (const file of settingFiles('-api-keys.json')) {
    const keys = readJson<StoredApiKey[]>(file, []);
    const found = keys.find((key) => safeEqual(key.tokenHash, hashToken(rawKey)) && (key.scopes.includes(requiredScope) || key.scopes.includes('admin')));
    if (found) {
      // 書き込みの間はほかのリクエストも待つので、最後に使った時刻の記録は 1 分に 1 回までにする
      const now = Date.now();
      if (!found.lastUsedAt || now - Date.parse(found.lastUsedAt) >= 60_000) {
        found.lastUsedAt = new Date(now).toISOString();
        writeJson(file, keys);
      }
      const { tokenHash: _tokenHash, ownerId: _ownerId, ...key } = found;
      return { ownerId: found.ownerId, key };
    }
  }
  return null;
}
