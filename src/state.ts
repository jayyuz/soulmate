/**
 * 💾 状态管理 (State)
 *
 * 负责状态的加载、保存、初始化、日内标记重置。
 * 状态以 JSON 形式持久化到 memory/soulmate-state.json。
 */

import * as fs from 'fs';
import * as path from 'path';

import type {
  SoulmateState,
  VitalNeeds,
  EmotionalState,
  TodayFlags,
  RelationshipLevel,
  SleepRhythmData,
} from './types';
import { createDefaultEmotion } from './emotion';
import { calculateLevel } from './personas';
import { createDefaultRhythm } from './sleep-rhythm';

// ============================================
// 常量
// ============================================

const STATE_FILE = 'soulmate-state.json';

// ============================================
// 工具
// ============================================

export function getTodayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ============================================
// 默认值工厂
// ============================================

function createDefaultVitals(): VitalNeeds {
  return {
    hunger: 20,
    energy: 80,
    boredom: 30,
    loneliness: 40,
  };
}

function createDefaultTodayFlags(): TodayFlags {
  return {
    date: getTodayStr(),
    saidMorning: false,
    saidNight: false,
    complainedHungry: 0,
    proactiveCount: 0,
    mealsHad: 0,
  };
}

function createInitialState(): SoulmateState {
  const now = Date.now();
  return {
    // 基本信息
    createdAt: now,
    lastInteraction: now,

    // 关系数据
    intimacy: 0,
    level: 1,
    streak: 0,
    totalDays: 0,

    // 人格系统
    currentPersona: 'gentle',
    unlockedPersonas: ['gentle'],

    // 成就系统
    achievements: [],

    // 统计
    totalMessages: 0,
    totalDateEvents: 0,
    longestConversation: 0,

    // 自定义
    petName: '宝贝',
    yourName: '亲爱的',

    // 生理系统
    vitals: createDefaultVitals(),
    lastVitalUpdate: now,
    isSleeping: false,
    lastMealAt: now,

    // 情绪系统
    emotion: createDefaultEmotion(),
    moodHistory: [],

    // 日内标记
    todayFlags: createDefaultTodayFlags(),

    // 记忆
    recentTopics: [],
    userPreferences: {},

    // 作息学习
    sleepRhythm: createDefaultRhythm(),
  };
}

// ============================================
// 加载 & 保存
// ============================================

export function loadState(workspaceDir: string): SoulmateState {
  const statePath = path.join(workspaceDir, 'memory', STATE_FILE);

  if (fs.existsSync(statePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
      // 合并默认值（兼容旧版 state 缺少新字段的情况）
      return migrateState(raw);
    } catch {
      console.warn('[Soulmate] 状态文件损坏，使用初始状态');
    }
  }

  return createInitialState();
}

export function saveState(workspaceDir: string, state: SoulmateState): void {
  const memoryDir = path.join(workspaceDir, 'memory');
  if (!fs.existsSync(memoryDir)) {
    fs.mkdirSync(memoryDir, { recursive: true });
  }

  const statePath = path.join(memoryDir, STATE_FILE);
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

// ============================================
// 旧版状态迁移
// ============================================

/**
 * 确保从旧版 state 加载时，新增字段有默认值。
 */
function migrateState(raw: any): SoulmateState {
  const defaults = createInitialState();

  return {
    // 基本信息
    createdAt: raw.createdAt ?? defaults.createdAt,
    lastInteraction: raw.lastInteraction ?? defaults.lastInteraction,

    // 关系数据
    intimacy: raw.intimacy ?? defaults.intimacy,
    level: raw.level ?? calculateLevel(raw.intimacy ?? 0),
    streak: raw.streak ?? defaults.streak,
    totalDays: raw.totalDays ?? defaults.totalDays,

    // 人格系统
    currentPersona: raw.currentPersona ?? defaults.currentPersona,
    unlockedPersonas: raw.unlockedPersonas ?? defaults.unlockedPersonas,

    // 成就系统
    achievements: raw.achievements ?? defaults.achievements,

    // 统计
    totalMessages: raw.totalMessages ?? defaults.totalMessages,
    totalDateEvents: raw.totalDateEvents ?? defaults.totalDateEvents,
    longestConversation: raw.longestConversation ?? defaults.longestConversation,

    // 自定义
    petName: raw.petName ?? defaults.petName,
    yourName: raw.yourName ?? defaults.yourName,
    anniversary: raw.anniversary,

    // 生理系统（新增）
    vitals: raw.vitals ?? defaults.vitals,
    lastVitalUpdate: raw.lastVitalUpdate ?? defaults.lastVitalUpdate,
    isSleeping: raw.isSleeping ?? defaults.isSleeping,
    sleepStartedAt: raw.sleepStartedAt,
    lastMealAt: raw.lastMealAt ?? defaults.lastMealAt,

    // 情绪系统（新增）
    emotion: raw.emotion ?? defaults.emotion,
    moodHistory: raw.moodHistory ?? defaults.moodHistory,

    // 日内标记（新增）
    todayFlags: raw.todayFlags ?? defaults.todayFlags,

    // 记忆（新增）
    recentTopics: raw.recentTopics ?? defaults.recentTopics,
    userPreferences: raw.userPreferences ?? defaults.userPreferences,

    // 作息学习（新增）
    sleepRhythm: raw.sleepRhythm ?? defaults.sleepRhythm,
  };
}

// ============================================
// 日内标记管理
// ============================================

/**
 * 确保 todayFlags 是今天的。如果跨天了就重置。
 */
export function ensureTodayFlags(state: SoulmateState): SoulmateState {
  const today = getTodayStr();
  if (state.todayFlags.date !== today) {
    return {
      ...state,
      todayFlags: createDefaultTodayFlags(),
    };
  }
  return state;
}

// ============================================
// 连续天数 (Streak) 更新
// ============================================

export function updateStreak(state: SoulmateState): SoulmateState {
  const now = new Date();
  const last = new Date(state.lastInteraction);

  const isToday = now.toDateString() === last.toDateString();
  const isYesterday = (() => {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    return yesterday.toDateString() === last.toDateString();
  })();

  if (isToday) {
    return state;
  }

  if (isYesterday) {
    return {
      ...state,
      streak: state.streak + 1,
      totalDays: state.totalDays + 1,
      lastInteraction: Date.now(),
    };
  }

  // Streak broken
  return {
    ...state,
    streak: 1,
    totalDays: state.totalDays + 1,
    lastInteraction: Date.now(),
  };
}

// ============================================
// 亲密度
// ============================================

export function addIntimacy(state: SoulmateState, amount: number): SoulmateState {
  const newIntimacy = Math.min(100, Math.max(0, state.intimacy + amount));
  const newLevel = calculateLevel(newIntimacy);

  return {
    ...state,
    intimacy: newIntimacy,
    level: newLevel,
  };
}
