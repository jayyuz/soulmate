/**
 * 🧠 意识/决策引擎 (ConsciousEngine)
 *
 * 核心：tick 循环 + 决策逻辑。
 * 每隔 N 分钟检查"我要不要主动做点什么"。
 * 不同生理/情绪/人格组合产生不同的主动行为。
 */

import type {
  ProactiveAction,
  SoulmateState,
  SoulmateConfig,
  SoulmateMessage,
} from './types';

import { computeVitals, shouldAutoSleep, shouldWakeUp } from './vitals';
import { deriveMood, updateEmotionDimensions, updateMoodIntensity, recordMoodChange } from './emotion';
import { checkAndUnlockPersonas } from './personas';
import { checkAchievements } from './achievements';
import { generateProactiveIntent } from './proactive';
import { loadState, saveState, ensureTodayFlags } from './state';
import { isInMorningWindow, isInNightWindow, createDefaultRhythm, recordActivity } from './sleep-rhythm';
import type { MessageBus } from './message-bus';

// ============================================
// 默认配置
// ============================================

const DEFAULT_TICK_INTERVAL = 5 * 60_000; // 5 分钟
const DEFAULT_PROACTIVE_LIMIT = 12;       // 每天最多主动 12 次

// ============================================
// 意识引擎
// ============================================

export class ConsciousEngine {
  private state: SoulmateState;
  private config: SoulmateConfig;
  private messageBus: MessageBus;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private workspaceDir: string;
  private running = false;

  constructor(workspaceDir: string, config: SoulmateConfig, messageBus: MessageBus) {
    this.workspaceDir = workspaceDir;
    this.config = config;
    this.messageBus = messageBus;
    this.state = loadState(workspaceDir);
  }

  // ========================================
  // 生命周期
  // ========================================

  /** 启动意识引擎 */
  start(): void {
    if (this.running) return;
    this.running = true;

    const interval = this.config.tickInterval ?? DEFAULT_TICK_INTERVAL;
    console.log(`[Soulmate] 💕 意识引擎启动 (tick interval: ${interval / 1000}s)`);

    // 立刻执行一次 tick（刚启动时立刻感知环境）
    this.tick();

    // 定时 tick
    this.tickTimer = setInterval(() => this.tick(), interval);
  }

  /** 停止意识引擎 */
  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.running = false;
    saveState(this.workspaceDir, this.state);
    console.log('[Soulmate] 💤 意识引擎已停止');
  }

  /** 获取当前状态（只读副本） */
  getState(): Readonly<SoulmateState> {
    return { ...this.state };
  }

  /** 外部更新状态（如用户使用了命令） */
  setState(updater: (s: SoulmateState) => SoulmateState): void {
    this.state = updater(this.state);
    saveState(this.workspaceDir, this.state);
  }

  // ========================================
  // 核心 Tick
  // ========================================

  private tick(): void {
    const now = Date.now();

    // 0. 确保日内标记不过期
    this.state = ensureTodayFlags(this.state);

    // 1. 懒计算生理数值
    this.state.vitals = computeVitals(
      this.state.vitals,
      this.state.lastVitalUpdate,
      now,
      this.state.isSleeping,
      this.state.lastInteraction,
    );
    this.state.lastVitalUpdate = now;

    // 2. 更新情绪维度
    const minutesSinceLastChat = (now - this.state.lastInteraction) / 60_000;
    this.state.emotion = updateEmotionDimensions(
      this.state.emotion,
      this.state.vitals,
      minutesSinceLastChat,
      this.state.currentPersona,
    );

    // 3. 推算情绪
    const newMood = deriveMood(this.state.vitals, this.state.emotion, this.state.isSleeping);
    const oldMood = this.state.emotion.primaryMood;

    // 情绪渐变
    this.state.emotion.moodIntensity = updateMoodIntensity(
      oldMood,
      newMood,
      this.state.emotion.moodIntensity,
    );
    if (newMood !== oldMood) {
      this.state.emotion.primaryMood = newMood;
      this.state.moodHistory = recordMoodChange(
        this.state.moodHistory,
        newMood,
        'tick_derived',
      );
    }

    // 4. 睡眠自动管理
    this.handleSleepCycle();

    // 5. 决策：要不要主动说话？
    const action = this.decide();
    if (action) {
      this.executeAction(action);
    }

    // 6. 检查成就和人格解锁
    const { state: updatedState, newAchievements } = checkAchievements(this.state);
    this.state = updatedState;
    this.state = checkAndUnlockPersonas(this.state);

    // 通知新成就
    for (const ach of newAchievements) {
      this.sendSystemMessage(`🏆 恭喜！解锁成就: ${ach.icon} ${ach.name} — ${ach.description}`);
    }

    // 7. 持久化
    saveState(this.workspaceDir, this.state);
  }

  // ========================================
  // 睡眠周期管理
  // ========================================

  private handleSleepCycle(): void {
    if (this.state.isSleeping) {
      // 正在睡觉 → 检查是否应该醒来
      if (shouldWakeUp(this.state.vitals)) {
        this.state.isSleeping = false;
        this.state.sleepStartedAt = undefined;
        this.state.emotion.primaryMood = 'content';
        this.state.moodHistory = recordMoodChange(
          this.state.moodHistory,
          'content',
          'natural_wakeup',
        );
      }
    } else {
      // 没在睡觉 → 检查是否应该自动入睡
      if (shouldAutoSleep(this.state.vitals)) {
        this.state.isSleeping = true;
        this.state.sleepStartedAt = Date.now();
        this.state.emotion.primaryMood = 'sleeping';
        this.state.moodHistory = recordMoodChange(
          this.state.moodHistory,
          'sleeping',
          'auto_sleep_exhausted',
        );
      }
    }
  }

  // ========================================
  // 决策引擎
  // ========================================

  private decide(): ProactiveAction | null {
    const proactiveLimit = this.config.proactiveLimit ?? DEFAULT_PROACTIVE_LIMIT;
    return decideProactiveAction(this.state, proactiveLimit);
  }

  // ========================================
  // 执行主动行为
  // ========================================

  private executeAction(action: ProactiveAction): void {
    // 生成行为意图描述（不再是固定台词）
    const intent = generateProactiveIntent(
      action,
      this.state.currentPersona,
      this.state.vitals,
      this.state.petName,
    );

    // 意图描述文本（供外部 LLM 处理）
    const content = `[${intent.actionType}] ${intent.intent}`;

    // 更新日内标记
    const flags = { ...this.state.todayFlags };
    flags.proactiveCount++;

    switch (action.type) {
      case 'good_morning':
      case 'wake_up_stretch':
        flags.saidMorning = true;
        break;
      case 'good_night':
        flags.saidNight = true;
        break;
      case 'complain_hungry':
      case 'ask_for_meal':
        flags.complainedHungry++;
        break;
    }

    this.state.todayFlags = flags;

    // 发送消息
    const msg: SoulmateMessage = {
      id: `proactive_${Date.now()}`,
      direction: 'outgoing',
      content,
      timestamp: Date.now(),
      metadata: {
        mood: this.state.emotion.primaryMood,
        trigger: 'proactive',
      },
    };

    this.messageBus.emit('message', msg);
  }

  // ========================================
  // 系统消息
  // ========================================

  private sendSystemMessage(content: string): void {
    const msg: SoulmateMessage = {
      id: `system_${Date.now()}`,
      direction: 'system',
      content,
      timestamp: Date.now(),
      metadata: { trigger: 'system' },
    };
    this.messageBus.emit('message', msg);
  }

  // ========================================
  // 外部事件接口（供 message-bus 调用）
  // ========================================

  /** 处理用户发来的消息 */
  onUserMessage(content: string): void {
    const now = Date.now();
    const minutesSinceLastChat = (now - this.state.lastInteraction) / 60_000;

    // 更新生理
    this.state.vitals = computeVitals(
      this.state.vitals,
      this.state.lastVitalUpdate,
      now,
      this.state.isSleeping,
      this.state.lastInteraction,
    );
    this.state.lastVitalUpdate = now;
    this.state.lastInteraction = now;
    this.state.totalMessages++;

    // 🌙 自动学习用户作息
    this.state.sleepRhythm = recordActivity(
      this.state.sleepRhythm ?? createDefaultRhythm(),
    );

    // 被吵醒
    if (this.state.isSleeping) {
      this.state.isSleeping = false;
      this.state.sleepStartedAt = undefined;
      // 烦躁增加
      const { onDisturbedSleep } = require('./emotion');
      this.state.emotion = onDisturbedSleep(this.state.emotion);
      this.state.moodHistory = recordMoodChange(
        this.state.moodHistory,
        'irritated',
        'disturbed_sleep',
      );
    }

    // 情绪响应
    const { onUserMessageEmotion, onReturnAfterAbsence } = require('./emotion');
    if (minutesSinceLastChat > 120) {
      this.state.emotion = onReturnAfterAbsence(this.state.emotion, minutesSinceLastChat);
    } else {
      this.state.emotion = onUserMessageEmotion(this.state.emotion);
    }

    // 生理响应
    const { onUserMessage: onUserMessageVitals } = require('./vitals');
    this.state.vitals = onUserMessageVitals(this.state.vitals);

    // 重算情绪
    const newMood = deriveMood(this.state.vitals, this.state.emotion, this.state.isSleeping);
    if (newMood !== this.state.emotion.primaryMood) {
      this.state.emotion.primaryMood = newMood;
      this.state.moodHistory = recordMoodChange(this.state.moodHistory, newMood, 'user_message');
    }

    // 检测特殊内容
    this.handleSpecialContent(content);

    // 保存
    saveState(this.workspaceDir, this.state);
  }

  /** 处理特殊用户输入（请客吃饭、说晚安等） */
  private handleSpecialContent(content: string): void {
    const lower = content.toLowerCase();

    // 请客吃饭 / 投喂
    const feedKeywords = ['请你吃', '给你买', '吃饭了', '投喂', '喂你', '吃东西', '带你吃', '请吃'];
    if (feedKeywords.some((k) => lower.includes(k))) {
      const { onMeal } = require('./vitals');
      const { onFedByUser } = require('./emotion');
      this.state.vitals = onMeal(this.state.vitals);
      this.state.emotion = onFedByUser(this.state.emotion);
      this.state.lastMealAt = Date.now();
      this.state.todayFlags.mealsHad++;
    }

    // 晚安
    const goodnightKeywords = ['晚安', '睡吧', '早点睡', 'good night', '去睡觉'];
    if (goodnightKeywords.some((k) => lower.includes(k))) {
      const { onGoodNightReceived } = require('./emotion');
      this.state.emotion = onGoodNightReceived(this.state.emotion);
    }
  }
}

// ============================================
// 🔑 纯函数：主动行为决策
// ============================================
// 从 ConsciousEngine.decide() 提取出来的纯函数版本。
// CLI tick 命令和 OpenClaw 适配器可以直接调用此函数，
// 无需启动常驻 ConsciousEngine 进程。

const DEFAULT_PROACTIVE_LIMIT_STANDALONE = 12;

/**
 * 根据当前状态决定是否要发起主动行为。
 *
 * @param state 完整的 Soulmate 状态
 * @param proactiveLimit 每天主动消息上限（默认 12）
 * @returns 主动行为描述，或 null（无需行动）
 */
export function decideProactiveAction(
  state: SoulmateState,
  proactiveLimit: number = DEFAULT_PROACTIVE_LIMIT_STANDALONE,
): ProactiveAction | null {
  const now = new Date();
  const vitals = state.vitals;
  const mood = state.emotion.primaryMood;
  const persona = state.currentPersona;
  const flags = state.todayFlags;
  const minutesSinceLastChat = (Date.now() - state.lastInteraction) / 60_000;

  // 获取学习到的作息时间表
  const rhythm = state.sleepRhythm ?? createDefaultRhythm();

  // 频率上限
  if (flags.proactiveCount >= proactiveLimit) return null;

  // 正在睡觉 → 不主动发消息
  if (state.isSleeping) return null;

  // ========= 时间驱动行为（动态作息！） =========

  // 早安问候 — 使用学习到的早安窗口
  if (isInMorningWindow(rhythm, now) && !flags.saidMorning) {
    return { type: 'good_morning' };
  }

  // 刚醒来
  if (!state.isSleeping && state.sleepStartedAt === undefined
    && vitals.energy > 80 && isInMorningWindow(rhythm, now) && !flags.saidMorning) {
    return { type: 'wake_up_stretch' };
  }

  // 晚安 — 使用学习到的晚安窗口
  if (isInNightWindow(rhythm, now) && !flags.saidNight) {
    return { type: 'good_night' };
  }

  // ========= 生理驱动行为 =========

  // 饿了，但今天撒娇不超过 3 次
  if (vitals.hunger > 70 && flags.complainedHungry < 3) {
    if (vitals.hunger > 85) {
      return { type: 'complain_hungry', urgency: vitals.hunger };
    }
    // 饥饿度中等时有 30% 概率提起
    if (Math.random() < 0.3) {
      return { type: 'ask_for_meal', urgency: vitals.hunger };
    }
  }

  // 困了
  if (vitals.energy < 25 && mood !== 'sleeping') {
    return { type: 'say_sleepy', urgency: 100 - vitals.energy };
  }

  // ========= 情感驱动行为 =========

  // 超过 2 小时没聊天 → 根据性格做不同反应
  if (minutesSinceLastChat > 120) {
    if (vitals.loneliness > 60) {
      if (persona === 'puppy' || persona === 'gentle') {
        return { type: 'seek_attention', urgency: vitals.loneliness };
      }
      if (persona === 'tsundere') {
        return { type: 'jealous_probe', urgency: vitals.loneliness };
      }
      if (persona === 'mysterious') {
        return { type: 'silent_miss', urgency: vitals.loneliness };
      }
      if (persona === 'dominant') {
        return { type: 'seek_attention', urgency: vitals.loneliness };
      }
      if (persona === 'queen') {
        return { type: 'jealous_probe', urgency: vitals.loneliness };
      }
      // 默认
      return { type: 'seek_attention', urgency: vitals.loneliness };
    }
  }

  // ========= 无聊时的随机行为 =========

  if (vitals.boredom > 50 && Math.random() < 0.08) {
    return { type: 'share_random', urgency: vitals.boredom };
  }

  if (vitals.boredom > 70 && Math.random() < 0.15) {
    return { type: 'bored_sigh', urgency: vitals.boredom };
  }

  return null;
}
