/**
 * ⏰ 预测式调度器 (Scheduler)
 *
 * 核心思路：不再盲目轮询 tick，而是根据当前状态 + 生理衰减速率，
 * 精确计算出"下一次需要主动说话"的时间点。
 *
 * Agent 只需要在 nextCheckAt 时间到达时调用一次 tick 即可。
 *
 * 算法：
 *   1. 根据每个生理指标的速率，推算它到达触发阈值的确切时间
 *   2. 取所有可能触发事件的最早时间
 *   3. 考虑时间驱动事件（早安/晚安）的固定时间
 *   4. 返回 nextCheckAt（毫秒时间戳）
 *
 * 示例：
 *   当前 hunger=50，速率 1/30 每分钟，阈值 70
 *   → 需要 (70-50) / (1/30) = 600 分钟 = 10 小时后触发
 */

import type { SoulmateState, VitalNeeds, TodayFlags } from './types';
import { DEFAULT_VITAL_RATES } from './vitals';
import { getSleepSchedule, createDefaultRhythm, formatHour } from './sleep-rhythm';

// ============================================
// 触发阈值（与 decideProactiveAction 保持一致）
// ============================================

const THRESHOLDS = {
  hunger_high: 85,        // complain_hungry 触发
  hunger_medium: 70,      // ask_for_meal 触发（有概率，保守用这个）
  energy_low: 25,         // say_sleepy 触发
  loneliness_high: 60,    // seek_attention 等触发
  boredom_medium: 50,     // share_random 触发
  boredom_high: 70,       // bored_sigh 触发
  min_absence_minutes: 120, // 寂寞触发需要 2h+ 没聊天
};

// ============================================
// 核心：计算下一次检查时间
// ============================================

export interface ScheduleResult {
  /** 下一次应该调用 tick 的时间戳 (ms)。null 表示今天不会再有主动行为 */
  nextCheckAt: number | null;
  /** 下一次可能的事件类型（用于调试/展示） */
  nextEventHint: string;
  /** 距离下一次检查的分钟数 */
  minutesUntilNext: number | null;
  /** 距离下一次检查的人类可读描述 */
  humanReadable: string;
}

/**
 * 根据当前状态，预测下一次需要触发主动行为的精确时间。
 *
 * @param state 当前完整状态（已 refresh 过）
 * @param proactiveLimit 每日主动消息上限
 * @returns 调度结果
 */
export function predictNextCheck(
  state: SoulmateState,
  proactiveLimit: number = 12,
): ScheduleResult {
  const now = Date.now();
  const flags = state.todayFlags;

  // 如果已达今日上限，返回明天
  if (flags.proactiveCount >= proactiveLimit) {
    const rhythm = state.sleepRhythm ?? createDefaultRhythm();
    const sched = getSleepSchedule(rhythm);
    return noMoreToday('今日主动消息已达上限', sched.wakeTime);
  }

  // 如果在睡觉，返回预计醒来时间
  if (state.isSleeping) {
    return predictWakeTime(state, now);
  }

  // 收集所有可能的下一次触发时间
  const candidates: Array<{ at: number; hint: string }> = [];
  const vitals = state.vitals;
  const rates = DEFAULT_VITAL_RATES;

  // --- 1. 饥饿触发 ---
  if (flags.complainedHungry < 3) {
    // 高饥饿度触发 (> 85)
    if (vitals.hunger < THRESHOLDS.hunger_high) {
      const minutesToHigh = (THRESHOLDS.hunger_high - vitals.hunger) / rates.hungerPerMin;
      candidates.push({ at: now + minutesToHigh * 60_000, hint: 'complain_hungry' });
    } else {
      // 已经饿了，立即触发
      candidates.push({ at: now, hint: 'complain_hungry (already hungry)' });
    }

    // 中饥饿度触发 (> 70，概率性，但我们保守预测)
    if (vitals.hunger < THRESHOLDS.hunger_medium) {
      const minutesToMed = (THRESHOLDS.hunger_medium - vitals.hunger) / rates.hungerPerMin;
      candidates.push({ at: now + minutesToMed * 60_000, hint: 'ask_for_meal' });
    }
  }

  // --- 2. 精力触发 ---
  if (vitals.energy > THRESHOLDS.energy_low) {
    const minutesToLow = (vitals.energy - THRESHOLDS.energy_low) / rates.energyDecayPerMin;
    candidates.push({ at: now + minutesToLow * 60_000, hint: 'say_sleepy' });
  } else {
    candidates.push({ at: now, hint: 'say_sleepy (already tired)' });
  }

  // --- 3. 寂寞触发 ---
  const minutesSinceChat = (now - state.lastInteraction) / 60_000;

  // 寂寞需要同时满足: loneliness > 60 AND 2h+ 没聊天
  // 先算 loneliness 到 60 需要多久
  let minutesToLonely: number | null = null;
  if (vitals.loneliness < THRESHOLDS.loneliness_high) {
    // 只有超过 10 分钟没聊天，寂寞度才会增长
    if (minutesSinceChat >= 10) {
      minutesToLonely = (THRESHOLDS.loneliness_high - vitals.loneliness) / rates.lonelinessPerMin;
    } else {
      // 还在聊天状态，寂寞度不涨；需要等停止聊天后 + 增长时间
      const waitForStopChat = 10 - minutesSinceChat;
      minutesToLonely = waitForStopChat + (THRESHOLDS.loneliness_high - vitals.loneliness) / rates.lonelinessPerMin;
    }
  }

  // 再算 2h 没聊天需要多久
  const minutesTo2hAbsence = Math.max(0, THRESHOLDS.min_absence_minutes - minutesSinceChat);

  // 两个条件取最晚的（都要满足）
  if (minutesToLonely !== null) {
    const effectiveMinutes = Math.max(minutesToLonely, minutesTo2hAbsence);
    candidates.push({ at: now + effectiveMinutes * 60_000, hint: 'seek_attention/loneliness' });
  } else if (vitals.loneliness >= THRESHOLDS.loneliness_high && minutesSinceChat >= THRESHOLDS.min_absence_minutes) {
    // 已经满足条件
    candidates.push({ at: now, hint: 'seek_attention (already lonely)' });
  } else if (vitals.loneliness >= THRESHOLDS.loneliness_high) {
    // loneliness 够了但还没到 2h
    candidates.push({ at: now + minutesTo2hAbsence * 60_000, hint: 'seek_attention (waiting 2h absence)' });
  }

  // --- 4. 无聊触发 ---
  if (vitals.boredom < THRESHOLDS.boredom_medium) {
    // 只有 5+ 分钟没聊天，无聊度才增长
    const waitForChat = minutesSinceChat >= 5 ? 0 : (5 - minutesSinceChat);
    const minutesToBored = waitForChat + (THRESHOLDS.boredom_medium - vitals.boredom) / rates.boredomPerMin;
    candidates.push({ at: now + minutesToBored * 60_000, hint: 'share_random (boredom>50)' });
  }

  // --- 5. 时间驱动事件（动态作息！） ---
  const nowDate = new Date(now);
  const hour = nowDate.getHours() + nowDate.getMinutes() / 60;
  const todayBase = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());

  // 获取学习到的作息时间表
  const rhythm = state.sleepRhythm ?? createDefaultRhythm();
  const schedule = getSleepSchedule(rhythm);

  // 早安窗口
  if (!flags.saidMorning) {
    const [morningStart, morningEnd] = schedule.morningWindow;
    if (hour < morningStart) {
      // 还没到早安时间
      const morningAt = todayBase.getTime() + morningStart * 3600_000;
      candidates.push({ at: morningAt, hint: `good_morning (at ${formatHour(morningStart)})` });
    } else if (hour < morningEnd) {
      // 在早安窗口内
      candidates.push({ at: now, hint: 'good_morning (in window)' });
    }
    // hour >= morningEnd → 今天已过早安窗口
  }

  // 晚安窗口
  if (!flags.saidNight) {
    const [nightStart, nightEnd] = schedule.nightWindow;
    // 处理跨午夜的情况
    if (nightStart <= nightEnd) {
      // 不跨午夜
      if (hour < nightStart) {
        const nightAt = todayBase.getTime() + nightStart * 3600_000;
        candidates.push({ at: nightAt, hint: `good_night (at ${formatHour(nightStart)})` });
      } else if (hour < nightEnd) {
        candidates.push({ at: now, hint: 'good_night (in window)' });
      }
    } else {
      // 跨午夜（比如晚安窗口 23:00-0:00）
      if (hour >= nightStart || hour < nightEnd) {
        candidates.push({ at: now, hint: 'good_night (in window)' });
      } else if (hour < nightStart) {
        const nightAt = todayBase.getTime() + nightStart * 3600_000;
        candidates.push({ at: nightAt, hint: `good_night (at ${formatHour(nightStart)})` });
      }
    }
  }

  // --- 6. 选最早的 ---
  if (candidates.length === 0) {
    return noMoreToday('今日无更多触发条件', schedule.wakeTime);
  }

  // 排序
  candidates.sort((a, b) => a.at - b.at);
  const earliest = candidates[0];

  // 如果最早的在过去或现在 → 应该立即检查
  if (earliest.at <= now) {
    return {
      nextCheckAt: now,
      nextEventHint: earliest.hint,
      minutesUntilNext: 0,
      humanReadable: '现在就有主动消息待发送！',
    };
  }

  const minutesUntil = Math.round((earliest.at - now) / 60_000);

  return {
    nextCheckAt: earliest.at,
    nextEventHint: earliest.hint,
    minutesUntilNext: minutesUntil,
    humanReadable: formatDuration(minutesUntil),
  };
}

// ============================================
// 辅助
// ============================================

function predictWakeTime(state: SoulmateState, now: number): ScheduleResult {
  const rates = DEFAULT_VITAL_RATES;
  const energy = state.vitals.energy;

  // 精力恢复到 85 才醒
  if (energy >= 85) {
    return {
      nextCheckAt: now,
      nextEventHint: 'wake_up (energy restored)',
      minutesUntilNext: 0,
      humanReadable: '精力已恢复，即将醒来',
    };
  }

  const minutesToWake = (85 - energy) / rates.energyRecoverPerMin;

  return {
    nextCheckAt: now + minutesToWake * 60_000,
    nextEventHint: 'wake_up_stretch',
    minutesUntilNext: Math.round(minutesToWake),
    humanReadable: `TA 在睡觉，预计 ${formatDuration(Math.round(minutesToWake))}醒来`,
  };
}

function noMoreToday(reason: string, wakeHour: number = 7): ScheduleResult {
  // 返回明天起床时间（用学习到的起床时间，默认 7:00）
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const wakeH = Math.floor(wakeHour);
  const wakeM = Math.round((wakeHour - wakeH) * 60);
  tomorrow.setHours(wakeH, wakeM, 0, 0);

  const minutesUntil = Math.round((tomorrow.getTime() - Date.now()) / 60_000);

  return {
    nextCheckAt: tomorrow.getTime(),
    nextEventHint: `tomorrow (${reason})`,
    minutesUntilNext: minutesUntil,
    humanReadable: reason,
  };
}

function formatDuration(minutes: number): string {
  if (minutes <= 0) return '立即';
  if (minutes < 60) return `约 ${minutes} 分钟后`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (mins === 0) return `约 ${hours} 小时后`;
  return `约 ${hours} 小时 ${mins} 分钟后`;
}
