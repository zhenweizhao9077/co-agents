'use strict';

/**
 * Co_Agents Unified Project Discovery & Smart Intent Router
 * -------------------------------------------------------------------------
 * Zero-config project registry aggregated across all local agents:
 *   - Antigravity (~/.gemini/config/projects/*.json + conversation_summaries.db)
 *   - Codex / Codex Worker (state_5.sqlite projects + project_roots + recent threads)
 *   - DeepSeek Harness (~/.dsh/storages/workspace.json)
 *   - Local workspace light metadata (README.md / AGENTS.md / top-level folders)
 *   - User custom aliases & explicit group/project rules (hub/config.json + lark-state.json)
 *
 * Routes incoming Feishu group / P2P instructions to the exact target project
 * using multi-signal scoring (explicit directive > group bound > group name >
 * prompt intent > group context) with IDF-style generic-word suppression so
 * generic words like "数据/反馈/分析" never hijack a domain group like "约面skill".
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// Domain synonyms automatically activated ONLY when a discovered project's
// name/dir matches the stem (keeps zero-config bilingual understanding without
// hardcoding nonexistent projects).
const BUILTIN_STEM_SYNONYMS = [
  {
    match: /interview/i,
    aliases: ['约面', '约面skill', '约面技能', '面试', '面评', '排面', '面试安排', 'interview']
  },
  {
    match: /mapping/i,
    aliases: ['mapping', '寻访', '人才寻访', '撞库', '人才库', 'talent-mapping', 'talent_mapping', 'talent mapping']
  },
  {
    match: /talent[_-\s]?leads|线索运营/i,
    aliases: [
      'talent_leads', 'talent-leads', 'talent leads',
      '线索运营', '线索运营平台', '线索运营中心',
      '人才线索', '人才线索运营', '人才线索运营平台', '人才线索运营中心',
      '人才运营平台', '校招线索', '线索库'
    ]
  },
  {
    match: /dashboard|kanban/i,
    aliases: ['看板', '数据看板', '运营看板', '监控看板', '仪表盘', 'dashboard', 'kanban']
  },
  {
    match: /co[_-]?agents/i,
    aliases: ['co_agents', 'co-agents', 'coagents', '飞书智能体', '飞书桥接', '中枢', '工作台']
  },
  {
    match: /agents\.md/i,
    aliases: ['agents.md', '思考快与慢', '思考，快与慢', '认知准则', '全局规则', '提示词规则']
  },
  {
    match: /^数据$|data_ops/i,
    aliases: ['取数', 'hive取数', 'sql取数', '数据分析']
  },
  {
    match: /\bha\b|hiring.?assistant/i,
    aliases: ['ha', 'hiring assistant', '招聘助手']
  },
  {
    match: /^token$/i,
    aliases: ['token', '配额消耗', 'token统计']
  }
];

// High-frequency generic words that appear across almost all tasks and must NOT
// act as strong standalone project names when matched inside a longer prompt
// (e.g. "总结一下数据反馈" must not be hijacked by a folder literally named "数据").
const GENERIC_PROJECT_NAMES = new Set([
  '数据', 'data', 'docs', 'doc', 'test', 'demo', 'work', 'project', 'projects',
  'default', 'default-workspace', 'temp', 'tmp', 'notes', 'misc', 'token'
]);

const STOP_WORDS = new Set([
  '一下', '一个', '一些', '一点', '一种', '这个', '那个', '这些', '那些',
  '我们', '你们', '他们', '自己', '大家', '帮我', '帮忙', '请帮', '麻烦',
  '总结', '整理', '分析', '查看', '看看', '检查', '排查', '修复', '优化', '更新',
  '修改', '新增', '增加', '创建', '生成', '输出', '汇报', '反馈', '需求', '问题',
  '内容', '信息', '情况', '进展', '结果', '方案', '计划', '清单', '列表', '明细',
  '数据', '任务', '会话', '对话', '项目', '工程', '目录', '文件', '代码', '群里',
  '飞书', '智能体', '代理', '模型', '目前', '现在', '最近', '今天', '昨天', '本周',
  '上周', '关于', '以及', '或者', '但是', '如果', '需要', '可以', '应该', '已经',
  '怎么', '什么', '为什么', '哪里', '如何', '是否', '能否', '不要', '没有', '所有',
  '里面', '上面', '下面', '刚才', '之前', '之后', '继续', '展开', '精简', '以内',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'help', 'please', 'check',
  'update', 'summary', 'report', 'data', 'task', 'project', 'skill', 'agent'
]);

const ZH_FUNC_SPLIT_RE = /[的了呢吧吗啊呀哦嘛把被给对向从在为和与及或而但若则请帮我你他她它这那有是要会能想来去做到说看听问一下个些点种次条份里上前最很也都就再还只先]+/g;

// Substrings that are pure generic verbs/action words; tokens solely composed of these are skipped
const GENERIC_VERB_FRAGMENTS = [
  '总结', '整理', '分析', '查看', '检查', '排查', '修复', '优化', '更新', '修改',
  '新增', '增加', '创建', '生成', '输出', '汇报', '反馈', '需求', '问题', '进展',
  '讨论', '内容', '信息', '情况', '结果', '方案', '计划', '清单', '列表', '明细',
  '数据', '任务', '会话', '对话', '项目', '目录', '文件', '代码', '最近', '今天',
  '昨天', '本周', '上周', '工作', '能力', '功能', '体验', '改造', '升级', '实现'
];

function isPureGenericZh(tok) {
  if (!/^[\u4e00-\u9fa5]+$/.test(tok)) return false;
  if (STOP_WORDS.has(tok)) return true;
  let rem = tok;
  for (const frag of GENERIC_VERB_FRAGMENTS) {
    rem = rem.split(frag).join('');
  }
  return rem.length < 2;
}

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function expandHome(rawPath, homeDir = os.homedir()) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  if (s === '~') return homeDir;
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.resolve(homeDir, s.slice(2));
  return path.resolve(s);
}

function fileUriToPath(uri) {
  const s = String(uri || '').trim();
  if (!s) return '';
  if (!s.startsWith('file://')) return s;
  try {
    const raw = s.replace(/^file:\/\//i, '');
    return decodeURIComponent(raw);
  } catch {
    return s.replace(/^file:\/\//i, '');
  }
}

function canonicalizeDir(rawDir, homeDir = os.homedir()) {
  const expanded = expandHome(rawDir, homeDir);
  if (!expanded) return '';
  // Normalize CodexWorker-Isolated/Workspaces/Desktop/<X> -> ~/Desktop/<X> when real dir exists
  const isolatedMatch = expanded.match(/\/CodexWorker-Isolated\/Workspaces\/(Desktop|Documents|Downloads|Projects)\/(.+)$/);
  if (isolatedMatch) {
    const realCandidate = path.join(homeDir, isolatedMatch[1], isolatedMatch[2]);
    if (safeStat(realCandidate)?.isDirectory()) {
      return canonicalizeDir(realCandidate, homeDir);
    }
  }
  try {
    return fs.realpathSync(expanded);
  } catch {
    return expanded.replace(/\/+$/, '') || '/';
  }
}

function normalizeKey(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\s/\\]+/g, '-')
    .replace(/[^a-z0-9_\-\u4e00-\u9fa5.]+/g, '')
    .replace(/^-+|-+$/g, '') || 'project';
}

function normalizeLookupText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const META_ROLLCALL_RE = /^(?:一句话汇报|汇报一下|介绍一下你们|只回复|联通两字|测试通|Review Completed Task Status|Recent Session Task Report|当前任务一句话汇报|DeepSeek\s+session-|协同工作目录：|@[^\s]{1,32}\s+)/i;

const BOT_SYSTEM_NOISE_RE = /Agent\s*未返回文本结果（可能执行中断或无输出）[，,]\s*请点击下方工作台查看完整日志。?|当前没有待处理的交互请求（可能已处理或已超时）/g;

function isBotSystemNoiseMessage(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/^(?:Completed|Done)$/i.test(s)) return true;
  const stripped = s.replace(BOT_SYSTEM_NOISE_RE, '').trim();
  return !stripped;
}

function isNoisyHistoryTitle(title) {
  const s = String(title || '').trim();
  if (!s || s.length < 2) return true;
  if (META_ROLLCALL_RE.test(s)) return true;
  if (isBotSystemNoiseMessage(s)) return true;
  return false;
}

function stripNoiseWrappers(text) {
  return String(text || '')
    .replace(/<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi, '')
    .replace(/<group_context>[\s\S]*?<\/group_context>\s*/gi, '')
    .replace(/<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi, '')
    .replace(/<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi, '')
    .replace(/<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi, '')
    .replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, '$1')
    .replace(/<role>[\s\S]*?<\/role>\s*/gi, '')
    .replace(/<DASHBOARD_QA_GUARDRAIL>[\s\S]*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SYNTHETIC_AGY_PROJECT_IDS = new Set([
  'outside-of-project',
  'default-cli-project'
]);

const SYNTHETIC_AGY_PROJECT_NAMES = new Set([
  'cli project',
  'outside of project',
  'default-cli-project'
]);

function isEphemeralTempDir(rawPath, homeDir = '') {
  const s = String(rawPath || '').trim().replace(/\/+$/, '');
  if (!s) return false;
  if (homeDir) {
    const cleanHome = String(homeDir).replace(/\/+$/, '');
    const realDefaultHome = os.homedir().replace(/\/+$/, '');
    if (cleanHome && cleanHome !== realDefaultHome && (s === cleanHome || s.startsWith(cleanHome + path.sep))) {
      return false;
    }
  }
  return /^\/(?:private\/)?tmp(?:\/|$)/i.test(s)
    || /^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T(?:\/|$)/i.test(s);
}

function isSyntheticAntigravityProject(projectId, name = '', hasExplicitResources = true) {
  const pid = String(projectId || '').trim().toLowerCase();
  if (pid && SYNTHETIC_AGY_PROJECT_IDS.has(pid)) return true;
  if (!hasExplicitResources) {
    const n = String(name || '').trim().toLowerCase();
    if (n && SYNTHETIC_AGY_PROJECT_NAMES.has(n)) return true;
  }
  return false;
}

function runSqliteJson(dbPath, sql) {
  if (!dbPath || !safeStat(dbPath)?.isFile()) return [];
  try {
    const out = execFileSync('sqlite3', ['-json', dbPath, sql], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Extract lightweight tokens (English words / compound terms & Chinese 2-4 char n-grams)
 * for IDF-weighted semantic matching.
 */
function extractTokens(text) {
  const norm = normalizeLookupText(text);
  if (!norm) return [];
  const tokens = new Set();

  // English / alphanumeric / dot / underscore / hyphen terms (len >= 2)
  const enMatches = norm.match(/[a-z0-9][a-z0-9_.\-]{1,32}/g) || [];
  for (const w of enMatches) {
    if (w.length < 2 || STOP_WORDS.has(w)) continue;
    if (/^\d+$/.test(w)) continue;
    tokens.add(w);
    // Split snake_case / kebab-case subtokens too
    for (const part of w.split(/[_\-.]+/)) {
      if (part.length >= 2 && !STOP_WORDS.has(part) && !/^\d+$/.test(part)) {
        tokens.add(part);
      }
    }
  }

  // Split Chinese runs on functional particles/pronouns first so meaningless phrases
  // like "的数据" / "帮我总结" / "增加一个" never enter n-gram indexing.
  const zhRuns = norm.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const rawRun of zhRuns) {
    const chunks = rawRun.split(ZH_FUNC_SPLIT_RE).filter(c => c.length >= 2);
    for (const run of chunks) {
      if (isPureGenericZh(run)) continue;
      if (run.length <= 8) tokens.add(run);
      for (let n = 2; n <= 4; n++) {
        if (run.length < n) continue;
        for (let i = 0; i <= run.length - n; i++) {
          const gram = run.slice(i, i + n);
          if (!isPureGenericZh(gram)) tokens.add(gram);
        }
      }
    }
  }

  // Bilingual fused phrases like "约面skill", "mapping看板"
  const mixedMatches = norm.match(/(?:[\u4e00-\u9fa5]{2,6}[a-z0-9_.\-]{2,16}|[a-z0-9_.\-]{2,16}[\u4e00-\u9fa5]{2,6})/g) || [];
  for (const m of mixedMatches) {
    const cleaned = m.replace(/^[的了把给在对我你他请帮]+|[的了呢吧吗]+$/g, '');
    if (cleaned.length >= 3 && !STOP_WORDS.has(cleaned)) tokens.add(cleaned);
  }

  return Array.from(tokens);
}

/**
 * Check whether an alias/keyword matches inside `haystack` cleanly
 * (ASCII terms enforce word-ish boundaries so "ha" doesn't match "chat" or "what",
 *  and treat `_`, `-`, and spaces as interchangeable word separators so
 *  "Talent Leads", "talent-leads", and "Talent_Leads" all match seamlessly!).
 */
function termMatchesText(haystackLower, termLower) {
  if (!haystackLower || !termLower) return false;
  const isPureAscii = /^[a-z0-9_.\-\s]+$/i.test(termLower);
  if (isPureAscii) {
    const parts = termLower.trim().split(/[\s_-]+/).filter(Boolean);
    if (!parts.length) return false;
    const joinedPattern = parts
      .map(seg => seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s_-]+');
    const re = new RegExp(`(?:^|[^a-z0-9_])${joinedPattern}(?:$|[^a-z0-9_])`, 'i');
    return re.test(haystackLower);
  }
  return haystackLower.includes(termLower);
}

function readAntigravityProjects({ homeDir = os.homedir(), brainDir = '' } = {}) {
  const out = [];
  const geminiRoot = brainDir
    ? path.dirname(path.dirname(brainDir))
    : path.join(homeDir, '.gemini');
  const agyDataDir = brainDir
    ? path.dirname(brainDir)
    : path.join(geminiRoot, 'antigravity');
  const projectsDir = path.join(geminiRoot, 'config', 'projects');

  // Query conversation_summaries.db for recent titles/previews per project_id
  const summaryDb = path.join(agyDataDir, 'conversation_summaries.db');
  const recentByProjectId = new Map();
  const rows = runSqliteJson(
    summaryDb,
    `SELECT project_id, title, substr(preview, 1, 140) as preview, workspace_uris, last_modified_time
     FROM conversation_summaries
     WHERE project_id != '' AND project_id != 'outside-of-project' AND project_id != 'default-cli-project'
     ORDER BY last_modified_time DESC LIMIT 180;`
  );
  for (const r of rows) {
    const pid = String(r.project_id || '').trim();
    if (!pid || SYNTHETIC_AGY_PROJECT_IDS.has(pid.toLowerCase())) continue;
    let bucket = recentByProjectId.get(pid);
    if (!bucket) {
      bucket = { titles: [], dirs: [], lastActiveAt: 0 };
      recentByProjectId.set(pid, bucket);
    }
    const ts = Date.parse(r.last_modified_time || '') || 0;
    if (ts > bucket.lastActiveAt) bucket.lastActiveAt = ts;
    const t = stripNoiseWrappers(r.title || '');
    const p = stripNoiseWrappers(r.preview || '');
    if (t && !isNoisyHistoryTitle(t) && bucket.titles.length < 12 && !bucket.titles.includes(t)) bucket.titles.push(t);
    if (p && p !== t && !isNoisyHistoryTitle(p) && bucket.titles.length < 16 && !bucket.titles.includes(p)) bucket.titles.push(p);
    try {
      const uris = JSON.parse(r.workspace_uris || '[]');
      if (Array.isArray(uris)) {
        for (const u of uris) {
          const fp = fileUriToPath(u);
          if (fp && !bucket.dirs.includes(fp)) bucket.dirs.push(fp);
        }
      }
    } catch {}
  }

  // Primary authoritative source: ~/.gemini/config/projects/*.json
  const seenIds = new Set();
  if (safeStat(projectsDir)?.isDirectory()) {
    for (const fname of fs.readdirSync(projectsDir)) {
      if (!fname.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(projectsDir, fname), 'utf8'));
        if (!raw || !raw.id || raw.sidecar) continue;
        const resources = Array.isArray(raw.projectResources?.resources) ? raw.projectResources.resources : [];
        if (isSyntheticAntigravityProject(raw.id, raw.name, resources.length > 0)) continue;
        const dirs = [];
        for (const res of resources) {
          const uri = res?.folderUri || res?.gitFolder?.folderUri || '';
          const fp = fileUriToPath(uri);
          if (fp && !isEphemeralTempDir(fp, homeDir) && !dirs.includes(fp)) dirs.push(fp);
        }
        const recent = recentByProjectId.get(raw.id);
        if (!dirs.length && recent?.dirs?.length) {
          const resolvedHome = canonicalizeDir(homeDir, homeDir);
          const safeRecentDirs = recent.dirs.filter(d =>
            !isEphemeralTempDir(d, homeDir) && canonicalizeDir(d, homeDir) !== resolvedHome
          );
          dirs.push(...safeRecentDirs);
        }
        if (!dirs.length) continue;
        seenIds.add(raw.id);
        out.push({
          projectId: String(raw.id),
          name: String(raw.name || path.basename(dirs[0])).trim(),
          dirs,
          recentTitles: recent?.titles || [],
          lastActiveAt: recent?.lastActiveAt || 0
        });
      } catch {}
    }
  }

  // Fallback for any project seen only in conversation_summaries.db
  for (const [pid, bucket] of recentByProjectId.entries()) {
    if (seenIds.has(pid) || isSyntheticAntigravityProject(pid, '', false) || !bucket.dirs.length) continue;
    const resolvedHome = canonicalizeDir(homeDir, homeDir);
    const safeDirs = bucket.dirs.filter(d => !isEphemeralTempDir(d, homeDir) && canonicalizeDir(d, homeDir) !== resolvedHome);
    if (!safeDirs.length) continue;
    out.push({
      projectId: pid,
      name: path.basename(safeDirs[0]),
      dirs: safeDirs,
      recentTitles: bucket.titles,
      lastActiveAt: bucket.lastActiveAt
    });
  }

  return out;
}

function readCodexProjects(agent) {
  if (!agent?.codexHome) return [];
  const dbPath = path.join(agent.codexHome, 'state_5.sqlite');
  if (!safeStat(dbPath)?.isFile()) return [];

  const projRows = runSqliteJson(
    dbPath,
    `SELECT p.id, p.name, p.updated_at_ms, pr.path
     FROM projects p
     LEFT JOIN project_roots pr ON p.id = pr.project_id
     ORDER BY p.position ASC, pr.position ASC;`
  );
  if (!projRows.length) return [];

  const threadRows = runSqliteJson(
    dbPath,
    `SELECT cwd, title, updated_at
     FROM threads
     WHERE archived = 0 AND (source = 'vscode' OR source = 'exec')
     ORDER BY updated_at DESC LIMIT 80;`
  );
  const titlesByCwd = new Map();
  for (const tr of threadRows) {
    const cwd = String(tr.cwd || '').trim();
    const title = stripNoiseWrappers(tr.title || '').slice(0, 120);
    if (!cwd || !title || isNoisyHistoryTitle(title)) continue;
    const arr = titlesByCwd.get(cwd) || [];
    if (arr.length < 8 && !arr.includes(title)) arr.push(title);
    titlesByCwd.set(cwd, arr);
  }

  const byId = new Map();
  for (const r of projRows) {
    if (!r.id) continue;
    let entry = byId.get(r.id);
    if (!entry) {
      entry = {
        projectId: String(r.id),
        name: String(r.name || '').trim(),
        dirs: [],
        recentTitles: [],
        lastActiveAt: Number(r.updated_at_ms) || 0
      };
      byId.set(r.id, entry);
    }
    if (r.path && !entry.dirs.includes(r.path)) {
      entry.dirs.push(r.path);
      const tList = titlesByCwd.get(r.path) || [];
      for (const t of tList) {
        if (!entry.recentTitles.includes(t)) entry.recentTitles.push(t);
      }
    }
  }

  return Array.from(byId.values()).filter(e => e.dirs.length > 0);
}

function readDshWorkspaces({ homeDir = os.homedir() } = {}) {
  const wsPath = path.join(homeDir, '.dsh', 'storages', 'workspace.json');
  if (!safeStat(wsPath)?.isFile()) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
    const table = parsed?.tables?.workspaces || {};
    const out = [];
    for (const [wid, ws] of Object.entries(table)) {
      if (!ws || !ws.path) continue;
      if (ws.title === 'default-workspace') continue;
      out.push({
        workspaceId: wid,
        title: String(ws.title || path.basename(ws.path)).trim(),
        dir: String(ws.path),
        lastActiveAt: Date.parse(ws.updatedAt || ws.createdAt || '') || 0
      });
    }
    return out;
  } catch {
    return [];
  }
}

function readClaudeProjects({ homeDir = os.homedir() } = {}) {
  const byDir = new Map();
  const isScratch = d => !d || d.includes('Claude/scratch-workspaces') || d.includes('Claude/local-agent-mode-sessions');

  const upsert = (dir, { title = '', recentTitle = '', ts = 0 } = {}) => {
    const expanded = expandHome(dir, homeDir);
    if (!expanded || expanded === '/' || expanded === homeDir || isScratch(expanded) || isEphemeralTempDir(expanded, homeDir)) return;
    if (!safeStat(expanded)?.isDirectory()) return;
    let rec = byDir.get(expanded);
    if (!rec) {
      rec = {
        dir: expanded,
        title: title || path.basename(expanded),
        recentTitles: [],
        lastActiveAt: 0,
        sessionCount: 0
      };
      byDir.set(expanded, rec);
    }
    rec.sessionCount += 1;
    if (recentTitle && !isNoisyHistoryTitle(recentTitle) && !rec.recentTitles.includes(recentTitle) && rec.recentTitles.length < 10) {
      rec.recentTitles.push(recentTitle);
    }
    if (ts > rec.lastActiveAt) rec.lastActiveAt = ts;
  };

  const claudeJsonPath = path.join(homeDir, '.claude.json');
  if (safeStat(claudeJsonPath)?.isFile()) {
    try {
      const j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
      if (j && j.projects && typeof j.projects === 'object') {
        for (const [projPath, meta] of Object.entries(j.projects)) {
          const hist = Array.isArray(meta?.history) ? meta.history : [];
          const lastHist = hist[hist.length - 1];
          const recentTitle = typeof lastHist === 'string' ? lastHist : (lastHist?.display || '');
          upsert(projPath, { recentTitle: String(recentTitle || '').slice(0, 60), ts: Number(meta?.lastUpdated) || 0 });
        }
      }
    } catch {}
  }

  const claudeProjectsDir = path.join(homeDir, '.claude', 'projects');
  if (safeStat(claudeProjectsDir)?.isDirectory()) {
    try {
      for (const folder of fs.readdirSync(claudeProjectsDir)) {
        if (folder.includes('claude-scratch-workspaces')) continue;
        const pDir = path.join(claudeProjectsDir, folder);
        if (!safeStat(pDir)?.isDirectory()) continue;
        const files = fs.readdirSync(pDir).filter(f => f.endsWith('.jsonl')).slice(0, 15);
        for (const f of files) {
          const full = path.join(pDir, f);
          const st = safeStat(full);
          if (!st?.isFile()) continue;
          try {
            const head = fs.readFileSync(full, 'utf8').slice(0, 4096);
            for (const line of head.split('\n')) {
              if (!line.trim()) continue;
              const ev = JSON.parse(line);
              if (ev.cwd) {
                upsert(ev.cwd, { ts: st.mtimeMs });
                break;
              }
            }
          } catch {}
        }
      }
    } catch {}
  }

  const hubClaudeIdx = path.resolve(homeDir) === path.resolve(os.homedir())
    ? path.join(__dirname, 'data', 'claude-sessions.json')
    : path.join(homeDir, '.claude', 'coagents-claude-sessions.json');
  if (safeStat(hubClaudeIdx)?.isFile()) {
    try {
      const idx = JSON.parse(fs.readFileSync(hubClaudeIdx, 'utf8'));
      for (const s of Object.values(idx?.sessions || {})) {
        if (s?.dir) {
          upsert(s.dir, {
            recentTitle: s.title || '',
            ts: Date.parse(s.updatedAt || s.createdAt || '') || 0
          });
        }
      }
    } catch {}
  }

  return Array.from(byDir.values());
}

function extractWorkspaceDocHints(dir) {
  if (!dir || !safeStat(dir)?.isDirectory()) return [];
  const hints = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 40);
    for (const ent of entries) {
      const n = ent.name;
      if (!n || n.startsWith('.') || n === 'node_modules' || /^draft_[0-9a-f]+/i.test(n)) continue;
      if (ent.isDirectory() || /\.(md|txt)$/i.test(n)) {
        hints.push(n.replace(/\.(md|txt)$/i, ''));
      }
    }
    for (const docFile of ['README.md', 'AGENTS.md']) {
      const fp = path.join(dir, docFile);
      if (safeStat(fp)?.isFile()) {
        const snippet = fs.readFileSync(fp, 'utf8').slice(0, 600);
        const firstLines = snippet.split('\n').slice(0, 8).join(' ').replace(/[#*`>]/g, ' ');
        if (firstLines.trim()) hints.push(firstLines.trim().slice(0, 240));
      }
    }
  } catch {}
  return hints;
}

let cachedCatalog = { ts: 0, key: '', projects: [] };

function discoverProjects({
  config = {},
  customAliases = {},
  force = false,
  homeDir = os.homedir(),
  deps = null
} = {}) {
  const cacheKey = JSON.stringify({
    a: (config.agents || []).map(x => `${x.id}:${x.brainDir || x.codexHome || ''}`),
    r: config.projectRoutes || null,
    c: customAliases || null,
    h: homeDir
  });
  if (!force && !deps && cachedCatalog.key === cacheKey && Date.now() - cachedCatalog.ts < 30000) {
    return cachedCatalog.projects;
  }

  const byCanonicalDir = new Map();

  function upsertProject({ rawDir, extraDirs = [], name, source, agentId, agentRef, recentTitles = [], lastActiveAt = 0 }) {
    if (!rawDir) return null;
    const expanded = expandHome(rawDir, homeDir);
    const canonical = canonicalizeDir(rawDir, homeDir);
    if (!canonical || canonical === '/' || canonical === homeDir) return null;

    const allCandidateDirs = [rawDir, ...extraDirs].filter(Boolean);
    const allCanonicals = Array.from(new Set(allCandidateDirs.map(d => canonicalizeDir(d, homeDir)).filter(Boolean)));

    // Prefer user-facing path (e.g. ~/Desktop/Data and dashboard) over symlink target if it lives under Desktop
    const preferredDisplayDir = (expanded.startsWith(path.join(homeDir, 'Desktop') + path.sep) && safeStat(expanded)?.isDirectory())
      ? expanded
      : (safeStat(canonical)?.isDirectory() ? canonical : expanded);

    let rec = null;
    for (const c of allCanonicals) {
      if (byCanonicalDir.has(c)) {
        rec = byCanonicalDir.get(c);
        break;
      }
    }
    if (!rec) {
      const baseName = path.basename(preferredDisplayDir);
      rec = {
        key: normalizeKey(name || baseName),
        name: String(name || baseName).trim(),
        dir: preferredDisplayDir,
        canonicalDir: canonical,
        dirs: [],
        aliases: [],
        agentRefs: {},
        recentTitles: [],
        docHints: [],
        sources: [],
        lastActiveAt: 0
      };
    }
    for (const c of allCanonicals) {
      byCanonicalDir.set(c, rec);
    }

    // Antigravity explicit project name is highest priority for display name
    if (source === 'antigravity' && name) {
      rec.name = String(name).trim();
      rec.key = normalizeKey(rec.name);
    }
    if (preferredDisplayDir.startsWith(path.join(homeDir, 'Desktop') + path.sep) && !rec.dir.startsWith(path.join(homeDir, 'Desktop') + path.sep)) {
      rec.dir = preferredDisplayDir;
    }

    const addUnique = (arr, val) => {
      const s = String(val || '').trim();
      if (s && !arr.includes(s)) arr.push(s);
    };

    addUnique(rec.dirs, expanded);
    addUnique(rec.dirs, canonical);
    addUnique(rec.aliases, name);
    addUnique(rec.aliases, path.basename(expanded));
    addUnique(rec.aliases, path.basename(canonical));
    addUnique(rec.sources, source);

    if (agentId && agentRef) {
      const prev = rec.agentRefs[agentId];
      const nextActiveAt = Math.max(Number(prev?.lastActiveAt) || 0, Number(agentRef.lastActiveAt) || 0, Number(lastActiveAt) || 0);
      if (!prev) {
        rec.agentRefs[agentId] = { ...agentRef, lastActiveAt: nextActiveAt };
      } else {
        rec.agentRefs[agentId] = {
          ...prev,
          ...agentRef,
          lastActiveAt: nextActiveAt,
          dirs: Array.from(new Set([...(prev.dirs || []), ...(agentRef.dirs || [])]))
        };
      }
    }

    for (const t of recentTitles) {
      if (rec.recentTitles.length < 18) addUnique(rec.recentTitles, t);
    }
    if (lastActiveAt > rec.lastActiveAt) rec.lastActiveAt = lastActiveAt;
    return rec;
  }

  const agents = Array.isArray(config.agents) ? config.agents : [];

  // 1. Antigravity projects
  const agyAgent = agents.find(a => a && a.type === 'antigravity' && a.enabled !== false);
  const agyProjects = deps?.readAntigravityProjects
    ? deps.readAntigravityProjects(agyAgent)
    : readAntigravityProjects({ homeDir, brainDir: agyAgent?.brainDir || '' });
  const resolvedHomeDir = canonicalizeDir(homeDir, homeDir);
  for (const p of agyProjects) {
    if (!p || isSyntheticAntigravityProject(p.projectId, p.name, false)) continue;
    const cleanDirs = (Array.isArray(p.dirs) ? p.dirs : []).filter(d => {
      if (!d) return false;
      if (!deps && isEphemeralTempDir(d, homeDir)) return false;
      return canonicalizeDir(d, homeDir) !== resolvedHomeDir;
    });
    if (!cleanDirs.length) continue;
    const primary = cleanDirs.find(d => safeStat(d)?.isDirectory()) || cleanDirs[0];
    const rec = upsertProject({
      rawDir: primary,
      extraDirs: cleanDirs,
      name: p.name,
      source: 'antigravity',
      agentId: agyAgent?.id || 'antigravity',
      agentRef: { projectId: p.projectId, name: p.name, dirs: cleanDirs },
      recentTitles: p.recentTitles,
      lastActiveAt: p.lastActiveAt
    });
    if (rec) {
      for (const extraDir of cleanDirs) {
        if (!rec.dirs.includes(extraDir)) rec.dirs.push(extraDir);
      }
    }
  }

  // 2. Codex & Codex Worker projects
  for (const a of agents) {
    if (!a || a.enabled === false || a.type !== 'codex') continue;
    const codexProjs = deps?.readCodexProjects ? deps.readCodexProjects(a) : readCodexProjects(a);
    for (const p of codexProjs) {
      const primary = p.dirs.find(d => !d.includes('CodexWorker-Isolated') && safeStat(d)?.isDirectory())
        || p.dirs.find(d => safeStat(d)?.isDirectory())
        || p.dirs[0];
      upsertProject({
        rawDir: primary,
        extraDirs: p.dirs,
        name: p.name,
        source: a.id,
        agentId: a.id,
        agentRef: { projectId: p.projectId, name: p.name, dirs: p.dirs },
        recentTitles: p.recentTitles,
        lastActiveAt: p.lastActiveAt
      });
    }
  }

  // 3. DeepSeek Harness workspaces
  const dshAgent = agents.find(a => a && a.type === 'dsh' && a.enabled !== false);
  const dshWorkspaces = deps?.readDshWorkspaces ? deps.readDshWorkspaces(dshAgent) : readDshWorkspaces({ homeDir });
  for (const ws of dshWorkspaces) {
    upsertProject({
      rawDir: ws.dir,
      name: ws.title,
      source: 'dsh',
      agentId: dshAgent?.id || 'dsh',
      agentRef: { workspaceId: ws.workspaceId, title: ws.title, dir: ws.dir, dirs: [ws.dir], lastActiveAt: ws.lastActiveAt },
      lastActiveAt: ws.lastActiveAt
    });
  }

  // 3.5 Claude Code projects & local transcripts
  const claudeAgent = agents.find(a => a && a.type === 'claude-code' && a.enabled !== false);
  const claudeProjects = deps
    ? (deps.readClaudeProjects ? deps.readClaudeProjects(claudeAgent) : [])
    : readClaudeProjects({ homeDir });
  for (const cp of claudeProjects) {
    upsertProject({
      rawDir: cp.dir,
      name: cp.title,
      source: claudeAgent?.id || 'claude-code',
      agentId: claudeAgent?.id || 'claude-code',
      agentRef: { name: cp.title, dir: cp.dir, dirs: [cp.dir], sessionCount: cp.sessionCount, lastActiveAt: cp.lastActiveAt },
      recentTitles: cp.recentTitles,
      lastActiveAt: cp.lastActiveAt
    });
  }

  // 4. Optional explicit projectRoutes in hub/config.json
  const configRoutes = Array.isArray(config.projectRoutes) ? config.projectRoutes : [];
  for (const r of configRoutes) {
    if (!r || !r.dir) continue;
    const rec = upsertProject({
      rawDir: r.dir,
      name: r.name || path.basename(r.dir),
      source: 'config',
      agentId: r.antigravityProjectId ? 'antigravity' : '',
      agentRef: r.antigravityProjectId ? { projectId: r.antigravityProjectId, name: r.name || path.basename(r.dir), dirs: [expandHome(r.dir, homeDir)] } : null
    });
    if (rec && Array.isArray(r.aliases)) {
      for (const al of r.aliases) {
        const s = String(al || '').trim();
        if (s && !rec.aliases.includes(s)) rec.aliases.push(s);
      }
    }
  }

  // 5. Enrich with workspace hints, builtin bilingual synonyms, and user custom aliases
  const list = Array.from(new Set(byCanonicalDir.values()));
  const readHints = deps?.extractWorkspaceDocHints || extractWorkspaceDocHints;
  for (const rec of list) {
    rec.docHints = readHints(rec.dir);

    // Apply builtin bilingual domain synonyms when project name matches stem
    const namesToCheck = [rec.name, path.basename(rec.dir), ...rec.aliases];
    for (const rule of BUILTIN_STEM_SYNONYMS) {
      if (namesToCheck.some(n => rule.match.test(String(n || '')))) {
        for (const syn of rule.aliases) {
          if (!rec.aliases.includes(syn)) rec.aliases.push(syn);
        }
      }
    }

    // Merge persisted user custom aliases (keyed by project key, name, or canonicalDir)
    if (customAliases && typeof customAliases === 'object') {
      const candidateKeys = [rec.key, rec.name, rec.name.toLowerCase(), rec.dir, rec.canonicalDir];
      for (const ck of candidateKeys) {
        const extras = customAliases[ck];
        if (!Array.isArray(extras)) continue;
        for (const al of extras) {
          const s = String(al || '').trim();
          if (s && !rec.aliases.includes(s)) rec.aliases.push(s);
        }
      }
    }

    // Deduplicate aliases case-insensitively while preserving display casing
    const seenLow = new Set();
    rec.aliases = rec.aliases.filter(a => {
      const low = String(a || '').trim().toLowerCase();
      if (!low || seenLow.has(low)) return false;
      seenLow.add(low);
      return true;
    });
  }

  // Sort: Antigravity-backed & recently active projects first
  list.sort((a, b) => {
    const aHasAg = a.agentRefs.antigravity ? 1 : 0;
    const bHasAg = b.agentRefs.antigravity ? 1 : 0;
    if (aHasAg !== bHasAg) return bHasAg - aHasAg;
    return (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || a.name.localeCompare(b.name, 'zh-CN');
  });

  if (!deps) {
    cachedCatalog = { ts: Date.now(), key: cacheKey, projects: list };
  }
  return list;
}

/**
 * Find a project by explicit name, alias, key, projectId, or directory path.
 */
function normalizeLooseIdentifier(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\s/\\_-]+/g, ' ')
    .trim();
}

function findProjectByIdentifier(identifier, projects = [], homeDir = os.homedir()) {
  const raw = String(identifier || '').trim().replace(/^[「『"'《【\[]+|[」』"'》】\]]+$/g, '').trim();
  if (!raw || !projects.length) return null;
  const low = raw.toLowerCase();
  const keyLow = normalizeKey(raw);
  const looseLow = normalizeLooseIdentifier(raw);

  // 1. Exact ID / key / name / path match (including `_` / `-` / space equivalence)
  const looksLikePath = raw.startsWith('/') || raw.startsWith('~/') || raw === '~';
  const canonTarget = looksLikePath ? canonicalizeDir(raw, homeDir) : '';

  for (const p of projects) {
    if (canonTarget && (p.canonicalDir === canonTarget || (p.dirs || []).some(d => canonicalizeDir(d, homeDir) === canonTarget))) {
      return p;
    }
    if (p.key === keyLow || p.name.toLowerCase() === low || (looseLow && normalizeLooseIdentifier(p.name) === looseLow)) {
      return p;
    }
    for (const ref of Object.values(p.agentRefs || {})) {
      if (ref?.projectId && ref.projectId.toLowerCase() === low) return p;
      if (ref?.workspaceId && ref.workspaceId.toLowerCase() === low) return p;
    }
  }

  // 2. Exact alias match (including `_` / `-` / space equivalence)
  for (const p of projects) {
    if ((p.aliases || []).some(a => a.toLowerCase() === low || (looseLow && normalizeLooseIdentifier(a) === looseLow))) {
      return p;
    }
  }

  // 3. Partial prefix / substring match when unique (min 2 chars)
  if (low.length >= 2) {
    const partials = projects.filter(p =>
      p.name.toLowerCase().includes(low)
      || (looseLow.length >= 2 && normalizeLooseIdentifier(p.name).includes(looseLow))
      || p.key.includes(keyLow)
      || (p.aliases || []).some(a => {
        const al = a.toLowerCase();
        const alLoose = normalizeLooseIdentifier(a);
        return al.includes(low)
          || (al.length >= 2 && low.includes(al))
          || (looseLow.length >= 2 && (alLoose.includes(looseLow) || (alLoose.length >= 2 && looseLow.includes(alLoose))));
      })
    );
    if (partials.length === 1) return partials[0];
  }

  return null;
}

/**
 * Extract explicit project directive from user text:
 *  - `#interview 总结数据反馈`
 *  - `[Interview] 总结数据反馈` / `【约面】总结数据反馈`
 *  - `/p interview 总结数据反馈` / `project:interview ...`
 *  - `帮我在 interview 项目里总结数据反馈` / `去 Mapping 项目查一下...`
 */
function extractExplicitProjectDirective(rawText, projects = [], homeDir = os.homedir()) {
  const text = String(rawText || '').trim();
  if (!text || !projects.length) return null;

  // Pattern 1: `#proj rest` / `[proj] rest` / `【proj】 rest` / `/p proj rest` / `project:proj rest`
  const prefixPatterns = [
    /^#([a-zA-Z0-9_.\-\u4e00-\u9fa5]+)(?:[\s:：,，]+([\s\S]*))?$/,
    /^[\[【]([^\]】]{1,36})[\]】]\s*([\s\S]*)$/,
    /^\/p(?:roject)?\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+([\s\S]+))?$/i,
    /^(?:project|proj|项目)\s*[:：=]\s*(?:"([^"]+)"|'([^']+)'|([^\s,，:：]+))(?:[\s,，:：]+([\s\S]*))?$/i
  ];

  for (let idx = 0; idx < prefixPatterns.length; idx++) {
    const m = text.match(prefixPatterns[idx]);
    if (!m) continue;
    let token = '';
    let rest = '';
    if (idx <= 1) {
      token = m[1];
      rest = (m[2] || '').trim();
    } else {
      token = m[1] || m[2] || m[3] || '';
      rest = (m[4] || '').trim();
    }
    const hit = findProjectByIdentifier(token, projects, homeDir);
    if (hit) {
      return {
        project: hit,
        matchedToken: token,
        cleanedPrompt: rest || text,
        isSwitchOnly: !rest
      };
    }
  }

  // Pattern 2: Natural language explicit project assignment ("在 interview 项目里...", "在我们的Talent Leads项目会话中...")
  const nlRe = /(?:在|到|去|切到|切换到|路由到|进入)\s*(?:我们的|咱们的|我的|你们的|这个|那个|该|对应|本机|本地)?\s*[「『"'《【]?\s*([a-zA-Z0-9_.\-\u4e00-\u9fa5 ]{1,28}?)\s*[」』"'》】]?\s*(?:项目会话|项目群|项目目录|项目工程|项目仓库|项目|工程|工作区|workspace|目录|仓库)/i;
  const nlMatch = text.match(nlRe);
  if (nlMatch && nlMatch[1]) {
    const candidateToken = nlMatch[1].trim().replace(/^(?:我们的|咱们的|我的|你们的|这个|那个|该|对应|本机|本地)\s*/, '').trim();
    const hit = findProjectByIdentifier(candidateToken, projects, homeDir);
    if (hit) {
      return {
        project: hit,
        matchedToken: candidateToken,
        cleanedPrompt: text,
        isSwitchOnly: false
      };
    }
  }

  return null;
}

/**
 * Score a piece of text against all discovered projects using:
 *  - Exact project name & alias matching (with generic-word guard)
 *  - IDF-weighted overlap against recent conversation titles & workspace doc hints
 */
const CASUAL_CONTEXT_WEAK_ALIASES = new Set(['取数', '工作台', '中枢', '看板']);
// Mechanics shared by both Mapping and Talent_Leads (e.g. ATS dedup "撞库" & "人才库"):
// boost when paired with domain cues, never hijack a dedicated Talent_Leads group on their own.
const SHARED_CROSS_PROJECT_ALIASES = new Set(['撞库', '人才库']);

const TECH_MAPPING_COMPOUND_RE = /(?:field|column|schema|key|enum|header|import|excel|csv|json|value|type|字段|表头|列名|枚举|英文|导入)[\s_-]*mapping(?=$|[^a-z0-9_])/gi;
const NEGATION_PREFIX_SRC = '(?:不涉及|不牵扯|无关|不用|不使用|不走|不含|不包括|排除|无需|不需要|区别于|而非|而不是|非|不是)';

function stripNegatedAndTechnicalMentions(text, projects = []) {
  let out = String(text || '').replace(TECH_MAPPING_COMPOUND_RE, ' ');
  const terms = [];
  for (const p of projects) {
    if (p?.name) terms.push(String(p.name).trim());
    for (const al of (p?.aliases || [])) {
      if (al) terms.push(String(al).trim());
    }
  }
  const uniqueTerms = Array.from(new Set(terms.map(t => t.toLowerCase()).filter(t => t.length >= 2)))
    .sort((a, b) => b.length - a.length);
  for (const term of uniqueTerms) {
    const isAscii = /^[a-z0-9_.\-\s]+$/i.test(term);
    const bodyPat = isAscii
      ? term.split(/[\s_-]+/).filter(Boolean).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]+')
      : term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tailGuard = isAscii ? '(?=$|[^a-z0-9_])' : '';
    const negRe = new RegExp(`${NEGATION_PREFIX_SRC}\\s*[「『"'《【\\[]?\\s*${bodyPat}\\s*[」』"'》】\\]]?${tailGuard}`, 'gi');
    out = out.replace(negRe, ' ');
  }
  return out;
}

function scoreTextAgainstProjects(rawText, projects = [], { mode = 'prompt' } = {}) {
  const cleanedSource = mode === 'group_context'
    ? String(rawText || '').replace(BOT_SYSTEM_NOISE_RE, ' ')
    : String(rawText || '');
  const rawNorm = normalizeLookupText(stripNoiseWrappers(cleanedSource));
  if (!rawNorm || !projects.length) return [];
  const text = normalizeLookupText(stripNegatedAndTechnicalMentions(rawNorm, projects));
  if (!text) return [];

  const queryTokens = extractTokens(text);
  const queryTokenSet = new Set(queryTokens);

  // Build project semantic token profiles & document frequency (IDF)
  const docFreq = new Map();
  const projectProfiles = projects.map(p => {
    const titleTokens = new Set();
    for (const title of (p.recentTitles || [])) {
      for (const tok of extractTokens(title)) titleTokens.add(tok);
    }
    const hintTokens = new Set();
    for (const h of (p.docHints || [])) {
      for (const tok of extractTokens(h)) hintTokens.add(tok);
    }
    const union = new Set([...titleTokens, ...hintTokens]);
    for (const tok of union) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
    }
    return { project: p, titleTokens, hintTokens };
  });

  const totalProjects = Math.max(projects.length, 1);
  const scored = [];

  for (const { project: p, titleTokens, hintTokens } of projectProfiles) {
    let score = 0;
    const matchedTerms = [];
    const seenReasons = new Set();
    const addHit = (pts, label) => {
      score += pts;
      if (label && !seenReasons.has(label)) {
        seenReasons.add(label);
        matchedTerms.push(label);
      }
    };

    const nameLow = p.name.toLowerCase();
    const baseLow = path.basename(p.dir).toLowerCase();
    const isGenericName = GENERIC_PROJECT_NAMES.has(nameLow) || (nameLow.length <= 2 && /^[\u4e00-\u9fa5]{1,2}$/.test(nameLow));

    // 1. Direct project name / directory name match
    if (termMatchesText(text, nameLow)) {
      if (isGenericName && mode === 'prompt') {
        // Generic folder names like "数据" should NOT hijack "约面skill的数据反馈"
        addHit(18, `弱命中名称「${p.name}」`);
      } else if (isGenericName && mode === 'group_name') {
        addHit(72, `群名命中「${p.name}」`);
      } else {
        addHit(nameLow.length >= 4 ? 110 : 88, `名称「${p.name}」`);
      }
    } else if (baseLow !== nameLow && termMatchesText(text, baseLow)) {
      const baseGeneric = GENERIC_PROJECT_NAMES.has(baseLow);
      addHit(baseGeneric && mode === 'prompt' ? 18 : 95, `目录「${path.basename(p.dir)}」`);
    }

    // 2. Alias match (longest & most specific aliases score highest)
    const sortedAliases = (p.aliases || [])
      .map(a => String(a || '').trim())
      .filter(a => a && a.toLowerCase() !== nameLow && a.toLowerCase() !== baseLow)
      .sort((a, b) => b.length - a.length);

    let aliasBonusCap = 0;
    for (const al of sortedAliases) {
      const alLow = al.toLowerCase();
      if (!termMatchesText(text, alLow)) continue;
      const isGenericAlias = GENERIC_PROJECT_NAMES.has(alLow) || STOP_WORDS.has(alLow);
      if (isGenericAlias && (mode === 'prompt' || mode === 'group_context')) continue;
      // Casual two-word verbs like "取数" or UI words like "工作台" inside peer group chatter must not single-handedly hijack routing
      if (mode === 'group_context' && CASUAL_CONTEXT_WEAK_ALIASES.has(alLow)) {
        addHit(24, `弱上下文别名「${al}」`);
        continue;
      }
      if (SHARED_CROSS_PROJECT_ALIASES.has(alLow)) {
        addHit(38, `共享术语「${al}」`);
        continue;
      }
      // Score scaled by specificity/length
      let pts = alLow.length >= 5 ? 95 : (alLow.length >= 3 ? 82 : 68);
      if (aliasBonusCap > 0) pts = Math.round(pts * 0.35);
      if (aliasBonusCap + pts > 145) pts = Math.max(0, 145 - aliasBonusCap);
      if (pts > 0) {
        aliasBonusCap += pts;
        addHit(pts, `别名「${al}」`);
      }
    }

    // 3. IDF-weighted semantic overlap with project's real conversation history
    //    Deduplicate overlapping substrings so one matched word never double-counts!
    const rawHistoryHits = [];
    for (const tok of queryTokenSet) {
      if (!titleTokens.has(tok)) continue;
      const df = docFreq.get(tok) || 1;
      if (df > 2 && totalProjects >= 4) continue;
      const idfWeight = Math.log((totalProjects + 1) / df) + 0.4;
      const lenBoost = tok.length >= 4 ? 1.35 : (tok.length >= 3 ? 1.15 : 0.85);
      const pts = Math.round(13 * idfWeight * lenBoost);
      rawHistoryHits.push({ tok, pts });
    }
    rawHistoryHits.sort((a, b) => b.tok.length - a.tok.length || b.pts - a.pts);
    const dedupHistoryHits = [];
    for (const h of rawHistoryHits) {
      if (dedupHistoryHits.some(kept => kept.tok.includes(h.tok))) continue;
      dedupHistoryHits.push(h);
    }
    if (dedupHistoryHits.length > 0) {
      const sumPts = dedupHistoryHits.reduce((acc, x) => acc + x.pts, 0);
      // Single historical token alone is capped below direct-routing threshold unless paired with another term/alias
      const maxCap = dedupHistoryHits.length >= 2 ? 78 : 42;
      const capped = Math.min(sumPts, maxCap);
      const topToks = dedupHistoryHits.slice(0, 3).map(x => x.tok).join('/');
      addHit(capped, `历史语义「${topToks}」`);
    }

    // 4. Workspace file / README hints overlap (also substring-deduplicated)
    const rawHintHits = [];
    for (const tok of queryTokenSet) {
      if (!hintTokens.has(tok) || titleTokens.has(tok)) continue;
      const df = docFreq.get(tok) || 1;
      if (df > 2 && totalProjects >= 4) continue;
      const idfWeight = Math.log((totalProjects + 1) / df) + 0.3;
      const pts = Math.round(11 * idfWeight);
      rawHintHits.push({ tok, pts });
    }
    rawHintHits.sort((a, b) => b.tok.length - a.tok.length || b.pts - a.pts);
    const dedupHintHits = [];
    for (const h of rawHintHits) {
      if (dedupHintHits.some(kept => kept.tok.includes(h.tok))) continue;
      dedupHintHits.push(h);
    }
    if (dedupHintHits.length > 0) {
      const sumPts = dedupHintHits.reduce((acc, x) => acc + x.pts, 0);
      const capped = Math.min(sumPts, 48);
      addHit(capped, `项目文档「${dedupHintHits.slice(0, 2).map(x => x.tok).join('/')}」`);
    }

    if (score > 0) {
      scored.push({
        project: p,
        score,
        matchedTerms
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.project.lastActiveAt || 0) - (a.project.lastActiveAt || 0);
  });

  return scored;
}

function getAgentNativeProjectId(project, agentId) {
  if (!project || !agentId) return '';
  const ref = project.agentRefs?.[agentId];
  if (ref?.projectId) return ref.projectId;
  if (ref?.workspaceId) return ref.workspaceId;
  if (agentId === 'antigravity' && project.agentRefs?.antigravity?.projectId) {
    return project.agentRefs.antigravity.projectId;
  }
  return '';
}

function buildRouteResult({
  decision,
  project,
  dir,
  agentId,
  confidence,
  source,
  reason,
  cleanedPrompt,
  forceNewThread = false,
  candidates = []
}) {
  return {
    decision,
    project: project || null,
    dir: dir || project?.dir || '',
    projectName: project?.name || (dir ? path.basename(dir) : ''),
    projectKey: project?.key || '',
    agentProjectId: getAgentNativeProjectId(project, agentId),
    antigravityProjectId: project?.agentRefs?.antigravity?.projectId || '',
    confidence,
    source,
    reason,
    cleanedPrompt,
    forceNewThread,
    candidates: candidates.slice(0, 4).map(c => ({
      project: c.project,
      name: c.project.name,
      key: c.project.key,
      dir: c.project.dir,
      agentProjectId: getAgentNativeProjectId(c.project, agentId),
      score: c.score,
      matchedTerms: c.matchedTerms
    }))
  };
}

/**
 * Multi-tier smart project router for Feishu messages.
 */
function routeMessageToProject({
  text = '',
  chatType = 'p2p',
  chatName = '',
  chatDescription = '',
  groupCfg = null,
  quotedText = '',
  recentGroupMessages = [],
  groupContextText = '',
  agentId = '',
  projects = [],
  defaultWorkspace = '~',
  homeDir = os.homedir(),
  ambiguousConfirm = true
} = {}) {
  const cleanText = String(text || '').trim();
  const fallbackDir = expandHome(defaultWorkspace, homeDir) || homeDir;
  const fallbackProject = findProjectByIdentifier(fallbackDir, projects, homeDir);

  // Tier 1: Explicit project directive in user message (#proj, [proj], /p proj, "在 xxx 项目里...")
  const explicit = extractExplicitProjectDirective(cleanText, projects, homeDir);
  if (explicit && explicit.project) {
    return buildRouteResult({
      decision: 'routed',
      project: explicit.project,
      dir: explicit.project.dir,
      agentId,
      confidence: 'explicit',
      source: 'explicit_directive',
      reason: `显式指定项目「${explicit.project.name}」（${explicit.matchedToken}）`,
      cleanedPrompt: explicit.cleanedPrompt,
      forceNewThread: true,
      candidates: [{ project: explicit.project, score: 200, matchedTerms: [`显式:${explicit.matchedToken}`] }]
    });
  }

  // Evaluate prompt intent & group identity independently (decorrelated signals!)
  const promptScores = scoreTextAgainstProjects(cleanText, projects, { mode: 'prompt' });
  const promptTop = promptScores[0] || null;
  const promptSecond = promptScores[1] || null;
  const promptClearlyStrong = Boolean(
    promptTop && promptTop.score >= 82 && (!promptSecond || promptTop.score - promptSecond.score >= 22)
  );

  // Tier 2: Group explicitly bound by user (`/project <name>` or `/dir <path>`)
  if (chatType === 'group' && groupCfg && groupCfg.projectLock === 'manual') {
    const boundProj = (groupCfg.projectKey && findProjectByIdentifier(groupCfg.projectKey, projects, homeDir))
      || (groupCfg.dir && findProjectByIdentifier(groupCfg.dir, projects, homeDir));
    const boundDir = boundProj?.dir || (groupCfg.dir ? expandHome(groupCfg.dir, homeDir) : '');
    if (boundDir) {
      // Allow a VERY strong different-project prompt (e.g. exact name/alias >= 100) to override even a bound group?
      // No — manual lock stays loyal unless Tier 1 explicit directive is used!
      return buildRouteResult({
        decision: 'routed',
        project: boundProj,
        dir: boundDir,
        agentId,
        confidence: 'bound',
        source: 'group_bound',
        reason: `群固定绑定项目「${boundProj?.name || path.basename(boundDir)}」`,
        cleanedPrompt: cleanText,
        candidates: promptScores
      });
    }
  }

  // Tier 3: Group name / description semantic match (e.g. "约面skill" -> Interview!)
  const effectiveChatName = String(chatName || groupCfg?.chatName || groupCfg?.name || '').trim();
  const effectiveChatDesc = String(chatDescription || groupCfg?.chatDescription || '').trim();
  if (chatType === 'group' && (effectiveChatName || effectiveChatDesc)) {
    const groupIdentityText = [effectiveChatName, effectiveChatDesc].filter(Boolean).join(' ');
    const groupScores = scoreTextAgainstProjects(groupIdentityText, projects, { mode: 'group_name' });
    const gTop = groupScores[0] || null;
    const gSecond = groupScores[1] || null;
    const groupClearlyMatched = Boolean(
      gTop && gTop.score >= 65 && (!gSecond || gTop.score - gSecond.score >= 20)
    );

    if (groupClearlyMatched) {
      // If the user's message strongly names a DIFFERENT specific project (score >= 105 & decisive lead),
      // respect the cross-project instruction; otherwise keep the domain group's own project!
      if (
        promptTop
        && promptTop.project.canonicalDir !== gTop.project.canonicalDir
        && promptTop.score >= 105
        && (!promptSecond || promptTop.score - promptSecond.score >= 30)
      ) {
        return buildRouteResult({
          decision: 'routed',
          project: promptTop.project,
          dir: promptTop.project.dir,
          agentId,
          confidence: 'high',
          source: 'prompt_intent',
          reason: `指令明确指向「${promptTop.project.name}」（${promptTop.matchedTerms.slice(0, 2).join('、')}）`,
          cleanedPrompt: cleanText,
          forceNewThread: true,
          candidates: promptScores
        });
      }

      return buildRouteResult({
        decision: 'routed',
        project: gTop.project,
        dir: gTop.project.dir,
        agentId,
        confidence: 'high',
        source: 'group_name',
        reason: `群名「${effectiveChatName || effectiveChatDesc.slice(0, 18)}」匹配项目「${gTop.project.name}」（${gTop.matchedTerms.slice(0, 2).join('、')}）`,
        cleanedPrompt: cleanText,
        candidates: groupScores
      });
    }
  }

  // Tier 4: Prompt intent routing (for P2P chats & general multi-purpose groups like "Zhenwei的牛马们")
  if (promptTop) {
    // High confidence single winner
    if (promptClearlyStrong || (promptTop.score >= 62 && (!promptSecond || promptTop.score - promptSecond.score >= 24))) {
      return buildRouteResult({
        decision: 'routed',
        project: promptTop.project,
        dir: promptTop.project.dir,
        agentId,
        confidence: promptTop.score >= 82 ? 'high' : 'medium',
        source: 'prompt_intent',
        reason: `指令语义匹配「${promptTop.project.name}」（${promptTop.matchedTerms.slice(0, 2).join('、')}）`,
        cleanedPrompt: cleanText,
        candidates: promptScores
      });
    }

    // Genuine ambiguity: two strong competing projects with very close scores
    if (
      ambiguousConfirm
      && promptSecond
      && promptTop.score >= 62
      && promptSecond.score >= 52
      && (promptTop.score - promptSecond.score) < 22
    ) {
      return buildRouteResult({
        decision: 'ambiguous',
        project: promptTop.project,
        dir: promptTop.project.dir,
        agentId,
        confidence: 'ambiguous',
        source: 'prompt_intent',
        reason: `指令同时高度匹配多个项目（${promptTop.project.name} vs ${promptSecond.project.name}），请点选确认`,
        cleanedPrompt: cleanText,
        candidates: promptScores
      });
    }
  }

  // Tier 4.5: Quoted / referenced message intent (e.g. user replies "@AG 看下这个需求" to a Mapping message!)
  const cleanQuoted = String(quotedText || '').trim();
  if (cleanQuoted) {
    const quotedExplicit = extractExplicitProjectDirective(cleanQuoted, projects, homeDir);
    if (quotedExplicit && quotedExplicit.project) {
      return buildRouteResult({
        decision: 'routed',
        project: quotedExplicit.project,
        dir: quotedExplicit.project.dir,
        agentId,
        confidence: 'high',
        source: 'quoted_context',
        reason: `引用消息明确指向「${quotedExplicit.project.name}」（${quotedExplicit.matchedToken}）`,
        cleanedPrompt: cleanText,
        candidates: [{ project: quotedExplicit.project, score: 150, matchedTerms: [`引用:${quotedExplicit.matchedToken}`] }]
      });
    }
    const qScores = scoreTextAgainstProjects(cleanQuoted, projects, { mode: 'prompt' });
    const qTop = qScores[0] || null;
    const qSecond = qScores[1] || null;
    if (qTop && (qTop.score >= 82 || (qTop.score >= 62 && (!qSecond || qTop.score - qSecond.score >= 18)))) {
      return buildRouteResult({
        decision: 'routed',
        project: qTop.project,
        dir: qTop.project.dir,
        agentId,
        confidence: qTop.score >= 82 ? 'high' : 'medium',
        source: 'quoted_context',
        reason: `引用消息语义匹配「${qTop.project.name}」（${qTop.matchedTerms.slice(0, 2).join('、')}）`,
        cleanedPrompt: cleanText,
        candidates: qScores
      });
    }
  }

  // Tier 5: Recent group context (check newest individual messages first so a recent topic beats stale chatter!)
  if (chatType === 'group') {
    const msgList = Array.isArray(recentGroupMessages)
      ? recentGroupMessages.filter(m => m && !isBotSystemNoiseMessage(m))
      : [];
    for (let i = msgList.length - 1; i >= Math.max(0, msgList.length - 3); i--) {
      const mScores = scoreTextAgainstProjects(msgList[i], projects, { mode: 'group_context' });
      const mTop = mScores[0] || null;
      const mSecond = mScores[1] || null;
      if (mTop && (mTop.score >= 72 || (mTop.score >= 62 && (!mSecond || mTop.score - mSecond.score >= 18)))) {
        return buildRouteResult({
          decision: 'routed',
          project: mTop.project,
          dir: mTop.project.dir,
          agentId,
          confidence: mTop.score >= 82 ? 'high' : 'medium',
          source: 'group_context',
          reason: `结合群聊近期任务上下文匹配「${mTop.project.name}」（${mTop.matchedTerms.slice(0, 2).join('、')}）`,
          cleanedPrompt: cleanText,
          candidates: mScores
        });
      }
    }
    if (groupContextText && !isBotSystemNoiseMessage(groupContextText)) {
      const ctxScores = scoreTextAgainstProjects(groupContextText, projects, { mode: 'group_context' });
      const cTop = ctxScores[0] || null;
      const cSecond = ctxScores[1] || null;
      if (cTop && cTop.score >= 62 && (!cSecond || cTop.score - cSecond.score >= 20)) {
        return buildRouteResult({
          decision: 'routed',
          project: cTop.project,
          dir: cTop.project.dir,
          agentId,
          confidence: 'medium',
          source: 'group_context',
          reason: `结合群聊近期上下文匹配「${cTop.project.name}」（${cTop.matchedTerms.slice(0, 2).join('、')}）`,
          cleanedPrompt: cleanText,
          candidates: ctxScores
        });
      }
    }
  }

  // Tier 6: Legacy group dir (if configured previously via `/g --dir` or `/dir`) or Hub defaultWorkspace
  if (chatType === 'group' && groupCfg?.dir) {
    const cfgDir = expandHome(groupCfg.dir, homeDir);
    const cfgProj = findProjectByIdentifier(cfgDir, projects, homeDir);
    return buildRouteResult({
      decision: 'default',
      project: cfgProj,
      dir: cfgProj?.dir || cfgDir,
      agentId,
      confidence: 'fallback',
      source: 'default_workspace',
      reason: `使用本群默认工作区「${cfgProj?.name || path.basename(cfgDir)}」`,
      cleanedPrompt: cleanText,
      candidates: promptScores
    });
  }

  return buildRouteResult({
    decision: 'default',
    project: fallbackProject,
    dir: fallbackProject?.dir || fallbackDir,
    agentId,
    confidence: 'fallback',
    source: 'default_workspace',
    reason: `未检测到特定项目切换信号，使用默认工作区「${fallbackProject?.name || path.basename(fallbackDir)}」`,
    cleanedPrompt: cleanText,
    candidates: promptScores
  });
}

function computeProjectAgentAffinities(project, candidateAgentIds = [], nowOrOpts = Date.now()) {
  const isObj = nowOrOpts && typeof nowOrOpts === 'object';
  const nowMs = isObj ? (Number(nowOrOpts.nowMs) || Date.now()) : (Number(nowOrOpts) || Date.now());
  const existingThreads = isObj && Array.isArray(nowOrOpts.existingThreads) ? nowOrOpts.existingThreads : [];
  const homeDir = (isObj && nowOrOpts.homeDir) || os.homedir();

  const refs = (project && project.agentRefs && typeof project.agentRefs === 'object')
    ? project.agentRefs
    : {};
  const projCanon = project?.dir ? canonicalizeDir(project.dir, homeDir) : '';

  // Count recent live threads per agent in this project directory
  const threadStats = new Map();
  if (projCanon && existingThreads.length) {
    for (const t of existingThreads) {
      if (!t || !t.dir || t.dir === '~') continue;
      if (canonicalizeDir(t.dir, homeDir) !== projCanon) continue;
      const ts = Date.parse(t.updatedAt || '') || 0;
      for (const aid of (t.agentIds || [])) {
        const cur = threadStats.get(aid) || { count: 0, lastTs: 0 };
        cur.count += 1;
        if (ts > cur.lastTs) cur.lastTs = ts;
        threadStats.set(aid, cur);
      }
    }
  }

  const list = candidateAgentIds.map(agentId => {
    const ref = refs[agentId] || null;
    const tStat = threadStats.get(agentId) || null;
    if (!ref && !tStat) {
      return { agentId, hasProject: false, sessionCount: 0, lastActiveAt: 0, affinityScore: 0 };
    }
    let score = 45;
    const lastTs = Math.max(Number(ref?.lastActiveAt) || 0, tStat?.lastTs || 0);
    if (lastTs > 0) {
      const ageHours = Math.max(0, (nowMs - lastTs) / (3600 * 1000));
      if (ageHours <= 6) score += 40;
      else if (ageHours <= 24) score += 32;
      else if (ageHours <= 24 * 7) score += 20;
      else if (ageHours <= 24 * 30) score += 8;
    }
    if (ref?.projectId || ref?.workspaceId) score += 8;
    const sessionCount = Math.max(Number(ref?.sessionCount) || 0, tStat?.count || 0);
    if (sessionCount > 0) {
      score += Math.min(12, sessionCount * 3);
    }
    return {
      agentId,
      hasProject: true,
      projectId: ref?.projectId || ref?.workspaceId || '',
      sessionCount,
      lastActiveAt: lastTs,
      affinityScore: Math.min(100, score)
    };
  });

  list.sort((a, b) => b.affinityScore - a.affinityScore || b.lastActiveAt - a.lastActiveAt);
  return list;
}

module.exports = {
  BUILTIN_STEM_SYNONYMS,
  GENERIC_PROJECT_NAMES,
  SYNTHETIC_AGY_PROJECT_IDS,
  isEphemeralTempDir,
  isSyntheticAntigravityProject,
  expandHome,
  fileUriToPath,
  canonicalizeDir,
  normalizeKey,
  extractTokens,
  readAntigravityProjects,
  readCodexProjects,
  readDshWorkspaces,
  readClaudeProjects,
  discoverProjects,
  findProjectByIdentifier,
  extractExplicitProjectDirective,
  isBotSystemNoiseMessage,
  scoreTextAgainstProjects,
  routeMessageToProject,
  getAgentNativeProjectId,
  computeProjectAgentAffinities
};
