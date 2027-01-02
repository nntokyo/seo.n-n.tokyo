import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ProjectRecord,
  ProjectHistoryItem,
  AuditTimeTravelDiffResponse,
  AuditDiffItem,
  FullAuditResult,
  ProjectGoogleSettings,
} from '@seo/shared';
import { decryptSecret, encryptSecret } from './security.js';
import { storedPath } from './stored-path.js';
import { DATA_DIR_MODE } from './data-permissions.js';
import { writeDataFile } from './data-file.js';

const projectsDataDir = path.resolve(process.cwd(), '.data', 'projects');
const projectHistoryDir = path.resolve(process.cwd(), '.data', 'project-history');
try {
  fs.mkdirSync(projectsDataDir, { recursive: true, mode: DATA_DIR_MODE });
  fs.mkdirSync(projectHistoryDir, { recursive: true, mode: DATA_DIR_MODE });
} catch {}

const projectsStore = new Map<string, ProjectRecord>();

// 初期読み込み
try {
  if (fs.existsSync(projectsDataDir)) {
    const files = fs.readdirSync(projectsDataDir);
    for (const f of files) {
      if (f.endsWith('.json')) {
        try {
          const raw = fs.readFileSync(storedPath(projectsDataDir, f), 'utf8');
          const p: ProjectRecord = JSON.parse(raw);
          if (p.googleSettings) {
            p.googleSettings.googleApiKey = decryptSecret(p.googleSettings.googleApiKey);
            p.googleSettings.geminiApiKey = decryptSecret(p.googleSettings.geminiApiKey);
            p.googleSettings.serviceAccountJson = decryptSecret(p.googleSettings.serviceAccountJson);
          }
          projectsStore.set(p.id, p);
        } catch {}
      }
    }
  }
} catch {}

function saveProjectToDisk(p: ProjectRecord) {
  projectsStore.set(p.id, p);
  try {
    const persisted: ProjectRecord = structuredClone(p);
    if (persisted.googleSettings) {
      if (persisted.googleSettings.googleApiKey) persisted.googleSettings.googleApiKey = encryptSecret(persisted.googleSettings.googleApiKey);
      if (persisted.googleSettings.geminiApiKey) persisted.googleSettings.geminiApiKey = encryptSecret(persisted.googleSettings.geminiApiKey);
      if (persisted.googleSettings.serviceAccountJson) persisted.googleSettings.serviceAccountJson = encryptSecret(persisted.googleSettings.serviceAccountJson);
    }
    writeDataFile(storedPath(projectsDataDir, `${p.id}.json`), JSON.stringify(persisted));
  } catch (error) {
    console.error('プロジェクトの保存に失敗しました', error);
    throw error;
  }
}

export function publicProject(p: ProjectRecord): ProjectRecord {
  const safe = structuredClone(p);
  if (safe.googleSettings) {
    delete safe.googleSettings.googleApiKey;
    delete safe.googleSettings.geminiApiKey;
    delete safe.googleSettings.serviceAccountJson;
  }
  return safe;
}

// 既存の平文設定も起動時に暗号化形式へ移行する。
for (const project of projectsStore.values()) saveProjectToDisk(project);

export function listProjects(userId?: string): ProjectRecord[] {
  // 世界公開環境: ログインしていないユーザーにはプロジェクトを一切返却しない (情報漏洩防止)
  if (!userId) {
    return [];
  }
  const all = Array.from(projectsStore.values());
  const filtered = all.filter((p) => p.userId === userId);
  return filtered.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

// 管理者専用: 全プロジェクト一覧取得
export function listAllProjectsAdmin(): ProjectRecord[] {
  return Array.from(projectsStore.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

// ユーザー別プロジェクト数カウント
export function countUserProjects(userId: string): number {
  let count = 0;
  for (const p of projectsStore.values()) {
    if (p.userId === userId) count++;
  }
  return count;
}

export function getProject(id: string, userId?: string): ProjectRecord | null {
  const p = projectsStore.get(id);
  if (!p) return null;
  // 所有者チェック (プロジェクトにuserIdが紐付いており、アクセス者のuserIdと不一致の場合はアクセス不可)
  if (!userId || p.userId !== userId) {
    return null;
  }
  return p;
}

export function createProject(name: string, targetUrl: string, userId?: string): ProjectRecord {
  let norm = targetUrl.trim();
  if (!norm.startsWith('http://') && !norm.startsWith('https://')) {
    norm = `https://${norm}`;
  }
  const parsed = new URL(norm);
  const targetDomain = parsed.hostname;

  // 既存同一ユーザー・同一ドメインのプロジェクトがあればそれを返す
  for (const existing of projectsStore.values()) {
    if (existing.targetDomain === targetDomain && (!userId || existing.userId === userId)) {
      return existing;
    }
  }

  const id = `proj_${crypto.randomBytes(6).toString('hex')}`;
  const record: ProjectRecord = {
    id,
    userId,
    name: name.trim() || targetDomain,
    targetDomain,
    rootUrl: norm,
    auditCount: 0,
    lastScore: 0,
    createdAt: new Date().toISOString(),
  };

  saveProjectToDisk(record);
  return record;
}

export function updateProject(id: string, updates: { name?: string; rootUrl?: string }, userId?: string): ProjectRecord {
  const p = projectsStore.get(id);
  if (!p) {
    throw new Error('プロジェクトが見つかりません');
  }

  // 権限チェック (所有者が存在し、かつリクエストユーザーと不一致の場合)
  if (!userId || p.userId !== userId) {
    throw new Error('このプロジェクトを変更する権限がありません');
  }

  if (updates.name && updates.name.trim()) {
    p.name = updates.name.trim();
  }

  if (updates.rootUrl && updates.rootUrl.trim()) {
    let norm = updates.rootUrl.trim();
    if (!norm.startsWith('http://') && !norm.startsWith('https://')) {
      norm = `https://${norm}`;
    }
    const parsed = new URL(norm);
    p.rootUrl = norm;
    p.targetDomain = parsed.hostname;
  }

  p.updatedAt = new Date().toISOString();
  saveProjectToDisk(p);
  return p;
}

export function deleteProject(id: string, userId?: string): boolean {
  const p = projectsStore.get(id);
  if (!p) return false;

  if (!userId || p.userId !== userId) {
    throw new Error('このプロジェクトを削除する権限がありません');
  }

  projectsStore.delete(id);
  try {
    const projPath = storedPath(projectsDataDir, `${id}.json`);
    if (fs.existsSync(projPath)) fs.unlinkSync(projPath);
    const histPath = storedPath(projectHistoryDir, `${id}.json`);
    if (fs.existsSync(histPath)) fs.unlinkSync(histPath);
  } catch {}
  return true;
}

export function getProjectGoogleSettings(id: string, userId?: string) {
  const p = getProject(id, userId);
  if (!p) return null;
  return p.googleSettings || {};
}

const GOOGLE_SETTING_NAMES = ['googleApiKey', 'geminiApiKey', 'gscSiteUrl', 'ga4PropertyId', 'serviceAccountJson'] as const;

/** 文字列は上書き、null は削除。空の文字列と、送られてこない項目は、いまの値を残す */
export type GoogleSettingsUpdate = Partial<Record<(typeof GOOGLE_SETTING_NAMES)[number], string | null>>;

export function updateProjectGoogleSettings(
  id: string,
  settings: GoogleSettingsUpdate,
  userId?: string
) {
  const p = projectsStore.get(id);
  if (!p) throw new Error('プロジェクトが見つかりません');
  if (!userId || p.userId !== userId) {
    throw new Error('このプロジェクトのGoogle設定を変更する権限がありません');
  }

  const now = new Date().toISOString();
  const next: ProjectGoogleSettings = { ...p.googleSettings, updatedAt: now };
  for (const name of GOOGLE_SETTING_NAMES) {
    const value = settings[name];
    if (value === null) delete next[name];
    else if (typeof value === 'string' && value.trim() !== '') next[name] = value;
  }

  const before = { googleSettings: p.googleSettings, updatedAt: p.updatedAt };
  Object.assign(p, { googleSettings: next, updatedAt: now });
  try {
    saveProjectToDisk(p);
  } catch (error) {
    // 保存できていないのに、消えた（変わった）ように見せない
    Object.assign(p, before);
    throw error;
  }
  return next;
}

export function recordAuditToProject(projectId: string, audit: FullAuditResult): void {
  const p = projectsStore.get(projectId);
  if (!p) return;

  const historyItem: ProjectHistoryItem = {
    id: `hist_${crypto.randomBytes(6).toString('hex')}`,
    auditId: audit.id,
    url: audit.url,
    overallScore: audit.overallScore,
    categories: {
      technical: audit.scores.seo,
      content: audit.scores.meta,
      cwv: audit.scores.performance,
      aeo_llmo: audit.scores.aeo_llmo,
      security: audit.scores.security,
    },
    auditedAt: audit.timestamp,
  };

  if (p.userId && legacyAuditOwnerIndex && !legacyAuditOwnerIndex.has(audit.id)) {
    legacyAuditOwnerIndex.set(audit.id, p.userId);
  }

  p.auditCount++;
  p.lastScore = audit.overallScore;
  p.lastAuditedAt = audit.timestamp;
  saveProjectToDisk(p);

  // 履歴ファイルに追記
  try {
    const historyFile = storedPath(projectHistoryDir, `${projectId}.json`);
    let list: ProjectHistoryItem[] = [];
    if (fs.existsSync(historyFile)) {
      list = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    }
    list.unshift(historyItem);
    writeDataFile(historyFile, JSON.stringify(list.slice(0, 100)));
  } catch {}
}

// 所有者を保存していない旧形式の診断結果向け: 診断ID → プロジェクト所有ユーザー
let legacyAuditOwnerIndex: Map<string, string> | null = null;

export function findAuditOwnerUserId(auditId: string): string | undefined {
  if (!legacyAuditOwnerIndex) {
    const index = new Map<string, string>();
    for (const p of projectsStore.values()) {
      if (!p.userId) continue;
      for (const item of getProjectHistory(p.id)) {
        if (item.auditId && !index.has(item.auditId)) index.set(item.auditId, p.userId);
      }
    }
    legacyAuditOwnerIndex = index;
  }
  return legacyAuditOwnerIndex.get(auditId);
}

export function getProjectHistory(projectId: string): ProjectHistoryItem[] {
  try {
    const historyFile = storedPath(projectHistoryDir, `${projectId}.json`);
    if (fs.existsSync(historyFile)) {
      return JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    }
  } catch {}
  return [];
}

// 前回診断と最新診断のTime-Travel差分計算
export function calculateAuditDiff(
  project: ProjectRecord,
  baseAudit: FullAuditResult,
  compareAudit: FullAuditResult
): AuditTimeTravelDiffResponse {
  const baseMap = new Map(baseAudit.metrics.map((m) => [m.id, m]));
  const compareMap = new Map(compareAudit.metrics.map((m) => [m.id, m]));

  const allMetricIds = Array.from(new Set([...baseMap.keys(), ...compareMap.keys()]));
  const diffItems: AuditDiffItem[] = [];

  let improvedCount = 0;
  let degradedCount = 0;
  let unchangedCount = 0;

  for (const id of allMetricIds) {
    const base = baseMap.get(id);
    const comp = compareMap.get(id);

    const name = comp?.name || base?.name || id;
    const category = comp?.category || base?.category || 'technical';
    const statusBefore = base?.status || 'none';
    const statusAfter = comp?.status || 'none';
    const scoreBefore = base?.score || 0;
    const scoreAfter = comp?.score || 0;

    let changeType: AuditDiffItem['changeType'] = 'unchanged';
    let description = '';

    if (scoreAfter > scoreBefore) {
      changeType = 'improved';
      improvedCount++;
      description = `スコアが +${scoreAfter - scoreBefore}点 改善しました (${statusBefore} ➔ ${statusAfter})`;
    } else if (scoreAfter < scoreBefore) {
      changeType = 'degraded';
      degradedCount++;
      description = `スコアが ${scoreAfter - scoreBefore}点 低下しました (${statusBefore} ➔ ${statusAfter})`;
    } else {
      unchangedCount++;
      description = `スコア変化なし (${scoreAfter}点)`;
    }

    diffItems.push({
      id,
      name,
      category,
      statusBefore,
      statusAfter,
      scoreBefore,
      scoreAfter,
      changeType,
      description,
    });
  }

  // 変化のあった項目（improved/degraded）を先頭にソート
  diffItems.sort((a, b) => {
    if (a.changeType !== 'unchanged' && b.changeType === 'unchanged') return -1;
    if (a.changeType === 'unchanged' && b.changeType !== 'unchanged') return 1;
    return 0;
  });

  return {
    project,
    baseAudit: {
      id: baseAudit.id,
      auditedAt: baseAudit.timestamp,
      score: baseAudit.overallScore,
    },
    compareAudit: {
      id: compareAudit.id,
      auditedAt: compareAudit.timestamp,
      score: compareAudit.overallScore,
    },
    scoreDelta: compareAudit.overallScore - baseAudit.overallScore,
    diffItems,
    summary: {
      improvedCount,
      degradedCount,
      unchangedCount,
    },
  };
}
