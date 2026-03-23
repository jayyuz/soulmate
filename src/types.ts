/**
 * 💕 Soulmate - 核心类型定义
 *
 * 定义整个虚拟生命系统的数据结构。
 */

// ============================================
// 基础类型
// ============================================

export type PersonaType =
  | 'gentle'     // 温柔型
  | 'tsundere'   // 傲娇型
  | 'mysterious'  // 神秘型
  | 'dominant'   // 霸总型
  | 'puppy'      // 小奶狗型
  | 'queen';     // 女王型

export type RelationshipLevel = 1 | 2 | 3 | 4 | 5;

// ============================================
// 生理系统类型
// ============================================

/** 生理需求数值 (0-100) */
export interface VitalNeeds {
  hunger: number;      // 饥饿度  0=饱 100=饿死了     每30分钟+1
  energy: number;      // 精力值  100=满血 0=累趴了    每20分钟-1（睡觉时每10分钟+3）
  boredom: number;     // 无聊度  0=充实 100=无聊到爆  无对话时每15分钟+1
  loneliness: number;  // 寂寞度  0=满足 100=超级想你  无互动时每10分钟+1
}

/** 生理衰减/恢复速率配置（单位：每分钟的变化量） */
export interface VitalRates {
  hungerPerMin: number;       // 饥饿增长率
  energyDecayPerMin: number;  // 精力衰减率（醒着时）
  energyRecoverPerMin: number;// 精力恢复率（睡觉时）
  boredomPerMin: number;      // 无聊增长率（无对话时）
  lonelinessPerMin: number;   // 寂寞增长率（无互动时）
}

// ============================================
// 情绪系统类型
// ============================================

export type Mood =
  | 'happy'      // 开心 → 回复积极、主动撩
  | 'content'    // 满足 → 正常互动
  | 'bored'      // 无聊 → 主动找话题
  | 'hungry'     // 饿了 → 撒娇要吃的
  | 'sleepy'     // 困了 → 回复变短、打呵欠
  | 'clingy'     // 粘人 → 频繁发消息、吃醋
  | 'irritated'  // 烦躁 → 回复敷衍
  | 'sad'        // 难过 → 沉默、需要安慰
  | 'sleeping';  // 睡着了 → 只回"zzz"

export interface EmotionalState {
  primaryMood: Mood;
  moodIntensity: number;   // 0-100 情绪强度
  patience: number;        // 0-100 耐心值
  affection: number;       // 0-100 当前好感温度
  irritation: number;      // 0-100 烦躁值
}

export interface MoodHistoryEntry {
  timestamp: number;
  mood: Mood;
  trigger: string;
}

// ============================================
// 主动行为类型
// ============================================

export type ProactiveAction =
  | { type: 'good_morning' }
  | { type: 'good_night' }
  | { type: 'complain_hungry'; urgency: number }
  | { type: 'say_sleepy'; urgency: number }
  | { type: 'seek_attention'; urgency: number }
  | { type: 'share_random'; urgency: number }
  | { type: 'jealous_probe'; urgency: number }
  | { type: 'silent_miss'; urgency: number }
  | { type: 'ask_for_meal'; urgency: number }
  | { type: 'wake_up_stretch' }
  | { type: 'bored_sigh'; urgency: number };

// ============================================
// 成就系统类型
// ============================================

export type AchievementRarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic';

export interface Achievement {
  id: string;
  name: string;
  description: string;
  icon: string;
  rarity: AchievementRarity;
  condition: (state: SoulmateState) => boolean;
}

// ============================================
// 人格特质
// ============================================

export interface PersonaTraits {
  name: string;
  emoji: string;
  /** 人格特质的自然语言描述（供 LLM 理解角色用） */
  description: string;
  /** 说话风格指导（语气、用词习惯、口癖等） */
  speakingStyle: string;
  /** @deprecated 不再使用预设问候语，由 Agent 自行生成 */
  greetings: string[];
  /** @deprecated 不再使用预设回复模板，由 Agent 自行生成 */
  responses: Record<string, string[]>;
  /** 不同人格对各情绪状态的对话风格调整权重 */
  moodModifiers: {
    irritationWeight: number;   // 饿/累时烦躁倾向 (0-1)
    clinginessWeight: number;   // 寂寞时粘人倾向 (0-1)
    expressiveness: number;     // 情绪表达外放程度 (0-1)
  };
}

// ============================================
// 日内标记
// ============================================

export interface TodayFlags {
  date: string;              // YYYY-MM-DD 格式，用于判断是否跨天重置
  saidMorning: boolean;
  saidNight: boolean;
  complainedHungry: number;  // 今天撒娇说饿了几次
  proactiveCount: number;    // 今天主动发了几条（上限控制）
  mealsHad: number;          // 今天吃了几顿
}

// ============================================
// 完整状态
// ============================================

export interface SoulmateState {
  // === 基本信息 ===
  createdAt: number;
  lastInteraction: number;

  // === 关系数据 ===
  intimacy: number;           // 0-100
  level: RelationshipLevel;   // 1-5
  streak: number;             // 连续天数
  totalDays: number;          // 总天数

  // === 人格系统 ===
  currentPersona: PersonaType;
  unlockedPersonas: PersonaType[];

  // === 成就系统 ===
  achievements: string[];

  // === 统计 ===
  totalMessages: number;
  totalDateEvents: number;
  longestConversation: number; // 分钟

  // === 自定义 ===
  petName: string;
  yourName: string;
  anniversary?: string;

  // === 新增：生理系统 ===
  vitals: VitalNeeds;
  lastVitalUpdate: number;    // 上次生理数值更新的时间戳
  isSleeping: boolean;
  sleepStartedAt?: number;
  lastMealAt: number;

  // === 新增：情绪系统 ===
  emotion: EmotionalState;
  moodHistory: MoodHistoryEntry[];

  // === 新增：日内标记 ===
  todayFlags: TodayFlags;

  // === 新增：记忆 ===
  recentTopics: string[];
  userPreferences: Record<string, string>;

  // === 新增：作息学习 ===
  sleepRhythm?: SleepRhythmData;
}

// ============================================
// 作息学习数据（内联，避免循环依赖）
// ============================================

/** 24 小时直方图 */
export type HourHistogram = [
  number, number, number, number, number, number,
  number, number, number, number, number, number,
  number, number, number, number, number, number,
  number, number, number, number, number, number,
];

export interface SleepRhythmData {
  /** 24h 活跃度直方图 (EMA 平滑后的值) */
  hourlyActivity: HourHistogram;
  /** 总采样次数（用于判断冷启动） */
  totalSamples: number;
  /** 上次采样的日期 (YYYY-MM-DD) */
  lastSampleDate: string;
  /** 推断出的就寝时间 (0-23 小时，小数表示分钟) */
  inferredBedtime: number;
  /** 推断出的起床时间 */
  inferredWakeTime: number;
  /** 系统置信度 (0-1) */
  confidence: number;
}

// ============================================
// 配置
// ============================================

export interface SoulmateConfig {
  persona?: PersonaType;
  petName?: string;
  yourName?: string;
  style?: {
    flirtLevel?: number;      // 1-5
    jealousyLevel?: number;   // 1-5
    clingyLevel?: number;     // 1-5
  };
  dailyGreetings?: {
    morning?: string;         // "HH:MM"
    night?: string;           // "HH:MM"
  };
  anniversary?: string;
  privateMode?: boolean;
  /** 主动消息每日上限 */
  proactiveLimit?: number;
  /** tick 间隔（毫秒），默认 5 分钟 */
  tickInterval?: number;
}

// ============================================
// 消息总线
// ============================================

export type MessageDirection = 'incoming' | 'outgoing' | 'system';

export interface SoulmateMessage {
  id: string;
  direction: MessageDirection;
  content: string;
  timestamp: number;
  metadata?: {
    mood?: Mood;
    intimacyChange?: number;
    achievementUnlocked?: string;
    trigger?: string;  // 触发来源（'proactive'|'response'|'scenario'）
  };
}

export type MessageHandler = (message: SoulmateMessage) => void | Promise<void>;
