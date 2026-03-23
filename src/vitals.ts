/**
 * 🫀 生理系统 (VitalSystem)
 *
 * 管理饥饿、精力、无聊、寂寞四大需求。
 * 采用「懒计算」：不实时更新，而是在需要时根据时间差推算。
 * 即使进程重启，只要有 lastVitalUpdate 就能精确恢复。
 */

import type { VitalNeeds, VitalRates, SoulmateState } from './types';

// ============================================
// 默认速率（可通过 config 覆盖）
// ============================================

export const DEFAULT_VITAL_RATES: VitalRates = {
  hungerPerMin: 1 / 30,        // 每30分钟饥饿+1
  energyDecayPerMin: 1 / 20,   // 每20分钟精力-1
  energyRecoverPerMin: 3 / 10, // 睡觉时每10分钟恢复+3
  boredomPerMin: 1 / 15,       // 无对话时每15分钟无聊+1
  lonelinessPerMin: 1 / 10,    // 无互动时每10分钟寂寞+1
};

// ============================================
// 工具
// ============================================

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ============================================
// 核心：懒计算生理数值
// ============================================

/**
 * 根据上次更新到现在的时间差，推算当前的生理数值。
 * 这是一个纯函数，不会修改传入的 state。
 */
export function computeVitals(
  lastVitals: VitalNeeds,
  lastUpdate: number,
  now: number,
  isSleeping: boolean,
  lastInteraction: number,
  rates: VitalRates = DEFAULT_VITAL_RATES,
): VitalNeeds {
  const elapsedMin = (now - lastUpdate) / 60_000;
  if (elapsedMin <= 0) return { ...lastVitals };

  // --- 饥饿：永远在涨（睡觉时涨得慢一点） ---
  const hungerRate = isSleeping ? rates.hungerPerMin * 0.5 : rates.hungerPerMin;
  const hunger = clamp(lastVitals.hunger + elapsedMin * hungerRate, 0, 100);

  // --- 精力：醒着衰减，睡觉恢复 ---
  let energy: number;
  if (isSleeping) {
    energy = clamp(lastVitals.energy + elapsedMin * rates.energyRecoverPerMin, 0, 100);
  } else {
    energy = clamp(lastVitals.energy - elapsedMin * rates.energyDecayPerMin, 0, 100);
  }

  // --- 无聊：没有对话时上涨，对话中缓慢下降 ---
  const minutesSinceChat = (now - lastInteraction) / 60_000;
  let boredom: number;
  if (minutesSinceChat < 5) {
    // 正在聊天，无聊度下降
    boredom = clamp(lastVitals.boredom - elapsedMin * 0.5, 0, 100);
  } else {
    boredom = clamp(lastVitals.boredom + elapsedMin * rates.boredomPerMin, 0, 100);
  }

  // --- 寂寞：没互动时上涨 ---
  let loneliness: number;
  if (minutesSinceChat < 10) {
    loneliness = clamp(lastVitals.loneliness - elapsedMin * 0.8, 0, 100);
  } else {
    loneliness = clamp(lastVitals.loneliness + elapsedMin * rates.lonelinessPerMin, 0, 100);
  }

  // 睡觉时寂寞不涨
  if (isSleeping) {
    loneliness = lastVitals.loneliness;
  }

  return { hunger, energy, boredom, loneliness };
}

// ============================================
// 事件驱动的生理变化
// ============================================

/** 吃饭 → 饥饿大幅下降 */
export function onMeal(vitals: VitalNeeds): VitalNeeds {
  return {
    ...vitals,
    hunger: clamp(vitals.hunger - 40, 0, 100),
  };
}

/** 收到用户消息 → 无聊/寂寞下降 */
export function onUserMessage(vitals: VitalNeeds): VitalNeeds {
  return {
    ...vitals,
    boredom: clamp(vitals.boredom - 8, 0, 100),
    loneliness: clamp(vitals.loneliness - 12, 0, 100),
  };
}

/** 入睡 */
export function onSleep(vitals: VitalNeeds): VitalNeeds {
  return { ...vitals }; // 精力恢复由 computeVitals 的 isSleeping 分支处理
}

/** 被吵醒 → 精力恢复中断，烦躁值会在情绪系统里处理 */
export function onWakeUp(vitals: VitalNeeds): VitalNeeds {
  return { ...vitals };
}

/** 约会事件 → 无聊/寂寞大幅下降，但更累 */
export function onDateEvent(vitals: VitalNeeds): VitalNeeds {
  return {
    ...vitals,
    boredom: clamp(vitals.boredom - 30, 0, 100),
    loneliness: clamp(vitals.loneliness - 25, 0, 100),
    energy: clamp(vitals.energy - 5, 0, 100),
    hunger: clamp(vitals.hunger + 5, 0, 100),
  };
}

// ============================================
// 睡眠相关判断
// ============================================

/** 是否应该自动入睡（精力极低） */
export function shouldAutoSleep(vitals: VitalNeeds): boolean {
  return vitals.energy <= 8;
}

/** 是否自然醒来（精力恢复到一定程度） */
export function shouldWakeUp(vitals: VitalNeeds): boolean {
  return vitals.energy >= 85;
}

/** 估算需要睡多久才能恢复到 85 精力（分钟） */
export function estimateSleepDuration(currentEnergy: number, rates: VitalRates = DEFAULT_VITAL_RATES): number {
  const needed = 85 - currentEnergy;
  if (needed <= 0) return 0;
  return needed / rates.energyRecoverPerMin;
}

// ============================================
// 生理状态摘要（给情绪系统 / 对话系统用）
// ============================================

export interface VitalsSummary {
  isStarving: boolean;    // hunger > 80
  isHungry: boolean;      // hunger > 60
  isExhausted: boolean;   // energy < 15
  isTired: boolean;       // energy < 35
  isVeryBored: boolean;   // boredom > 70
  isLonely: boolean;      // loneliness > 60
  isVeryLonely: boolean;  // loneliness > 80
  overallWellbeing: number; // 0-100 综合健康度
}

export function summarizeVitals(v: VitalNeeds): VitalsSummary {
  const wellbeing =
    (100 - v.hunger) * 0.25 +
    v.energy * 0.35 +
    (100 - v.boredom) * 0.15 +
    (100 - v.loneliness) * 0.25;

  return {
    isStarving: v.hunger > 80,
    isHungry: v.hunger > 60,
    isExhausted: v.energy < 15,
    isTired: v.energy < 35,
    isVeryBored: v.boredom > 70,
    isLonely: v.loneliness > 60,
    isVeryLonely: v.loneliness > 80,
    overallWellbeing: clamp(Math.round(wellbeing), 0, 100),
  };
}

/** 格式化生理状态为可读字符串（用于 status 命令） */
export function formatVitals(v: VitalNeeds): string {
  const bar = (val: number, inverse = false) => {
    const effective = inverse ? 100 - val : val;
    const filled = Math.round(effective / 10);
    return '█'.repeat(filled) + '░'.repeat(10 - filled);
  };

  return [
    `🍔 饱腹度: ${bar(v.hunger, true)} ${Math.round(100 - v.hunger)}/100`,
    `⚡ 精力值: ${bar(v.energy)} ${Math.round(v.energy)}/100`,
    `🎮 充实度: ${bar(v.boredom, true)} ${Math.round(100 - v.boredom)}/100`,
    `💕 陪伴感: ${bar(v.loneliness, true)} ${Math.round(100 - v.loneliness)}/100`,
  ].join('\n');
}
