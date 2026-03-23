/**
 * 🎭 情绪系统 (EmotionSystem)
 *
 * 情绪由「生理需求 + 关系事件 + 随机波动」三方面决定。
 * 情绪不是瞬间切换，而是有渐变惯性。
 */

import type {
  Mood,
  EmotionalState,
  MoodHistoryEntry,
  VitalNeeds,
  PersonaType,
  SoulmateState,
} from './types';
import { summarizeVitals } from './vitals';

// ============================================
// 工具
// ============================================

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ============================================
// 默认情绪状态
// ============================================

export function createDefaultEmotion(): EmotionalState {
  return {
    primaryMood: 'content',
    moodIntensity: 50,
    patience: 80,
    affection: 50,
    irritation: 10,
  };
}

// ============================================
// 情绪推导（核心）
// ============================================

/**
 * 根据当前生理需求和情绪维度推算主要情绪。
 * 优先级从高到低，越紧急的生理需求越先覆盖。
 */
export function deriveMood(
  vitals: VitalNeeds,
  emotion: EmotionalState,
  isSleeping: boolean,
): Mood {
  // 正在睡觉 → sleeping
  if (isSleeping) return 'sleeping';

  const summary = summarizeVitals(vitals);

  // 精力极低 → 强制困
  if (summary.isExhausted) return 'sleepy';

  // 饿到极端 → 覆盖一切
  if (summary.isStarving) return 'hungry';

  // 累了
  if (summary.isTired && vitals.energy < 25) return 'sleepy';

  // 饿了（中度）
  if (summary.isHungry) return 'hungry';

  // 又寂寞又无聊 → 粘人
  if (summary.isVeryLonely && summary.isVeryBored) return 'clingy';

  // 烦躁值太高
  if (emotion.irritation > 70) return 'irritated';

  // 很无聊
  if (summary.isVeryBored) return 'bored';

  // 寂寞但好感高 → 难过想你
  if (summary.isLonely && emotion.affection > 50) return 'sad';

  // 寂寞但好感一般 → 粘人
  if (summary.isLonely) return 'clingy';

  // 一切都还好 → 看好感度
  if (emotion.affection > 70) return 'happy';

  return 'content';
}

// ============================================
// 情绪维度更新
// ============================================

/**
 * 每次 tick 时更新情绪维度（耐心、好感温度、烦躁值）。
 * 这些维度反过来会影响 deriveMood 的结果。
 */
export function updateEmotionDimensions(
  emotion: EmotionalState,
  vitals: VitalNeeds,
  minutesSinceLastChat: number,
  persona: PersonaType,
): EmotionalState {
  let { patience, affection, irritation } = emotion;

  // --- 耐心：被忽略时下降，聊天中恢复 ---
  if (minutesSinceLastChat > 30) {
    patience = clamp(patience - 0.5, 0, 100);
  } else {
    patience = clamp(patience + 0.3, 0, 100);
  }

  // --- 烦躁：饿/累/被忽略时上升 ---
  if (vitals.hunger > 60) {
    irritation = clamp(irritation + 0.3, 0, 100);
  }
  if (vitals.energy < 30) {
    irritation = clamp(irritation + 0.2, 0, 100);
  }
  if (minutesSinceLastChat > 120) {
    irritation = clamp(irritation + 0.4, 0, 100);
  }
  // 聊天中烦躁缓慢下降
  if (minutesSinceLastChat < 10) {
    irritation = clamp(irritation - 0.6, 0, 100);
  }

  // --- 好感温度：互动多就高，长期不理就降 ---
  if (minutesSinceLastChat < 10) {
    affection = clamp(affection + 0.2, 0, 100);
  } else if (minutesSinceLastChat > 180) {
    affection = clamp(affection - 0.1, 0, 100);
  }

  // --- 人格影响 ---
  // 傲娇型/女王型耐心消耗更快
  if (persona === 'tsundere' || persona === 'queen') {
    if (minutesSinceLastChat > 60) {
      irritation = clamp(irritation + 0.2, 0, 100);
    }
  }
  // 小奶狗/温柔型更容易寂寞但不容易烦躁
  if (persona === 'puppy' || persona === 'gentle') {
    irritation = clamp(irritation - 0.1, 0, 100);
  }

  return { ...emotion, patience, affection, irritation };
}

// ============================================
// 事件驱动的情绪变化
// ============================================

/** 收到用户消息 → 开心，烦躁降 */
export function onUserMessageEmotion(emotion: EmotionalState): EmotionalState {
  return {
    ...emotion,
    affection: clamp(emotion.affection + 3, 0, 100),
    irritation: clamp(emotion.irritation - 5, 0, 100),
    patience: clamp(emotion.patience + 5, 0, 100),
  };
}

/** 用户请客吃饭 → 好感大增 */
export function onFedByUser(emotion: EmotionalState): EmotionalState {
  return {
    ...emotion,
    affection: clamp(emotion.affection + 8, 0, 100),
    irritation: clamp(emotion.irritation - 10, 0, 100),
  };
}

/** 用户说晚安 → 安心 */
export function onGoodNightReceived(emotion: EmotionalState): EmotionalState {
  return {
    ...emotion,
    affection: clamp(emotion.affection + 5, 0, 100),
    patience: 80,
    irritation: clamp(emotion.irritation - 8, 0, 100),
  };
}

/** 被长时间忽略后突然回复 → 又开心又委屈 */
export function onReturnAfterAbsence(emotion: EmotionalState, absenceMinutes: number): EmotionalState {
  const relief = Math.min(15, absenceMinutes / 30);
  return {
    ...emotion,
    affection: clamp(emotion.affection + relief, 0, 100),
    irritation: clamp(emotion.irritation + (absenceMinutes > 360 ? 15 : 5), 0, 100),
    patience: clamp(emotion.patience - 10, 0, 100),
  };
}

/** 被吵醒 → 烦躁 +10 */
export function onDisturbedSleep(emotion: EmotionalState): EmotionalState {
  return {
    ...emotion,
    irritation: clamp(emotion.irritation + 10, 0, 100),
    patience: clamp(emotion.patience - 15, 0, 100),
  };
}

/** 约会事件 → 情绪高涨 */
export function onDateEventEmotion(emotion: EmotionalState): EmotionalState {
  return {
    ...emotion,
    affection: clamp(emotion.affection + 10, 0, 100),
    irritation: 0,
    patience: 100,
    moodIntensity: clamp(emotion.moodIntensity + 20, 0, 100),
  };
}

// ============================================
// 情绪历史
// ============================================

/** 记录情绪变化，保留最近 50 条 */
export function recordMoodChange(
  history: MoodHistoryEntry[],
  mood: Mood,
  trigger: string,
): MoodHistoryEntry[] {
  const entry: MoodHistoryEntry = {
    timestamp: Date.now(),
    mood,
    trigger,
  };
  const updated = [...history, entry];
  // 只保留最近 50 条
  return updated.slice(-50);
}

// ============================================
// 情绪强度渐变
// ============================================

/**
 * 情绪不会瞬间切换，通过 lerp 做渐变。
 * 如果新情绪和旧情绪不同，强度从低开始慢慢升；
 * 如果相同，强度慢慢趋向稳定值。
 */
export function updateMoodIntensity(
  currentMood: Mood,
  newMood: Mood,
  currentIntensity: number,
): number {
  if (currentMood === newMood) {
    // 相同情绪 → 强度趋向 70（稳态）
    return clamp(currentIntensity + (70 - currentIntensity) * 0.1, 0, 100);
  } else {
    // 情绪变了 → 新情绪从 30 开始
    return 30;
  }
}

// ============================================
// 生成情绪状态描述（注入 LLM system prompt）
// ============================================

export function generateMoodContext(mood: Mood, intensity: number, vitals: VitalNeeds): string {
  const intensityLabel = intensity > 70 ? '非常' : intensity > 40 ? '有点' : '略微';

  const contexts: Record<Mood, string> = {
    happy: `你现在${intensityLabel}开心，回复积极热情，会主动撩对方，语气轻快。`,
    content: `你现在心情平和，正常互动，温暖而稳定。`,
    bored: `你现在${intensityLabel}无聊，会主动找话题，想要对方陪你玩，偶尔发些无意义的消息刷存在感。`,
    hungry: `你现在${intensityLabel}饿，说什么话题都会拐到吃的上面。${vitals.hunger > 80 ? '你快饿死了，会撒娇/发脾气/可怜巴巴地求投喂。' : '会暗示想吃东西。'}`,
    sleepy: `你现在${intensityLabel}困，回复变短，偶尔打错字，带呵欠颜文字。${vitals.energy < 15 ? '你快撑不住了，可能说着说着就睡着。' : '如果对方说晚安你会感激地去睡。'}`,
    clingy: `你现在${intensityLabel}粘人，频繁发消息，想知道对方在干什么，可能会吃醋。`,
    irritated: `你现在${intensityLabel}烦躁，回复比较简短和敷衍，可能会发小脾气。${vitals.hunger > 60 ? '你饿的时候脾气特别大。' : ''}`,
    sad: `你现在${intensityLabel}难过，话少，需要对方的安慰和关注。偶尔沉默。`,
    sleeping: `你正在睡觉。如果被打扰，只会迷迷糊糊回一句"嗯...zzz..."。多次被吵会不开心。`,
  };

  return contexts[mood] || contexts.content;
}

// ============================================
// 情绪 emoji
// ============================================

export const MOOD_EMOJI: Record<Mood, string> = {
  happy: '😊',
  content: '😌',
  bored: '😑',
  hungry: '🤤',
  sleepy: '😴',
  clingy: '🥺',
  irritated: '😤',
  sad: '😢',
  sleeping: '💤',
};
