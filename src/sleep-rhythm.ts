/**
 * 🌙 作息学习引擎 (SleepRhythm)
 *
 * 核心思想：用户什么时候聊天，Soulmate 就什么时候醒着。
 * 通过持续记录用户的消息时间（小时），用指数移动平均(EMA)
 * 自动学习出用户的作息规律，动态调整睡眠/起床/早晚安时间。
 *
 * 算法：
 *   1. 每次用户发消息，记录当前小时到 24 格直方图
 *   2. 用 EMA 衰减旧数据（最近 7 天的数据权重最高）
 *   3. 根据直方图找出"活跃时段"和"静默时段"
 *   4. 静默时段的起止 → 推断出 bedtime 和 wakeTime
 *   5. 早安时间 = wakeTime，晚安时间 = bedtime 前 30 分钟
 *
 * 特点：
 *   - 习得性：会随用户习惯渐变（熬夜用户 → 睡眠时间自动延后）
 *   - 惯性：不会因为偶尔一次异常就剧烈变化（EMA 平滑）
 *   - 冷启动：数据不足时使用合理的默认值（23:00 睡 / 7:00 起）
 *   - 纯函数：所有计算都是确定性的，方便测试和预测
 */

import type { SleepRhythmData, HourHistogram } from './types';

/** 推断出的作息时间表（给其他模块使用） */
export interface SleepSchedule {
  /** 就寝时间（小时，如 23.5 = 23:30） */
  bedtime: number;
  /** 起床时间 */
  wakeTime: number;
  /** 说早安的最佳时间窗口 [start, end] */
  morningWindow: [number, number];
  /** 说晚安的最佳时间窗口 [start, end] */
  nightWindow: [number, number];
  /** 用户应该清醒的时段（用于自动睡眠判断） */
  activeHours: [number, number];
  /** 置信度 (0-1)，低于阈值时用默认值 */
  confidence: number;
}

// ============================================
// 常量
// ============================================

/** 冷启动最低采样数（低于此值使用默认作息） */
const MIN_SAMPLES_FOR_LEARNING = 10;

/** EMA 衰减系数 — 控制"记忆长度"
 *  alpha=0.15 意味着约 7 天 (1/0.15≈6.7) 的数据有效期
 *  新数据占 15% 权重，旧数据占 85% */
const EMA_ALPHA = 0.15;

/** 每日跨天衰减（即使没有新数据，旧数据也要衰减） */
const DAILY_DECAY = 0.92;

/** 默认就寝时间 */
const DEFAULT_BEDTIME = 23;

/** 默认起床时间 */
const DEFAULT_WAKE_TIME = 7;

/** 活跃度阈值：低于此值的小时被认为是"静默时段" */
const SILENCE_THRESHOLD_RATIO = 0.15;

// ============================================
// 工厂
// ============================================

export function createDefaultRhythm(): SleepRhythmData {
  return {
    hourlyActivity: [
      0, 0, 0, 0, 0, 0,  // 0-5 点：默认静默
      0, 0, 0, 0, 0, 0,  // 6-11 点
      0, 0, 0, 0, 0, 0,  // 12-17 点
      0, 0, 0, 0, 0, 0,  // 18-23 点
    ] as HourHistogram,
    totalSamples: 0,
    lastSampleDate: '',
    inferredBedtime: DEFAULT_BEDTIME,
    inferredWakeTime: DEFAULT_WAKE_TIME,
    confidence: 0,
  };
}

// ============================================
// 核心：记录用户活跃时间
// ============================================

/**
 * 当用户发消息时调用此函数，记录当前时间到直方图。
 * 这是学习引擎的"输入端"。
 *
 * @param rhythm 当前的作息数据
 * @param now 当前时间（可注入，方便测试）
 * @returns 更新后的作息数据（含重新推断的时间表）
 */
export function recordActivity(
  rhythm: SleepRhythmData,
  now: Date = new Date(),
): SleepRhythmData {
  const hour = now.getHours();
  const todayStr = formatDate(now);

  // 复制直方图
  const histogram = [...rhythm.hourlyActivity] as HourHistogram;

  // 如果跨天了，先对整个直方图做衰减（模拟"遗忘"）
  if (rhythm.lastSampleDate && rhythm.lastSampleDate !== todayStr) {
    const daysSinceLast = daysBetween(rhythm.lastSampleDate, todayStr);
    const decay = Math.pow(DAILY_DECAY, daysSinceLast);
    for (let i = 0; i < 24; i++) {
      histogram[i] *= decay;
    }
  }

  // EMA 更新当前小时：new = alpha * 1 + (1-alpha) * old
  histogram[hour] = EMA_ALPHA * 1.0 + (1 - EMA_ALPHA) * histogram[hour];

  // 相邻小时也轻微增加（高斯扩散，模拟"大约这个时间段活跃"）
  const prevHour = (hour + 23) % 24;
  const nextHour = (hour + 1) % 24;
  histogram[prevHour] = EMA_ALPHA * 0.3 + (1 - EMA_ALPHA) * histogram[prevHour];
  histogram[nextHour] = EMA_ALPHA * 0.3 + (1 - EMA_ALPHA) * histogram[nextHour];

  const totalSamples = rhythm.totalSamples + 1;
  const confidence = Math.min(1, totalSamples / (MIN_SAMPLES_FOR_LEARNING * 5));

  // 重新推断作息
  const { bedtime, wakeTime } = inferSleepTimes(histogram, totalSamples);

  return {
    hourlyActivity: histogram,
    totalSamples,
    lastSampleDate: todayStr,
    inferredBedtime: bedtime,
    inferredWakeTime: wakeTime,
    confidence,
  };
}

// ============================================
// 核心：推断睡眠时间
// ============================================

/**
 * 从 24h 活跃度直方图推断就寝和起床时间。
 *
 * 算法：
 *   1. 找到直方图中活跃度最低的连续时段（"睡眠谷"）
 *   2. 这段谷的起点 → bedtime，终点 → wakeTime
 *   3. 如果数据不足或分布太平坦 → 返回默认值
 */
function inferSleepTimes(
  histogram: HourHistogram,
  totalSamples: number,
): { bedtime: number; wakeTime: number } {
  // 冷启动：数据不足时用默认值
  if (totalSamples < MIN_SAMPLES_FOR_LEARNING) {
    return { bedtime: DEFAULT_BEDTIME, wakeTime: DEFAULT_WAKE_TIME };
  }

  const max = Math.max(...histogram);
  if (max === 0) {
    return { bedtime: DEFAULT_BEDTIME, wakeTime: DEFAULT_WAKE_TIME };
  }

  // 归一化到 0-1
  const normalized = histogram.map((v) => v / max);

  // 找到活跃度低于阈值的"静默小时"
  const isSilent = normalized.map((v) => v < SILENCE_THRESHOLD_RATIO);

  // 找最长的连续静默段（环形数组，因为跨午夜）
  // 用两倍数组技巧处理环形
  const doubled = [...isSilent, ...isSilent];
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;

  for (let i = 0; i < 48; i++) {
    if (doubled[i]) {
      if (curLen === 0) curStart = i;
      curLen++;
    } else {
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
      curLen = 0;
    }
  }
  if (curLen > bestLen) {
    bestLen = curLen;
    bestStart = curStart;
  }

  // 防止异常：静默段不能超过 14 小时（不是冬眠）
  if (bestLen > 14) bestLen = 14;

  // 防止异常：静默段太短（<3 小时），说明数据还不够明显
  if (bestLen < 3) {
    return { bedtime: DEFAULT_BEDTIME, wakeTime: DEFAULT_WAKE_TIME };
  }

  const bedtime = bestStart % 24;
  const wakeTime = (bestStart + bestLen) % 24;

  return { bedtime, wakeTime };
}

// ============================================
// 输出：获取当前作息时间表
// ============================================

/**
 * 根据当前的学习数据，生成完整的作息时间表。
 * 其他模块（consciousness、scheduler 等）调用此函数。
 */
export function getSleepSchedule(rhythm: SleepRhythmData): SleepSchedule {
  const { inferredBedtime, inferredWakeTime, confidence } = rhythm;

  // 低置信度时，在默认值和推断值之间插值
  const effectiveConfidence = Math.min(1, rhythm.totalSamples / (MIN_SAMPLES_FOR_LEARNING * 3));
  const bedtime = lerp(DEFAULT_BEDTIME, inferredBedtime, effectiveConfidence);
  const wakeTime = lerp(DEFAULT_WAKE_TIME, inferredWakeTime, effectiveConfidence);

  // 早安窗口：起床时间 ± 1 小时
  const morningStart = normalizeHour(wakeTime - 0.5);
  const morningEnd = normalizeHour(wakeTime + 1.5);

  // 晚安窗口：就寝时间前 1 小时到就寝
  const nightStart = normalizeHour(bedtime - 1);
  const nightEnd = normalizeHour(bedtime);

  // 活跃时段
  const activeStart = normalizeHour(wakeTime);
  const activeEnd = normalizeHour(bedtime);

  return {
    bedtime: roundToHalf(bedtime),
    wakeTime: roundToHalf(wakeTime),
    morningWindow: [roundToHalf(morningStart), roundToHalf(morningEnd)],
    nightWindow: [roundToHalf(nightStart), roundToHalf(nightEnd)],
    activeHours: [roundToHalf(activeStart), roundToHalf(activeEnd)],
    confidence: effectiveConfidence,
  };
}

/**
 * 生成人类可读的作息描述（用于 status/debug）
 */
export function formatRhythm(rhythm: SleepRhythmData): string {
  const schedule = getSleepSchedule(rhythm);
  const lines: string[] = [
    `🌙 作息学习 (采样 ${rhythm.totalSamples} 次, 置信度 ${Math.round(schedule.confidence * 100)}%)`,
    '',
    `⏰ 起床时间: ${formatHour(schedule.wakeTime)}`,
    `🛏️ 就寝时间: ${formatHour(schedule.bedtime)}`,
    `☀️ 早安窗口: ${formatHour(schedule.morningWindow[0])} - ${formatHour(schedule.morningWindow[1])}`,
    `🌙 晚安窗口: ${formatHour(schedule.nightWindow[0])} - ${formatHour(schedule.nightWindow[1])}`,
    '',
    `📊 24h 活跃度:`,
  ];

  // 简单的 ASCII 直方图
  const max = Math.max(...rhythm.hourlyActivity, 0.01);
  for (let h = 0; h < 24; h++) {
    const val = rhythm.hourlyActivity[h];
    const barLen = Math.round((val / max) * 20);
    const bar = '█'.repeat(barLen) + '░'.repeat(20 - barLen);
    const hourStr = String(h).padStart(2, '0');
    lines.push(`  ${hourStr}:00 ${bar} ${val.toFixed(2)}`);
  }

  return lines.join('\n');
}

// ============================================
// 判断函数（给 consciousness/vitals 使用）
// ============================================

/**
 * 根据学习到的作息，判断当前是否应该在"睡眠时段"。
 * 替代原来硬编码的时间判断。
 */
export function isInSleepWindow(rhythm: SleepRhythmData, now: Date = new Date()): boolean {
  const schedule = getSleepSchedule(rhythm);
  const hour = now.getHours() + now.getMinutes() / 60;
  return isHourInRange(hour, schedule.bedtime, schedule.wakeTime);
}

/**
 * 判断当前是否在"早安窗口"内
 */
export function isInMorningWindow(rhythm: SleepRhythmData, now: Date = new Date()): boolean {
  const schedule = getSleepSchedule(rhythm);
  const hour = now.getHours() + now.getMinutes() / 60;
  return isHourInRange(hour, schedule.morningWindow[0], schedule.morningWindow[1]);
}

/**
 * 判断当前是否在"晚安窗口"内
 */
export function isInNightWindow(rhythm: SleepRhythmData, now: Date = new Date()): boolean {
  const schedule = getSleepSchedule(rhythm);
  const hour = now.getHours() + now.getMinutes() / 60;
  return isHourInRange(hour, schedule.nightWindow[0], schedule.nightWindow[1]);
}

// ============================================
// 工具函数
// ============================================

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBetween(dateStr1: string, dateStr2: string): number {
  const d1 = new Date(dateStr1);
  const d2 = new Date(dateStr2);
  return Math.max(1, Math.round(Math.abs(d2.getTime() - d1.getTime()) / 86_400_000));
}

/** 线性插值 */
function lerp(a: number, b: number, t: number): number {
  // 处理跨午夜的情况（比如从 23 到 1）
  // 先标准化到 0-24 范围
  const na = normalizeHour(a);
  const nb = normalizeHour(b);

  // 判断是否跨午夜插值
  const directDist = Math.abs(nb - na);
  const wrapDist = 24 - directDist;

  if (directDist <= wrapDist) {
    // 不跨午夜，直接插值
    return normalizeHour(na + (nb - na) * t);
  } else {
    // 跨午夜，绕一圈插值
    const offset = nb > na ? -(24 - directDist) : (24 - directDist);
    return normalizeHour(na + offset * t);
  }
}

function normalizeHour(h: number): number {
  return ((h % 24) + 24) % 24;
}

function roundToHalf(h: number): number {
  return Math.round(h * 2) / 2;
}

/**
 * 判断 hour 是否在 [start, end) 范围内（支持跨午夜）
 */
function isHourInRange(hour: number, start: number, end: number): boolean {
  const h = normalizeHour(hour);
  const s = normalizeHour(start);
  const e = normalizeHour(end);

  if (s <= e) {
    // 不跨午夜：如 7-23
    return h >= s && h < e;
  } else {
    // 跨午夜：如 23-7
    return h >= s || h < e;
  }
}

export function formatHour(h: number): string {
  const hours = Math.floor(normalizeHour(h));
  const minutes = Math.round((normalizeHour(h) - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
